/**
 * Cards on Teams: `OutboundMessage.card` as an Adaptive Card, over a fake app. The element shapes are
 * those of the types `@microsoft/teams.cards` publishes.
 */

import type { CardSpec, OutboundMessage } from "loopzero-gateway";
import { describe, expect, it, vi } from "vitest";

import { TeamsAdapter } from "../src/adapter.js";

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

async function teams() {
  const sent: unknown[] = [];
  const app = {
    initialize: vi.fn(async () => {}),
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    send: vi.fn(async (_conversationId: string, activity: unknown) => {
      sent.push(activity);
      return { id: `a${sent.length}` };
    }),
    on: vi.fn(),
  };
  const adapter = new TeamsAdapter({
    clientId: "client-1",
    clientSecret: "secret-1",
    tenantId: "tenant-1",
    __appFactory: async () => app as never,
    __tokenFetcher: async () => ({ ok: true, status: 200 }),
  });
  await adapter.connect();
  return {
    sent,
    send: (card: CardSpec, more: Partial<OutboundMessage> = {}) =>
      adapter.sendMessage({ channel: { id: "conv", type: "group" }, text: "", card, ...more }),
  };
}

const text = (value: string, style = {}) => ({
  type: "RichTextBlock",
  inlines: [{ type: "TextRun", text: value, ...style }],
});
const cell = (value: string, style = {}) => ({ type: "TableCell", items: [text(value, style)] });
const row = (...cells: unknown[]) => ({ type: "TableRow", cells });
const bold = { weight: "Bolder" };

describe("cards on Teams", () => {
  it("teams adapter renders a card as an Adaptive Card, after the text", async () => {
    const { sent, send } = await teams();

    expect(await send(report, { text: "Here it is." })).toEqual({ ok: true, messageId: "a2" });

    const columns = [{ width: 1 }, { width: 1 }];
    expect(sent).toEqual([
      { type: "message", text: "Here it is." },
      {
        type: "message",
        summary: "Sales <week>",
        attachments: [
          {
            contentType: "application/vnd.microsoft.card.adaptive",
            content: {
              $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
              type: "AdaptiveCard",
              version: "1.5",
              body: [
                text("Sales <week>", { ...bold, size: "Large" }),
                text("Two *regions* & counting"),
                {
                  type: "Table",
                  columns,
                  firstRowAsHeaders: true,
                  showGridLines: true,
                  rows: [
                    row(cell("Region", bold), cell("Total", bold)),
                    row(cell("North"), cell("10")),
                    row(cell("South-East"), cell("")),
                  ],
                },
                {
                  type: "Table",
                  columns,
                  firstRowAsHeaders: false,
                  showGridLines: false,
                  rows: [row(cell("Owner", bold), cell("Ana_B"))],
                },
                {
                  type: "RichTextBlock",
                  inlines: [
                    { type: "TextRun", text: "Orders\n" },
                    { type: "TextRun", text: "42 (+12%)", ...bold, size: "ExtraLarge" },
                  ],
                },
                { type: "Image", url: "https://img.example/a.png", altText: "Chart" },
              ],
              actions: [
                { type: "Action.OpenUrl", title: "Open", url: "https://shop.example/orders" },
              ],
            },
          },
        ],
      },
    ]);
  });

  it("refuses a card too large for a Teams message and sends nothing", async () => {
    const { sent, send } = await teams();

    const result = await send({ sections: [{ kind: "text", text: "a".repeat(50_000) }] });

    expect(result.error?.code).toBe("invalid_card");
    expect(result.error?.message).toContain("over the limit of 81920 on Teams");
    expect(sent).toEqual([]);
  });
});
