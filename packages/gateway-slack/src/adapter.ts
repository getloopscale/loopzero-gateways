/**
 * `SlackAdapter` — Slack platform adapter for `loopzero-gateway` (Adoption
 * Roadmap #7; ADRs D267-D285).
 *
 * Transport: Socket Mode via `@slack/bolt` (D267, D268).
 * Inbound: normalized to `SlackMessageEvent` (D274) with bot-loop guard (D275)
 * and mention-required default for public channels (D285).
 * Outbound: `chat.postMessage` with 4000-char split (D272) + canonical
 * `SendResult` error mapping (D273).
 *
 * @public
 */

// Bolt v5 exports the App class both by name and as the default. This used to
// be `import bolt from "@slack/bolt"; const { App } = bolt;` because v3 was
// CommonJS with the NAMESPACE as its default export, so the named form was
// `undefined` at runtime. v5 inverts that — the default IS the class — so the
// old form now destructures `App` off a constructor and gets `undefined`.
//
// The two shapes are mutually exclusive, which is why the peer range names v5
// rather than spanning both. `tests/bolt-interop.test.ts` asserts this against
// the real package, since every other suite mocks Bolt and cannot see it.
import { App } from "@slack/bolt";

/**
 * The Bolt `App` INSTANCE type.
 *
 * Named apart from the class deliberately. The previous
 * `type App = InstanceType<typeof App>` worked only because `App` arrived by
 * destructuring rather than by import; with a real named import the two
 * declarations collide (TS2440). Exported so the declaration `getApp()` emits
 * refers to a name consumers can also reach.
 */
export type BoltApp = InstanceType<typeof App>;

import {
  type AdapterCapabilities,
  BasePlatformAdapter,
  type FileUploadCapability,
  type MessageEvent as GatewayMessageEvent,
  type OutboundMessage,
  type SendResult,
  type SlackMessageEvent,
  type StreamingPreviewCapability,
  sendErrorFromHttp,
} from "loopzero-gateway";

import { mapSlackError } from "./errors.js";
import {
  type BoltMessageBody,
  isMentioned,
  normalizeSlackCommand,
  normalizeSlackEvent,
  type SlashCommandPayload,
} from "./normalize.js";
import { deferSlackFiles, type FileFetch } from "./read-files.js";
import { refuseAttachments } from "./refuse-attachments.js";
import {
  hasAttachments,
  SLACK_FILE_UPLOAD,
  type SlackFileClient,
  SlackUploadError,
  shareFiles,
  type UploadFetch,
  uploadsOf,
  validateAttachments,
} from "./send-files.js";
import { SLACK_MAX_TEXT, splitForSlack } from "./split.js";

/** Construction options for {@link SlackAdapter}. */
export interface SlackAdapterOptions {
  /**
   * The Slack bot user's OAuth token, beginning `xoxb-`.
   *
   * @platform-term Slack calls this a **bot token**. Note the divergence, which is deliberate:
   * `@slack/bolt` names its field `token`, and this adapter also takes an `appToken`, so `token`
   * alone would not say which of the two it is.
   * @issued-at The Slack app's OAuth & Permissions page, after installing the app to a workspace.
   */
  readonly botToken: string;
  /**
   * The Slack app-level token, beginning `xapp-`, used for Socket Mode.
   *
   * @platform-term Slack calls this an **app-level token**. It is a different object from the bot
   * token above — that one acts as the bot, this one opens the socket — which is why this adapter
   * names both explicitly rather than following `@slack/bolt`'s bare `token`.
   * @issued-at The Slack app's Basic Information page, under App-Level Tokens.
   */
  readonly appToken: string;
  /** D269: only `"socket"` is supported in v1. */
  readonly transport?: "socket";
  /** D285: when `true` (default), public-channel messages without `@bot` are dropped. */
  readonly requireMention?: boolean;
  /** Bolt log level — passed straight to the underlying App. */
  readonly logLevel?: "debug" | "info" | "warn" | "error";
  /**
   * Receive the app's slash commands over the same Socket Mode connection. Each one is
   * acknowledged at once (Slack shows an error after 3 seconds without it) and delivered as an
   * inbound event whose `text` is the command and its argument (`/ask what time is it`), with
   * `slack.command` set. Default `false`: an app that registers its own `getApp().command(...)`
   * listeners keeps them as they were. Each command must also be created in the Slack app's
   * settings (Slash Commands), with Socket Mode on.
   */
  readonly slashCommands?: boolean;
  /**
   * The `fetch` used to post a file's bytes to Slack's upload URL and to download an inbound
   * file. Default: the global `fetch`. A seam for tests.
   */
  readonly fetch?: typeof fetch;
}

/** How {@link SlackAdapter.respondToCommand} shows its reply. */
export interface CommandResponseOptions {
  /**
   * `"ephemeral"` (the default, as Slack's own) shows the reply only to the user who ran the
   * command; `"in_channel"` shows it to everyone in the channel.
   */
  readonly responseType?: "ephemeral" | "in_channel";
}

/**
 * Slack reaction names for common unicode emoji, keyed without the U+FE0F variation selector.
 *
 * Slack takes a name (`eyes`), never the character. An emoji missing here is sent as given, so
 * pass its Slack name (`"hourglass"` or `":hourglass:"`) for anything outside this list.
 */
const SLACK_EMOJI_NAMES: Readonly<Record<string, string>> = {
  "👀": "eyes",
  "👍": "+1",
  "👎": "-1",
  "✅": "white_check_mark",
  "❌": "x",
  "❤": "heart",
  "🎉": "tada",
  "🙏": "pray",
  "🔥": "fire",
  "😄": "smile",
  "🤔": "thinking_face",
  "⏳": "hourglass_flowing_sand",
  "⚠": "warning",
  "💯": "100",
  "🚀": "rocket",
};

/**
 * Slack gateway adapter over Socket Mode — the bot dials out, so inbound needs no public URL.
 *
 * Needs BOTH tokens: a bot token (`xoxb-`) to act, and an app-level token (`xapp-`, scope
 * `connections:write`) to open the socket. In public channels it answers only when mentioned unless
 * `requireMention` is set to `false`.
 */
export class SlackAdapter extends BasePlatformAdapter {
  override get capabilities(): AdapterCapabilities {
    return { ...super.capabilities, maxMessageChars: SLACK_MAX_TEXT, threads: true };
  }

  readonly platform = "slack" as const;
  private app: BoltApp | undefined;
  /** Thread (or message) ts of the last inbound message per channel, for the typing status. */
  private readonly threadByChannel = new Map<string, string>();
  private connected = false;
  private botUserId: string | undefined;
  private handler?: (event: GatewayMessageEvent) => Promise<void>;
  // EC-2: serialize concurrent connect() calls so they share one in-flight start.
  private connectingPromise?: Promise<boolean>;

  constructor(private readonly opts: SlackAdapterOptions) {
    super();
  }

  /** Escape hatch for advanced Bolt features (Block Kit, slash commands, modals). */
  getApp(): BoltApp | undefined {
    return this.app;
  }

  /** Cached bot user id (resolved via `auth.test` on connect, D277). */
  getBotUserId(): string | undefined {
    return this.botUserId;
  }

  override async connect(): Promise<boolean> {
    if (this.connected) return true;
    if (this.connectingPromise !== undefined) return this.connectingPromise;
    this.connectingPromise = this._doConnect().finally(() => {
      this.connectingPromise = undefined;
    });
    return this.connectingPromise;
  }

  private async _doConnect(): Promise<boolean> {
    try {
      this.app = new App({
        token: this.opts.botToken,
        appToken: this.opts.appToken,
        socketMode: true,
        // Bolt's constructor otherwise starts its own auth.test and keeps the
        // promise; when start() fails first nobody awaits it and Node exits on
        // the unhandled rejection. The awaited auth.test() below does the check.
        tokenVerificationEnabled: false,
        ...(this.opts.logLevel !== undefined
          ? // biome-ignore lint/suspicious/noExplicitAny: Bolt's LogLevel enum is a runtime const
            { logLevel: this.opts.logLevel as any }
          : {}),
      });
      this.app.event("message", async (args: { body: unknown }) => this.handleMessage(args));
      if (this.opts.slashCommands === true) {
        this.app.command(/.*/, async (args) =>
          this.handleCommand(args as unknown as BoltCommandArgs),
        );
      }
      await this.app.start();
      // D277: cache botUserId via auth.test for loop guard.
      const auth = await this.app.client.auth.test();
      this.botUserId = String(auth.user_id ?? "");
      this.connected = true;
      return true;
    } catch (err) {
      // D279 / EC-1: never throw; clean up orphan App if start() succeeded but auth.test failed.
      process.stderr.write(
        `[slack-adapter] connect failed: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      if (this.app !== undefined) {
        await this.app.stop().catch(() => undefined);
      }
      this.app = undefined;
      this.botUserId = undefined;
      return false;
    }
  }

  override async disconnect(): Promise<void> {
    // Wait for an in-flight connect before deciding there is nothing to stop.
    // `connected` only flips after BOTH start() and auth.test() resolve, so a
    // disconnect arriving in that window used to return immediately against a
    // socket that was still opening — and nothing held a reference able to
    // close it afterwards (#31). Swallow its failure: a connect that already
    // failed cleaned up after itself, and disconnect() does not report it.
    if (this.connectingPromise !== undefined) {
      await this.connectingPromise.catch(() => undefined);
    }
    // D278: idempotent + safe before connect. Guarded on the App rather than on
    // `connected`, so a half-connected one is still torn down.
    if (this.app === undefined) return;
    try {
      await this.app.stop();
    } catch (err) {
      process.stderr.write(
        `[slack-adapter] disconnect error: ${err instanceof Error ? err.message : String(err)}\n`,
      );
    }
    this.app = undefined;
    this.connected = false;
    this.botUserId = undefined;
  }

  private async postChunk(
    out: OutboundMessage,
    chunk: string,
  ): Promise<string | undefined | SendResult> {
    try {
      const resp = await this.app?.client.chat.postMessage({
        channel: out.channel.id,
        text: chunk,
        ...(out.channel.topicId !== undefined ? { thread_ts: out.channel.topicId } : {}),
        // D281: plain | markdown only; Block Kit deferred to v1.x.
        ...(out.format === "markdown" ? { mrkdwn: true } : {}),
      });
      return typeof resp?.ts === "string" ? resp.ts : undefined;
    } catch (err) {
      return mapSlackError(err);
    }
  }

  override async sendMessage(out: OutboundMessage): Promise<SendResult> {
    return hasAttachments(out) ? this.sendFiles(out) : this.sendText(out);
  }

  private async sendText(out: OutboundMessage): Promise<SendResult> {
    // Input first, transport second — the order the other nine adapters use and the one the
    // contract states without a condition. Checking the connection first made the same empty-text
    // call answer `not_connected` here and `empty_text` everywhere else, so a caller branching on
    // the code to separate bad input from an unavailable transport took the wrong branch on exactly
    // one platform (#42).
    if (out.text.length === 0) {
      return { ok: false, error: { code: "empty_text", message: "text is empty" } };
    }
    // EC-6: also gate on `connected` — `this.app` is set synchronously before
    // `app.start()` completes, so a send in-between would otherwise leak through.
    if (this.app === undefined || !this.connected) {
      return { ok: false, error: { code: "not_connected", message: "adapter not connected" } };
    }

    let lastId: string | undefined;
    for (const chunk of splitForSlack(out.text)) {
      const result = await this.postChunk(out, chunk);
      if (typeof result === "object" && result !== null) return result;
      lastId = result;
    }
    return { ok: true, ...(lastId !== undefined ? { messageId: lastId } : {}) };
  }

  /** Slack shares images, audio clips and files through its external upload flow. */
  override readonly supportsAttachments = true;

  protected override readonly attachmentKinds = ["image", "audio"] as const;

  /** Any media type, up to 1 GB. */
  override readonly fileUpload: FileUploadCapability = SLACK_FILE_UPLOAD;

  /**
   * Upload the attachments, then share them. Text that fits one message introduces them as the
   * share's `initial_comment`; longer text is posted first, as a text send is, and the files follow
   * with no comment. The share carries no message `ts`, so a send whose text rode as the comment
   * answers no `messageId`; one whose text was posted first answers the last text part's `ts`.
   */
  private async sendFiles(out: OutboundMessage): Promise<SendResult> {
    const refusal = this.refuseFileSend(out);
    if (refusal !== undefined) return refusal;
    const uploads = await uploadsOf(out.attachments ?? []);
    if (!Array.isArray(uploads)) return uploads;
    const parts = out.text.length === 0 ? [] : splitForSlack(out.text);
    const posted = parts.length > 1 ? await this.sendText(out) : undefined;
    if (posted !== undefined && !posted.ok) return posted;
    const shared = await this.share(out, uploads, parts.length === 1 ? parts[0] : undefined);
    if (shared !== undefined) return shared;
    return {
      ok: true,
      ...(posted?.messageId !== undefined ? { messageId: posted.messageId } : {}),
    };
  }

  /** The local refusal of an attachment send: a list Slack cannot take, then `not_connected`. */
  private refuseFileSend(out: OutboundMessage): SendResult | undefined {
    const refusal = validateAttachments(out.attachments);
    if (refusal !== undefined) return refusal;
    if (this.app === undefined || !this.connected) {
      return { ok: false, error: { code: "not_connected", message: "adapter not connected" } };
    }
    return undefined;
  }

  /** Upload and share the files; the mapped failure, or `undefined` once they are shared. */
  private async share(
    out: OutboundMessage,
    uploads: Exclude<Awaited<ReturnType<typeof uploadsOf>>, SendResult>,
    comment: string | undefined,
  ): Promise<SendResult | undefined> {
    try {
      await shareFiles(
        this.app?.client as unknown as SlackFileClient,
        out,
        uploads,
        comment,
        (this.opts.fetch ?? fetch) as unknown as UploadFetch,
      );
      return undefined;
    } catch (err) {
      return err instanceof SlackUploadError ? err.result : mapSlackError(err);
    }
  }

  /** Slack edits a sent message's text through `chat.update`. */
  override readonly supportsEdit = true;

  /**
   * A streamed reply is previewed by editing one message with `chat.update`, a Tier 3 method
   * (about 50 calls a minute), so previews are spaced 1.5 s apart. One edit carries up to
   * `SLACK_MAX_TEXT` characters, the size `splitForSlack` keeps in one part.
   */
  override readonly streamingPreview: StreamingPreviewCapability = {
    minUpdateIntervalMs: 1500,
    maxCharsPerMessage: () => SLACK_MAX_TEXT,
  };

  /**
   * Replace the text of a message this app sent, through `chat.update` with its `ts`.
   *
   * Applies `sendMessage`'s checks (`empty_text`, then `not_connected`), refuses an empty id, and
   * refuses a text `splitForSlack` would cut in two as `edit_too_long`, all with no request.
   * `chat.update` takes no `mrkdwn` argument, so the text is sent as it is for every format.
   */
  override async editMessage(messageId: string, out: OutboundMessage): Promise<SendResult> {
    return refuseAttachments(out) ?? this.editText(messageId, out);
  }

  private async editText(messageId: string, out: OutboundMessage): Promise<SendResult> {
    if (out.text.length === 0) {
      return { ok: false, error: { code: "empty_text", message: "text is empty" } };
    }
    if (this.app === undefined || !this.connected) {
      return { ok: false, error: { code: "not_connected", message: "adapter not connected" } };
    }
    if (messageId.length === 0) {
      return { ok: false, error: { code: "invalid_message_id", message: "message id is empty" } };
    }
    const parts = splitForSlack(out.text);
    if (parts.length !== 1) return editPartsRefusal(parts.length);
    try {
      await this.app.client.chat.update({
        channel: out.channel.id,
        ts: messageId,
        text: parts[0] as string,
      });
    } catch (err) {
      return mapSlackError(err);
    }
    return { ok: true, messageId };
  }

  override async react(channelId: string, messageId: string, emoji: string): Promise<SendResult> {
    const name = emoji.replace(/^:|:$/g, "");
    if (channelId.length === 0 || messageId.length === 0 || name.length === 0) {
      return {
        ok: false,
        error: { code: "invalid_reaction", message: "channel, message id and emoji are required" },
      };
    }
    if (this.app === undefined || !this.connected) {
      return { ok: false, error: { code: "not_connected", message: "adapter not connected" } };
    }
    try {
      // Slack names reactions (`eyes`), not unicode: a unicode emoji needs its short name.
      await this.app.client.reactions.add({
        channel: channelId,
        timestamp: messageId,
        name: SLACK_EMOJI_NAMES[name.replaceAll("\uFE0F", "")] ?? name,
      });
    } catch (err) {
      return mapSlackError(err);
    }
    return { ok: true, messageId };
  }

  /**
   * Slack has no typing call for a bot. The nearest is `assistant.threads.setStatus`, which works in
   * an assistant thread, so the status goes to the thread of the last message seen in the channel.
   * Outside one the call fails and is swallowed; `stopTyping` clears the status.
   */
  override async startTyping(channelId: string): Promise<void> {
    await this.setThreadStatus(channelId, "is typing…");
  }

  override async stopTyping(channelId: string): Promise<void> {
    await this.setThreadStatus(channelId, "");
  }

  private async setThreadStatus(channelId: string, status: string): Promise<void> {
    const threadTs = this.threadByChannel.get(channelId);
    if (this.app === undefined || !this.connected || threadTs === undefined) return;
    try {
      await this.app.client.assistant.threads.setStatus({
        channel_id: channelId,
        thread_ts: threadTs,
        status,
      });
    } catch {
      /* cosmetic — swallow */
    }
  }

  override onInbound(handler: (event: GatewayMessageEvent) => Promise<void>): () => void {
    // D276 / EC-H: second call replaces previous.
    this.handler = handler;
    return () => {
      if (this.handler === handler) this.handler = undefined;
    };
  }

  private rememberThread(event: GatewayMessageEvent): void {
    if (event.platform !== "slack") return;
    const ts = event.slack.threadTs ?? event.slack.ts;
    this.threadByChannel.delete(event.channel.id);
    this.threadByChannel.set(event.channel.id, ts);
    if (this.threadByChannel.size > 1000) {
      const oldest = this.threadByChannel.keys().next().value;
      if (oldest !== undefined) this.threadByChannel.delete(oldest);
    }
  }

  private async handleMessage(args: { body: unknown }): Promise<void> {
    if (this.handler === undefined) return;
    const event = normalizeSlackEvent(args.body as BoltMessageBody, this.botUserId, {
      requireMention: this.opts.requireMention ?? true,
    });
    if (event === undefined) return;
    this.rememberThread(event);
    const media = deferSlackFiles(
      (args.body as BoltMessageBody).event?.files,
      this.opts.botToken,
      (this.opts.fetch ?? fetch) as unknown as FileFetch,
    );
    try {
      await this.handler({ ...event, ...media });
    } catch (err) {
      process.stderr.write(
        `[slack-adapter] handler threw: ${err instanceof Error ? err.message : String(err)}\n`,
      );
    }
  }

  /**
   * Acknowledge a slash command, then hand it to the subscribed handler as an inbound event. The
   * acknowledgement comes first and carries no text: the reply is whatever the handler sends.
   */
  private async handleCommand(args: BoltCommandArgs): Promise<void> {
    try {
      await args.ack();
    } catch (err) {
      process.stderr.write(
        `[slack-adapter] slash command ack failed: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      return;
    }
    if (this.handler === undefined) return;
    let event: SlackMessageEvent;
    try {
      event = normalizeSlackCommand(args.command, Date.now());
    } catch (err) {
      process.stderr.write(
        `[slack-adapter] slash command dropped: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      return;
    }
    try {
      await this.handler(event);
    } catch (err) {
      process.stderr.write(
        `[slack-adapter] handler threw: ${err instanceof Error ? err.message : String(err)}\n`,
      );
    }
  }

  /**
   * Answer a slash command through its `response_url`, which works in every channel the command
   * was run in, including one the bot is not a member of, where `sendMessage` is refused
   * (`permission_denied`, Slack's `not_in_channel`). Slack accepts 5 responses per command, for 30
   * minutes.
   *
   * Never throws on a platform error. Refuses with no request: `not_a_command` for an event that
   * is not a slash command, `invalid_response_url` for a URL that is not `https://hooks.slack.com`,
   * and `empty_text`. An HTTP refusal (Slack answers `expired_url` or `used_url` in the body) maps
   * as `sendErrorFromHttp` maps its status; a request with no answer is `network_error`. The
   * result carries no `messageId`: a response is not a message this adapter can edit.
   */
  async respondToCommand(
    event: GatewayMessageEvent,
    text: string,
    opts: CommandResponseOptions = {},
  ): Promise<SendResult> {
    const target = commandResponseUrl(event, text);
    if (typeof target !== "string") return target;
    let response: Response;
    try {
      response = await fetch(target, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, response_type: opts.responseType ?? "ephemeral" }),
      });
    } catch (err) {
      return {
        ok: false,
        error: {
          code: "network_error",
          message: `slash command response failed: ${err instanceof Error ? err.message : String(err)}`,
        },
      };
    }
    if (response.ok) return { ok: true };
    const body = (await response.text().catch(() => "")).slice(0, 200);
    return sendErrorFromHttp(response.status, `slash command response refused: ${body}`, {
      retryAfter: response.headers.get("retry-after") ?? undefined,
      platformCode: body.length > 0 ? body : undefined,
    });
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
    // A slash command has no message to set a typing status on.
    if (event.platform !== "slack" || event.slack.command === undefined) this.rememberThread(event);
    return this.runHandler(this.handler, this.withAddressed(event));
  }

  /** The event with `addressed` filled in when the producer left it out and the bot id is known. */
  private withAddressed(event: GatewayMessageEvent): GatewayMessageEvent {
    if (event.addressed !== undefined || event.channel.type === "dm") return event;
    const addressed = isMentioned(event.text, this.botUserId);
    return addressed === undefined ? event : ({ ...event, addressed } as GatewayMessageEvent);
  }

  /**
   * The Socket Mode path's `requireMention` gate, applied to a pre-built event so `deliver()` and
   * the socket path cannot disagree. A public-channel message (`group`, and `channel_type:
   * "channel"` when the raw body says so) without `<@bot>` is dropped; a DM or thread passes.
   */
  private passesMentionGate(event: GatewayMessageEvent): boolean {
    if (!(this.opts.requireMention ?? true)) return true;
    if (event.channel.type !== "group" || this.botUserId === undefined) return true;
    // A slash command is addressed to the app by the user who typed it.
    if (event.platform === "slack" && event.slack.command !== undefined) return true;
    const raw = event.platform === "slack" ? event.slack.raw : undefined;
    const channelType = (raw as BoltMessageBody | undefined)?.event?.channel_type;
    if (channelType !== undefined && channelType !== "channel") return true;
    return event.text.includes(`<@${this.botUserId}>`);
  }
}

/**
 * The refusal for a text that is not exactly one Slack message.
 *
 * More than one part is `edit_too_long`. No parts cannot happen today, since `splitForSlack`
 * returns at least one part for any non-empty text and empty text is refused earlier; the arm
 * keeps a later splitter that returns `[]` from editing with `undefined`.
 */
function editPartsRefusal(partCount: number): SendResult {
  if (partCount > 1) {
    return {
      ok: false,
      error: {
        code: "edit_too_long",
        message: `text needs ${partCount} Slack messages; an edit replaces one`,
      },
    };
  }
  return { ok: false, error: { code: "empty_text", message: "text reduced to zero parts" } };
}

/** What a Bolt `app.command` listener receives that this adapter uses. */
interface BoltCommandArgs {
  readonly command: SlashCommandPayload;
  readonly ack: () => Promise<void>;
}

/** Whether `url` is a Slack response URL, the only place a command response may be posted. */
function isSlackResponseUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname === "hooks.slack.com";
  } catch {
    return false;
  }
}

/**
 * The `response_url` a command response goes to, or the refusal that stops it before any request:
 * `not_a_command`, `invalid_response_url` or `empty_text`.
 */
function commandResponseUrl(event: GatewayMessageEvent, text: string): string | SendResult {
  const command = event.platform === "slack" ? event.slack.command : undefined;
  if (command === undefined) {
    return {
      ok: false,
      error: { code: "not_a_command", message: "the event is not a Slack slash command" },
    };
  }
  if (!isSlackResponseUrl(command.responseUrl)) {
    return {
      ok: false,
      error: {
        code: "invalid_response_url",
        message: "the command's response_url is not an https://hooks.slack.com URL",
      },
    };
  }
  if (text.length === 0) {
    return { ok: false, error: { code: "empty_text", message: "text is empty" } };
  }
  return command.responseUrl;
}
