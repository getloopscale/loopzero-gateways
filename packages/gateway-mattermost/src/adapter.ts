/**
 * `MattermostAdapter` — implements BasePlatformAdapter over Client4 + WS.
 * ADRs D397-D404.
 *
 * @public
 */

import {
  BasePlatformAdapter,
  type FileUploadCapability,
  type MessageEvent as GatewayMessageEvent,
  type OutboundMessage,
  type SendResult,
} from "loopzero-gateway";

import {
  type ConnectOptions,
  connectMattermost,
  getChannelCached,
  type MattermostClientHandle,
  type WSMessage,
} from "./client.js";
import { ConfigurationError } from "./errors.js";
import { isBotMentioned, shouldRespond } from "./filters.js";
import {
  isDirect,
  mapChannelType,
  normalizeMattermostType,
  postToMessageEvent,
} from "./normalize.js";
import { deferAudio } from "./read-audio.js";
import { deferFiles, deferImages } from "./read-images.js";
import { refuseAttachments } from "./refuse-attachments.js";
import {
  type FileClient,
  FileSourceError,
  hasAttachments,
  MATTERMOST_FILE_UPLOAD,
  sendWithFiles,
  validateAttachments,
} from "./send-files.js";
import { MATTERMOST_MAX_POST, splitForEscapedMattermost, splitForMattermost } from "./split.js";
import type { MattermostAdapterOptions, MattermostPost } from "./types.js";

export class MattermostAdapter extends BasePlatformAdapter {
  readonly platform = "mattermost" as const;
  private readonly opts: MattermostAdapterOptions;
  private handle: MattermostClientHandle | undefined;
  private inboundHandler: ((event: GatewayMessageEvent) => Promise<void>) | undefined;
  private wsListener: ((msg: WSMessage) => void) | undefined;
  private connected = false;

  constructor(opts: MattermostAdapterOptions) {
    super();
    if (opts.baseUrl.length === 0) {
      throw new ConfigurationError({
        code: "base_url_required",
        message: 'gateway-mattermost: opts.baseUrl is empty (e.g. "https://mattermost.acme.com")',
      });
    }
    if (opts.accessToken.length === 0) {
      throw new ConfigurationError({
        code: "access_token_required",
        message:
          "gateway-mattermost: opts.accessToken is empty (generate one in System Console → Integrations → Bot Accounts)",
      });
    }
    this.opts = opts;
  }

  async connect(): Promise<boolean> {
    if (this.connected) return true;
    try {
      this.handle = await connectMattermost({
        baseUrl: this.opts.baseUrl,
        accessToken: this.opts.accessToken,
      } satisfies ConnectOptions);
      this.attachWsListener();
      this.connected = true;
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[gateway-mattermost] connect failed: ${msg}\n`);
      return false;
    }
  }

  async disconnect(): Promise<void> {
    if (!this.connected) return;
    if (this.handle !== undefined && this.wsListener !== undefined) {
      this.handle.ws.removeMessageListener(this.wsListener);
    }
    this.handle?.ws.close();
    this.handle = undefined;
    this.wsListener = undefined;
    this.connected = false;
    this.inboundHandler = undefined;
  }

  async sendMessage(out: OutboundMessage): Promise<SendResult> {
    return hasAttachments(out) ? this.sendFiles(out) : this.sendText(out);
  }

  private async sendText(out: OutboundMessage): Promise<SendResult> {
    if (out.text.length === 0) {
      return { ok: false, error: { code: "empty_text", message: "outbound text is empty" } };
    }
    if (this.handle === undefined) {
      return {
        ok: false,
        error: { code: "not_connected", message: "MattermostAdapter.connect() not called" },
      };
    }
    try {
      // Split before sending. This package used to post `out.text` whole, alone
      // among the ten adapters, so anything past Mattermost's 16383-rune cap came
      // back HTTP 400 and the user saw nothing at all.
      let lastId: string | undefined;
      for (const message of renderPosts(out)) {
        const post = await this.handle.client.createPost({
          channel_id: out.channel.id,
          message,
          ...(out.channel.type === "thread" && out.channel.topicId !== undefined
            ? { root_id: out.channel.topicId }
            : {}),
        });
        lastId = post.id;
      }
      return { ok: true, ...(lastId !== undefined ? { messageId: lastId } : {}) };
    } catch (err) {
      return mapMattermostError(err);
    }
  }

  /** Mattermost takes each image, audio clip and file as an uploaded file named by a post. */
  override readonly supportsAttachments = true;

  protected override readonly attachmentKinds = ["image", "audio"] as const;

  /** Any media type, up to the server's default `MaxFileSize` of 100 MiB. */
  override readonly fileUpload: FileUploadCapability = MATTERMOST_FILE_UPLOAD;

  private async sendFiles(out: OutboundMessage): Promise<SendResult> {
    const refusal = validateAttachments(out.attachments);
    if (refusal !== undefined) return refusal;
    if (this.handle === undefined) {
      return {
        ok: false,
        error: { code: "not_connected", message: "MattermostAdapter.connect() not called" },
      };
    }
    try {
      const messages = out.text.length === 0 ? [] : renderPosts(out);
      const lastId = await sendWithFiles(
        this.handle.client as unknown as FileClient,
        out,
        messages,
      );
      return { ok: true, ...(lastId !== undefined ? { messageId: lastId } : {}) };
    } catch (err) {
      if (err instanceof FileSourceError) return err.result;
      return mapMattermostError(err);
    }
  }

  /** Mattermost edits a sent post's text through `Client4.patchPost`. */
  override readonly supportsEdit = true;

  /**
   * Replace the text of a post this bot sent, through `patchPost({ id, message })`.
   *
   * Applies `sendMessage`'s checks (`empty_text`, then `not_connected`), refuses an empty id, and
   * refuses as `edit_too_long` a text the shared `renderPosts` turns into more than one post, all
   * with no request, so an edit is refused for exactly the texts a send delivers as several posts.
   */
  override async editMessage(messageId: string, out: OutboundMessage): Promise<SendResult> {
    return refuseAttachments(out) ?? this.editText(messageId, out);
  }

  private async editText(messageId: string, out: OutboundMessage): Promise<SendResult> {
    if (out.text.length === 0) {
      return { ok: false, error: { code: "empty_text", message: "outbound text is empty" } };
    }
    if (this.handle === undefined) {
      return {
        ok: false,
        error: { code: "not_connected", message: "MattermostAdapter.connect() not called" },
      };
    }
    if (messageId.length === 0) {
      return { ok: false, error: { code: "invalid_message_id", message: "message id is empty" } };
    }
    const posts = renderPosts(out);
    if (posts.length !== 1) return editPartsRefusal(posts.length);
    const message = posts[0] as string;
    try {
      await this.handle.client.patchPost({ id: messageId, message });
    } catch (err) {
      return mapMattermostError(err);
    }
    return { ok: true, messageId };
  }

  onInbound(handler: (event: GatewayMessageEvent) => Promise<void>): () => void {
    // EC-H: replace, not stack.
    this.inboundHandler = handler;
    return () => {
      if (this.inboundHandler === handler) this.inboundHandler = undefined;
    };
  }

  /** Escape hatch: caller can drive REST directly when v0.1 doesn't expose a feature. */
  getClient(): MattermostClientHandle | undefined {
    return this.handle;
  }

  private attachWsListener(): void {
    if (this.handle === undefined) return;
    const handle = this.handle;
    this.wsListener = (msg: WSMessage) => {
      if (msg.event !== "posted") return;
      void this.processPostedEvent(handle, msg).catch((err: unknown) => {
        const m = err instanceof Error ? err.message : String(err);
        process.stderr.write(`[gateway-mattermost] processPostedEvent failed: ${m}\n`);
      });
    };
    handle.ws.addMessageListener(this.wsListener);
  }

  private async processPostedEvent(handle: MattermostClientHandle, msg: WSMessage): Promise<void> {
    const post = parsePostFromWS(msg);
    if (post === undefined) return;
    const channel = await getChannelCached(handle, post.channel_id);
    const rawType = normalizeMattermostType(channel);
    const channelType = mapChannelType(rawType, post.root_id.length > 0);
    const requireMention = this.opts.requireMention ?? true;
    if (
      !shouldRespond({
        post,
        channelType: rawType === "D" ? "dm" : channelType,
        botUserId: handle.botUserId,
        botUsername: handle.botUsername,
        requireMention,
      })
    ) {
      return;
    }
    const senderUsername =
      typeof msg.data.sender_name === "string"
        ? (msg.data.sender_name as string).replace(/^@/, "")
        : undefined;
    const event = withAddressed(
      postToMessageEvent(post, channel, senderUsername),
      post,
      handle.botUserId,
      handle.botUsername,
    );
    if (this.inboundHandler === undefined) return;
    try {
      await this.inboundHandler({ ...event, ...this.mediaOf(post) });
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[gateway-mattermost] handler threw: ${m}\n`);
    }
  }

  /** The audio, images and other files of `post`, each read on demand; absent ones left out. */
  private mediaOf(post: MattermostPost): Pick<GatewayMessageEvent, "audio" | "images" | "files"> {
    const audio = deferAudio(post, this.opts);
    const images = deferImages(post, this.opts);
    const files = deferFiles(post, this.opts);
    return {
      ...(audio !== undefined ? { audio } : {}),
      ...(images !== undefined ? { images } : {}),
      ...(files !== undefined ? { files } : {}),
    };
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
    if (!this.passesMentionGate(event)) return "ok";
    const handle = this.handle;
    const raw = (event as { mattermost?: { raw?: MattermostPost } }).mattermost?.raw;
    const marked =
      handle === undefined || raw === undefined
        ? event
        : withAddressed(event, raw, handle.botUserId, handle.botUsername);
    return this.runHandler(this.inboundHandler, marked);
  }

  /**
   * The same `shouldRespond` gate the websocket path applies, run on an out-of-band event.
   *
   * Needs the bot identity from a live connection and the raw post on the event; when either is
   * missing there is nothing to judge by, so the event passes as it did before.
   */
  private passesMentionGate(event: GatewayMessageEvent): boolean {
    const handle = this.handle;
    const mm = (event as { mattermost?: { raw?: MattermostPost } }).mattermost;
    if (handle === undefined || mm?.raw === undefined) return true;
    return shouldRespond({
      post: mm.raw,
      channelType: event.platform === "mattermost" && isDirect(event) ? "dm" : channelKind(event),
      botUserId: handle.botUserId,
      botUsername: handle.botUsername,
      requireMention: this.opts.requireMention ?? true,
    });
  }
}

function channelKind(event: GatewayMessageEvent): "dm" | "group" | "thread" {
  const { type } = event.channel;
  return type === "thread" || type === "dm" ? type : "group";
}

/** The event with `addressed` set from the post; a direct message is left unmarked. */
function withAddressed<E extends GatewayMessageEvent>(
  event: E,
  post: MattermostPost,
  botUserId: string,
  botUsername: string,
): E {
  if (event.channel.type === "dm" || (event.platform === "mattermost" && isDirect(event)))
    return event;
  return { ...event, addressed: isBotMentioned(post, botUserId, botUsername) };
}

/**
 * Parse the `data.post` JSON envelope from a Mattermost WS `posted` event.
 *
 * @public — exposed so consumers can drive their own WS listener too.
 */
export function parsePostFromWS(msg: WSMessage): MattermostPost | undefined {
  const raw = msg.data?.post;
  if (typeof raw !== "string") return undefined;
  try {
    const parsed = JSON.parse(raw) as Partial<MattermostPost>;
    if (
      typeof parsed.id !== "string" ||
      typeof parsed.user_id !== "string" ||
      typeof parsed.channel_id !== "string" ||
      typeof parsed.message !== "string"
    ) {
      return undefined;
    }
    return {
      id: parsed.id,
      user_id: parsed.user_id,
      channel_id: parsed.channel_id,
      root_id: typeof parsed.root_id === "string" ? parsed.root_id : "",
      message: parsed.message,
      create_at: typeof parsed.create_at === "number" ? parsed.create_at : 0,
      metadata: withMentions(parsed.metadata, msg.data.mentions),
    };
  } catch {
    return undefined;
  }
}

/** The server lists who a post mentions beside it, in `data.mentions`: user ids as a JSON string. */
function withMentions(
  metadata: MattermostPost["metadata"],
  listed: unknown,
): MattermostPost["metadata"] {
  if (typeof listed !== "string") return metadata;
  let ids: unknown;
  try {
    ids = JSON.parse(listed);
  } catch {
    return metadata;
  }
  if (!Array.isArray(ids)) return metadata;
  const mentions = ids.filter((id): id is string => typeof id === "string");
  return { ...metadata, mentions: [...(metadata?.mentions ?? []), ...mentions] };
}

interface MattermostRestError {
  status_code?: number;
  message?: string;
}

/**
 * The refusal for a text that is not exactly one Mattermost post.
 *
 * More than one part is `edit_too_long`. No parts cannot happen today, since
 * `splitForMattermost` returns at least one part for any non-empty text and empty text is refused
 * earlier; the arm keeps a later splitter that returns `[]` from editing with `undefined`.
 */
function editPartsRefusal(partCount: number): SendResult {
  if (partCount > 1) {
    return {
      ok: false,
      error: {
        code: "edit_too_long",
        message: `text needs ${partCount} Mattermost posts; an edit replaces one`,
      },
    };
  }
  return { ok: false, error: { code: "empty_text", message: "text reduced to zero parts" } };
}

/**
 * The post bodies a text goes out as, each within `MATTERMOST_MAX_POST`.
 *
 * Mattermost parses markdown natively, so `markdown` needs no flag; `plain` is the case that needs
 * work, because raw text would be parsed anyway. Split first, escape per part, the ordering Discord
 * needs for the same reason: a cut between a backslash and its character produces a stray
 * backslash in one post and a bare marker in the next. The splitter measures the caller's text,
 * and escaping can double a part, so a part whose escaped body passes the cap is split again at
 * half the cap, which every escaped body fits. `sendMessage` and `editMessage` both send what this
 * returns.
 */
function renderPosts(out: OutboundMessage): string[] {
  if (out.format !== "plain") return splitForMattermost(out.text);
  return splitForMattermost(out.text).flatMap((part) => {
    const escaped = escapeMarkdown(part);
    if (escaped.length <= MATTERMOST_MAX_POST) return [escaped];
    return splitForEscapedMattermost(part).map(escapeMarkdown);
  });
}

/** The code and fallback message each mapped HTTP status answers with. */
const STATUS_ERRORS: ReadonlyMap<number, { code: string; fallback: string }> = new Map([
  [429, { code: "rate_limit", fallback: "Mattermost rate limit" }],
  [401, { code: "permission_denied", fallback: "Mattermost auth/permission error" }],
  [403, { code: "permission_denied", fallback: "Mattermost auth/permission error" }],
  [400, { code: "invalid_request", fallback: "Mattermost rejected request" }],
  [413, { code: "attachment_too_large", fallback: "Mattermost refused a file over MaxFileSize" }],
]);

function mapMattermostError(err: unknown): SendResult {
  const e = err as MattermostRestError;
  const mapped = STATUS_ERRORS.get(e.status_code ?? 0);
  if (mapped !== undefined) {
    return { ok: false, error: { code: mapped.code, message: e.message ?? mapped.fallback } };
  }
  return {
    ok: false,
    error: {
      code: "send_failed",
      message: e.message ?? (err instanceof Error ? err.message : String(err)),
    },
  };
}

/**
 * Escape the characters this platform would otherwise parse as markup.
 *
 * Called only when the caller declared `format: "plain"` — an explicit statement that the text
 * is NOT markup. Without it, a user's literal `*asterisks*` render as italic on a platform that
 * parses markdown natively, which is the caller's intent being silently inverted.
 *
 * Deliberately narrow: the four characters that open an inline span. A full markdown escaper
 * would also touch `#`, `>` and `-` at line starts, which are far more common in ordinary prose
 * and whose escaping is more visible than the problem it solves.
 */
function escapeMarkdown(text: string): string {
  // The backslash comes FIRST, and that ordering is the whole correctness of this function.
  // Without it a backslash already in the caller's text is left bare: `a\*b` escapes to `a\\*b`,
  // the renderer consumes `\\` as one literal backslash, and the `*` it was guarding is left
  // naked — so text sent explicitly as `plain` arrives italicised, the exact inversion this
  // function exists to prevent. Caught in review.
  return text.replace(/([\\*_`~])/g, "\\$1");
}
