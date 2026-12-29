/**
 * `TelegramAdapter` — wraps grammy in the `loopzero-gateway`
 * `BasePlatformAdapter` contract (T5.1, ADR D171).
 *
 * - `connect()` calls `bot.start()` in the background; never throws on
 *   bad token (EC-I — returns `false`).
 * - `sendMessage` auto-splits text >4096 chars via `splitForTelegram`.
 * - Bot-to-bot loops blocked at the adapter (`ctx.from.is_bot === true`
 *   never reaches the handler) — EC-K.
 * - `normalizeEvent` produces a `TelegramMessageEvent` keyed by
 *   chat/message/thread ids.
 *
 * @public
 */

import {
  Bot,
  type BotConfig,
  Composer,
  type Context,
  GrammyError,
  type MiddlewareFn,
} from "grammy";
import type { MessageEvent as GatewayMessageEvent, TelegramMessageEvent } from "loopzero-gateway";
import {
  type AdapterCapabilities,
  BasePlatformAdapter,
  type ButtonCapability,
  type CardCapability,
  type CardSpec,
  type FileUploadCapability,
  type OutboundMessage,
  type SendResult,
  type StreamingPreviewCapability,
} from "loopzero-gateway";
import { parseButtonPress, type TelegramButtonPress } from "./button-press.js";
import { TELEGRAM_CARDS, telegramCard } from "./cards.js";
import { type PolicyInput, shouldRespond } from "./group-policy.js";
import {
  type InlineKeyboardMarkup,
  inlineKeyboardOf,
  isRefusal,
  TELEGRAM_BUTTONS,
} from "./inline-keyboard.js";
import { buildEvent } from "./parse-inbound.js";
import { deferDocument } from "./read-document.js";
import { deferAudioFile, deferVoice } from "./read-voice.js";
import { refuseAttachments } from "./refuse-attachments.js";
import {
  hasAttachments,
  mapFormat,
  mapSendError,
  parseModeOptions,
  sendPhotos,
  TELEGRAM_FILE_UPLOAD,
  withPlainFallback,
} from "./send-photos.js";
import { splitForTelegram, TELEGRAM_MAX_MESSAGE } from "./split.js";

export interface TelegramAdapterOptions {
  /**
   * The Telegram bot token.
   *
   * @platform-term Telegram calls this a **bot token** and `grammy` names the field `token`, so the
   * name here is theirs.
   * @issued-at BotFather, in Telegram itself, when the bot is created or its token regenerated.
   */
  readonly token: string;
  /** User ids the bot listens to, by polling and by webhook. Empty or absent: everyone. */
  readonly allowedUsers?: ReadonlyArray<string>;
  /**
   * How updates arrive. `"polling"` (default) pulls them with long polling; `"webhook"` only marks
   * the adapter connected, and updates arrive through `deliver()`.
   */
  readonly inbound?: "polling" | "webhook";
  /**
   * When true, a group or supergroup message reaches the handler only if it mentions the bot,
   * replies to one of the bot's messages, or is a slash command. Private chats always pass.
   * Default false (today's behaviour).
   */
  readonly requireMention?: boolean;
  /**
   * Bot API root, for a self-hosted Bot API server or a fake one in tests. Default
   * `"https://api.telegram.org"`. Voice-note downloads use the same root. A trailing slash is ignored.
   */
  readonly apiBase?: string;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

/** The message facts the policy reads, from an event whose `raw` is a Context or an update. */
function policyInput(event: GatewayMessageEvent): PolicyInput {
  const raw = (event as { telegram?: { raw?: unknown } }).telegram?.raw;
  const msg = isObj(raw) && isObj(raw.message) ? raw.message : undefined;
  const replyTo =
    msg !== undefined && isObj(msg.reply_to_message) ? msg.reply_to_message : undefined;
  const from = replyTo !== undefined && isObj(replyTo.from) ? replyTo.from : undefined;
  return {
    chatType: event.channel.type === "dm" ? "private" : "group",
    text: event.text,
    replyToFromId: typeof from?.id === "number" ? from.id : undefined,
  };
}

/** Reads `message.from.is_bot` of what `telegram.raw` holds: an update or a grammy `Context`. */
function isFromBot(raw: unknown): boolean {
  const update = raw as { message?: { from?: { is_bot?: unknown } } } | null | undefined;
  return update?.message?.from?.is_bot === true;
}

/** A `Bot` that runs `last` after everything registered on it, whenever that was. */
class GatewayBot extends Bot {
  constructor(
    token: string,
    config: BotConfig<Context> | undefined,
    private readonly last: Composer<Context>,
  ) {
    super(token, config);
  }

  override middleware(): MiddlewareFn<Context> {
    const registered = super.middleware();
    const last = this.last.middleware();
    return (ctx, next) => registered(ctx, async () => void (await last(ctx, next)));
  }
}

/**
 * Telegram gateway adapter — long-polls for updates by default, so inbound needs no public URL.
 * With `inbound: "webhook"` it does not poll; updates arrive through `deliver()`.
 *
 * Two platform rules shape what this can do, and neither has a workaround: a bot cannot enumerate
 * the chats it belongs to, and it cannot speak into a chat that has not spoken to it first. A chat
 * id therefore has to come from an inbound message, never from the token.
 */
export class TelegramAdapter extends BasePlatformAdapter {
  override get capabilities(): AdapterCapabilities {
    return { ...super.capabilities, maxMessageChars: TELEGRAM_MAX_MESSAGE, threads: true };
  }

  readonly platform = "telegram" as const;
  private readonly bot: Bot;
  private readonly allowedUsers: Set<string>;
  private handler?: (event: GatewayMessageEvent) => Promise<void>;
  private pressHandler?: (press: TelegramButtonPress) => Promise<void>;
  private readonly inbound: "polling" | "webhook";
  private readonly requireMention: boolean;
  private readonly apiBase: string | undefined;
  private warnedNoIdentity = false;
  private connected = false;
  private startPromise?: Promise<void>;

  constructor(opts: TelegramAdapterOptions) {
    super();
    this.apiBase = opts.apiBase === undefined ? undefined : opts.apiBase.replace(/\/+$/, "");
    const own = new Composer();
    own.on("message", async (ctx) => this.handleInbound(ctx));
    own.on("callback_query:data", async (ctx) => {
      const press = parseButtonPress(ctx.update);
      if (press !== null) await this.deliverButtonPress(press);
    });
    this.bot = new GatewayBot(
      opts.token,
      this.apiBase === undefined ? undefined : { client: { apiRoot: this.apiBase } },
      own,
    );
    this.allowedUsers = new Set(opts.allowedUsers ?? []);
    this.inbound = opts.inbound ?? "polling";
    this.requireMention = opts.requireMention === true;
    this.bot.catch((err) => {
      process.stderr.write(`[telegram] bot error: ${(err.error as Error)?.message ?? err}\n`);
    });
  }

  /**
   * Expose the underlying grammy `Bot` so consumers can register
   * grammy-specific event handlers that don't fit the portable
   * contract — `callbackQuery`, `bot.on(":voice")`, `bot.command(...)`,
   * etc. Register BEFORE calling `runner.start()`.
   *
   * These handlers come first, as grammy middleware does: one that does not call `next()` keeps the
   * update from `onInbound` and `onButtonPress`. A webhook app that feeds `deliver()` bypasses them.
   *
   * @public
   */
  getBot(): Bot {
    return this.bot;
  }

  override async connect(): Promise<boolean> {
    if (this.connected) return true;
    try {
      await this.bot.init();
    } catch (err) {
      // EC-I: invalid token → return false, never throw.
      process.stderr.write(`[telegram] connect failed: ${(err as Error).message}\n`);
      return false;
    }
    if (this.inbound === "polling")
      this.startPromise = this.bot.start({ drop_pending_updates: true }).catch((err) => {
        process.stderr.write(`[telegram] polling stopped: ${(err as Error).message}\n`);
      });
    this.connected = true;
    return true;
  }

  override async disconnect(): Promise<void> {
    if (!this.connected) return;
    this.connected = false;
    if (this.inbound === "webhook") return;
    try {
      await this.bot.stop();
    } catch (cause) {
      // PV#7 / T8.1 of arch-review-fixes-2026-06-06: disconnect must remain
      // idempotent + safe (catch is intentional — bot may already be torn down
      // by Telegram or by a prior signal handler). The empty-swallow violated
      // Unbreakable Rule 8 by hiding the diagnostic. Emit a structured stderr
      // message including the underlying error while preserving the
      // never-throw contract callers depend on.
      const message = cause instanceof Error ? cause.message : String(cause);
      process.stderr.write(
        `[loopzero-gateway-telegram] bot.stop() failed during disconnect: ${message}\n`,
      );
    }
    if (this.startPromise !== undefined) {
      await this.startPromise.catch(() => undefined);
      this.startPromise = undefined;
    }
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: photo dispatch (send-photos.ts) + validation + parse_mode mapping + thread option + chunk loop + error mapping are all single-responsibility branches inline; splitting hurts readability more than the score.
  override async sendMessage(out: OutboundMessage): Promise<SendResult> {
    const keyboard = inlineKeyboardOf(out);
    if (isRefusal(keyboard)) return keyboard;
    const refused = this.refuseCard(out);
    if (refused !== undefined) return refused;
    if (out.card != null) return this.sendCard(out, out.card, keyboard);
    if (hasAttachments(out)) return sendPhotos(this.bot.api, out);
    if (out.text.length === 0) {
      return { ok: false, error: { code: "empty_text", message: "text is empty" } };
    }
    const chatIdNum = Number(out.channel.id);
    if (Number.isNaN(chatIdNum)) {
      return {
        ok: false,
        error: { code: "invalid_channel", message: `channel.id "${out.channel.id}" not numeric` },
      };
    }
    const parseMode = mapFormat(out.format);
    const threadId = out.channel.topicId !== undefined ? Number(out.channel.topicId) : undefined;
    const chunks = splitForTelegram(out.text);
    let lastId: string | undefined;
    for (const [index, chunk] of chunks.entries()) {
      try {
        const msg = await withPlainFallback(
          {
            // The keyboard belongs under the whole reply, so only the last part carries it.
            ...(index === chunks.length - 1 ? keyboard : {}),
            ...(parseMode !== undefined ? { parse_mode: parseMode } : {}),
            ...(threadId !== undefined ? { message_thread_id: threadId } : {}),
            // One quote per answer, on its first part.
            ...(index === 0 && out.replyTo !== undefined
              ? { reply_parameters: { message_id: Number(out.replyTo) } }
              : {}),
          },
          (opts) => this.bot.api.sendMessage(chatIdNum, chunk, opts),
        );
        lastId = String(msg.message_id);
      } catch (err) {
        return mapSendError(err);
      }
    }
    return { ok: true, ...(lastId !== undefined ? { messageId: lastId } : {}) };
  }

  /** Telegram shows a card as an HTML message, or as a photo with a caption. */
  override readonly cardSupport: CardCapability = TELEGRAM_CARDS;

  /** The text first, as a message of its own, then the card with its links and the buttons. */
  private async sendCard(
    out: OutboundMessage,
    card: CardSpec,
    keyboard: InlineKeyboardMarkup | Record<string, never>,
  ): Promise<SendResult> {
    const { card: _card, buttons: _buttons, ...text } = out;
    if (out.text.length > 0) {
      const sent = await this.sendMessage(text);
      if (!sent.ok) return sent;
    }
    const chatId = Number(out.channel.id);
    if (Number.isNaN(chatId)) {
      return {
        ok: false,
        error: { code: "invalid_channel", message: `channel.id "${out.channel.id}" not numeric` },
      };
    }
    const { html, photo } = telegramCard(card);
    const options = cardOptions(out, card, keyboard);
    try {
      const sent =
        photo === undefined
          ? await this.bot.api.sendMessage(chatId, html, options)
          : await this.bot.api.sendPhoto(chatId, photo, { ...options, caption: html });
      return { ok: true, messageId: String(sent.message_id) };
    } catch (err) {
      return mapSendError(err);
    }
  }

  /** Telegram sends each image of `out.attachments` through `sendPhoto` (B-674). */
  override readonly supportsAttachments = true;

  /** Telegram sends images through `sendPhoto`, audio through `sendVoice` and video through `sendVideo`. */
  protected override readonly attachmentKinds = ["image", "audio", "video"] as const;

  /** Telegram sends a file through `sendDocument`: any media type, up to 50 MiB. */
  override readonly fileUpload: FileUploadCapability = TELEGRAM_FILE_UPLOAD;

  /**
   * Telegram shows rows of buttons under a message as an inline keyboard: URL buttons, `web_app`
   * buttons that open a Mini App in a private chat, and `callback` buttons, whose press reaches
   * {@link onButtonPress}.
   */
  override readonly buttonSupport: ButtonCapability = TELEGRAM_BUTTONS;

  /** Telegram edits a sent message's text through `editMessageText`. */
  override readonly supportsEdit = true;

  /**
   * A streamed reply is previewed by editing one message. Telegram allows about one message per
   * second in a chat, and an edit of up to 4096 characters is one `editMessageText`.
   */
  override readonly streamingPreview: StreamingPreviewCapability = {
    minUpdateIntervalMs: 1000,
    maxCharsPerMessage: () => TELEGRAM_MAX_MESSAGE,
  };

  /**
   * Replace the text of a message this bot sent, through `editMessageText`.
   *
   * Refuses, with no request, an outbound carrying attachments (`attachments_unsupported`: no
   * Telegram edit adds an image), empty text, a message id that is not a safe positive integer,
   * and a non-numeric channel, in that order; empty text and the channel are `sendMessage`'s own
   * checks. A text `splitForTelegram` would cut in two is refused as `edit_too_long`: an edit
   * replaces one message. Telegram's "message is not modified" refusal is answered as a success,
   * because the message already shows the text; a caller that treated it as a failure would send
   * the same text again as a second message.
   */
  override async editMessage(messageId: string, out: OutboundMessage): Promise<SendResult> {
    return refuseAttachments(out) ?? this.refuseCardEdit(out) ?? this.editText(messageId, out);
  }

  private async editText(messageId: string, out: OutboundMessage): Promise<SendResult> {
    const keyboard = inlineKeyboardOf(out);
    if (isRefusal(keyboard)) return keyboard;
    if (out.text.length === 0) {
      return { ok: false, error: { code: "empty_text", message: "text is empty" } };
    }
    const id = parseMessageId(messageId);
    if (id === undefined) {
      return {
        ok: false,
        error: {
          code: "invalid_message_id",
          message: `message id "${messageId}" is not a positive integer`,
        },
      };
    }
    const chatIdNum = Number(out.channel.id);
    if (Number.isNaN(chatIdNum)) {
      return {
        ok: false,
        error: { code: "invalid_channel", message: `channel.id "${out.channel.id}" not numeric` },
      };
    }
    const parts = splitForTelegram(out.text);
    if (parts.length !== 1) return editPartsRefusal(parts.length);
    try {
      await this.bot.api.editMessageText(chatIdNum, id, parts[0] as string, {
        ...parseModeOptions(out.format),
        ...keyboard,
      });
    } catch (err) {
      if (!isNotModified(err)) return mapSendError(err);
    }
    return { ok: true, messageId };
  }

  override async react(channelId: string, messageId: string, emoji: string): Promise<SendResult> {
    const chatId = Number(channelId);
    const id = parseMessageId(messageId);
    if (Number.isNaN(chatId) || id === undefined || emoji.length === 0) {
      return {
        ok: false,
        error: {
          code: "invalid_reaction",
          message: "numeric channel, message id and emoji needed",
        },
      };
    }
    try {
      // The emoji must be one of Telegram's allowed reactions; the API refuses others.
      await this.bot.api.setMessageReaction(chatId, id, [
        { type: "emoji", emoji } as unknown as Parameters<
          typeof this.bot.api.setMessageReaction
        >[2][number],
      ]);
    } catch (err) {
      return mapSendError(err);
    }
    return { ok: true, messageId };
  }

  override onInbound(handler: (event: GatewayMessageEvent) => Promise<void>): () => void {
    // EC-H: replace previous handler (do not stack).
    this.handler = handler;
    return () => {
      if (this.handler === handler) this.handler = undefined;
    };
  }

  override async startTyping(channelId: string): Promise<void> {
    const chatId = Number(channelId);
    if (Number.isNaN(chatId)) return;
    try {
      await this.bot.api.sendChatAction(chatId, "typing");
    } catch {
      /* cosmetic — swallow (EC-O) */
    }
  }

  private async handleInbound(ctx: Context): Promise<void> {
    if (this.handler === undefined) return;
    const normalized = normalizeEvent(ctx);
    if (normalized === undefined || this.refusesSender(normalized)) return;
    const event = this.gateMention(normalized);
    if (event === undefined) return;
    await this.dispatchEvent(
      this.withDocument(ctx, this.withVoice(ctx, event as TelegramMessageEvent)),
    );
  }

  /** Other bots, and anyone outside `allowedUsers`; shared by the polled and webhook paths. */
  private refusesSender(event: GatewayMessageEvent): boolean {
    if (event.platform === "telegram" && isFromBot(event.telegram.raw)) return true;
    return this.allowedUsers.size > 0 && !this.allowedUsers.has(event.sender.id);
  }

  /**
   * Marks whether the bot was addressed and applies the `requireMention` gate, shared by the
   * polled and webhook paths. Returns `undefined` when the gate drops the event. A direct message
   * is left unmarked; `addressed` stays unset while the bot's identity is not known.
   */
  private gateMention(event: GatewayMessageEvent): GatewayMessageEvent | undefined {
    if (event.channel.type === "dm") return event;
    let me: { id: number; username?: string } | undefined;
    try {
      me = this.bot.botInfo;
    } catch {
      me = undefined;
    }
    if (me?.username === undefined) {
      if (!this.requireMention) return event;
      if (!this.warnedNoIdentity) {
        this.warnedNoIdentity = true;
        process.stderr.write(
          "[telegram] requireMention: bot identity not known yet; dropping group message\n",
        );
      }
      return undefined;
    }
    const addressed = shouldRespond(policyInput(event), { botUsername: me.username, botId: me.id });
    if (this.requireMention && !addressed) return undefined;
    return { ...event, addressed } as GatewayMessageEvent;
  }

  /**
   * The event with the voice note's audio when the message has one (B-715, ADR D1), or with the
   * audio file's when it carries one instead (`message.audio`, OC-103). A message holds at most
   * one of the two.
   *
   * The audio is deferred: no request leaves here, so a `pre_inbound` hook that refuses the event
   * costs no download. An unreadable voice or audio file rejects `audio.read()` and writes the
   * reason to stderr.
   */
  private withVoice(ctx: Context, event: TelegramMessageEvent): TelegramMessageEvent {
    const voice = ctx.message?.voice;
    if (voice !== undefined) {
      if (typeof voice.file_id !== "string") {
        process.stderr.write("[telegram] voice not read: no_file_id\n");
        return event;
      }
      const audio = deferVoice(
        ctx,
        this.bot.token,
        (reason) => process.stderr.write(`[telegram] voice not read: ${reason}\n`),
        undefined,
        this.apiBase,
      );
      return { ...event, audio };
    }
    const audioFile = ctx.message?.audio;
    if (audioFile === undefined) return event;
    if (typeof audioFile.file_id !== "string") {
      process.stderr.write("[telegram] audio not read: no_file_id\n");
      return event;
    }
    const audio = deferAudioFile(
      ctx,
      this.bot.token,
      (reason) => process.stderr.write(`[telegram] audio not read: ${reason}\n`),
      undefined,
      this.apiBase,
    );
    return { ...event, audio };
  }

  /**
   * The event with the message's document as `files`, when it has one. Deferred like the voice
   * note: no request leaves here. An unreadable document rejects `read()` and writes the reason
   * to stderr.
   */
  private withDocument(ctx: Context, event: TelegramMessageEvent): TelegramMessageEvent {
    const file = deferDocument(
      ctx,
      this.bot.token,
      (reason) => process.stderr.write(`[telegram] document not read: ${reason}\n`),
      undefined,
      this.apiBase,
    );
    return file === undefined ? event : { ...event, files: [file] };
  }

  /**
   * Dispatch a pre-built event to the current handler, honouring EC-H replace
   * semantics.
   *
   * Mirrors the seam `gateway-sms` already exposes. It exists because the EC-H
   * contract had no honest test without it: a grammy `Context` cannot be
   * synthesized here, `handler` is private, and the test that claimed to cover
   * replacement asserted an empty array — true whether onInbound replaces,
   * stacks, or discards.
   *
   * @internal
   */
  async dispatchEvent(event: GatewayMessageEvent): Promise<"ok" | "no_handler" | "handler_threw"> {
    if (this.handler === undefined) return "no_handler";
    try {
      await this.handler(event);
    } catch (err) {
      // Left uncaught, the rejection escaped into the platform's own error channel and was reported
      // as a client error — so a bug in the consumer's handler read as a fault in the platform
      // library, sending whoever debugged it to the wrong repository (#41). A handler is user code:
      // its failure is named as such, and delivery continues.
      const m = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[telegram] handler threw: ${m}\n`);
      return "handler_threw";
    }
    return "ok";
  }

  /**
   * Deliver an event that arrived out of band — the ingest `onInbound` had no counterpart for (#83).
   *
   * One line over `runHandler`, which owns the containment: a handler is user code, its throw is
   * named as the handler's failure rather than the platform's, and delivery continues. A message
   * from another bot or from someone outside `allowedUsers` answers `"ok"` with no handler call, as
   * in polling mode.
   */
  override async deliver(
    event: GatewayMessageEvent,
  ): Promise<"ok" | "no_handler" | "handler_threw"> {
    const gated = this.refusesSender(event) ? undefined : this.gateMention(event);
    if (gated === undefined) return "ok";
    return this.runHandler(this.handler, gated);
  }

  /**
   * Register the handler for presses of `callback` buttons; a second call replaces the first, as
   * `onInbound` does. In polling mode presses arrive by themselves; in webhook mode the app passes
   * each one to {@link deliverButtonPress}. Returns the function that unregisters it.
   */
  onButtonPress(handler: (press: TelegramButtonPress) => Promise<void>): () => void {
    this.pressHandler = handler;
    return () => {
      if (this.pressHandler === handler) this.pressHandler = undefined;
    };
  }

  /**
   * Hand a press to the `onButtonPress` handler, as a webhook app does with what
   * `parseButtonPress` read. A press from someone outside `allowedUsers` is dropped (`"ok"`, with
   * no handler call), as a message from them is. A throwing handler is reported as the handler's
   * failure, and the caller still answers its webhook.
   */
  async deliverButtonPress(
    press: TelegramButtonPress,
  ): Promise<"ok" | "no_handler" | "handler_threw"> {
    if (this.allowedUsers.size > 0 && !this.allowedUsers.has(press.from.id)) return "ok";
    const handler = this.pressHandler;
    if (handler === undefined) return "no_handler";
    try {
      await handler(press);
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[telegram] button press handler threw: ${m}\n`);
      return "handler_threw";
    }
    return "ok";
  }

  /**
   * Answer a button press, which stops the spinner on the person's button: with no options, in
   * silence; with `text`, as a short notice at the top of their chat, or as an alert they close
   * when `alert` is true. Returns a `SendResult` and never throws on platform errors (a press older
   * than Telegram's limit is refused).
   */
  async answerButtonPress(
    pressId: string,
    opts: { readonly text?: string; readonly alert?: boolean } = {},
  ): Promise<SendResult> {
    try {
      await this.bot.api.answerCallbackQuery(pressId, {
        ...(opts.text !== undefined ? { text: opts.text } : {}),
        ...(opts.alert === true ? { show_alert: true } : {}),
      });
    } catch (err) {
      return mapSendError(err);
    }
    return { ok: true };
  }
}

/**
 * Adapt grammy's `Context` to the shared mapping in `parse-inbound.ts`.
 *
 * The mapping itself is NOT here: a polled update and a webhook-delivered one must produce the
 * same event, and the only way to guarantee that is for one function to build both.
 */
function normalizeEvent(ctx: Context): TelegramMessageEvent | undefined {
  const chat = ctx.chat;
  const msg = ctx.message;
  if (chat === undefined || msg === undefined) return undefined;

  return buildEvent(chat, msg, ctx.from, ctx);
}

/** The keyboard, thread and reply target of the message that shows `card`. */
function cardOptions(
  out: OutboundMessage,
  card: CardSpec,
  keyboard: InlineKeyboardMarkup | Record<string, never>,
) {
  const buttons = "reply_markup" in keyboard ? keyboard.reply_markup.inline_keyboard : [];
  const rows = [...telegramCard(card).links, ...buttons].map((row) => [...row]);
  return {
    parse_mode: "HTML" as const,
    ...(rows.length > 0 ? { reply_markup: { inline_keyboard: rows } } : {}),
    ...(out.channel.topicId !== undefined
      ? { message_thread_id: Number(out.channel.topicId) }
      : {}),
    // A text sent first already replies to the message.
    ...(out.replyTo !== undefined && out.text.length === 0
      ? { reply_parameters: { message_id: Number(out.replyTo) } }
      : {}),
  };
}

/**
 * The numeric id `editMessageText` takes, or `undefined` for one Telegram cannot have issued.
 *
 * Digits only, then a safe positive integer: `Number()` alone accepts `" 42"` and `"0x10"`, turns
 * `"abc"` into `NaN`, and rounds a digit string above 2^53 - 1 to a different id.
 */
function parseMessageId(messageId: string): number | undefined {
  if (!/^\d+$/.test(messageId)) return undefined;
  const id = Number(messageId);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

/** Did Telegram refuse the edit because the message already shows this text? */
function isNotModified(err: unknown): boolean {
  return (
    err instanceof GrammyError &&
    (err.description ?? "").toLowerCase().includes("message is not modified")
  );
}

/**
 * The refusal for a text that is not exactly one Telegram message.
 *
 * More than one part is `edit_too_long`. No parts cannot happen today, since `splitForTelegram`
 * returns `[text]` for any text up to 4096 characters and empty text is refused earlier; the arm
 * keeps a later splitter that returns `[]` from editing with `undefined`.
 */
function editPartsRefusal(partCount: number): SendResult {
  if (partCount > 1) {
    return {
      ok: false,
      error: {
        code: "edit_too_long",
        message: `text needs ${partCount} Telegram messages; an edit replaces one`,
      },
    };
  }
  return { ok: false, error: { code: "empty_text", message: "text reduced to zero parts" } };
}
