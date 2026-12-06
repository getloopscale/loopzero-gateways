/**
 * `OutboundMessage.buttons` as Telegram's `reply_markup.inline_keyboard` (issue #4).
 *
 * The adapter checks the rows itself, with no request, because a caller of `sendMessage` reaches
 * it without passing through the core's check. Only types come from `loopzero-gateway`, so the
 * adapter calls nothing its declared core floor lacks.
 */

import type {
  ButtonCapability,
  OutboundButton,
  OutboundMessage,
  SendResult,
} from "loopzero-gateway";

/** Telegram's limit on `callback_data`: 1 to 64 bytes. */
export const TELEGRAM_MAX_CALLBACK_DATA_BYTES = 64;

/**
 * What this adapter renders: URL buttons, `web_app` buttons and `callback` buttons, whose press
 * reaches the app's `onButtonPress` handler. Telegram documents no row or per-row limit, so none
 * is declared.
 */
export const TELEGRAM_BUTTONS: ButtonCapability = {
  actionKinds: ["url", "web_app", "callback"],
  maxCallbackDataBytes: TELEGRAM_MAX_CALLBACK_DATA_BYTES,
};

/** One Bot API `InlineKeyboardButton`, in the three shapes this adapter sends. */
type InlineKeyboardButton =
  | { readonly text: string; readonly url: string }
  | { readonly text: string; readonly web_app: { readonly url: string } }
  | { readonly text: string; readonly callback_data: string };

/** The `reply_markup` option of a send or an edit. */
export interface InlineKeyboardMarkup {
  readonly reply_markup: { readonly inline_keyboard: InlineKeyboardButton[][] };
}

function refusal(code: "buttons_unsupported" | "invalid_buttons", message: string): SendResult {
  return { ok: false, error: { code, message } };
}

function absoluteUrl(value: unknown): URL | undefined {
  if (typeof value !== "string") return undefined;
  try {
    return new URL(value);
  } catch {
    // Not absolute: the caller names the button that carries it.
    return undefined;
  }
}

/** A URL button, or the refusal of a URL that is not absolute. */
function urlButton(label: string, url: string, at: string): InlineKeyboardButton | SendResult {
  if (absoluteUrl(url) === undefined) {
    return refusal("invalid_buttons", `the URL of ${at} is not an absolute URL`);
  }
  return { text: label, url };
}

/** A Mini App button, or the refusal of one outside a private chat or with a URL that is not HTTPS. */
function webAppButton(
  label: string,
  url: string,
  at: string,
  channelType: OutboundMessage["channel"]["type"],
): InlineKeyboardButton | SendResult {
  // Telegram answers BUTTON_TYPE_INVALID for a web_app button outside a private chat.
  if (channelType !== "dm") {
    return refusal(
      "buttons_unsupported",
      "telegram adapter sends a web_app button only in a private chat",
    );
  }
  if (absoluteUrl(url)?.protocol !== "https:") {
    return refusal("invalid_buttons", `the web_app URL of ${at} must be an absolute https: URL`);
  }
  return { text: label, web_app: { url } };
}

/** A callback button, or the refusal of data that is empty or over Telegram's limit. */
function callbackButton(
  label: string,
  data: unknown,
  at: string,
): InlineKeyboardButton | SendResult {
  if (typeof data !== "string" || data === "") {
    return refusal("invalid_buttons", `the callback data of ${at} is empty`);
  }
  const bytes = new TextEncoder().encode(data).length;
  if (bytes > TELEGRAM_MAX_CALLBACK_DATA_BYTES) {
    return refusal(
      "invalid_buttons",
      `the callback data of ${at} is ${bytes} bytes, over Telegram's ${TELEGRAM_MAX_CALLBACK_DATA_BYTES}`,
    );
  }
  return { text: label, callback_data: data };
}

/** The Bot API button for `button`, or the refusal that keeps it from being sent. */
function toInlineButton(
  button: OutboundButton,
  at: string,
  channelType: OutboundMessage["channel"]["type"],
): InlineKeyboardButton | SendResult {
  if (typeof button?.label !== "string" || button.label.trim() === "") {
    return refusal("invalid_buttons", `${at} has no label`);
  }
  const action = button.action;
  switch (action?.kind) {
    case "url":
      return urlButton(button.label, action.url, at);
    case "web_app":
      return webAppButton(button.label, action.url, at, channelType);
    case "callback":
      return callbackButton(button.label, action.data, at);
    default:
      return refusal("invalid_buttons", `${at} has no known action kind`);
  }
}

/** The keyboard row for `buttons`, row `row` (from 0), or the refusal of its first bad button. */
function keyboardRow(
  buttons: unknown,
  row: number,
  channelType: OutboundMessage["channel"]["type"],
): InlineKeyboardButton[] | SendResult {
  if (!Array.isArray(buttons) || buttons.length === 0) {
    return refusal("invalid_buttons", `button row ${row + 1} is empty`);
  }
  const line: InlineKeyboardButton[] = [];
  for (const [column, button] of (buttons as ReadonlyArray<OutboundButton>).entries()) {
    const mapped = toInlineButton(button, `button ${column + 1} of row ${row + 1}`, channelType);
    if ("ok" in mapped) return mapped;
    line.push(mapped);
  }
  return line;
}

/**
 * The `reply_markup` for `out.buttons`, `{}` when it carries none, or the refusal of the first
 * button that cannot be sent: an empty row, a blank label, a URL that is not absolute, a `web_app`
 * URL that is not HTTPS or outside a private chat, callback data that is empty or over 64 bytes,
 * or buttons together with attachments (a media group takes no keyboard).
 */
export function inlineKeyboardOf(
  out: OutboundMessage,
): InlineKeyboardMarkup | Record<string, never> | SendResult {
  const rows = out.buttons;
  if (rows == null || rows.length === 0) return {};
  if (out.attachments != null && out.attachments.length !== 0) {
    return refusal("buttons_unsupported", "telegram adapter cannot send buttons with attachments");
  }
  if (!Array.isArray(rows)) return refusal("invalid_buttons", "buttons is not a list of rows");
  const keyboard: InlineKeyboardButton[][] = [];
  for (const [row, buttons] of rows.entries()) {
    const line = keyboardRow(buttons, row, out.channel.type);
    if (!Array.isArray(line)) return line;
    keyboard.push(line);
  }
  return { reply_markup: { inline_keyboard: keyboard } };
}

/** Whether {@link inlineKeyboardOf} answered a refusal rather than options. */
export function isRefusal(
  value: InlineKeyboardMarkup | Record<string, never> | SendResult,
): value is SendResult {
  return "ok" in value;
}
