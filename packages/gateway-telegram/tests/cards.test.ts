/** Cards on Telegram: `OutboundMessage.card` as an HTML message, or a photo with a caption. */

import type { CardSpec, OutboundMessage } from "loopzero-gateway";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TelegramAdapter } from "../src/adapter.js";

const report: CardSpec = {
  title: "Sales <week>",
  sections: [
    { kind: "text", text: "Two *regions* & counting" },
    {
      kind: "table",
      columns: ["Region", "Total"],
      rows: [
        ["North", "10"],
        ["South-East", ""],
      ],
    },
    { kind: "fields", fields: [{ label: "Owner", value: "Ana_B" }] },
    { kind: "metric", label: "Orders", value: "42", change: "+12%" },
    { kind: "image", url: "https://img.example/a.png", alt: "Chart" },
    { kind: "link", label: "Open", url: "https://shop.example/orders" },
  ],
};

function telegram() {
  const calls: unknown[][] = [];
  const adapter = new TelegramAdapter({ token: "fake:token" });
  const record =
    (method: string) =>
    async (...args: unknown[]) => {
      calls.push([method, ...args]);
      return { message_id: calls.length };
    };
  vi.spyOn(adapter.getBot().api, "sendMessage").mockImplementation(record("sendMessage") as never);
  vi.spyOn(adapter.getBot().api, "sendPhoto").mockImplementation(record("sendPhoto") as never);
  return {
    calls,
    send: (card: CardSpec, more: Partial<OutboundMessage> = {}) =>
      adapter.sendMessage({ channel: { id: "100", type: "dm" }, text: "", card, ...more }),
  };
}

afterEach(() => vi.restoreAllMocks());

const withoutImage: CardSpec = {
  ...report,
  sections: report.sections.filter((section) => section.kind !== "image"),
};
const html =
  "<b>Sales &lt;week&gt;</b>\n\nTwo *regions* &amp; counting\n\n" +
  "<pre>Region      Total\n----------  -----\nNorth       10\nSouth-East</pre>\n\n" +
  "<b>Owner:</b> Ana_B\n\nOrders\n<b>42 (+12%)</b>";
const open = { text: "Open", url: "https://shop.example/orders" };

describe("cards on Telegram", () => {
  it("telegram adapter renders a card as HTML, its links over the buttons", async () => {
    const { calls, send } = telegram();

    const result = await send(withoutImage, {
      text: "Here it is.",
      replyTo: "9",
      buttons: [[{ label: "Refresh", action: { kind: "callback", data: "refresh" } }]],
    });

    expect(result).toEqual({ ok: true, messageId: "2" });
    expect(calls).toEqual([
      ["sendMessage", 100, "Here it is.", { reply_parameters: { message_id: 9 } }],
      [
        "sendMessage",
        100,
        html,
        {
          parse_mode: "HTML",
          reply_markup: {
            inline_keyboard: [[open], [{ text: "Refresh", callback_data: "refresh" }]],
          },
        },
      ],
    ]);
  });

  it("sends a card with an image as a photo captioned by the card", async () => {
    const { calls, send } = telegram();

    await send(report, { replyTo: "9" });

    expect(calls).toEqual([
      [
        "sendPhoto",
        100,
        "https://img.example/a.png",
        {
          caption: html,
          parse_mode: "HTML",
          reply_markup: { inline_keyboard: [[open]] },
          reply_parameters: { message_id: 9 },
        },
      ],
    ]);
  });

  it.each<[string, CardSpec, string]>([
    [
      "a caption over 1024 characters",
      {
        sections: [
          { kind: "text", text: "&".repeat(1025) },
          { kind: "image", url: "https://img.example/a.png", alt: "Chart" },
        ],
      },
      "the text of the card is 1025 characters, over Telegram's limit of 1024 for a card with an image",
    ],
    [
      "a card of links alone",
      { sections: [{ kind: "link", label: "Open", url: "https://shop.example" }] },
      "Telegram needs a title or a section other than a link",
    ],
  ])("refuses %s and sends nothing", async (_name, card, problem) => {
    const { calls, send } = telegram();

    expect((await send(card)).error).toMatchObject({ code: "invalid_card", problems: [problem] });
    expect(calls).toEqual([]);
  });
});
