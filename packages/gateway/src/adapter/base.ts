/**
 * `BasePlatformAdapter` — contract every transport adapter implements
 * (T1.2, ADR D172).
 *
 * Adapters share ~30% of lifecycle code (typing indicators, event
 * normalization patterns). An abstract class with concrete defaults
 * + abstract hooks is the right shape — interface-only would force
 * every adapter to copy the defaults.
 *
 * Consumers use it via `instanceof` and the public subclass exports
 * (`TelegramAdapter`, `DiscordAdapter`, ...).
 */

import { refuseUnsupportedAttachments } from "../delivery/attachments.js";
import { refuseUnsupportedCard } from "../delivery/cards.js";
import { reportDiagnostic } from "../diagnostics.js";
import { channelRendering } from "../text/channel-rendering.js";
import type { SeenIds } from "../text/seen-ids.js";
import type { MessageEvent as GatewayMessageEvent, PlatformName } from "../types/message-event.js";
import type { CardCapability, CardSpec } from "./card.js";

/**
 * An image an outbound message carries: its bytes and their media type (B-674).
 *
 * The bytes travel by reference: the runner does not copy them on the way to the adapter. The
 * caller must not change `data` or the list until the send's promise settles: an adapter that
 * sends several attachments reads each one only when its turn comes.
 */
interface OutboundImageAttachment {
  readonly kind: "image";
  /** The media type of `data`, such as `image/png`. */
  readonly mediaType: string;
  readonly data: Uint8Array;
  /** A file name the platform may show; optional. */
  readonly filename?: string;
}

/** An audio clip an outbound message carries, such as a spoken reply (B-715). Same rules as an image. */
interface OutboundAudioAttachment {
  readonly kind: "audio";
  /** The media type of `data`, such as `audio/ogg`. */
  readonly mediaType: string;
  readonly data: Uint8Array;
  /** A file name the platform may show; optional. */
  readonly filename?: string;
}

/**
 * A video clip an outbound message carries, which the chat plays in place, such as a generated
 * clip. Same rules as an image.
 *
 * Newer than most adapters: the core refuses it with `attachments_unsupported` for an adapter
 * whose `capabilities.attachments` does not list `"video"`, before the adapter is called. A caller
 * that gets that refusal can send the same bytes as a `file`, which most platforms also play.
 */
interface OutboundVideoAttachment {
  readonly kind: "video";
  /** The media type of `data`, such as `video/mp4`. */
  readonly mediaType: string;
  readonly data: Uint8Array;
  /** A file name the platform may show; optional. */
  readonly filename?: string;
}

/**
 * Where the bytes of a file attachment come from when they are not already in memory.
 *
 * A `Blob` satisfies it, and so do a `File` and the `Blob` that `fs.openAsBlob(path)` returns, so a
 * document on disk can be sent without the caller reading it first.
 */
export interface OutboundFileSource {
  /** The length in bytes. Compared with the adapter's limit before any byte is read. */
  readonly size: number;
  /** The bytes, as a stream. An adapter opens it at most once per send. */
  stream(): ReadableStream<Uint8Array>;
}

/**
 * A document an outbound message carries, such as an exported transcript, a PDF or a CSV.
 *
 * Unlike an image or an audio clip, a file always has a name: the person receiving it sees the name,
 * and the name's extension is what most clients open it by. Its size is checked against the
 * adapter's {@link FileUploadCapability.maxBytes} before any platform call; a file over the limit is
 * refused with `attachment_too_large`.
 */
export interface OutboundFileAttachment {
  readonly kind: "file";
  /** The name the platform shows, such as `transcript.md`. Must not be empty. */
  readonly filename: string;
  /** The media type of the bytes, such as `application/pdf` or `text/csv`. */
  readonly mediaType: string;
  /** The bytes themselves, or a source read once when the adapter sends. */
  readonly data: Uint8Array | OutboundFileSource;
}

/** An attachment an outbound message carries, told apart by `kind`. */
export type OutboundAttachment =
  | OutboundImageAttachment
  | OutboundAudioAttachment
  | OutboundVideoAttachment
  | OutboundFileAttachment;

/**
 * What pressing an outbound button does, told apart by `kind`.
 *
 * - `url`: opens `url` in the person's browser. Telegram URL buttons, Discord link buttons, Slack
 *   button `url`, LINE URI actions.
 * - `callback`: sends `data` back to the app, which never shows it to the person. Telegram
 *   `callback_data`, Discord `custom_id`, Slack `action_id`/`value`, LINE postback `data`.
 * - `web_app`: opens `url` as an app inside the chat client, which hands it a signed proof of who
 *   opened it. Telegram Mini Apps (`web_app`, private chats only); LINE would map its LIFF URL here.
 */
export type OutboundButtonAction =
  | { readonly kind: "url"; readonly url: string }
  | { readonly kind: "callback"; readonly data: string }
  | { readonly kind: "web_app"; readonly url: string };

/** One button of an outbound message: the text on it and what pressing it does. */
export interface OutboundButton {
  /** The text the button shows. Must not be blank. */
  readonly label: string;
  readonly action: OutboundButtonAction;
}

/** Rows of buttons shown under an outbound message, top row first, each row left to right. */
export type OutboundButtonRows = ReadonlyArray<ReadonlyArray<OutboundButton>>;

/** Outbound message shape — what `sendMessage` accepts. */
export interface OutboundMessage {
  readonly channel: {
    readonly id: string;
    readonly type: "dm" | "group" | "thread";
    readonly topicId?: string;
  };
  readonly text: string;
  /** Markdown / HTML rendering hint. Default "plain". */
  readonly format?: "plain" | "markdown" | "html";
  /** Optional reply target. */
  readonly replyTo?: string;
  /**
   * Images, audio clips and files to send with the text. An adapter whose
   * {@link BasePlatformAdapter.supportsAttachments} is `false` refuses a non-empty list with
   * `attachments_unsupported`; it never drops it. A kind missing from the adapter's
   * `capabilities.attachments` is refused the same way.
   */
  readonly attachments?: ReadonlyArray<OutboundAttachment>;
  /**
   * Rows of buttons to show under the text. Rendered only by an adapter whose
   * `capabilities.buttons` lists every action kind used; `GatewayRunner` and `DeliveryRouter`
   * refuse anything else with `buttons_unsupported` before `sendMessage`, so a button is never
   * dropped in silence. A direct `sendMessage` caller checks `capabilities.buttons` first.
   */
  readonly buttons?: OutboundButtonRows;
  /**
   * A card to show after the text, which may then be empty. Rendered only by an adapter that declares
   * `capabilities.cards`; `GatewayRunner` and `DeliveryRouter` refuse it elsewhere with
   * `cards_unsupported`, and one over the platform's limits with `invalid_card`, before
   * `sendMessage`. A direct `sendMessage` caller checks `capabilities.cards` first.
   */
  readonly card?: CardSpec;
}

/**
 * Shared failure codes for {@link SendResult}.
 *
 * - `empty_text`, `not_connected`, `invalid_channel`, `attachments_unsupported`: core refused the send.
 *   `attachments_unsupported` also answers an attachment kind, or a file's media type, the adapter
 *   does not send.
 * - `buttons_unsupported`: the adapter does not render buttons, or not one of the action kinds
 *   used, or not in this kind of channel. Nothing was sent.
 * - `invalid_buttons`: the rows are malformed (an empty row, a blank label, an unknown kind) or
 *   over a limit the adapter declares. Nothing was sent.
 * - `cards_unsupported`: the adapter does not show cards. Nothing was sent.
 * - `invalid_card`: the card is malformed, over a limit of the platform, or sent with attachments;
 *   `error.problems` lists why. Nothing was sent.
 * - `invalid_attachment`: an attachment is malformed (no bytes, no file name, not an object).
 * - `attachment_too_large`: an attachment is over the platform's limit; for a file, the limit is
 *   `capabilities.files.maxBytes`. Nothing was sent.
 * - `rate_limit`: the platform throttled the send; see `retryAfterMs`.
 * - `permission_denied`: the credential is valid but may not post here (HTTP 403).
 * - `auth_failed`: the credential was rejected (HTTP 401).
 * - `timeout`: the platform or the request timed out (HTTP 408).
 * - `server_error`: the platform failed (HTTP 5xx).
 * - `network_error`: the request never got an answer.
 * - `platform_error`: any other platform refusal.
 */
export type SendErrorCode =
  | "empty_text"
  | "not_connected"
  | "invalid_channel"
  | "attachments_unsupported"
  | "buttons_unsupported"
  | "invalid_buttons"
  | "cards_unsupported"
  | "invalid_card"
  | "invalid_attachment"
  | "attachment_too_large"
  | "rate_limit"
  | "permission_denied"
  | "auth_failed"
  | "timeout"
  | "server_error"
  | "network_error"
  | "platform_error";

/** The error of a failed {@link SendResult}. */
export interface SendError {
  /** A known code, or a platform-specific one an adapter has not mapped yet. */
  readonly code: SendErrorCode | (string & {});
  readonly message: string;
  /** Set when the platform said how long to wait. */
  readonly retryAfterMs?: number;
  /** The platform's own code, kept for logs. */
  readonly platformCode?: string;
  /** Every problem of an `invalid_card`, so whoever wrote the card can fix them all at once. */
  readonly problems?: readonly string[];
}

/**
 * Send result — adapters return this instead of throwing on platform errors.
 * `error.code` is a {@link SendErrorCode} or a platform-specific string.
 */
export interface SendResult {
  readonly ok: boolean;
  readonly messageId?: string;
  readonly error?: SendError;
}

/**
 * How an adapter shows a reply while it is still being written: one message, sent early and edited
 * as text arrives (see `StreamingReply`). An adapter declares it only when it can edit, and sets
 * the two numbers from its platform's limits.
 */
export interface StreamingPreviewCapability {
  /**
   * The least time, in milliseconds, between two preview requests (a send or an edit) of one
   * streamed reply, so a fast stream stays inside the platform's edit rate limit.
   */
  readonly minUpdateIntervalMs: number;
  /**
   * The most characters of caller text one preview message holds in `format`, such that a single
   * `editMessage` carries it (no `edit_too_long`). Longer text continues in a new message.
   */
  maxCharsPerMessage(format: OutboundMessage["format"]): number;
}

/**
 * Whether, and how large, a file an adapter sends (an attachment of kind `file`). An adapter
 * declares it only when its platform takes a document upload, and sets the numbers from the
 * platform's documented limits.
 */
export interface FileUploadCapability {
  /**
   * The largest file, in bytes, one send takes. A larger file is refused with
   * `attachment_too_large` before any platform call. A server can be configured lower than this;
   * the adapter then answers the platform's own refusal, also as `attachment_too_large`.
   */
  readonly maxBytes: number;
  /**
   * The media types the platform takes as a file, each exact (`video/mp4`) or a whole type
   * (`image/*`), compared without case. Absent means any media type. A file of another type is
   * refused with `attachments_unsupported`.
   */
  readonly mediaTypes?: ReadonlyArray<string>;
}

/**
 * Which buttons an adapter renders under a message, and how many. An adapter declares it only
 * when its platform shows buttons, and sets each limit from the platform's documentation; a limit
 * left out is one the platform does not document, and the platform's own refusal answers it.
 */
export interface ButtonCapability {
  /** The action kinds the adapter renders. A button of any other kind is `buttons_unsupported`. */
  readonly actionKinds: ReadonlyArray<OutboundButtonAction["kind"]>;
  /** The most rows one message holds. */
  readonly maxRows?: number;
  /** The most buttons one row holds. */
  readonly maxButtonsPerRow?: number;
  /** The longest `callback` data, in UTF-8 bytes. */
  readonly maxCallbackDataBytes?: number;
}

/** The facts about an adapter that an app picks its rendering from. */
export interface AdapterCapabilities {
  readonly edit: boolean;
  /**
   * The attachment kinds the adapter sends; `[]` when none. `"file"` is listed exactly when
   * `files` is present.
   */
  readonly attachments: ReadonlyArray<OutboundAttachment["kind"]>;
  /** Present when the adapter sends files: how large, and of which media types. */
  readonly files?: FileUploadCapability;
  /** Present when the adapter renders buttons under a message: which kinds, and how many. */
  readonly buttons?: ButtonCapability;
  /** Present when the adapter shows cards: what it cannot show of a given one. */
  readonly cards?: CardCapability;
  readonly typing: boolean;
  readonly reactions: boolean;
  readonly threads: boolean;
  /** Longest text one message holds; `undefined` when the adapter does not know. */
  readonly maxMessageChars?: number;
  /**
   * Present when the adapter can preview a streamed reply: it edits (`edit` is `true`) and
   * declares {@link BasePlatformAdapter.streamingPreview}.
   */
  readonly streamingPreview?: StreamingPreviewCapability;
}

/**
 * Abstract base for all platform adapters.
 *
 * Subclasses implement `connect`, `disconnect`, `sendMessage`, `onInbound`.
 * Lifecycle defaults (`startTyping`, `stopTyping`) noop unless overridden; `editMessage` refuses
 * with `edit_unsupported` unless overridden.
 *
 * **Contract:**
 * - `connect()` is idempotent. Calling twice returns true the second time.
 * - `disconnect()` is idempotent.
 * - `sendMessage` returns a `SendResult`; it MUST NOT throw on platform errors
 *   (rate-limit, 4xx, network). Programmer errors (missing config) MAY throw.
 * - `onInbound(handler)` returns an unsubscribe function. EC-H: calling
 *   `onInbound` twice replaces the previous handler — does NOT stack.
 * - `sendMessage` with empty text and no attachments returns `{ ok: false, code: "empty_text" }`.
 *   An adapter that refuses attachments answers `attachments_unsupported` first, and one that
 *   sends them (Telegram) accepts empty text with an image.
 * - `supportsEdit` says whether the adapter has an edit call. It is `false` unless the adapter
 *   overrides it, and it MUST NOT change with `connect()`. `true` does not promise that every
 *   edit is accepted: an adapter whose injected client lacks the edit call (Matrix) still answers
 *   `edit_unsupported`, which a caller handles like any other refusal.
 * - `editMessage` returns a `SendResult` and never throws on platform errors. The default refuses
 *   with `edit_unsupported` and makes no platform call.
 * - `supportsAttachments` says whether `sendMessage` can send `out.attachments`. It is `false`
 *   unless the adapter overrides it, and it MUST NOT change with `connect()`. An adapter that
 *   does not support them refuses a non-empty list with `attachments_unsupported` and makes no
 *   platform call; an edit carrying an attachment is refused the same way.
 * - Edits are not ordered by the adapter. Two edits of one message id in flight at once reach the
 *   platform in either order, so a caller awaits each edit before the next, or keeps one in flight
 *   and coalesces to the latest text.
 *
 * @public
 */
export abstract class BasePlatformAdapter {
  abstract readonly platform: PlatformName;

  /** Open the connection. Returns `true` on success; never throws. */
  abstract connect(): Promise<boolean>;

  /** Close the connection. Idempotent; safe to call when never connected. */
  abstract disconnect(): Promise<void>;

  /** Send a message. Returns a `SendResult`; never throws on platform errors. */
  abstract sendMessage(out: OutboundMessage): Promise<SendResult>;

  /**
   * Subscribe to inbound events. Returns an unsubscribe function.
   * EC-H: second call REPLACES the previous handler (does not stack).
   *
   * The handler is user code and may throw. An adapter MUST contain that throw, report it as the
   * HANDLER's failure — not the platform's — and keep delivering: one bad message never ends the
   * process nor the connection. Two adapters used to discard the rejection with `void`, which under
   * Node's default ends the process, and two more reported it as a platform-client error, sending
   * whoever debugged their own handler to the wrong repository. Eight had converged on the right
   * behaviour without anything writing it down; `tests/lint/adapter-contract.test.ts` now holds every
   * adapter to it.
   */
  abstract onInbound(handler: (event: GatewayMessageEvent) => Promise<void>): () => void;

  /**
   * Deliver an inbound event that arrived OUT OF BAND, and report what the handler did with it.
   *
   * Six adapters self-deliver once connected — long polling, a gateway socket, Socket Mode, a sync
   * loop, IMAP. The webhook platforms cannot: the payload arrives on an HTTP route the application
   * owns, and until this existed there was no supported call that joined the two. `onInbound` had no
   * public counterpart, so `GatewayRunner` was reachable for eight platforms and not for LINE or
   * WhatsApp Cloud, which every app then wired by hand beside the runner instead of through it
   * (#83).
   *
   * The return value distinguishes the three outcomes a caller can act on, because they are not the
   * same problem: nobody subscribed, the handler ran, or the handler threw. Answering a webhook 200
   * for the first is wrong — the provider would stop retrying a message nothing received.
   *
   * Implementations should be one line over {@link runHandler}, which owns the containment.
   */
  abstract deliver(event: GatewayMessageEvent): Promise<"ok" | "no_handler" | "handler_threw">;

  /**
   * Run a subscribed handler and contain its failure. The body of {@link deliver}, written once.
   *
   * A handler is USER code and may throw. An adapter must contain that throw, name it as the
   * handler's failure rather than the platform's, and keep delivering — one bad message ends
   * neither the process nor the connection. Two adapters once discarded the rejection with `void`,
   * which under Node's default ends the process; two more reported it as a platform-client error,
   * sending whoever debugged their own handler to the wrong repository (#41).
   *
   * Ten copies of that knowledge is ten chances to get it wrong, so it lives here. The platform tag
   * is taken from `this.platform`, which is the only part that differed between them.
   */
  protected async runHandler(
    handler: ((event: GatewayMessageEvent) => Promise<void>) | undefined,
    event: GatewayMessageEvent,
  ): Promise<"ok" | "no_handler" | "handler_threw"> {
    if (handler === undefined) return "no_handler";
    try {
      await handler(event);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      reportDiagnostic(this.platform, `handler threw: ${message}`, { failure: true });
      return "handler_threw";
    }
    return "ok";
  }

  /** The handler {@link subscribe} holds; `undefined` while nobody is subscribed. */
  protected subscribedHandler: ((event: GatewayMessageEvent) => Promise<void>) | undefined;

  /** The body of {@link onInbound}: replace the handler, and unsubscribe only if it is still the one held. */
  protected subscribe(handler: (event: GatewayMessageEvent) => Promise<void>): () => void {
    this.subscribedHandler = handler;
    return () => {
      if (this.subscribedHandler === handler) this.subscribedHandler = undefined;
    };
  }

  /** The body of {@link deliver} for an adapter that subscribed through {@link subscribe}. */
  protected deliverInbound(
    event: GatewayMessageEvent,
  ): Promise<"ok" | "no_handler" | "handler_threw"> {
    return this.runHandler(this.subscribedHandler, event);
  }

  /**
   * Dispatch a webhook event once: `duplicate` when `seen` holds its id, `no_handler` when nobody
   * subscribed (the id is then NOT remembered, so a redelivery is handled), otherwise remember the
   * id and run the handler. A handler's throw is also logged under `label`.
   */
  protected async dispatchOnce(
    seen: SeenIds,
    event: GatewayMessageEvent,
    label: string,
  ): Promise<"ok" | "no_handler" | "handler_threw" | "duplicate"> {
    if (seen.has(event.id)) return "duplicate";
    if (this.subscribedHandler === undefined) return "no_handler";
    seen.add(event.id);
    const outcome = await this.runHandler(this.subscribedHandler, event);
    if (outcome === "handler_threw") reportDiagnostic(label, "handler threw", { failure: true });
    return outcome;
  }

  /** `out.text`, translated to the platform's markup when `out.format` is `markdown`. */
  protected outboundText(out: OutboundMessage): string {
    return out.format === "markdown"
      ? channelRendering(this.platform).translate(out.text)
      : out.text;
  }

  /**
   * `attachments_unsupported` when `out` carries attachments and this adapter does not declare
   * `supportsAttachments`, otherwise `undefined`. Call it first in `sendMessage`.
   */
  protected refuseAttachments(out: OutboundMessage): SendResult | undefined {
    return refuseUnsupportedAttachments(this, out);
  }

  /**
   * The refusal of `out.card`, or `undefined` when there is none or it can be sent. An adapter that
   * declares {@link cardSupport} calls it first in `sendMessage`.
   */
  protected refuseCard(out: OutboundMessage): SendResult | undefined {
    return refuseUnsupportedCard(this, out);
  }

  /** `cards_unsupported` when an edit carries a card: an edit replaces text only. */
  protected refuseCardEdit(out: OutboundMessage): SendResult | undefined {
    if (out.card == null) return undefined;
    const message = `${this.platform} adapter cannot put a card in an edit`;
    return { ok: false, error: { code: "cards_unsupported", message } };
  }

  /**
   * The local checks every text-only `sendMessage` makes before a request, in this order:
   * `empty_text`, `not_connected`, then `invalid_channel` when `channel.valid` rejects the id.
   * Returns the refusal, or `undefined` when the message may be sent.
   */
  protected refuseUnsendable(
    out: OutboundMessage,
    check: {
      readonly className: string;
      readonly connected: boolean;
      readonly channel?: { readonly valid: (id: string) => boolean; readonly message: string };
    },
  ): SendResult | undefined {
    const refuse = (code: string, message: string): SendResult => ({
      ok: false,
      error: { code, message },
    });
    if (out.text.length === 0) return refuse("empty_text", "outbound text is empty");
    if (!check.connected) {
      return refuse("not_connected", `${check.className}.connect() has not succeeded`);
    }
    if (check.channel !== undefined && !check.channel.valid(out.channel.id)) {
      return refuse("invalid_channel", check.channel.message);
    }
    return undefined;
  }

  /**
   * Whether {@link editMessage} can replace the text of a message this adapter sent.
   *
   * Read it before starting a preview: on `false`, send the final text instead. An adapter sets
   * it at construction and MUST NOT change it with `connect()`. Annotated as `boolean` so that an
   * edit-capable adapter can override it with `true`.
   */
  readonly supportsEdit: boolean = false;

  /**
   * Whether {@link sendMessage} can send `out.attachments` at all (B-674); which kinds it sends is
   * `capabilities.attachments`.
   *
   * Read it before attaching: on `false`, the adapter refuses a non-empty list with
   * `attachments_unsupported`. Set at construction, never changed by `connect()`. Annotated as
   * `boolean` so that an adapter that sends images can override it with `true`.
   */
  readonly supportsAttachments: boolean = false;

  /**
   * The attachment kinds {@link sendMessage} can send. `undefined` means "not declared": the
   * `capabilities` getter then reports `["image"]` when `supportsAttachments` is `true`, else `[]`.
   */
  protected readonly attachmentKinds: ReadonlyArray<OutboundAttachment["kind"]> | undefined =
    undefined;

  /**
   * What this adapter can do, for an app that renders differently per channel.
   *
   * Derived from the members above and from which lifecycle methods the subclass overrides; an
   * adapter overrides the getter only for what derivation cannot know. Read it at call time.
   */
  get capabilities(): AdapterCapabilities {
    const proto = BasePlatformAdapter.prototype;
    const preview = this.supportsEdit ? this.streamingPreview : undefined;
    const files = this.supportsAttachments ? this.fileUpload : undefined;
    const declared = this.attachmentKinds ?? (this.supportsAttachments ? ["image"] : []);
    const kinds = declared.filter((kind) => kind !== "file");
    return {
      edit: this.supportsEdit,
      attachments: files !== undefined ? [...kinds, "file"] : kinds,
      typing: this.startTyping !== proto.startTyping,
      reactions: this.react !== proto.react,
      threads: false,
      ...(files !== undefined ? { files } : {}),
      ...(this.buttonSupport !== undefined ? { buttons: this.buttonSupport } : {}),
      ...(this.cardSupport !== undefined ? { cards: this.cardSupport } : {}),
      ...(preview !== undefined ? { streamingPreview: preview } : {}),
    };
  }

  /**
   * Whether, and how large, a file {@link sendMessage} sends, or `undefined` when it sends none.
   * It is the one place an adapter declares the `file` kind: `capabilities.attachments` lists
   * `"file"` exactly when this is set and `supportsAttachments` is `true`. Set at construction,
   * never changed by `connect()`.
   */
  readonly fileUpload: FileUploadCapability | undefined = undefined;

  /**
   * Which buttons {@link sendMessage} renders under a message, or `undefined` when it renders
   * none; reported as `capabilities.buttons`. Set at construction, never changed by `connect()`.
   */
  readonly buttonSupport: ButtonCapability | undefined = undefined;

  /**
   * How {@link sendMessage} shows `out.card`, or `undefined` when it shows none; reported as
   * `capabilities.cards`. Set at construction, never changed by `connect()`.
   */
  readonly cardSupport: CardCapability | undefined = undefined;

  /**
   * How this adapter previews a streamed reply, or `undefined` when it does not. Only an adapter
   * whose `supportsEdit` is `true` may declare it; on one that cannot edit it is ignored, and a
   * streamed reply is sent once, when it finishes. Set at construction, never changed by
   * `connect()`.
   */
  readonly streamingPreview: StreamingPreviewCapability | undefined = undefined;

  /**
   * Replace the text of a message this adapter sent, keeping its id.
   *
   * Returns `{ ok: true, messageId }` on success and a `SendResult` error otherwise; it never
   * throws on platform errors. An edit-capable adapter applies, with no request, the same local
   * checks its `sendMessage` applies (such as `empty_text`, and `not_connected` where the send
   * checks the connection), plus `invalid_message_id`, and `edit_too_long` where the adapter
   * splits text: an edit that would need more than one platform message is refused, never split.
   *
   * Default: refuses with `edit_unsupported`, makes no platform call, and checks nothing else
   * first, so capability is answered before input.
   */
  async editMessage(_messageId: string, _out: OutboundMessage): Promise<SendResult> {
    return {
      ok: false,
      error: {
        code: "edit_unsupported",
        message: `${this.platform} adapter cannot edit a sent message`,
      },
    };
  }

  /**
   * React to an inbound message with an emoji (for example 👀 as an acknowledgement).
   *
   * Returns `{ ok: true, messageId }` on success and a `SendResult` error otherwise; it never
   * throws on platform errors. `channelId` is the channel the message is in and `messageId` the
   * id the inbound event carried.
   *
   * Default: resolves `{ ok: false, error: { code: "react_unsupported" } }` and makes no
   * platform call.
   */
  async react(_channelId: string, _messageId: string, _emoji: string): Promise<SendResult> {
    return {
      ok: false,
      error: {
        code: "react_unsupported",
        message: `${this.platform} adapter cannot react to a message`,
      },
    };
  }

  /** Lifecycle: emit a typing indicator. Default: noop. */
  async startTyping(_channelId: string): Promise<void> {
    /* override */
  }

  /** Lifecycle: stop the typing indicator. Default: noop. */
  async stopTyping(_channelId: string): Promise<void> {
    /* override */
  }
}
