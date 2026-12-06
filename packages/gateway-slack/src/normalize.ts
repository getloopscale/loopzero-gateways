/**
 * Normalize a Slack `message` event (Bolt body) into the canonical
 * `SlackMessageEvent` (ADRs D270, D271, D274, D275, D285).
 *
 * Returns `undefined` for:
 *   - Non-message event types.
 *   - Bot-self messages (D275 loop guard).
 *   - Subtype `bot_message`.
 *   - Edited / channel_join / channel_leave / other non-user subtypes
 *     (only `"thread_broadcast"` and `"file_share"` are kept among subtypes).
 *   - EC-3 / D285: public-channel messages without an `@bot` mention,
 *     unless `requireMention === false`.
 *
 * @internal
 */

import type { SlackMessageEvent } from "loopzero-gateway";

export interface BoltMessageBody {
  event: {
    type: "message" | string;
    channel: string;
    channel_type?: "im" | "mpim" | "channel" | "group";
    user?: string;
    text?: string;
    ts: string;
    thread_ts?: string;
    bot_id?: string;
    subtype?: string;
    /** The files of a `file_share` message (Slack's file objects), read by `read-files.ts`. */
    files?: unknown;
  };
  team_id?: string;
}

/** Options for {@link normalizeSlackEvent}. */
export interface NormalizeOptions {
  /** D285: when `true` (default), public-channel messages without `@bot` are dropped. */
  readonly requireMention?: boolean;
}

/** The message subtypes a person writes, and so the only ones delivered. */
const KEPT_SUBTYPES: ReadonlySet<string> = new Set(["thread_broadcast", "file_share"]);

function shouldSkipEvent(e: BoltMessageBody["event"], botUserId: string | undefined): boolean {
  if (e.type !== "message") return true;
  // D275 bot loop guard
  if (e.user !== undefined && botUserId !== undefined && e.user === botUserId) return true;
  // A message from a bot has `bot_id` and NO human author. That pairing is the whole rule, and
  // both halves were learned the hard way on 2026-08-30.
  //
  // The condition was `bot_id !== undefined && subtype === "bot_message"`, which the NEXT line
  // already covers — every subtype but `thread_broadcast` is dropped there — so the guard was dead,
  // and the one case it never reached was a bot's `thread_broadcast`: two agents in a channel, both
  // replying with broadcast, answering each other forever.
  //
  // Widening it to `bot_id !== undefined` alone then over-corrected, and the live suite caught it
  // where no unit test did. `chat.postMessage` with a USER token produces a message authored by the
  // human AND carrying the app's `bot_id` — workflow posts, integrations, anything a person drives
  // through an app. Those are people talking, and they were being dropped.
  if (e.bot_id !== undefined && e.user === undefined) return true;
  // Skip subtypes that aren't user messages — but keep "thread_broadcast", and "file_share", a
  // person's message that carries files.
  if (e.subtype !== undefined && !KEPT_SUBTYPES.has(e.subtype)) return true;
  return false;
}

function resolveChannelType(e: BoltMessageBody["event"]): "dm" | "group" | "thread" {
  if (e.thread_ts !== undefined && e.thread_ts !== e.ts) return "thread";
  if (e.channel_type === "im") return "dm";
  return "group";
}

/** Whether the text mentions the bot; `undefined` while the bot's id is not known. */
export function isMentioned(
  text: string | undefined,
  botUserId: string | undefined,
): boolean | undefined {
  return botUserId === undefined ? undefined : (text ?? "").includes(`<@${botUserId}>`);
}

function addressedField(
  channelType: "dm" | "group" | "thread",
  text: string | undefined,
  botUserId: string | undefined,
): { addressed?: boolean } {
  const addressed = channelType === "dm" ? undefined : isMentioned(text, botUserId);
  return addressed === undefined ? {} : { addressed };
}

function isMentionGated(
  e: BoltMessageBody["event"],
  channelType: "dm" | "group" | "thread",
  botUserId: string | undefined,
  requireMention: boolean,
): boolean {
  return (
    requireMention &&
    channelType === "group" &&
    e.channel_type === "channel" &&
    botUserId !== undefined &&
    !(e.text ?? "").includes(`<@${botUserId}>`)
  );
}

/**
 * Turn a Bolt message body into a `SlackMessageEvent`, or `undefined` when it should be ignored.
 *
 * Returns `undefined` rather than throwing for every non-message event, for the bot's own messages,
 * and — when `requireMention` is left at its default — for public-channel messages that do not
 * mention the bot. Ignoring is a normal outcome here, not an error.
 */
export function normalizeSlackEvent(
  body: BoltMessageBody,
  botUserId: string | undefined,
  opts: NormalizeOptions = {},
): SlackMessageEvent | undefined {
  const e = body.event;
  if (shouldSkipEvent(e, botUserId)) return undefined;

  const channelType = resolveChannelType(e);
  const requireMention = opts.requireMention ?? true;
  if (isMentionGated(e, channelType, botUserId, requireMention)) return undefined;

  const userId = e.user ?? "anonymous";
  const event: SlackMessageEvent = {
    id: `slack-${body.team_id ?? "?"}-${e.channel}-${e.ts}`,
    platform: "slack",
    sender: { id: userId },
    channel: {
      id: e.channel,
      type: channelType,
      ...(channelType === "thread" && e.thread_ts !== undefined ? { topicId: e.thread_ts } : {}),
    },
    text: e.text ?? "",
    receivedAt: Math.floor(Number(e.ts) * 1000),
    ...addressedField(channelType, e.text, botUserId),
    slack: {
      teamId: body.team_id,
      channelId: e.channel,
      userId,
      ts: e.ts,
      ...(e.thread_ts !== undefined ? { threadTs: e.thread_ts } : {}),
      ...(e.subtype !== undefined ? { subtype: e.subtype } : {}),
      raw: body,
    },
  };
  return event;
}

/**
 * The fields of a Bolt slash-command payload this adapter reads. Bolt's own `SlashCommand` has
 * more; this keeps the normalizer testable without Bolt's types.
 */
export interface SlashCommandPayload {
  readonly command: string;
  readonly text: string;
  readonly response_url: string;
  readonly trigger_id: string;
  readonly user_id: string;
  readonly team_id?: string;
  readonly channel_id: string;
}

/**
 * Turn a slash command into a `SlackMessageEvent` whose `text` is the command and its argument
 * (`/ask what time is it`), so `GatewayRunner.command`, `commandHook` and a plain handler see it as
 * they see a typed command on Telegram. A slash command is always addressed to the app, so
 * `addressed` is `true` outside a DM; a channel id starting with `D` is a direct message.
 *
 * @throws {TypeError} when the payload lacks the command, the channel, the user or the trigger id:
 * Slack always sends them, so their absence means the payload is not a slash command.
 */
export function normalizeSlackCommand(
  payload: SlashCommandPayload,
  receivedAt: number,
): SlackMessageEvent {
  for (const field of ["command", "channel_id", "user_id", "trigger_id"] as const) {
    if (typeof payload[field] !== "string" || payload[field].length === 0) {
      throw new TypeError(`slack slash command payload has no ${field}`);
    }
  }
  const argument = (payload.text ?? "").trim();
  const isDm = payload.channel_id.startsWith("D");
  return {
    id: `slack-${payload.team_id ?? "?"}-${payload.channel_id}-command-${payload.trigger_id}`,
    platform: "slack",
    sender: { id: payload.user_id },
    channel: { id: payload.channel_id, type: isDm ? "dm" : "group" },
    text: argument.length > 0 ? `${payload.command} ${argument}` : payload.command,
    receivedAt,
    ...(isDm ? {} : { addressed: true }),
    slack: {
      teamId: payload.team_id,
      channelId: payload.channel_id,
      userId: payload.user_id,
      ts: payload.trigger_id,
      command: {
        name: payload.command,
        text: argument,
        responseUrl: payload.response_url,
        triggerId: payload.trigger_id,
      },
      raw: payload,
    },
  };
}
