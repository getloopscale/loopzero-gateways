/** Cards on Discord: `OutboundMessage.card` as embeds and link buttons, over a fake channel. */

import type { CardSpec, OutboundMessage } from "loopzero-gateway";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DiscordAdapter } from "../src/adapter.js";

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

function discord() {
  const sent: unknown[] = [];
  const adapter = new DiscordAdapter({ token: "t" });
  const send = vi.fn(async (input: unknown) => {
    sent.push(input);
    return { id: `m${sent.length}` };
  });
  vi.spyOn(adapter.getBot().channels, "fetch").mockResolvedValue({ send } as never);
  return {
    sent,
    send: (card: CardSpec, more: Partial<OutboundMessage> = {}) =>
      adapter.sendMessage({ channel: { id: "c1", type: "group" }, text: "", card, ...more }),
  };
}

afterEach(() => vi.restoreAllMocks());

describe("cards on Discord", () => {
  it("discord adapter renders a card as an embed with its links as buttons", async () => {
    const { sent, send } = discord();

    expect(await send(report, { text: "Here it is." })).toEqual({ ok: true, messageId: "m1" });

    expect(sent).toEqual([
      {
        content: "Here it is.",
        embeds: [
          {
            title: "Sales \\<week\\>",
            description:
              "Two \\*regions\\* & counting\n\n" +
              "```\nRegion      Total\n----------  -----\nNorth       10\nSouth-East\n```",
            fields: [
              { name: "Owner", value: "Ana\\_B", inline: true },
              { name: "Orders", value: "42 (+12%)", inline: true },
            ],
            image: { url: "https://img.example/a.png" },
          },
        ],
        components: [
          {
            type: 1,
            components: [{ type: 2, style: 5, label: "Open", url: "https://shop.example/orders" }],
          },
        ],
      },
    ]);
  });

  it("opens another embed when a section would break the order of the card", async () => {
    const { sent, send } = discord();

    await send({
      sections: [
        { kind: "metric", label: "Orders", value: "42" },
        { kind: "text", text: "after" },
      ],
    });

    expect(sent).toMatchObject([
      { embeds: [{ fields: [{ name: "Orders" }] }, { description: "after" }] },
    ]);
  });

  it("refuses a card over Discord's 6000 characters and sends nothing", async () => {
    const { sent, send } = discord();

    const result = await send({
      sections: [
        { kind: "text", text: "a".repeat(3000) },
        { kind: "metric", label: "Orders", value: "42" },
        { kind: "text", text: "b".repeat(3000) },
      ],
    });

    expect(result.error).toMatchObject({
      code: "invalid_card",
      problems: ["the length of the whole card is 6008, over Discord's limit of 6000"],
    });
    expect(sent).toEqual([]);
  });
});
