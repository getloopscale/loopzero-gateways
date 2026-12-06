/**
 * `LineAdapter` — implements BasePlatformAdapter over LINE Messaging API.
 * ADRs D405-D412.
 *
 * @public
 */

import {
  BasePlatformAdapter,
  type MessageEvent as GatewayMessageEvent,
  type OutboundMessage,
  type SendResult,
} from "loopzero-gateway";

import { type LineSdkClient, loadLineSdk, makeClient } from "./client.js";
import { ConfigurationError } from "./errors.js";
import { lineEventToMessageEvent } from "./normalize.js";
import { refuseAttachments } from "./refuse-attachments.js";
import { ReplyTokenCache } from "./reply-cache.js";
import { splitForLine } from "./split.js";
import type { LineAdapterOptions, LineWebhookEnvelope, LineWebhookEvent } from "./types.js";

export class LineAdapter extends BasePlatformAdapter {
  readonly platform = "line" as const;
  private readonly opts: LineAdapterOptions;
  private readonly replyCache = new ReplyTokenCache();
  private client: LineSdkClient | undefined;
  private inboundHandler: ((event: GatewayMessageEvent) => Promise<void>) | undefined;
  private connected = false;

  constructor(opts: LineAdapterOptions) {
    super();
    if (opts.channelSecret.length === 0) {
      throw new ConfigurationError({
        code: "channel_secret_required",
        message:
          "gateway-line: opts.channelSecret is empty (D408 requires signing — no insecure mode)",
      });
    }
    if (opts.channelAccessToken.length === 0) {
      throw new ConfigurationError({
        code: "access_token_required",
        message: "gateway-line: opts.channelAccessToken is empty",
      });
    }
    this.opts = opts;
  }

  async connect(): Promise<boolean> {
    if (this.connected) return true;
    try {
      const factory = this.opts.__clientFactory;
      if (factory === undefined) {
        const mod = await loadLineSdk();
        this.client = makeClient(mod, {
          channelAccessToken: this.opts.channelAccessToken,
          channelSecret: this.opts.channelSecret,
        });
      } else {
        this.client = factory() as LineSdkClient;
      }
      // Validate the credential before reporting success. Building the client
      // performs NO network I/O, so without this connect() answered true for any
      // string and the failure surfaced only at the first send — as a 401 that
      // looks like a send bug rather than a bad token.
      await this.client.getBotInfo();
      this.connected = true;
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[gateway-line] connect failed: ${msg}\n`);
      return false;
    }
  }

  async disconnect(): Promise<void> {
    this.connected = false;
    this.client = undefined;
    this.inboundHandler = undefined;
    this.replyCache.clear();
  }

  async sendMessage(out: OutboundMessage): Promise<SendResult> {
    return refuseAttachments(out) ?? this.sendText(out);
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: reply-token-vs-push selection + multipart loop + per-part error mapping is one cohesive send pipeline (D407 + D411); splitting hurts traceability.
  private async sendText(out: OutboundMessage): Promise<SendResult> {
    if (out.text.length === 0) {
      return { ok: false, error: { code: "empty_text", message: "outbound text is empty" } };
    }
    if (this.client === undefined) {
      return {
        ok: false,
        error: { code: "not_connected", message: "LineAdapter.connect() not called" },
      };
    }
    // For DMs: channel.id IS the userId. For groups/rooms: channel.id is groupId/roomId — push API still uses the channel id.
    const targetId = out.channel.id;
    // A LINE text message has no markup field. Reading the field is what makes the
    // discard visible — this is the platform where the silence was observed.
    this.warnFormatUnsupported(out.format);
    const parts = splitForLine(out.text);
    // Reply API: only the FIRST batch can use the one-shot replyToken; subsequent calls fall back to push.
    const token = this.replyCache.take(targetId);
    let lastErr: SendResult | undefined;
    let messageId: string | undefined;
    for (let i = 0; i < parts.length; i++) {
      const messages = [{ type: "text" as const, text: parts[i] ?? "" }];
      const isFirst = i === 0;
      try {
        if (isFirst && token !== undefined) {
          await this.client.replyMessage(token, messages);
        } else {
          if (isFirst && token === undefined) {
            process.stderr.write(
              `[gateway-line] no reply token for ${targetId} — using push API\n`,
            );
          }
          await this.client.pushMessage(targetId, messages);
        }
        messageId = `line-${Date.now()}-${i}`;
      } catch (err) {
        lastErr = mapLineError(err);
        break;
      }
    }
    if (lastErr !== undefined) return lastErr;
    return { ok: true, ...(messageId !== undefined ? { messageId } : {}) };
  }

  /** Whether the "this platform has no text formatting" warning has already been emitted. */
  private warnedAboutFormat = false;

  /**
   * Say, once, that a declared `format` has nowhere to go on this platform.
   *
   * A LINE text message carries `{ type: "text", text }` and nothing else — no markup field,
   * no parse flag, no alternative part. Flex Messages can render styled content, but they are a
   * different message type with a different payload, not a flag on this one.
   *
   * This is the platform whose silence was OBSERVED: an agent answered
   * `**Bom Sucesso (MG)**` and the person read literal asterisks, because the adapter dropped
   * the caller's declared intent without saying so.
   *
   * @internal
   */
  private warnFormatUnsupported(format: string | undefined): void {
    // The "is there anything to say" question lives here rather than at the call site: a
    // `sendMessage` already at its complexity limit should ask one thing, not three.
    if (format === undefined || format === "plain") return;
    if (this.warnedAboutFormat) return;
    this.warnedAboutFormat = true;
    process.stderr.write(
      `[gateway-line] format="${format}" was declared, and a LINE text message cannot carry it — ` +
        "there is no markup field on this message type. Sending as-is; this is logged once.\n",
    );
  }

  onInbound(handler: (event: GatewayMessageEvent) => Promise<void>): () => void {
    // EC-H: replace, not stack.
    this.inboundHandler = handler;
    return () => {
      if (this.inboundHandler === handler) this.inboundHandler = undefined;
    };
  }

  /** Escape hatch: caller drives Flex/Carousel/etc directly. */
  getClient(): LineSdkClient | undefined {
    return this.client;
  }

  /**
   * Webhook entrypoint — called AFTER signature validation. Iterates LINE's batch envelope and
   * dispatches each event.
   *
   * A text message reaches the handler with its text; an audio message reaches it with empty text
   * and `event.audio`, read from LINE's content endpoint only when `audio.read()` is called.
   *
   * Answers `"no_handler"`, dispatching nothing and caching no reply token, when the batch holds an
   * event the handler would receive (a text or audio message that passes the mention guard) and no handler
   * is subscribed: before `onInbound`, after `disconnect()`, or for an adapter a runner never wired
   * because its connect failed. A webhook route must not acknowledge that answer, or LINE does not
   * redeliver and the message is lost. A batch with nothing to deliver (an empty `events`, LINE's
   * console verification, or only follow, image and sticker events) answers `"ok"` either way. The handler is
   * read once per batch, so one that unsubscribes while handling an event still gets the rest.
   */
  async dispatchWebhookBody(envelope: LineWebhookEnvelope): Promise<"ok" | "no_handler"> {
    const handler = this.inboundHandler;
    const audioSource = {
      channelAccessToken: this.opts.channelAccessToken,
      fetch: this.opts.__fetch ?? fetch,
    };
    const events = envelope.events.map((ev) => ({
      ev,
      normalized: lineEventToMessageEvent(ev, audioSource),
    }));
    const deliverable = events.some(
      ({ normalized }) => normalized !== undefined && this.passesMentionGuard(normalized),
    );
    if (handler === undefined && deliverable) return "no_handler";
    for (const { ev, normalized } of events) {
      await this.dispatchSingleEvent(ev, normalized, handler);
    }
    return "ok";
  }

  private async dispatchSingleEvent(
    ev: LineWebhookEvent,
    normalized: GatewayMessageEvent | undefined,
    handler: ((event: GatewayMessageEvent) => Promise<void>) | undefined,
  ): Promise<void> {
    if (normalized === undefined) return; // EC-4: silently skip non-message / non-text, non-audio
    // Cache the reply token (one-shot, 60s TTL) keyed by SENDER userId (replies go to whoever spoke).
    if (ev.replyToken !== undefined && normalized.sender.id.length > 0) {
      this.replyCache.put(normalized.sender.id, ev.replyToken);
    }
    // Mention guard (D409).
    if (!this.passesMentionGuard(normalized)) return;
    if (handler === undefined) return;
    try {
      await handler(this.mark(normalized));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[gateway-line] handler threw: ${msg}\n`);
    }
  }

  private passesMentionGuard(event: GatewayMessageEvent): boolean {
    if (event.platform !== "line") return true;
    const requireMention = this.opts.requireMention ?? true;
    if (!requireMention) return true;
    if (event.channel.type === "dm") return true;
    if (this.opts.botUserId === undefined) return true; // guard disabled
    return event.line.mentionees.includes(this.opts.botUserId);
  }

  /** The event with `addressed` set for a group or room message when the bot's id is configured. */
  private mark(event: GatewayMessageEvent): GatewayMessageEvent {
    if (event.platform !== "line" || event.channel.type === "dm") return event;
    if (this.opts.botUserId === undefined) return event;
    const addressed = event.line.mentionees.includes(this.opts.botUserId);
    return { ...event, addressed };
  }

  /** Expose channel secret for the webhook server (signature middleware). */
  getChannelSecret(): string {
    return this.opts.channelSecret;
  }

  /** Used by tests to seed the reply cache (no other path exposes raw cache). */
  _cacheReplyToken(userId: string, token: string): void {
    this.replyCache.put(userId, token);
  }

  /**
   * Deliver an event that arrived out of band — the ingest `onInbound` had no counterpart for (#83).
   *
   * One line over `runHandler`, which owns the containment: a handler is user code, its throw is
   * named as the handler's failure rather than the platform's, and delivery continues.
   */
  override async deliver(
    event: GatewayMessageEvent,
  ): Promise<"ok" | "no_handler" | "handler_threw"> {
    // The webhook path applies the same guard (D409); a dropped event is acknowledged, not delivered.
    if (!this.passesMentionGuard(event)) return "ok";
    return this.runHandler(this.inboundHandler, this.mark(event));
  }
}

interface LineRestError {
  statusCode?: number;
  status?: number;
  message?: string;
  originalError?: { response?: { status?: number } };
}

function mapLineError(err: unknown): SendResult {
  const e = err as LineRestError;
  const status = e.statusCode ?? e.status ?? e.originalError?.response?.status ?? 0;
  if (status === 429) {
    return { ok: false, error: { code: "rate_limit", message: e.message ?? "LINE rate limit" } };
  }
  if (status === 401 || status === 403) {
    return {
      ok: false,
      error: { code: "permission_denied", message: e.message ?? "LINE auth error" },
    };
  }
  if (status === 400) {
    return {
      ok: false,
      error: { code: "invalid_request", message: e.message ?? "LINE rejected request" },
    };
  }
  return {
    ok: false,
    error: {
      code: "send_failed",
      message: e.message ?? (err instanceof Error ? err.message : String(err)),
    },
  };
}

// `computeLineSignature` is already re-exported at the package root via `index.ts`;
// no need to duplicate here.
