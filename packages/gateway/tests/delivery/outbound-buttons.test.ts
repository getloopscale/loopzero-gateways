/**
 * Buttons on an outbound message: the capability an adapter declares, and the typed refusal the
 * core answers before `sendMessage` when the adapter does not render them (issue #4).
 */

import { describe, expect, it } from "vitest";

import type { ButtonCapability, OutboundButtonRows } from "../../src/adapter/base.js";
import { refuseUnsupportedButtons } from "../../src/delivery/buttons.js";
import { DeliveryRouter } from "../../src/delivery/router.js";
import { MockAdapter } from "../adapter/mock-adapter.js";

/** A mock that renders link and Mini App buttons, as the Telegram adapter does. */
class ButtonMockAdapter extends MockAdapter {
  override readonly buttonSupport: ButtonCapability = { actionKinds: ["url", "web_app"] };
}

/** A mock that renders at most two rows of two buttons, of every kind. */
class LimitedButtonMockAdapter extends MockAdapter {
  override readonly buttonSupport: ButtonCapability = {
    actionKinds: ["url", "callback", "web_app"],
    maxRows: 2,
    maxButtonsPerRow: 2,
    maxCallbackDataBytes: 8,
  };
}

const openPanel: OutboundButtonRows = [
  [{ label: "Open panel", action: { kind: "web_app", url: "https://panel.example/app" } }],
];

const dm = { id: "1", type: "dm" } as const;

function routerWith(adapter: MockAdapter): DeliveryRouter {
  const router = new DeliveryRouter();
  router.register(adapter);
  return router;
}

describe("adapter capabilities for buttons", () => {
  it("an adapter that declares nothing reports no buttons key", () => {
    expect("buttons" in new MockAdapter().capabilities).toBe(false);
  });

  it("an adapter that declares buttonSupport reports it as capabilities.buttons", () => {
    expect(new ButtonMockAdapter().capabilities.buttons).toEqual({
      actionKinds: ["url", "web_app"],
    });
  });
});

describe("DeliveryRouter.send with buttons", () => {
  it("refuses buttons with buttons_unsupported, and calls no sendMessage, when the adapter declares none", async () => {
    const adapter = new MockAdapter("telegram");
    const result = await routerWith(adapter).send({
      platform: "telegram",
      channel: dm,
      text: "Open the panel.",
      buttons: openPanel,
    });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("buttons_unsupported");
    expect(result.error?.message).toBe("telegram adapter cannot send buttons");
    expect(adapter.sendAttempts).toBe(0);
  });

  it("refuses a button kind the adapter does not declare, naming the kind", async () => {
    const adapter = new ButtonMockAdapter("telegram");
    const result = await routerWith(adapter).send({
      platform: "telegram",
      channel: dm,
      text: "Pick one.",
      buttons: [[{ label: "Yes", action: { kind: "callback", data: "yes" } }]],
    });
    expect(result.error?.code).toBe("buttons_unsupported");
    expect(result.error?.message).toBe("telegram adapter cannot send a callback button");
    expect(adapter.sendAttempts).toBe(0);
  });

  it("hands the rows to an adapter that declares them, unchanged", async () => {
    const adapter = new ButtonMockAdapter("telegram");
    const result = await routerWith(adapter).send({
      platform: "telegram",
      channel: dm,
      text: "Open the panel.",
      buttons: openPanel,
    });
    expect(result.ok).toBe(true);
    expect(adapter.sent[0]?.buttons).toBe(openPanel);
  });

  it("leaves an empty list of rows out of the outbound", async () => {
    const adapter = new MockAdapter("telegram");
    const result = await routerWith(adapter).send({
      platform: "telegram",
      channel: dm,
      text: "plain",
      buttons: [],
    });
    expect(result.ok).toBe(true);
    expect("buttons" in (adapter.sent[0] ?? {})).toBe(false);
  });
});

describe("refuseUnsupportedButtons", () => {
  const adapter = new LimitedButtonMockAdapter("telegram");
  const send = (buttons: unknown) =>
    refuseUnsupportedButtons(adapter, {
      channel: dm,
      text: "x",
      buttons: buttons as OutboundButtonRows,
    });

  it("passes absent, null and empty buttons", () => {
    expect(refuseUnsupportedButtons(adapter, { channel: dm, text: "x" })).toBeUndefined();
    expect(send(null)).toBeUndefined();
    expect(send([])).toBeUndefined();
  });

  it("refuses an empty row, a button with no label and a value that is not rows, as invalid_buttons", () => {
    expect(send([[]])?.error).toEqual({
      code: "invalid_buttons",
      message: "button row 1 is empty",
    });
    expect(
      send([[{ label: " ", action: { kind: "url", url: "https://a.example" } }]])?.error,
    ).toEqual({
      code: "invalid_buttons",
      message: "button 1 of row 1 has no label",
    });
    expect(send({})?.error?.code).toBe("invalid_buttons");
    expect(send([[{ label: "x", action: { kind: "telepathy" } }]])?.error).toEqual({
      code: "invalid_buttons",
      message: "button 1 of row 1 has no known action kind",
    });
  });

  it("refuses more rows, more buttons in a row, or longer callback data than the adapter declares", () => {
    const link = { label: "a", action: { kind: "url", url: "https://a.example" } } as const;
    expect(send([[link], [link], [link]])?.error).toEqual({
      code: "invalid_buttons",
      message: "3 button rows, over the telegram adapter's limit of 2",
    });
    expect(send([[link, link, link]])?.error).toEqual({
      code: "invalid_buttons",
      message: "button row 1 holds 3 buttons, over the telegram adapter's limit of 2",
    });
    expect(
      send([[{ label: "a", action: { kind: "callback", data: "123456789" } }]])?.error,
    ).toEqual({
      code: "invalid_buttons",
      message:
        "the callback data of button 1 of row 1 is 9 bytes, over the telegram adapter's limit of 8",
    });
  });

  it("passes rows inside every declared limit", () => {
    expect(
      send([[{ label: "a", action: { kind: "callback", data: "12345678" } }]]),
    ).toBeUndefined();
  });
});
