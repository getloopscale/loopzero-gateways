/**
 * Cards on Slack: `OutboundMessage.card` rendered as Block Kit blocks. The shapes and limits are the
 * ones docs.slack.dev gives for the `table`, `header`, `section`, `image` and `actions` blocks, read
 * on 2026-12-15.
 */

import type { CardSpec, OutboundMessage } from "loopzero-gateway";
import { describe, expect, it, vi } from "vitest";

import { SlackWorkspaceAdapter, type SlackWorkspaceClient } from "../src/workspace.js";

function slack() {
  const posted: Record<string, unknown>[] = [];
  const client: SlackWorkspaceClient = {
    auth: { test: vi.fn(async () => ({ user_id: "UBOT", team_id: "T1" })) },
    chat: {
      postMessage: vi.fn(async (args) => {
        posted.push(args);
        return { ts: `1712345678.00000${posted.length}` };
      }),
      update: vi.fn(async () => undefined),
    },
    reactions: { add: vi.fn(async () => undefined) },
  };
  const adapter = new SlackWorkspaceAdapter({ botToken: "xoxb-1", botUserId: "UBOT", client });
  const send = (card: CardSpec, more: Partial<OutboundMessage> = {}) =>
    adapter.sendMessage({ channel: { id: "C1", type: "group" }, text: "", card, ...more });
  return { adapter, posted, send };
}

const header = (text: string) => ({
  type: "rich_text",
  elements: [
    { type: "rich_text_section", elements: [{ type: "text", text, style: { bold: true } }] },
  ],
});
const cell = (text: string) => ({ type: "raw_text", text });

const sales: CardSpec = {
  title: "Sales",
  sections: [
    {
      kind: "table",
      columns: ["Region", "Total"],
      rows: [
        ["North", "10"],
        ["South", ""],
      ],
    },
  ],
};

describe("cards on Slack", () => {
  it("slack adapter renders a table card as Block Kit blocks", async () => {
    const { posted, send } = slack();

    expect(await send(sales)).toEqual({ ok: true, messageId: "1712345678.000001" });

    expect(posted).toEqual([
      {
        channel: "C1",
        // What a notification and a screen reader get, since the blocks replace it on screen.
        text: "Sales\n\nRegion: North, Total: 10\nRegion: South, Total: ",
        blocks: [
          { type: "header", text: { type: "plain_text", text: "Sales" } },
          {
            type: "table",
            rows: [
              [header("Region"), header("Total")],
              [cell("North"), cell("10")],
              [cell("South"), cell(" ")],
            ],
          },
        ],
      },
    ]);
  });

  it("draws every kind of section, after the text and before the buttons", async () => {
    const { posted, send } = slack();

    await send(
      {
        sections: [
          { kind: "text", text: "Week *50*" },
          { kind: "fields", fields: [{ label: "Owner <a>", value: "A & B" }] },
          { kind: "metric", label: "Orders", value: "42", change: "+12%" },
          { kind: "image", url: "https://img.example/a.png", alt: "Chart" },
          { kind: "link", label: "Open", url: "https://shop.example/orders" },
        ],
      },
      {
        text: "Here it is.",
        buttons: [[{ label: "Refresh", action: { kind: "callback", data: "refresh" } }]],
      },
    );

    const button = { type: "button", text: { type: "plain_text" } };
    expect(posted).toMatchObject([
      {
        text: "Here it is.",
        blocks: [
          { type: "section", text: { type: "plain_text", text: "Here it is." } },
          { type: "section", text: { type: "plain_text", text: "Week *50*" } },
          { type: "section", fields: [{ type: "mrkdwn", text: "*Owner &lt;a&gt;*\nA &amp; B" }] },
          { type: "section", fields: [{ type: "mrkdwn", text: "*Orders*\n42 (+12%)" }] },
          { type: "image", image_url: "https://img.example/a.png", alt_text: "Chart" },
          { type: "actions", elements: [{ ...button, url: "https://shop.example/orders" }] },
          { type: "actions", elements: [{ ...button, value: "refresh" }] },
        ],
      },
    ]);
  });

  it.each<[string, CardSpec, string]>([
    [
      "100 rows and a header",
      { sections: [{ kind: "table", columns: ["n"], rows: Array(100).fill(["1"]) }] },
      "section 1: the number of rows, with the header, is 101, over Slack's limit of 100",
    ],
    [
      "more than 10000 characters in tables",
      { sections: [{ kind: "table", columns: ["n"], rows: Array(2).fill(["x".repeat(5000)]) }] },
      "the number of characters in tables is 10001, over Slack's limit of 10000",
    ],
    [
      "a title over 150 characters",
      { title: "t".repeat(151), sections: [{ kind: "text", text: "a" }] },
      "the title length is 151, over Slack's limit of 150",
    ],
  ])("refuses %s as invalid_card and posts nothing", async (_name, card, problem) => {
    const { posted, send } = slack();

    const result = await send(card);

    expect(result.error).toMatchObject({ code: "invalid_card", problems: [problem] });
    expect(posted).toEqual([]);
  });

  it("counts the button rows with the blocks of the card", async () => {
    const { posted, send } = slack();
    const sections = Array(48).fill({ kind: "text", text: "a" });
    const row = [{ label: "Go", action: { kind: "callback" as const, data: "go" } }];

    expect((await send({ sections }, { buttons: [row, row, row] })).error?.code).toBe(
      "invalid_card",
    );
    expect(posted).toEqual([]);
    expect((await send({ sections }, { buttons: [row, row] })).ok).toBe(true);
  });

  it("refuses an edit that carries a card", async () => {
    const { adapter } = slack();
    const result = await adapter.editMessage("1.2", {
      channel: { id: "C1", type: "group" },
      text: "new",
      card: sales,
    });
    expect(result.error?.code).toBe("cards_unsupported");
  });
});
