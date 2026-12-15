/**
 * A Slack app installed in many workspaces, one adapter per workspace, over HTTP.
 *
 * `SlackAdapter` holds a Socket Mode connection for one workspace, which suits an app installed in
 * one place. An app people add to their own workspaces with "Add to Slack" gets a bot token per
 * workspace from OAuth (`exchangeSlackOAuthCode`) and receives events on its own route through the
 * Events API (`handleChannelWebhook` with the `slack()` validator). This adapter is the sending half
 * for one of those workspaces, and {@link readSlackEvent} reads the receiving half.
 */

import {
  type AdapterCapabilities,
  BasePlatformAdapter,
  type CardCapability,
  type MessageEvent as GatewayMessageEvent,
  type OutboundMessage,
  type SendResult,
  type SlackMessageEvent,
  type StreamingPreviewCapability,
} from "loopzero-gateway";

import { refuseSlackButtons, SLACK_BUTTONS } from "./buttons.js";
import { SLACK_CARDS } from "./cards.js";
import { type BoltMessageBody, normalizeSlackEvent } from "./normalize.js";
import { refuseAttachments } from "./refuse-attachments.js";
import { SLACK_MAX_TEXT, splitForSlack } from "./split.js";
import {
  addReaction,
  editPartsRefusal,
  postText,
  refuseBlockCount,
  type SlackChatClient,
  type SlackPersona,
  updateText,
} from "./web-calls.js";

/** The part of `@slack/web-api`'s `WebClient` this adapter uses. */
export interface SlackWorkspaceClient extends SlackChatClient {
  readonly auth: { test(): Promise<{ user_id?: string; team_id?: string }> };
}

/** What `SlackWorkspaceAdapter` takes for one workspace that installed the app. */
export interface SlackWorkspaceAdapterOptions {
  /**
   * The workspace's bot token, beginning `xoxb-`, from the OAuth exchange that installed the app.
   *
   * @platform-term Slack calls this a **bot token**.
   * @issued-at `oauth.v2.access`, answered when someone adds the app to their workspace.
   */
  readonly botToken: string;
  /**
   * The bot's user id in this workspace (`bot_user_id` from the same exchange). With it, nothing
   * needs `connect()`; without it, `connect()` asks Slack with `auth.test`.
   */
  readonly botUserId?: string;
  /**
   * The Web API client. Default: a `WebClient` of `@slack/web-api` for `botToken`, which then has
   * to be installed. A seam for tests.
   */
  readonly client?: SlackWorkspaceClient;
}

/**
 * Reads one Events API delivery: a person's message that is for the bot, as the canonical event, or
 * `undefined` for anything else (the `url_verification` handshake, another event type, the bot's own
 * messages, other bots, and a public-channel message that does not mention the bot). A thread reply
 * is kept without a mention, so a conversation can go on in its thread. It never throws.
 */
export function readSlackEvent(payload: unknown, botUserId: string): SlackMessageEvent | undefined {
  const body = callbackBody(payload);
  return body === undefined ? undefined : normalizeSlackEvent(body, botUserId);
}

/** The `event_callback` envelope as the body `normalizeSlackEvent` reads, or `undefined`. */
function callbackBody(payload: unknown): BoltMessageBody | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  if (!("type" in payload) || payload.type !== "event_callback") return undefined;
  if (!("event" in payload)) return undefined;
  const event = messageOf(payload.event);
  if (event === undefined) return undefined;
  const teamId =
    "team_id" in payload && typeof payload.team_id === "string" ? payload.team_id : undefined;
  return { event, ...(teamId !== undefined ? { team_id: teamId } : {}) };
}

/** The inner event, when it has the channel and `ts` every message carries. */
function messageOf(event: unknown): BoltMessageBody["event"] | undefined {
  if (typeof event !== "object" || event === null) return undefined;
  if (!("channel" in event) || typeof event.channel !== "string") return undefined;
  if (!("ts" in event) || typeof event.ts !== "string") return undefined;
  const type = "type" in event ? String(event.type) : "";
  // The Events API carries the event the way Bolt's body does; normalize reads that shape.
  return { ...event, type, channel: event.channel, ts: event.ts };
}

async function webClientFor(botToken: string): Promise<SlackWorkspaceClient> {
  try {
    const { WebClient } = await import("@slack/web-api");
    return new WebClient(botToken);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(
      `SlackWorkspaceAdapter needs @slack/web-api, or a client in its options: ${reason}`,
    );
  }
}

/**
 * Sends to one workspace of a Slack app installed in many. Calls go over HTTP with the workspace's
 * bot token, so there is no connection to hold: `connect()` only checks the token and learns the
 * bot's id when it was not given. Events reach the app's own route; pass each one through
 * {@link readSlackEvent} and then {@link deliver} when you use `onInbound`.
 *
 * `sendAs` signs a message with a persona's name and picture, which needs the app's
 * `chat:write.customize` scope; `sendMessage` posts as the app.
 */
export class SlackWorkspaceAdapter extends BasePlatformAdapter {
  override get capabilities(): AdapterCapabilities {
    return {
      ...super.capabilities,
      maxMessageChars: SLACK_MAX_TEXT,
      threads: true,
      buttons: SLACK_BUTTONS,
    };
  }

  readonly platform = "slack" as const;

  /** Slack shows a card as Block Kit blocks. */
  override readonly cardSupport: CardCapability = SLACK_CARDS;

  /** Slack edits a sent message's text through `chat.update`. */
  override readonly supportsEdit = true;

  /** The same pacing as `SlackAdapter`: `chat.update` is a Tier 3 method. */
  override readonly streamingPreview: StreamingPreviewCapability = {
    minUpdateIntervalMs: 1500,
    maxCharsPerMessage: () => SLACK_MAX_TEXT,
  };

  private client: SlackWorkspaceClient | undefined;
  private botUserId: string | undefined;

  constructor(private readonly opts: SlackWorkspaceAdapterOptions) {
    super();
    this.client = opts.client;
    this.botUserId = opts.botUserId;
  }

  /** The bot's user id in this workspace, once given or learned by `connect()`. */
  getBotUserId(): string | undefined {
    return this.botUserId;
  }

  private async web(): Promise<SlackWorkspaceClient> {
    this.client ??= await webClientFor(this.opts.botToken);
    return this.client;
  }

  /** Checks the token with `auth.test` and keeps the bot's id. Never throws. */
  override async connect(): Promise<boolean> {
    try {
      const auth = await (await this.web()).auth.test();
      if (typeof auth.user_id === "string" && auth.user_id !== "") this.botUserId = auth.user_id;
      return this.botUserId !== undefined;
    } catch (err) {
      process.stderr.write(
        `[slack-workspace] token check failed: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      return false;
    }
  }

  /** Nothing is held open, so there is nothing to close. */
  override async disconnect(): Promise<void> {}

  override onInbound(handler: (event: GatewayMessageEvent) => Promise<void>): () => void {
    return this.subscribe(handler);
  }

  override deliver(event: GatewayMessageEvent): Promise<"ok" | "no_handler" | "handler_threw"> {
    return this.deliverInbound(event);
  }

  override sendMessage(out: OutboundMessage): Promise<SendResult> {
    return this.send(out);
  }

  /** Posts `out` signed with `persona`'s name and picture, in the thread `out.channel.topicId` names. */
  sendAs(persona: SlackPersona, out: OutboundMessage): Promise<SendResult> {
    return this.send(out, persona);
  }

  private async send(out: OutboundMessage, persona?: SlackPersona): Promise<SendResult> {
    const refused =
      refuseAttachments(out) ??
      refuseSlackButtons(out) ??
      this.refuseCard(out) ??
      refuseBlockCount(out);
    if (refused !== undefined) return refused;
    if (out.text.length === 0 && out.card == null) {
      return { ok: false, error: { code: "empty_text", message: "text is empty" } };
    }
    return postText(await this.web(), out, persona);
  }

  /** Replaces the text of a message this app sent; a text of more than one part is refused. */
  override async editMessage(messageId: string, out: OutboundMessage): Promise<SendResult> {
    const refused = refuseAttachments(out) ?? this.refuseCardEdit(out);
    if (refused !== undefined) return refused;
    if (out.text.length === 0) {
      return { ok: false, error: { code: "empty_text", message: "text is empty" } };
    }
    if (messageId.length === 0) {
      return { ok: false, error: { code: "invalid_message_id", message: "message id is empty" } };
    }
    const parts = splitForSlack(out.text);
    if (parts.length !== 1) return editPartsRefusal(parts.length);
    return updateText(await this.web(), out.channel.id, messageId, parts[0] as string);
  }

  override async react(channelId: string, messageId: string, emoji: string): Promise<SendResult> {
    if (channelId.length === 0 || messageId.length === 0 || emoji.replace(/^:|:$/g, "") === "") {
      return {
        ok: false,
        error: { code: "invalid_reaction", message: "channel, message id and emoji are required" },
      };
    }
    return addReaction(await this.web(), channelId, messageId, emoji);
  }
}
