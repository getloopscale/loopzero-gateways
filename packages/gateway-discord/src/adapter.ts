/**
 * `DiscordAdapter` — wraps discord.js in the `loopzero-gateway`
 * `BasePlatformAdapter` contract (T6.1, ADRs D171, D179).
 *
 * - `connect()` calls `client.login(token)` and awaits the `ready` event.
 * - WebSocket Gateway only (D179) — no webhook variant in v0.1.
 * - Default intents include `MessageContent` (EC-C silent-failure guard).
 * - Bot-to-bot messages ignored at adapter level (`msg.author.bot`).
 * - 2000-char message split (Discord's hard limit).
 *
 * @public
 */

import {
  Client,
  DiscordAPIError,
  Events,
  GatewayIntentBits,
  type Message,
  Partials,
  RateLimitError,
  Routes,
} from "discord.js";
import type { DiscordMessageEvent, MessageEvent as GatewayMessageEvent } from "loopzero-gateway";
import {
  type AdapterCapabilities,
  BasePlatformAdapter,
  type OutboundMessage,
  type SendResult,
  type StreamingPreviewCapability,
} from "loopzero-gateway";
import { refuseAttachments } from "./refuse-attachments.js";
import { DISCORD_MAX_MESSAGE, splitForDiscord, splitForEscapedDiscord } from "./split.js";

export interface DiscordAdapterOptions {
  /**
   * The Discord bot token.
   *
   * @platform-term Discord calls this a **bot token** and `discord.js` names the field `token`, so
   * the name here is theirs.
   * @issued-at The Discord Developer Portal, under the application's Bot tab.
   */
  readonly token: string;
  /**
   * Default: [Guilds, GuildMessages, MessageContent, DirectMessages,
   * DirectMessageReactions]. Without MessageContent the bot receives
   * empty `msg.content` (EC-C silent failure).
   */
  readonly intents?: GatewayIntentBits[];
  /**
   * Deliver a guild or thread message only when it mentions the bot. Default `true`.
   *
   * A mention is the bot's user id in the message's `mentions.users`: a direct `<@id>`, and a
   * reply that pings the bot (Discord lists the pinged author there; a reply with the ping off is
   * not a mention). `@everyone`, `@here` and role mentions do not count. An event with no
   * discord.js mentions collection (one built by hand for `deliver()`) is read for `<@id>` or
   * `<@!id>` in its text. A DM is always delivered. Until the client is ready the bot id is
   * unknown, so every group message is dropped and one stderr line says why. Pass `false` to
   * deliver every message, as the adapter did before this option existed.
   */
  readonly requireMention?: boolean;
}

export const DEFAULT_DISCORD_INTENTS: ReadonlyArray<GatewayIntentBits> = [
  GatewayIntentBits.Guilds,
  GatewayIntentBits.GuildMessages,
  GatewayIntentBits.MessageContent,
  GatewayIntentBits.DirectMessages,
  GatewayIntentBits.DirectMessageReactions,
];

/**
 * Discord gateway adapter — holds a websocket the bot opens, so inbound needs no public URL.
 *
 * Reading message CONTENT requires the privileged `MessageContent` intent, which must be enabled in
 * the Discord developer portal as well as requested here; without it every `event.text` arrives
 * empty and nothing in the API says why. `DEFAULT_DISCORD_INTENTS` requests it.
 */
export class DiscordAdapter extends BasePlatformAdapter {
  override get capabilities(): AdapterCapabilities {
    return { ...super.capabilities, maxMessageChars: DISCORD_MAX_MESSAGE, threads: true };
  }

  readonly platform = "discord" as const;
  private readonly client: Client;
  private readonly token: string;
  private handler?: (event: GatewayMessageEvent) => Promise<void>;
  private connected = false;
  private readonly requireMention: boolean;
  private warnedMissingBotId = false;

  constructor(opts: DiscordAdapterOptions) {
    super();
    this.token = opts.token;
    this.requireMention = opts.requireMention ?? true;
    const intents = (opts.intents ?? DEFAULT_DISCORD_INTENTS) as GatewayIntentBits[];
    if (intents.length === 0) {
      process.stderr.write(
        "[discord] WARN — intents:[] passed; bot will not receive message content. Pass at least [Guilds, GuildMessages, MessageContent] (EC-C).\n",
      );
    }
    // DMs arrive on a channel discord.js has not cached; without the Channel
    // partial it drops their messageCreate, so DMs never reach the agent.
    this.client = new Client({ intents, partials: [Partials.Channel] });
    this.client.on(Events.MessageCreate, async (msg) => this.handleInbound(msg));
    this.client.on(Events.Error, (err) => {
      process.stderr.write(`[discord] client error: ${err.message}\n`);
    });
  }

  override async connect(): Promise<boolean> {
    if (this.connected) return true;
    try {
      await new Promise<void>((resolve, reject) => {
        this.client.once(Events.ClientReady, () => resolve());
        this.client.login(this.token).catch(reject);
      });
      this.connected = true;
      return true;
    } catch (err) {
      process.stderr.write(`[discord] connect failed: ${(err as Error).message}\n`);
      return false;
    }
  }

  override async disconnect(): Promise<void> {
    if (!this.connected) return;
    this.connected = false;
    try {
      await this.client.destroy();
    } catch {
      /* ignore */
    }
  }

  /**
   * Expose the underlying discord.js `Client` so consumers can register
   * platform-specific events that don't fit the portable contract —
   * `interactionCreate` (slash commands via Application Commands),
   * `error` event boundary, presence updates, etc. Register BEFORE
   * calling `runner.start()`.
   *
   * @public
   */
  getBot(): Client {
    return this.client;
  }

  override async sendMessage(out: OutboundMessage): Promise<SendResult> {
    return refuseAttachments(out) ?? this.sendText(out);
  }

  private async sendText(out: OutboundMessage): Promise<SendResult> {
    if (out.text.length === 0) {
      return { ok: false, error: { code: "empty_text", message: "text is empty" } };
    }
    let channel: unknown;
    try {
      channel = await this.client.channels.fetch(out.channel.id);
    } catch (err) {
      return {
        ok: false,
        error: { code: "channel_fetch_failed", message: (err as Error).message },
      };
    }
    const sendable = channel as {
      send?: (input: { content: string; reply?: unknown }) => Promise<Message>;
    };
    if (sendable === null || typeof sendable.send !== "function") {
      return {
        ok: false,
        error: {
          code: "channel_not_sendable",
          message: `channel "${out.channel.id}" not text-based or missing`,
        },
      };
    }
    const chunks = renderMessages(out);
    let lastId: string | undefined;
    for (const chunk of chunks) {
      try {
        const msg = await sendable.send({
          content: chunk,
          ...(out.replyTo !== undefined ? { reply: { messageReference: out.replyTo } } : {}),
        });
        lastId = msg.id;
      } catch (err) {
        return mapSendError(err);
      }
    }
    return { ok: true, ...(lastId !== undefined ? { messageId: lastId } : {}) };
  }

  /** Discord edits a sent message's text with one REST call. */
  override readonly supportsEdit = true;

  /**
   * A streamed reply is previewed by editing one message, at most once a second (Discord allows
   * five message requests per five seconds in a channel). A `plain` text is escaped before it is
   * sent, which can double it, so a `plain` preview holds half of `DISCORD_MAX_MESSAGE`.
   */
  override readonly streamingPreview: StreamingPreviewCapability = {
    minUpdateIntervalMs: 1000,
    maxCharsPerMessage: (format) =>
      format === "plain" ? DISCORD_MAX_MESSAGE / 2 : DISCORD_MAX_MESSAGE,
  };

  /**
   * Replace the text of a message this bot sent, with one `PATCH /channels/{id}/messages/{id}`.
   *
   * That PATCH is the request `channel.messages.edit` makes. It is sent through `client.rest`
   * without fetching the channel first, so a success is one request whatever the channel cache
   * holds; an unknown channel is answered by Discord itself (`discord_10003`). The text is split
   * and escaped by the same `renderMessages` that `sendMessage` uses, and a text a send would
   * deliver as more than one message is refused as `edit_too_long` with no request.
   */
  override async editMessage(messageId: string, out: OutboundMessage): Promise<SendResult> {
    return refuseAttachments(out) ?? this.editText(messageId, out);
  }

  private async editText(messageId: string, out: OutboundMessage): Promise<SendResult> {
    if (out.text.length === 0) {
      return { ok: false, error: { code: "empty_text", message: "text is empty" } };
    }
    if (messageId.length === 0) {
      return { ok: false, error: { code: "invalid_message_id", message: "message id is empty" } };
    }
    const messages = renderMessages(out);
    if (messages.length !== 1) return editPartsRefusal(messages.length);
    const content = messages[0] as string;
    try {
      await this.client.rest.patch(Routes.channelMessage(out.channel.id, messageId), {
        body: { content },
      });
    } catch (err) {
      return mapSendError(err);
    }
    return { ok: true, messageId };
  }

  override async react(channelId: string, messageId: string, emoji: string): Promise<SendResult> {
    if (channelId.length === 0 || messageId.length === 0 || emoji.length === 0) {
      return {
        ok: false,
        error: { code: "invalid_reaction", message: "channel, message id and emoji are required" },
      };
    }
    try {
      await this.client.rest.put(
        Routes.channelMessageOwnReaction(channelId, messageId, encodeURIComponent(emoji)),
      );
    } catch (err) {
      return mapSendError(err);
    }
    return { ok: true, messageId };
  }

  /** Discord shows "<bot> is typing" for 10 s per call; the runner renews it. */
  override async startTyping(channelId: string): Promise<void> {
    if (channelId.length === 0 || !this.connected) return;
    try {
      await this.client.rest.post(Routes.channelTyping(channelId));
    } catch {
      /* cosmetic — swallow */
    }
  }

  override onInbound(handler: (event: GatewayMessageEvent) => Promise<void>): () => void {
    // EC-H: replace previous handler.
    this.handler = handler;
    return () => {
      if (this.handler === handler) this.handler = undefined;
    };
  }

  private async handleInbound(msg: Message): Promise<void> {
    if (this.handler === undefined) return;
    if (msg.author.bot) return;
    const event = normalizeEvent(msg);
    if (!this.passesMentionGate(event)) return;
    await this.dispatchEvent(this.mark(event));
  }

  /**
   * Whether an event may reach the handler: always for a DM or with `requireMention` off,
   * otherwise only when the message mentions the bot. Both `deliver()` and the socket path call
   * it, so the two entries cannot disagree.
   */
  private passesMentionGate(event: GatewayMessageEvent): boolean {
    if (event.channel.type === "dm" || !this.requireMention) return true;
    const addressed = this.addressedOf(event);
    if (addressed === undefined) {
      this.warnMissingBotIdOnce();
      return false;
    }
    return addressed;
  }

  /** The event with `addressed` set when the adapter can tell; a direct message is left unmarked. */
  private mark(event: GatewayMessageEvent): GatewayMessageEvent {
    if (event.channel.type === "dm") return event;
    const addressed = this.addressedOf(event);
    return addressed === undefined ? event : ({ ...event, addressed } as GatewayMessageEvent);
  }

  /** Whether the message mentions the bot; `undefined` until the bot user id is known. */
  private addressedOf(event: GatewayMessageEvent): boolean | undefined {
    const botId = this.client.user?.id;
    if (botId === undefined) return undefined;
    const raw = event.platform === "discord" ? event.discord.raw : undefined;
    const mentionedUsers = (raw as { mentions?: { users?: { has?: unknown } } } | undefined)
      ?.mentions?.users;
    if (typeof mentionedUsers?.has === "function") return mentionedUsers.has(botId) === true;
    // A hand-built event carries no discord.js collection; the mention syntax is the evidence left.
    return event.text.includes(`<@${botId}>`) || event.text.includes(`<@!${botId}>`);
  }

  private warnMissingBotIdOnce(): void {
    if (this.warnedMissingBotId) return;
    this.warnedMissingBotId = true;
    process.stderr.write(
      "[discord] dropping every group message: requireMention is on and the bot user id is not known until the client is ready\n",
    );
  }

  /**
   * Dispatch a pre-built event to the current handler, honouring EC-H replace
   * semantics.
   *
   * Mirrors the seam `gateway-sms` already exposes. It exists because the EC-H
   * contract had no honest test without it: a real `discord.js` Message cannot
   * be synthesized, `handler` is private, and the test that claimed to cover
   * replacement asserted two counters were 0 — true whether onInbound replaces,
   * stacks, or discards. If it had regressed to `handlers.push(handler)`, the
   * agent would have replied twice to every message, double-billing tokens,
   * with the suite green.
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
      process.stderr.write(`[discord] handler threw: ${m}\n`);
      return "handler_threw";
    }
    return "ok";
  }

  /**
   * Deliver an event that arrived out of band — the ingest `onInbound` had no counterpart for (#83).
   *
   * The mention gate runs first, as on the socket path: an event it drops answers `"ok"`, with or
   * without a handler subscribed. `runHandler` owns the containment: a handler is user code, its
   * throw is named as the handler's failure rather than the platform's, and delivery continues.
   */
  override async deliver(
    event: GatewayMessageEvent,
  ): Promise<"ok" | "no_handler" | "handler_threw"> {
    if (!this.passesMentionGate(event)) return "ok";
    return this.runHandler(this.handler, this.mark(event));
  }
}

function normalizeEvent(msg: Message): DiscordMessageEvent {
  let channelType: "dm" | "group" | "thread";
  if (msg.guildId === null) {
    channelType = "dm";
  } else if (msg.channel.isThread()) {
    channelType = "thread";
  } else {
    channelType = "group";
  }

  const displayName = msg.author.globalName !== null ? msg.author.globalName : msg.author.username;

  return {
    id: `dc-${msg.channelId}-${msg.id}`,
    platform: "discord",
    sender: {
      id: msg.author.id,
      username: msg.author.username,
      displayName,
    },
    channel: {
      id: msg.channelId,
      type: channelType,
      ...(msg.channel.isThread() ? { topicId: msg.channel.id } : {}),
    },
    text: msg.content,
    receivedAt: msg.createdTimestamp,
    ...(msg.reference?.messageId !== undefined ? { replyTo: msg.reference.messageId } : {}),
    discord: {
      guildId: msg.guildId,
      channelId: msg.channelId,
      messageId: msg.id,
      raw: msg,
    },
  };
}

/**
 * The refusal for a text that is not exactly one Discord message.
 *
 * More than one part is `edit_too_long`. No parts cannot happen today, since `splitForDiscord`
 * returns at least one part for any non-empty text and empty text is refused earlier; the arm
 * keeps a later splitter that returns `[]` from editing with `undefined`.
 */
function editPartsRefusal(partCount: number): SendResult {
  if (partCount > 1) {
    return {
      ok: false,
      error: {
        code: "edit_too_long",
        message: `text needs ${partCount} Discord messages; an edit replaces one`,
      },
    };
  }
  return { ok: false, error: { code: "empty_text", message: "text reduced to zero parts" } };
}

function rateLimitResult(err: RateLimitError): SendResult {
  const retryAfterMs = Number.isFinite(err.retryAfter) ? { retryAfterMs: err.retryAfter } : {};
  return { ok: false, error: { code: "rate_limit", message: err.message, ...retryAfterMs } };
}

function mapSendError(err: unknown): SendResult {
  if (err instanceof RateLimitError) return rateLimitResult(err);
  if (err instanceof DiscordAPIError) {
    const codeStr = String(err.code);
    if (codeStr === "50007") {
      return { ok: false, error: { code: "dm_blocked", message: err.message } };
    }
    if (codeStr === "50001" || codeStr === "50013") {
      return {
        ok: false,
        error: { code: "permission_denied", message: err.message, platformCode: codeStr },
      };
    }
    if (err.status === 429) {
      return { ok: false, error: { code: "rate_limit", message: err.message } };
    }
    return { ok: false, error: { code: `discord_${codeStr}`, message: err.message } };
  }
  return { ok: false, error: { code: "unknown", message: (err as Error).message } };
}

/**
 * The message bodies a text goes out as, each within `DISCORD_MAX_MESSAGE`.
 *
 * Split FIRST, escape each part. The other order lets the splitter's hard window cut land between
 * a backslash and the character it guards: message 1 ends in a stray backslash the user never
 * typed, and message 2 opens with a bare `*` that Discord parses as markup. Demonstrated in review
 * against the real splitter. The splitter measures the caller's text, and escaping a `plain` part
 * can double it, so a part whose body passes the cap is split again at half the cap, which every
 * escaped body fits. `sendMessage` and `editMessage` both send what this returns, so an edit is
 * refused for exactly the texts a send delivers as more than one message.
 */
function renderMessages(out: OutboundMessage): string[] {
  return splitForDiscord(out.text).flatMap((part) => {
    const body = bodyFor(out.format, part);
    if (body.length <= DISCORD_MAX_MESSAGE) return [body];
    return splitForEscapedDiscord(part).map((half) => bodyFor(out.format, half));
  });
}

/**
 * The text to send, with the caller's declared format applied.
 *
 * Discord parses markdown natively, so `markdown` needs no flag. `plain` is the caller stating
 * the text is NOT markup, and sending it raw would parse it anyway — a user's literal
 * `*asterisks*` arriving as italic.
 */
function bodyFor(format: OutboundMessage["format"], text: string): string {
  return format === "plain" ? escapeMarkdown(text) : text;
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
