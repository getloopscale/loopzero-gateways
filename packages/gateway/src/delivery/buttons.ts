/**
 * How the core's two outbound builders treat `buttons` (issue #4): `GatewayRunner`'s `ctx.reply`
 * and its hook auto reply, and `DeliveryRouter.send`, carry a non-empty list of rows and refuse it,
 * before any `sendMessage`, when the adapter's `capabilities.buttons` does not cover it.
 *
 * The refusal lives here, not in each adapter, because buttons are newer than every adapter in
 * this repository: an adapter that never read the field would send the text alone and report
 * success. Refusing in the core keeps the button from being dropped in silence whichever adapter
 * receives it; a caller of `sendMessage` itself reads `capabilities.buttons` first.
 */

import type {
  BasePlatformAdapter,
  ButtonCapability,
  OutboundButton,
  OutboundButtonRows,
  OutboundMessage,
  SendResult,
} from "../adapter/base.js";

const ACTION_KINDS: ReadonlySet<string> = new Set(["url", "callback", "web_app"]);

/**
 * The non-empty `buttons` of a request, or nothing for absent, `null` or an empty list. Another
 * value without a zero length is carried on, to be refused, rather than dropped.
 *
 * @internal
 */
export function buttonsOf(buttons: OutboundButtonRows | undefined): {
  buttons?: OutboundButtonRows;
} {
  return buttons != null && buttons.length !== 0 ? { buttons } : {};
}

function refusal(code: "buttons_unsupported" | "invalid_buttons", message: string): SendResult {
  return { ok: false, error: { code, message } };
}

/** Where a button sits, as a person counts: `button 2 of row 1`. */
function place(row: number, column: number): string {
  return `button ${column + 1} of row ${row + 1}`;
}

/** The refusal for the first malformed button, or `undefined`. */
function refuseShape(button: unknown, at: string): SendResult | undefined {
  if (typeof button !== "object" || button === null)
    return refusal("invalid_buttons", `${at} is not an object`);
  const { label, action } = button as Partial<OutboundButton>;
  if (typeof label !== "string" || label.trim() === "") {
    return refusal("invalid_buttons", `${at} has no label`);
  }
  if (typeof action !== "object" || action === null || !ACTION_KINDS.has(action.kind)) {
    return refusal("invalid_buttons", `${at} has no known action kind`);
  }
  return undefined;
}

/** The refusal for the first button over a declared limit or of an undeclared kind, or `undefined`. */
function refuseAgainst(
  platform: string,
  support: ButtonCapability,
  button: OutboundButton,
  at: string,
): SendResult | undefined {
  const { action } = button;
  if (!support.actionKinds.includes(action.kind)) {
    const article = action.kind === "url" ? "a URL" : `a ${action.kind}`;
    return refusal("buttons_unsupported", `${platform} adapter cannot send ${article} button`);
  }
  if (action.kind === "callback" && support.maxCallbackDataBytes !== undefined) {
    const bytes = Buffer.byteLength(action.data, "utf8");
    if (bytes > support.maxCallbackDataBytes) {
      return refusal(
        "invalid_buttons",
        `the callback data of ${at} is ${bytes} bytes, over the ${platform} adapter's limit of ${support.maxCallbackDataBytes}`,
      );
    }
  }
  return undefined;
}

/** The refusal for row `row` (from 0), or for its first refused button, or `undefined`. */
function refuseRow(
  platform: string,
  support: ButtonCapability,
  buttonsInRow: unknown,
  row: number,
): SendResult | undefined {
  if (!Array.isArray(buttonsInRow)) {
    return refusal("invalid_buttons", `button row ${row + 1} is not a list`);
  }
  if (buttonsInRow.length === 0)
    return refusal("invalid_buttons", `button row ${row + 1} is empty`);
  if (support.maxButtonsPerRow !== undefined && buttonsInRow.length > support.maxButtonsPerRow) {
    return refusal(
      "invalid_buttons",
      `button row ${row + 1} holds ${buttonsInRow.length} buttons, over the ${platform} adapter's limit of ${support.maxButtonsPerRow}`,
    );
  }
  for (const [column, button] of (buttonsInRow as ReadonlyArray<unknown>).entries()) {
    const at = place(row, column);
    const refused =
      refuseShape(button, at) ?? refuseAgainst(platform, support, button as OutboundButton, at);
    if (refused !== undefined) return refused;
  }
  return undefined;
}

/**
 * `buttons_unsupported` when `outbound` carries buttons that `adapter` does not declare (no
 * `capabilities.buttons`, or an action kind missing from it); `invalid_buttons` when the rows are
 * malformed or over a limit the adapter declares. Otherwise `undefined`. Makes no platform call.
 *
 * Absent, `null` and empty `buttons` pass. Checks run in order: the adapter's support, the shape
 * of the rows, then each button in reading order, so the message names the first problem a person
 * reading the rows would meet.
 */
export function refuseUnsupportedButtons(
  adapter: BasePlatformAdapter,
  outbound: OutboundMessage,
): SendResult | undefined {
  const { buttons } = outbound;
  if (buttons == null || buttons.length === 0) return undefined;
  const support = adapter.capabilities.buttons;
  if (support === undefined) {
    return refusal("buttons_unsupported", `${adapter.platform} adapter cannot send buttons`);
  }
  if (!Array.isArray(buttons)) return refusal("invalid_buttons", "buttons is not a list of rows");
  if (support.maxRows !== undefined && buttons.length > support.maxRows) {
    return refusal(
      "invalid_buttons",
      `${buttons.length} button rows, over the ${adapter.platform} adapter's limit of ${support.maxRows}`,
    );
  }
  for (const [row, buttonsInRow] of buttons.entries()) {
    const refused = refuseRow(adapter.platform, support, buttonsInRow, row);
    if (refused !== undefined) return refused;
  }
  return undefined;
}
