/**
 * TelegramAdapter buttons: rows of `OutboundMessage.buttons` sent as `reply_markup.inline_keyboard`,
 * including the `web_app` button that opens a Mini App (issue #4).
 *
 * Every platform call is a spy on the bot's own `api` object, so nothing reaches api.telegram.org.
 */

import type { OutboundButtonRows, OutboundMessage } from "loopzero-gateway";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TelegramAdapter } from "../src/adapter.js";

const DM = { id: "100", type: "dm" } as const;
const GROUP = { id: "-100200", type: "group" } as const;
const MINI_APP = "https://panel.example/webchat/telegram";

const openPanel: OutboundButtonRows = [
  [{ label: "Open panel", action: { kind: "web_app", url: MINI_APP } }],
];

describe("TelegramAdapter buttons", () => {
  let adapter: TelegramAdapter;
  let send: ReturnType<typeof vi.fn>;
  let edit: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    adapter = new TelegramAdapter({ token: "fake:token" });
    send = vi.fn(async () => ({ message_id: 7 }));
    edit = vi.fn(async () => true);
    vi.spyOn(adapter.getBot().api, "sendMessage").mockImplementation(send as never);
    vi.spyOn(adapter.getBot().api, "editMessageText").mockImplementation(edit as never);
  });

  afterEach(async () => {
    await adapter.disconnect();
    vi.restoreAllMocks();
  });

  const out = (
    buttons: OutboundButtonRows,
    extra: Partial<OutboundMessage> = {},
  ): OutboundMessage => ({
    channel: DM,
    text: "Open the panel.",
    buttons,
    ...extra,
  });

  it("declares URL, Mini App and callback buttons, with Telegram's 64-byte callback limit", () => {
    expect(adapter.capabilities.buttons).toEqual({
      actionKinds: ["url", "web_app", "callback"],
      maxCallbackDataBytes: 64,
    });
  });

  it("sends a web_app button as an inline keyboard button opening the Mini App", async () => {
    const result = await adapter.sendMessage(out(openPanel));
    expect(result).toEqual({ ok: true, messageId: "7" });
    expect(send).toHaveBeenCalledWith(100, "Open the panel.", {
      reply_markup: { inline_keyboard: [[{ text: "Open panel", web_app: { url: MINI_APP } }]] },
    });
  });

  it("sends rows of URL buttons in order, each row left to right", async () => {
    await adapter.sendMessage(
      out([
        [
          { label: "Docs", action: { kind: "url", url: "https://docs.example" } },
          { label: "Status", action: { kind: "url", url: "https://status.example" } },
        ],
        [{ label: "Panel", action: { kind: "web_app", url: MINI_APP } }],
      ]),
    );
    expect(send.mock.calls[0]?.[2]).toEqual({
      reply_markup: {
        inline_keyboard: [
          [
            { text: "Docs", url: "https://docs.example" },
            { text: "Status", url: "https://status.example" },
          ],
          [{ text: "Panel", web_app: { url: MINI_APP } }],
        ],
      },
    });
  });

  it("puts the keyboard on the last part of a text split in several messages", async () => {
    const long = `${"a".repeat(4000)}\n\n${"b".repeat(4000)}`;
    await adapter.sendMessage(out(openPanel, { text: long }));
    expect(send.mock.calls.length).toBeGreaterThan(1);
    const options = send.mock.calls.map((call) => call[2] as Record<string, unknown>);
    expect(options.slice(0, -1).every((o) => !("reply_markup" in o))).toBe(true);
    expect(options.at(-1)).toHaveProperty("reply_markup");
  });

  it("refuses a web_app button outside a private chat, with no request, since Telegram allows it only there", async () => {
    const result = await adapter.sendMessage(out(openPanel, { channel: GROUP }));
    expect(result).toEqual({
      ok: false,
      error: {
        code: "buttons_unsupported",
        message: "telegram adapter sends a web_app button only in a private chat",
      },
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses a web_app button whose URL is not HTTPS, with no request", async () => {
    const result = await adapter.sendMessage(
      out([[{ label: "Panel", action: { kind: "web_app", url: "http://panel.example/app" } }]]),
    );
    expect(result.error).toEqual({
      code: "invalid_buttons",
      message: "the web_app URL of button 1 of row 1 must be an absolute https: URL",
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses a URL button whose URL is not absolute, with no request", async () => {
    const result = await adapter.sendMessage(
      out([[{ label: "Docs", action: { kind: "url", url: "/docs" } }]]),
    );
    expect(result.error).toEqual({
      code: "invalid_buttons",
      message: "the URL of button 1 of row 1 is not an absolute URL",
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("sends a callback button with its data, in a group too", async () => {
    const result = await adapter.sendMessage(
      out([[{ label: "Stop", action: { kind: "callback", data: "stop:42" } }]], {
        channel: GROUP,
      }),
    );
    expect(result.ok).toBe(true);
    expect(send).toHaveBeenCalledWith(-100200, "Open the panel.", {
      reply_markup: { inline_keyboard: [[{ text: "Stop", callback_data: "stop:42" }]] },
    });
  });

  it("refuses callback data over 64 bytes, with no request", async () => {
    const result = await adapter.sendMessage(
      out([[{ label: "Yes", action: { kind: "callback", data: "é".repeat(33) } }]]),
    );
    expect(result.error).toEqual({
      code: "invalid_buttons",
      message: "the callback data of button 1 of row 1 is 66 bytes, over Telegram's 64",
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses buttons together with attachments, with no request", async () => {
    const result = await adapter.sendMessage(
      out(openPanel, {
        attachments: [{ kind: "image", mediaType: "image/png", data: new Uint8Array([1]) }],
      }),
    );
    expect(result.error).toEqual({
      code: "buttons_unsupported",
      message: "telegram adapter cannot send buttons with attachments",
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps the buttons of an edit, through editMessageText's reply_markup", async () => {
    const result = await adapter.editMessage("7", out(openPanel));
    expect(result).toEqual({ ok: true, messageId: "7" });
    expect(edit).toHaveBeenCalledWith(100, 7, "Open the panel.", {
      reply_markup: { inline_keyboard: [[{ text: "Open panel", web_app: { url: MINI_APP } }]] },
    });
  });

  it("sends a message with no buttons with no reply_markup", async () => {
    await adapter.sendMessage({ channel: DM, text: "plain" });
    expect(send.mock.calls[0]?.[2]).toEqual({});
  });
});
