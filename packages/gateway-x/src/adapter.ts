/**
 * `XAdapter` — `BasePlatformAdapter` over X (Twitter): mentions of the bot account are polled
 * from the X API v2 and become thread conversations; replies are posted as public replies.
 *
 * @public
 */

import {
  type AdapterCapabilities,
  BasePlatformAdapter,
  channelRendering,
  chunkByGrapheme,
  type FileUploadCapability,
  type MessageEvent as GatewayMessageEvent,
  type OutboundMessage,
  SeenIds,
  type SendResult,
  sendErrorFromHttp,
  type XThreadTweet,
} from "loopzero-gateway";

import { XAccessPolicy } from "./allow.js";
import { XApi, XApiError, XMediaProcessingError, XNetworkError, type XPage } from "./api.js";
import { bytesOf, type PlannedMedia, planMedia, X_FILE_UPLOAD } from "./media.js";
import type { XAdapterOptions, XTweet, XUser } from "./types.js";

/** The most characters one post carries here (the standard, non-premium limit). */
export const X_POST_LIMIT = 280;
const LABEL = "gateway-x";
const DEFAULT_POLL_MS = 60_000;
const DEFAULT_DEPTH = 5;
const MEMORY = 1000;

/** Split `text` into posts of at most 280 characters, never inside a grapheme. @public */
export function splitForX(text: string): string[] {
  return chunkByGrapheme(text, { limit: X_POST_LIMIT }).filter((part) => part !== "");
}

/** The failed `SendResult` for a thrown error: HTTP status, rejected fetch, or a malformed answer. */
function failureOf(err: unknown): SendResult {
  if (err instanceof XApiError) {
    return sendErrorFromHttp(err.status, err.message, {
      ...(err.retryAfter === undefined ? {} : { retryAfter: err.retryAfter }),
      ...(err.platformCode === undefined ? {} : { platformCode: err.platformCode }),
    });
  }
  const code = err instanceof XNetworkError ? "network_error" : "platform_error";
  return { ok: false, error: { code, message: messageOf(err) } };
}

/**
 * The failed `SendResult` for an upload error. A 403 there is almost always a token without the
 * `media.write` scope (an app-only bearer token cannot upload either), so the message says so.
 * Processing that failed or did not end is `media_processing_failed`.
 */
function uploadFailureOf(err: unknown): SendResult {
  if (err instanceof XMediaProcessingError) {
    return {
      ok: false,
      error: { code: "media_processing_failed", message: err.message, platformCode: err.mediaId },
    };
  }
  if (err instanceof XApiError && err.status === 403) {
    return {
      ok: false,
      error: {
        code: "permission_denied",
        message: `${err.message}; uploading media needs a user token with the media.write scope`,
        platformCode: err.platformCode ?? "403",
      },
    };
  }
  return failureOf(err);
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Numeric ids compare by length, then lexically; X ids grow with time. */
function newer(a: string, b: string | undefined): boolean {
  if (b === undefined) return true;
  return a.length !== b.length ? a.length > b.length : a > b;
}

/**
 * X (Twitter) adapter for one bot account.
 *
 * `connect()` refreshes the OAuth 2.0 token and notes the newest existing mention, so the backlog
 * is not answered; it answers `true` or `false`, never a throw. Then the mentions of the account
 * are polled every `pollIntervalMs` (or by calling `poll()`). A mention from an allowlisted author
 * (or, with `guest`, from another author under their daily cap) becomes one group-thread event
 * whose channel is the conversation, with the tweets it replies to and the tweet it quotes in
 * `event.x`. A mention from anyone else is dropped: no event, no reply. A reply goes out as a
 * public reply to the latest mention of that conversation, split at 280 characters into a chain,
 * with up to four images, one GIF or one MP4 video on its first post. There are no DMs or likes.
 *
 * @public
 */
export class XAdapter extends BasePlatformAdapter {
  override get capabilities(): AdapterCapabilities {
    return { ...super.capabilities, maxMessageChars: X_POST_LIMIT, threads: false };
  }

  readonly platform = "x" as const;
  private readonly opts: XAdapterOptions;
  private readonly api: XApi;
  private readonly policy: XAccessPolicy;
  private readonly now: () => number;
  private readonly wait: (ms: number) => Promise<void>;
  private readonly botHandle: string;
  private handler: ((event: GatewayMessageEvent) => Promise<void>) | undefined;
  private connected = false;
  private sinceId: string | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private polling = false;
  private readonly seen = new SeenIds(MEMORY);
  /** Mention tweets that were delivered; the only tweets a reply may go to. */
  private readonly answerable = new SeenIds(MEMORY);
  /** The latest delivered mention of each conversation: where `sendMessage` replies. */
  private readonly latest = new Map<string, string>();

  /** @throws Error when a credential, `userId`, `username` or `allowFrom` is missing */
  constructor(opts: XAdapterOptions) {
    super();
    for (const key of ["userId", "username", "clientId", "clientSecret", "refreshToken"] as const) {
      if (typeof opts[key] !== "string" || opts[key] === "") {
        throw new Error(`${LABEL}: opts.${key} is required`);
      }
    }
    if (!Array.isArray(opts.allowFrom)) throw new Error(`${LABEL}: opts.allowFrom is required`);
    this.opts = opts;
    this.now = opts.now ?? Date.now;
    this.wait =
      opts.wait ??
      ((ms) =>
        new Promise((resolve) => {
          setTimeout(resolve, ms);
        }));
    this.api = new XApi(opts, this.now);
    this.policy = new XAccessPolicy(opts.allowFrom, opts.guest);
    this.botHandle = opts.username.replace(/^@/, "").toLowerCase();
  }

  async connect(): Promise<boolean> {
    if (this.connected) return true;
    try {
      await this.api.refresh();
      const page = await this.api.mentions(undefined, 5);
      this.sinceId = page.newestId ?? this.sinceId;
    } catch (err) {
      process.stderr.write(`[${LABEL}] connect failed: ${messageOf(err)}\n`);
      return false;
    }
    this.connected = true;
    this.schedule();
    return true;
  }

  async disconnect(): Promise<void> {
    this.connected = false;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(): void {
    const every = this.opts.pollIntervalMs ?? DEFAULT_POLL_MS;
    if (!this.connected || every <= 0) return;
    this.timer = setTimeout(() => {
      void this.poll()
        .catch(() => undefined)
        .finally(() => this.schedule());
    }, every);
    this.timer.unref?.();
  }

  /**
   * Read the mentions newer than the last one seen and deliver the ones this adapter answers.
   * The timer calls it; call it yourself when `pollIntervalMs` is `0`. Never throws.
   *
   * @returns how many events were delivered
   */
  async poll(): Promise<number> {
    if (!this.connected || this.polling) return 0;
    this.polling = true;
    let delivered = 0;
    try {
      const page = await this.api.mentions(this.sinceId, 100);
      for (const tweet of page.tweets) {
        if (await this.dispatch(tweet, page)) delivered += 1;
      }
      if (page.newestId !== undefined && newer(page.newestId, this.sinceId)) {
        this.sinceId = page.newestId;
      }
    } catch (err) {
      process.stderr.write(`[${LABEL}] poll failed: ${messageOf(err)}\n`);
    } finally {
      this.polling = false;
    }
    return delivered;
  }

  private async dispatch(tweet: XTweet, page: XPage): Promise<boolean> {
    const authorId = tweet.author_id ?? "";
    if (authorId === "" || authorId === this.opts.userId || !this.seen.add(tweet.id)) return false;
    const username = page.users.get(authorId)?.username ?? "";
    const verdict = this.policy.decide(authorId, username, this.now());
    if (verdict === "refused") return false;
    const event = await this.toEvent(tweet, page, username, verdict === "guest");
    const conversationId = event.channel.id;
    this.answerable.add(tweet.id);
    this.latest.set(conversationId, tweet.id);
    if (this.latest.size > MEMORY) {
      const oldest = this.latest.keys().next().value;
      if (oldest !== undefined) this.latest.delete(oldest);
    }
    if ((await this.deliver(event)) === "handler_threw") {
      process.stderr.write(`[${LABEL}] handler threw\n`);
    }
    return true;
  }

  private async toEvent(
    tweet: XTweet,
    page: XPage,
    username: string,
    guest: boolean,
  ): Promise<GatewayMessageEvent> {
    const authorId = tweet.author_id ?? "";
    const { thread, quoted } = await this.context(tweet, page);
    const conversationId = tweet.conversation_id ?? tweet.id;
    const created = Date.parse(tweet.created_at ?? "");
    const event = {
      id: tweet.id,
      platform: "x",
      sender: { id: authorId, ...(username === "" ? {} : { username }) },
      channel: { id: conversationId, type: "group" },
      text: this.stripHandles(tweet.text ?? ""),
      receivedAt: Number.isNaN(created) ? this.now() : created,
      ...(thread.length === 0 ? {} : { replyTo: thread[thread.length - 1]?.tweetId }),
      x: {
        tweetId: tweet.id,
        conversationId,
        authorId,
        thread,
        ...(quoted === undefined ? {} : { quoted }),
        guest,
        raw: tweet,
      },
    } as GatewayMessageEvent;
    return event;
  }

  /** The tweets the mention replies to (oldest first) and the one it quotes. */
  private async context(
    tweet: XTweet,
    page: XPage,
  ): Promise<{ thread: XThreadTweet[]; quoted: XThreadTweet | undefined }> {
    const depth = this.opts.maxThreadDepth ?? DEFAULT_DEPTH;
    const known = new Map<string, XUser>(page.users);
    const lookup = async (id: string): Promise<XTweet | undefined> => {
      const hit = page.included.get(id);
      if (hit !== undefined) return hit;
      try {
        const got = await this.api.tweet(id);
        for (const [uid, user] of got?.users ?? []) known.set(uid, user);
        return got?.tweet;
      } catch (err) {
        process.stderr.write(`[${LABEL}] thread lookup failed: ${messageOf(err)}\n`);
        return undefined;
      }
    };
    const shape = (t: XTweet): XThreadTweet => ({
      tweetId: t.id,
      authorId: t.author_id ?? "",
      username: known.get(t.author_id ?? "")?.username ?? "",
      text: t.text ?? "",
    });
    const refOf = (t: XTweet, type: string): string | undefined =>
      t.referenced_tweets?.find((r) => r.type === type)?.id;

    const thread: XThreadTweet[] = [];
    let parentId = refOf(tweet, "replied_to");
    while (parentId !== undefined && thread.length < depth) {
      const parent = await lookup(parentId);
      if (parent === undefined) break;
      thread.unshift(shape(parent));
      parentId = refOf(parent, "replied_to");
    }
    const quotedId = refOf(tweet, "quoted");
    const quotedTweet = quotedId === undefined ? undefined : await lookup(quotedId);
    return { thread, quoted: quotedTweet === undefined ? undefined : shape(quotedTweet) };
  }

  /** Drop the handles X puts in front of a reply, the bot's own among them. */
  private stripHandles(text: string): string {
    const stripped = text.replace(/^(?:\s*@\w{1,15})+\s*/, "");
    return stripped === "" && text.toLowerCase().includes(`@${this.botHandle}`) ? "" : stripped;
  }

  /** X posts images, GIFs and MP4 video with a reply (`media.ts`). */
  override readonly supportsAttachments = true;

  /** Images (JPEG, PNG, WebP, GIF); MP4 video comes in as a file, declared by `fileUpload`. */
  protected override readonly attachmentKinds = ["image"] as const;

  /** MP4 video, up to 100 MiB (see `X_MAX_VIDEO_BYTES`). */
  override readonly fileUpload: FileUploadCapability = X_FILE_UPLOAD;

  /**
   * Reply to the conversation's latest delivered mention (or `out.replyTo`), split at 280
   * characters into a chain. Attachments are checked before any request, uploaded before the
   * first post, and carried by the first post of the chain. A refused or failed upload posts
   * nothing: there is no text-only fallback.
   */
  async sendMessage(out: OutboundMessage): Promise<SendResult> {
    const withMedia = out.attachments != null && out.attachments.length !== 0;
    const plan = withMedia ? planMedia(out.attachments) : [];
    if (!Array.isArray(plan)) return plan;
    if (out.text.length === 0 && plan.length === 0) {
      return { ok: false, error: { code: "empty_text", message: "outbound text is empty" } };
    }
    if (!this.connected) {
      return {
        ok: false,
        error: { code: "not_connected", message: "XAdapter.connect() has not succeeded" },
      };
    }
    const target = out.replyTo ?? this.latest.get(out.channel.id);
    if (target === undefined || !this.answerable.has(target)) {
      return {
        ok: false,
        error: {
          code: "invalid_reply_target",
          message: "X replies only go to a mention this adapter delivered",
        },
      };
    }
    const uploaded = await this.upload(plan);
    if (!Array.isArray(uploaded)) return uploaded;
    return this.postChain(out, target, uploaded);
  }

  /** The media ids of `plan`, uploaded in order, or the failure that stops the send. */
  private async upload(plan: readonly PlannedMedia[]): Promise<string[] | SendResult> {
    const ids: string[] = [];
    for (const planned of plan) {
      const read = await bytesOf(planned);
      if (!read.ok) return read.result;
      try {
        ids.push(
          await this.api.uploadMedia(read.bytes, planned.mediaType, planned.category, this.wait),
        );
      } catch (err) {
        return uploadFailureOf(err);
      }
    }
    return ids;
  }

  private async postChain(
    out: OutboundMessage,
    firstTarget: string,
    mediaIds: readonly string[],
  ): Promise<SendResult> {
    const text =
      out.format === "markdown" ? channelRendering(this.platform).translate(out.text) : out.text;
    const parts = splitForX(text);
    if (parts.length === 0) parts.push("");
    let target = firstTarget;
    let messageId = "";
    try {
      for (const [index, part] of parts.entries()) {
        messageId = await this.api.reply(part, target, index === 0 ? mediaIds : []);
        target = messageId;
      }
    } catch (err) {
      return failureOf(err);
    }
    return { ok: true, messageId };
  }

  onInbound(handler: (event: GatewayMessageEvent) => Promise<void>): () => void {
    this.handler = handler;
    return () => {
      if (this.handler === handler) this.handler = undefined;
    };
  }

  override async deliver(
    event: GatewayMessageEvent,
  ): Promise<"ok" | "no_handler" | "handler_threw"> {
    return this.runHandler(this.handler, event);
  }
}
