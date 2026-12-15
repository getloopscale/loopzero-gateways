/**
 * The Web API calls both Slack adapters make once a message is known to be sendable: post a text in
 * parts, replace a sent text, add a reaction. Each caller checks its own input and connection
 * first, in its own order; these only call Slack and map its errors.
 *
 * @internal
 */

import { cardPlainText, type OutboundMessage, type SendResult } from "loopzero-gateway";
import {
  buttonRows,
  hasButtons,
  SLACK_MAX_SECTION_TEXT,
  type SlackBlock,
  textBlock,
} from "./buttons.js";
import { cardBlocks, SLACK_MAX_BLOCKS, type SlackCardBlock } from "./cards.js";
import { mapSlackError } from "./errors.js";
import { splitForSlack } from "./split.js";

/** The part of `@slack/web-api`'s `WebClient` these calls use, with the arguments they pass. */
export interface SlackChatClient {
  readonly chat: {
    postMessage(args: {
      channel: string;
      text: string;
      thread_ts?: string;
      mrkdwn?: boolean;
      username?: string;
      icon_url?: string;
      blocks?: ReadonlyArray<SlackBlock | SlackCardBlock>;
    }): Promise<{ ts?: string }>;
    update(args: { channel: string; ts: string; text: string }): Promise<unknown>;
  };
  readonly reactions: {
    add(args: { channel: string; timestamp: string; name: string }): Promise<unknown>;
  };
}

/**
 * How a message is signed in the channel: the name and picture shown on it in place of the app's.
 * Slack shows them only when the app has the `chat:write.customize` scope.
 */
export interface SlackPersona {
  readonly username: string;
  /** A public URL of a square image; Slack fetches it. */
  readonly iconUrl?: string;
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

/** The name Slack takes for a reaction given as a character, a name or a `:name:`. */
export function slackReactionName(emoji: string): string {
  const name = emoji.replace(/^:|:$/g, "");
  return SLACK_EMOJI_NAMES[name.replaceAll("️", "")] ?? name;
}

/**
 * Posts `out.text` in the parts `splitForSlack` makes, in the thread `out.channel.topicId` names,
 * signed with `persona` when one is given. Answers with the `ts` of the last part, or the first
 * refusal, after which no further part is sent.
 */
export async function postText(
  client: SlackChatClient,
  out: OutboundMessage,
  persona?: SlackPersona,
): Promise<SendResult> {
  let lastId: string | undefined;
  const parts = partsOf(out);
  for (const [at, chunk] of parts.entries()) {
    const blocks = at === parts.length - 1 ? lastPartBlocks(chunk, out) : undefined;
    try {
      const resp = await client.chat.postMessage({
        ...postTarget(out, persona),
        text: chunk === "" ? fallbackText(out) : chunk,
        ...blocks,
      });
      if (typeof resp.ts === "string") lastId = resp.ts;
    } catch (err) {
      return mapSlackError(err);
    }
  }
  return { ok: true, ...(lastId !== undefined ? { messageId: lastId } : {}) };
}

/** The text's parts; a part shown as a section block, over a card or buttons, is shorter than a message. */
function partsOf(out: OutboundMessage): string[] {
  if (out.text.length === 0) return [""];
  return hasButtons(out) || out.card != null
    ? splitForSlack(out.text, SLACK_MAX_SECTION_TEXT)
    : splitForSlack(out.text);
}

/** What a notification shows for a card sent with no text: the card as text, cut to one part. */
function fallbackText(out: OutboundMessage): string {
  return out.card != null ? cardPlainText(out.card).slice(0, SLACK_MAX_SECTION_TEXT) : "";
}

/** The blocks of the last part: its text, the card and the buttons, when there is a card or buttons. */
function lastPartBlocks(
  chunk: string,
  out: OutboundMessage,
): { blocks?: Array<SlackBlock | SlackCardBlock> } {
  if (!hasButtons(out) && out.card == null) return {};
  return {
    blocks: [
      ...(chunk !== "" ? [textBlock(chunk, out)] : []),
      ...(out.card != null ? cardBlocks(out.card) : []),
      ...buttonRows(out),
    ],
  };
}

/** `invalid_card` when the card and the button rows together are over one message's blocks. */
export function refuseBlockCount(out: OutboundMessage): SendResult | undefined {
  if (out.card == null) return undefined;
  const count = (lastPartBlocks(out.text, out).blocks ?? []).length;
  if (count <= SLACK_MAX_BLOCKS) return undefined;
  const message = `the card and the buttons take ${count} blocks, over Slack's limit of ${SLACK_MAX_BLOCKS}`;
  return { ok: false, error: { code: "invalid_card", message, problems: [message] } };
}

/** Where a part goes and how it is signed: everything `chat.postMessage` takes but the text. */
function postTarget(out: OutboundMessage, persona: SlackPersona | undefined) {
  return {
    channel: out.channel.id,
    ...(out.channel.topicId !== undefined ? { thread_ts: out.channel.topicId } : {}),
    // D281: plain | markdown only.
    ...(out.format === "markdown" ? { mrkdwn: true } : {}),
    ...(persona !== undefined ? { username: persona.username } : {}),
    ...(persona?.iconUrl !== undefined ? { icon_url: persona.iconUrl } : {}),
  };
}

/** Replaces the text of the message `messageId` with `text`, which must fit one part. */
export async function updateText(
  client: SlackChatClient,
  channelId: string,
  messageId: string,
  text: string,
): Promise<SendResult> {
  try {
    await client.chat.update({ channel: channelId, ts: messageId, text });
  } catch (err) {
    return mapSlackError(err);
  }
  return { ok: true, messageId };
}

/** Adds the reaction `emoji` to the message `messageId`. */
export async function addReaction(
  client: SlackChatClient,
  channelId: string,
  messageId: string,
  emoji: string,
): Promise<SendResult> {
  try {
    await client.reactions.add({
      channel: channelId,
      timestamp: messageId,
      name: slackReactionName(emoji),
    });
  } catch (err) {
    return mapSlackError(err);
  }
  return { ok: true, messageId };
}

/**
 * The refusal for a text that is not exactly one Slack message.
 *
 * More than one part is `edit_too_long`. No parts cannot happen today, since `splitForSlack`
 * returns at least one part for any non-empty text and empty text is refused earlier; the arm
 * keeps a later splitter that returns `[]` from editing with `undefined`.
 */
export function editPartsRefusal(partCount: number): SendResult {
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
