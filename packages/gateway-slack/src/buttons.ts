/**
 * `OutboundMessage.buttons` as Block Kit `actions` under the message's text, and a press of one read
 * back from the `block_actions` payload Slack posts to the app's interactivity URL.
 *
 * The adapter checks the rows itself, with no request, because a caller of `sendMessage` reaches it
 * without passing through the core's check. Only types come from `loopzero-gateway`, so the adapter
 * calls nothing its declared core floor lacks.
 *
 * @public
 */

import type {
  ButtonCapability,
  OutboundButton,
  OutboundMessage,
  SendResult,
} from "loopzero-gateway";

/** The longest `value` of a Slack button. */
export const SLACK_MAX_CALLBACK_DATA = 2000;
/** The longest text of a `section` block, which carries the message's text above the buttons. */
export const SLACK_MAX_SECTION_TEXT = 3000;
/** The longest text on a button. */
const SLACK_MAX_LABEL = 75;
/** A message holds at most 50 blocks: the text's section and up to 49 rows. */
const SLACK_MAX_ROWS = 49;
/** An `actions` block holds at most 25 elements. */
const SLACK_MAX_BUTTONS_PER_ROW = 25;

/** What the Slack adapters render: URL buttons and `callback` buttons, whose press reaches the app. */
export const SLACK_BUTTONS: ButtonCapability = {
  actionKinds: ["url", "callback"],
  maxRows: SLACK_MAX_ROWS,
  maxButtonsPerRow: SLACK_MAX_BUTTONS_PER_ROW,
  maxCallbackDataBytes: SLACK_MAX_CALLBACK_DATA,
};

type SlackButtonElement = {
  readonly type: "button";
  readonly action_id: string;
  readonly text: { readonly type: "plain_text"; readonly text: string };
} & ({ readonly value: string } | { readonly url: string });

/** One Block Kit block this adapter sends. */
export type SlackBlock =
  | {
      readonly type: "section";
      readonly text: { readonly type: "mrkdwn" | "plain_text"; readonly text: string };
    }
  | { readonly type: "actions"; readonly elements: readonly SlackButtonElement[] };

function refusal(code: "buttons_unsupported" | "invalid_buttons", message: string): SendResult {
  return { ok: false, error: { code, message } };
}

function refuseLabel(button: OutboundButton, at: string): SendResult | undefined {
  if (typeof button.label !== "string" || button.label.trim() === "") {
    return refusal("invalid_buttons", `${at} has no label`);
  }
  if (button.label.length > SLACK_MAX_LABEL) {
    return refusal(
      "invalid_buttons",
      `the label of ${at} is over Slack's ${SLACK_MAX_LABEL} characters`,
    );
  }
  return undefined;
}

function refuseCallback(data: string, at: string): SendResult | undefined {
  if (data.length === 0) return refusal("invalid_buttons", `the callback data of ${at} is empty`);
  if (data.length <= SLACK_MAX_CALLBACK_DATA) return undefined;
  return refusal(
    "invalid_buttons",
    `the callback data of ${at} is over Slack's ${SLACK_MAX_CALLBACK_DATA} characters`,
  );
}

function refuseUrl(url: string, at: string): SendResult | undefined {
  try {
    new URL(url);
    return undefined;
  } catch {
    return refusal("invalid_buttons", `the URL of ${at} is not an absolute URL`);
  }
}

function refuseButton(button: OutboundButton, at: string): SendResult | undefined {
  const action = button.action;
  if (action.kind === "callback") return refuseLabel(button, at) ?? refuseCallback(action.data, at);
  if (action.kind === "url") return refuseLabel(button, at) ?? refuseUrl(action.url, at);
  return refusal(
    "buttons_unsupported",
    `the slack adapter cannot send ${at}, a ${action.kind} button`,
  );
}

function refuseRow(buttons: readonly OutboundButton[], row: number): SendResult | undefined {
  if (buttons.length === 0) return refusal("invalid_buttons", `button row ${row + 1} is empty`);
  if (buttons.length > SLACK_MAX_BUTTONS_PER_ROW) {
    return refusal(
      "invalid_buttons",
      `button row ${row + 1} has ${buttons.length} buttons, over Slack's ${SLACK_MAX_BUTTONS_PER_ROW}`,
    );
  }
  for (const [column, button] of buttons.entries()) {
    const refused = refuseButton(button, `button ${column + 1} of row ${row + 1}`);
    if (refused !== undefined) return refused;
  }
  return undefined;
}

/** The refusal of the first button Slack cannot take, or `undefined` when every row fits. */
export function refuseSlackButtons(out: OutboundMessage): SendResult | undefined {
  const rows = out.buttons;
  if (rows == null || rows.length === 0) return undefined;
  if (rows.length > SLACK_MAX_ROWS) {
    return refusal("invalid_buttons", `${rows.length} button rows, over Slack's ${SLACK_MAX_ROWS}`);
  }
  for (const [row, buttons] of rows.entries()) {
    const refused = refuseRow(buttons, row);
    if (refused !== undefined) return refused;
  }
  return undefined;
}

/** Whether `out` carries buttons to render. */
export function hasButtons(out: OutboundMessage): boolean {
  return out.buttons != null && out.buttons.length > 0;
}

/** One block per row of buttons; none when there are no buttons. */
export function buttonRows(out: OutboundMessage): SlackBlock[] {
  return (out.buttons ?? []).map(
    (buttons, row): SlackBlock => ({
      type: "actions",
      elements: buttons.map((button, column): SlackButtonElement => {
        const base = {
          type: "button" as const,
          action_id: `button-${row}-${column}`,
          text: { type: "plain_text" as const, text: button.label },
        };
        return button.action.kind === "url"
          ? { ...base, url: button.action.url }
          : { ...base, value: button.action.kind === "callback" ? button.action.data : "" };
      }),
    }),
  );
}

/** The message's text as the block above the card or the buttons. */
export function textBlock(text: string, out: OutboundMessage): SlackBlock {
  const type = out.format === "markdown" ? "mrkdwn" : "plain_text";
  return { type: "section", text: { type, text } };
}

/** A press of a `callback` button, as Slack's `block_actions` payload carries it. */
export interface SlackButtonPress {
  /** The `data` of the button pressed. */
  readonly data: string;
  /** Who pressed it. */
  readonly userId: string;
  readonly teamId?: string;
  /** Where the message with the button is. */
  readonly channelId: string;
  /** The message with the button. */
  readonly messageTs: string;
  /** The thread that message is in, when it is a reply in one. */
  readonly threadTs?: string;
  /** Where the app may answer the press for the next 30 minutes. */
  readonly responseUrl?: string;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function payloadOf(formBody: string): Record<string, unknown> | undefined {
  const raw = new URLSearchParams(formBody).get("payload");
  if (raw === null) return undefined;
  try {
    return record(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

/**
 * Reads one delivery to the app's interactivity URL, the form body as Slack posted it: a press of a
 * `callback` button, or `undefined` for anything else (another interaction, a URL button, a body
 * that is not Slack's form). It checks no signature: verify the request with the app's signing
 * secret first, as for the Events API. It never throws.
 */
export function readSlackButtonPress(formBody: string): SlackButtonPress | undefined {
  const payload = payloadOf(formBody);
  if (payload === undefined || payload.type !== "block_actions") return undefined;
  const where = placeOf(payload);
  const data = text(record(Array.isArray(payload.actions) ? payload.actions[0] : undefined)?.value);
  const userId = text(record(payload.user)?.id);
  if (data === undefined || userId === undefined || where === undefined) return undefined;
  const teamId = text(record(payload.team)?.id);
  const responseUrl = text(payload.response_url);
  return {
    data,
    userId,
    ...(teamId !== undefined ? { teamId } : {}),
    ...where,
    ...(responseUrl !== undefined ? { responseUrl } : {}),
  };
}

/** The channel, message and thread of the pressed button, or `undefined` when one is missing. */
function placeOf(
  payload: Record<string, unknown>,
): Pick<SlackButtonPress, "channelId" | "messageTs" | "threadTs"> | undefined {
  const container = record(payload.container);
  const message = record(payload.message);
  const channelId = text(record(payload.channel)?.id) ?? text(container?.channel_id);
  const messageTs = text(container?.message_ts) ?? text(message?.ts);
  if (channelId === undefined || messageTs === undefined) return undefined;
  const threadTs = text(container?.thread_ts) ?? text(message?.thread_ts);
  return { channelId, messageTs, ...(threadTs !== undefined ? { threadTs } : {}) };
}
