/**
 * `StreamingReply` — show a reply while it is still being written.
 *
 * On an adapter that declares {@link StreamingPreviewCapability} (and can edit), the first text is
 * sent as a preview message, and the message is edited as more text arrives, no more often than
 * the adapter's `minUpdateIntervalMs`, with only the latest text sent once a request settles. Text
 * longer than one message is cut where `chunkText` would cut it (paragraph, line, word; a fenced
 * code block is closed and reopened; a table row stays whole): the full part is edited into its
 * final form and the preview continues in a new message. `finish()` edits the last preview into the
 * final text, so the messages the user ends with are the reply.
 *
 * On any other adapter nothing is sent until `finish()`, which sends the whole text with one
 * `sendMessage`, exactly as `ctx.reply` would.
 *
 * @public
 */

import type {
  BasePlatformAdapter,
  OutboundMessage,
  SendError,
  SendResult,
  StreamingPreviewCapability,
} from "../adapter/base.js";
import { reportDiagnostic } from "../diagnostics.js";
import { GatewayConfigurationError } from "../errors/config-error.js";
import { GatewayLifecycleError } from "../errors/lifecycle-error.js";
import { type ChunkTextOptions, splitFirstChunk } from "../text/chunk.js";
import { openerEol, scanFences } from "../text/fence.js";

/** Options for {@link StreamingReply}. */
export interface StreamingReplyOptions {
  /** Where the reply goes. */
  readonly channel: OutboundMessage["channel"];
  /** The format of the final text. Previews use it too, and fall back to the adapter's default. */
  readonly format?: OutboundMessage["format"];
  /** Reply target, passed to every `sendMessage`. */
  readonly replyTo?: string;
  /**
   * Least time between two preview requests. It can only raise the adapter's
   * `minUpdateIntervalMs`: a lower value is ignored.
   */
  readonly minUpdateIntervalMs?: number;
  /**
   * Non-blank characters the text must hold before the first preview is sent, so a push
   * notification shows more than a word. Default 30. A reply that finishes shorter is sent once.
   */
  readonly minInitialChars?: number;
  /**
   * The longest wait, in milliseconds, that `finish()` honours when the platform answers a final
   * request with `rate_limit` and a `retryAfterMs`; the request is retried once after it. A longer
   * or missing wait is not retried. Default 10_000.
   */
  readonly maxRetryAfterMs?: number;
  /**
   * Called once, when `finish()` settles, with the final outbound (the whole text) and the result
   * it resolves with. `GatewayRunner` fires `post_outbound` from here.
   */
  readonly onFinished?: (outbound: OutboundMessage, result: SendResult) => void | Promise<void>;
}

const DEFAULT_MIN_INITIAL_CHARS = 30;
const DEFAULT_MAX_RETRY_AFTER_MS = 10_000;
/** Room kept free in a preview message for the marker that closes an open code fence. */
const FENCE_RESERVE = 16;
/** Below this, a part is too small to be worth a message, and the preview stops instead. */
const MIN_PART_CHARS = 2 * FENCE_RESERVE;

/** The preview message being edited: its id, and what it shows in which format. */
interface LivePreview {
  readonly id: string;
  shown: string;
  shownFormat: OutboundMessage["format"];
}

function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new GatewayConfigurationError("gateway", {
      code: "invalid_streaming_option",
      message: `StreamingReply: ${name} must be a positive integer, received ${value}`,
    });
  }
}

/** The capability to preview with, or `undefined` for an adapter that sends once at the end. */
function previewCapability(adapter: BasePlatformAdapter): StreamingPreviewCapability | undefined {
  return adapter.supportsEdit ? adapter.streamingPreview : undefined;
}

/** `text` with a fenced code block it leaves open closed, so a preview renders as code. */
function closeOpenFence(text: string): string {
  const last = scanFences(text).at(-1);
  if (last === undefined || last.closed) return text;
  const eol = openerEol(text, last);
  return text.endsWith("\n") ? `${text}${last.closer}` : `${text}${eol}${last.closer}`;
}

function wait(ms: number): Promise<void> {
  return ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * A reply written a piece at a time. Call {@link append} with each piece and {@link finish} once.
 *
 * Requests never overlap: one preview request is in flight at a time, and text that arrives
 * meanwhile is sent, coalesced, when it settles. A preview the platform refuses stops the preview
 * (it is reported once on stderr) but loses no text: `finish()` then sends what the preview did not
 * deliver as new messages. A `rate_limit` refusal only delays the next preview by its
 * `retryAfterMs`.
 *
 * @public
 */
export class StreamingReply {
  private readonly capability: StreamingPreviewCapability | undefined;
  private readonly intervalMs: number;
  private readonly minInitialChars: number;
  private readonly maxRetryAfterMs: number;
  private partLimit: number;
  private fullText = "";
  /** Text not yet cut into a part. */
  private rest = "";
  /** Parts cut but not yet delivered in their final form, oldest first. */
  private readonly parts: string[] = [];
  private live: LivePreview | undefined;
  private readonly deliveredIds: string[] = [];
  private previewing: boolean;
  private finished = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private flushing: Promise<void> | undefined;
  private dirty = false;
  private lastRequestAt = Number.NEGATIVE_INFINITY;
  private notBefore = 0;

  /**
   * @throws {GatewayConfigurationError} `invalid_streaming_option` when an option, or the
   * adapter's declared capability, is not a positive integer (`minInitialChars` may be 0), or the
   * capability's message size is too small to preview in.
   */
  constructor(
    private readonly adapter: BasePlatformAdapter,
    private readonly options: StreamingReplyOptions,
  ) {
    this.capability = previewCapability(adapter);
    const declared = this.capability?.minUpdateIntervalMs ?? 1;
    assertPositiveInteger("minUpdateIntervalMs", declared);
    if (options.minUpdateIntervalMs !== undefined) {
      assertPositiveInteger("options.minUpdateIntervalMs", options.minUpdateIntervalMs);
    }
    this.intervalMs = Math.max(declared, options.minUpdateIntervalMs ?? 0);
    this.minInitialChars = options.minInitialChars ?? DEFAULT_MIN_INITIAL_CHARS;
    if (!Number.isInteger(this.minInitialChars) || this.minInitialChars < 0) {
      throw new GatewayConfigurationError("gateway", {
        code: "invalid_streaming_option",
        message: `StreamingReply: minInitialChars must be a non-negative integer, received ${this.minInitialChars}`,
      });
    }
    this.maxRetryAfterMs = options.maxRetryAfterMs ?? DEFAULT_MAX_RETRY_AFTER_MS;
    this.partLimit = this.capability?.maxCharsPerMessage(options.format) ?? MIN_PART_CHARS + 1;
    assertPositiveInteger("maxCharsPerMessage", this.partLimit);
    if (this.partLimit <= MIN_PART_CHARS) {
      throw new GatewayConfigurationError("gateway", {
        code: "invalid_streaming_option",
        message: `StreamingReply: maxCharsPerMessage must exceed ${MIN_PART_CHARS}, received ${this.partLimit}`,
      });
    }
    this.previewing = this.capability !== undefined;
  }

  /** The text appended so far. */
  get text(): string {
    return this.fullText;
  }

  /** Whether `finish()` has been called. */
  get isFinished(): boolean {
    return this.finished;
  }

  /** Whether this reply is still being previewed (false on an adapter without the capability). */
  get isPreviewing(): boolean {
    return this.previewing;
  }

  /**
   * Add `delta` to the end of the reply. Schedules a preview update; never waits for one.
   *
   * @throws {GatewayLifecycleError} `stream_finished` after `finish()`.
   */
  append(delta: string): void {
    this.assertOpen("append");
    if (delta.length === 0) return;
    this.fullText += delta;
    this.rest += delta;
    this.schedule();
  }

  /**
   * Deliver the whole text as the final reply and stop previewing. Resolves `ok` when every part
   * was delivered, with the id of the last message; otherwise with the first error. When nothing
   * was previewed, this is one `sendMessage` of the whole text (empty text answers `empty_text`).
   *
   * @throws {GatewayLifecycleError} `stream_finished` when called a second time.
   */
  async finish(): Promise<SendResult> {
    this.assertOpen("finish");
    this.finished = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    await this.flushing;
    const result = await this.deliverFinal();
    await this.options.onFinished?.(this.outbound(this.fullText, this.options.format), result);
    return result;
  }

  private assertOpen(call: string): void {
    if (!this.finished) return;
    throw new GatewayLifecycleError({
      code: "stream_finished",
      message: `StreamingReply.${call}(): the reply was already finished; start a new StreamingReply for another reply.`,
    });
  }

  private outbound(text: string, format: OutboundMessage["format"]): OutboundMessage {
    return {
      channel: this.options.channel,
      text,
      ...(format !== undefined ? { format } : {}),
      ...(this.options.replyTo !== undefined ? { replyTo: this.options.replyTo } : {}),
    };
  }

  private chunkOptions(): ChunkTextOptions {
    return {
      limit: this.partLimit - FENCE_RESERVE,
      boundaries: ["\n\n", "\n", " "],
      lastResort: "last-boundary",
      surrogateGuard: true,
      stripLeading: /^\s+/,
      keepTableRows: true,
    };
  }

  /** Move every complete part out of `rest`, keeping the tail that may still grow. */
  private cutParts(): void {
    for (;;) {
      const step = splitFirstChunk(this.rest, this.chunkOptions());
      if (step === undefined) return;
      this.parts.push(step.chunk);
      this.rest = step.remaining;
    }
  }

  private schedule(): void {
    if (!this.previewing || this.finished) return;
    if (this.flushing !== undefined) {
      this.dirty = true;
      return;
    }
    if (this.timer !== undefined) return;
    const now = Date.now();
    const delay = Math.max(0, this.lastRequestAt + this.intervalMs - now, this.notBefore - now);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.startFlush();
    }, delay);
  }

  private startFlush(): void {
    const run = this.flush().catch((err: unknown) => {
      // An adapter broke its never-throw contract; stop previewing, keep the text for finish().
      const message = err instanceof Error ? err.message : String(err);
      this.stopPreviewing(`adapter threw: ${message}`);
    });
    this.flushing = run.finally(() => {
      this.flushing = undefined;
      if (this.dirty) {
        this.dirty = false;
        this.schedule();
      }
    });
  }

  /** One preview request at most, so every request is paced by the interval. */
  private async flush(): Promise<void> {
    if (this.rest.length + FENCE_RESERVE > this.partLimit) this.cutParts();
    if (this.parts.length > 0) {
      await this.settleFirstPart();
      return;
    }
    await this.updateLive();
  }

  /**
   * Deliver the oldest part cut in its final form: the live preview is edited into it, or, with no
   * preview, it is sent. The part is kept when the request fails.
   */
  private async settleFirstPart(): Promise<void> {
    const part = this.parts[0] as string;
    const live = this.live;
    const out = this.outbound(part, this.format());
    const result = await this.request(() =>
      live === undefined ? this.adapter.sendMessage(out) : this.adapter.editMessage(live.id, out),
    );
    if (!result.ok) {
      this.onPreviewRefused(result.error);
      return;
    }
    const id = live?.id ?? result.messageId;
    if (id !== undefined) this.deliveredIds.push(id);
    this.parts.shift();
    this.live = undefined;
    // The rest of the text still waits for its preview.
    this.dirty = true;
  }

  /** Send or edit the preview of `rest`. */
  private async updateLive(): Promise<void> {
    if (!this.previewing || this.rest.trim().length === 0) return;
    const firstMessage = this.live === undefined && this.deliveredIds.length === 0;
    if (firstMessage && this.fullText.trim().length < this.minInitialChars) return;
    const shown = closeOpenFence(this.rest);
    const live = this.live;
    if (live !== undefined && live.shown === shown) return;
    const sent = await this.previewRequest(shown, live);
    if (sent === undefined) return;
    if (live !== undefined) {
      live.shown = shown;
      live.shownFormat = sent.format;
      return;
    }
    if (sent.result.messageId === undefined) {
      this.stopPreviewing("the adapter sent the preview without returning a message id to edit");
      return;
    }
    this.live = { id: sent.result.messageId, shown, shownFormat: sent.format };
  }

  /**
   * One preview send or edit of `shown`. When the platform refuses it in the reply's format, it
   * is tried once more in the adapter's default format: a preview cut mid-markup (an open `**`)
   * is what a strict parser such as Telegram's refuses. Undefined when both are refused.
   */
  private async previewRequest(
    shown: string,
    live: LivePreview | undefined,
  ): Promise<{ result: SendResult; format: OutboundMessage["format"] } | undefined> {
    const call = (format: OutboundMessage["format"]): Promise<SendResult> =>
      this.request(() =>
        live === undefined
          ? this.adapter.sendMessage(this.outbound(shown, format))
          : this.adapter.editMessage(live.id, this.outbound(shown, format)),
      );
    let format = this.format();
    let result = await call(format);
    if (!result.ok && format !== undefined && result.error?.code !== "rate_limit") {
      format = undefined;
      result = await call(format);
    }
    if (result.ok) return { result, format };
    this.onPreviewRefused(result.error);
    return undefined;
  }

  private format(): OutboundMessage["format"] {
    return this.options.format;
  }

  private async request(call: () => Promise<SendResult>): Promise<SendResult> {
    try {
      return await call();
    } finally {
      this.lastRequestAt = Date.now();
    }
  }

  private onPreviewRefused(error: SendError | undefined): void {
    if (error?.code === "rate_limit") {
      this.notBefore = Date.now() + (error.retryAfterMs ?? this.intervalMs);
      this.dirty = true;
      return;
    }
    if (error?.code === "edit_too_long" && this.partLimit / 2 > MIN_PART_CHARS) {
      // The adapter measures more than the caller's characters (escaping, markup): use smaller parts.
      this.partLimit = Math.floor(this.partLimit / 2);
      this.dirty = true;
      return;
    }
    this.stopPreviewing(`${error?.code ?? "unknown"}: ${error?.message ?? "no message"}`);
  }

  private stopPreviewing(reason: string): void {
    if (!this.previewing) return;
    this.previewing = false;
    reportDiagnostic(
      "gateway",
      `${this.adapter.platform} streaming preview stopped (${reason}); the rest is sent when the reply finishes`,
    );
  }

  private async deliverFinal(): Promise<SendResult> {
    if (this.sendsOnce()) {
      return this.adapter.sendMessage(this.outbound(this.fullText, this.format()));
    }
    this.cutParts();
    const queue = [...this.parts.splice(0), this.rest].filter((p) => p.trim().length > 0);
    this.rest = "";
    return this.deliverQueue(queue);
  }

  /**
   * Whether the reply goes out as one `sendMessage`, as `ctx.reply` would: the adapter cannot
   * preview, or nothing was shown and nothing was cut into parts.
   */
  private sendsOnce(): boolean {
    if (this.capability === undefined) return true;
    return this.live === undefined && this.deliveredIds.length === 0 && this.parts.length === 0;
  }

  /** Deliver every final part in order; the result names the last message or the first error. */
  private async deliverQueue(queue: string[]): Promise<SendResult> {
    let firstError: SendError | undefined;
    for (let piece = queue.shift(); piece !== undefined; piece = queue.shift()) {
      const result = await this.deliverPiece(piece, queue);
      if (result === undefined) continue;
      if (result.ok && result.messageId !== undefined) this.deliveredIds.push(result.messageId);
      if (!result.ok) firstError ??= result.error;
    }
    const lastId = this.deliveredIds.at(-1);
    if (firstError !== undefined) return { ok: false, error: firstError };
    return { ok: true, ...(lastId !== undefined ? { messageId: lastId } : {}) };
  }

  /**
   * Deliver one final part: edit the live preview into it, else send it. An edit refused as
   * `edit_too_long` cuts the part in two, puts both back at the head of `queue` and keeps the
   * preview for the first (resolving `undefined`). Any other refused edit is tried once without
   * the format, then the part is sent as a new message.
   */
  private async deliverPiece(piece: string, queue: string[]): Promise<SendResult | undefined> {
    const live = this.live;
    this.live = undefined;
    const format = this.format();
    if (live === undefined) {
      return this.finalRequest(() => this.adapter.sendMessage(this.outbound(piece, format)));
    }
    if (live.shown === piece && live.shownFormat === format)
      return { ok: true, messageId: live.id };
    const edited = await this.finalRequest(() =>
      this.adapter.editMessage(live.id, this.outbound(piece, format)),
    );
    if (edited.ok) return { ok: true, messageId: live.id };
    if (edited.error?.code === "edit_too_long") {
      const halves = this.halve(piece);
      if (halves !== undefined) {
        this.live = live;
        queue.unshift(halves.chunk, halves.remaining);
        return undefined;
      }
    } else if (format !== undefined) {
      const plain = await this.finalRequest(() =>
        this.adapter.editMessage(live.id, this.outbound(piece, undefined)),
      );
      if (plain.ok) return { ok: true, messageId: live.id };
    }
    return this.finalRequest(() => this.adapter.sendMessage(this.outbound(piece, format)));
  }

  /** `piece` cut at half the current part size, which then becomes the part size; or undefined. */
  private halve(piece: string): { chunk: string; remaining: string } | undefined {
    if (this.partLimit / 2 <= MIN_PART_CHARS) return undefined;
    this.partLimit = Math.floor(this.partLimit / 2);
    const step = splitFirstChunk(piece, this.chunkOptions());
    return step === undefined ? undefined : { chunk: step.chunk, remaining: step.remaining };
  }

  /** A final request, paced by the interval, and retried once after a short enough `rate_limit`. */
  private async finalRequest(call: () => Promise<SendResult>): Promise<SendResult> {
    await this.pace();
    const result = await this.request(call);
    const retryAfter = result.error?.retryAfterMs;
    if (result.error?.code !== "rate_limit" || retryAfter === undefined) return result;
    if (retryAfter > this.maxRetryAfterMs) return result;
    await wait(retryAfter);
    return this.request(call);
  }

  private async pace(): Promise<void> {
    if (this.capability === undefined) return;
    const now = Date.now();
    await wait(Math.max(this.lastRequestAt + this.intervalMs - now, this.notBefore - now));
  }
}
