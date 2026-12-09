/**
 * Buttons under a Slack message: rendered as Block Kit `actions` under the text, and a press read
 * back from the `block_actions` payload Slack posts to the app's interactivity URL.
 */

import type { OutboundMessage } from "loopzero-gateway";
import { describe, expect, it, vi } from "vitest";

import { readSlackButtonPress } from "../src/buttons.js";
import { SlackWorkspaceAdapter, type SlackWorkspaceClient } from "../src/workspace.js";

function fakeClient() {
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
  return { client, posted };
}

const adapterWith = (client: SlackWorkspaceClient) =>
  new SlackWorkspaceAdapter({ botToken: "xoxb-1", botUserId: "UBOT", client });

const approval: OutboundMessage = {
  channel: { id: "C1", type: "thread", topicId: "1712345678.000100" },
  text: "Start the *crawl* of the site?",
  format: "markdown",
  buttons: [
    [
      { label: "Approve", action: { kind: "callback", data: "approval:a1:yes" } },
      { label: "Deny", action: { kind: "callback", data: "approval:a1:no" } },
    ],
    [{ label: "Open the panel", action: { kind: "url", url: "https://gtm.example/tasks" } }],
  ],
};

describe("buttons under a Slack message", () => {
  it("are declared, callback and URL buttons", () => {
    const { client } = fakeClient();
    expect(adapterWith(client).capabilities.buttons?.actionKinds).toEqual(["url", "callback"]);
  });

  it("render as actions under the text, in the thread", async () => {
    const { client, posted } = fakeClient();
    const result = await adapterWith(client).sendMessage(approval);
    expect(result).toEqual({ ok: true, messageId: "1712345678.000001" });
    expect(posted).toEqual([
      {
        channel: "C1",
        thread_ts: "1712345678.000100",
        mrkdwn: true,
        text: "Start the *crawl* of the site?",
        blocks: [
          { type: "section", text: { type: "mrkdwn", text: "Start the *crawl* of the site?" } },
          {
            type: "actions",
            elements: [
              {
                type: "button",
                action_id: "button-0-0",
                text: { type: "plain_text", text: "Approve" },
                value: "approval:a1:yes",
              },
              {
                type: "button",
                action_id: "button-0-1",
                text: { type: "plain_text", text: "Deny" },
                value: "approval:a1:no",
              },
            ],
          },
          {
            type: "actions",
            elements: [
              {
                type: "button",
                action_id: "button-1-0",
                text: { type: "plain_text", text: "Open the panel" },
                url: "https://gtm.example/tasks",
              },
            ],
          },
        ],
      },
    ]);
  });

  it("go under the last part of a long text, each part short enough for a section", async () => {
    const { client, posted } = fakeClient();
    const text = `${"a".repeat(2900)}\n\n${"b".repeat(2900)}`;
    await adapterWith(client).sendMessage({ ...approval, text, format: "plain" });
    expect(posted.map((p) => "blocks" in p)).toEqual([false, true]);
    const last = posted[1] as { blocks: { type: string; text?: { type: string; text: string } }[] };
    expect(last.blocks[0]).toEqual({
      type: "section",
      text: { type: "plain_text", text: "b".repeat(2900) },
    });
  });

  it("refuse a button kind Slack cannot render, before any call", async () => {
    const { client, posted } = fakeClient();
    const result = await adapterWith(client).sendMessage({
      ...approval,
      buttons: [[{ label: "App", action: { kind: "web_app", url: "https://gtm.example/app" } }]],
    });
    expect(result).toMatchObject({ ok: false, error: { code: "buttons_unsupported" } });
    expect(posted).toEqual([]);
  });

  it("refuse callback data over Slack's 2000 characters, before any call", async () => {
    const { client, posted } = fakeClient();
    const result = await adapterWith(client).sendMessage({
      ...approval,
      buttons: [[{ label: "Go", action: { kind: "callback", data: "x".repeat(2001) } }]],
    });
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_buttons" } });
    expect(posted).toEqual([]);
  });
});

/** A `block_actions` delivery as Slack posts it: a form with the JSON in `payload`. */
function interaction(payload: Record<string, unknown>): string {
  return new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
}

const pressed = {
  type: "block_actions",
  team: { id: "T1", domain: "acme" },
  user: { id: "U1", username: "paulo", name: "paulo" },
  channel: { id: "C1", name: "gtm" },
  container: {
    type: "message",
    message_ts: "1712345678.000200",
    channel_id: "C1",
    thread_ts: "1712345678.000100",
  },
  message: { ts: "1712345678.000200", thread_ts: "1712345678.000100", text: "Start?" },
  response_url: "https://hooks.slack.com/actions/T1/1/abc",
  actions: [
    {
      type: "button",
      action_id: "button-0-0",
      block_id: "b",
      value: "approval:a1:yes",
      action_ts: "1712345680.1",
    },
  ],
};

describe("a press of a Slack button", () => {
  it("is read with its data, who pressed it and where", () => {
    expect(readSlackButtonPress(interaction(pressed))).toEqual({
      data: "approval:a1:yes",
      userId: "U1",
      teamId: "T1",
      channelId: "C1",
      messageTs: "1712345678.000200",
      threadTs: "1712345678.000100",
      responseUrl: "https://hooks.slack.com/actions/T1/1/abc",
    });
  });

  it("is nothing for another interaction, a URL button or a body that is not a form", () => {
    expect(
      readSlackButtonPress(interaction({ ...pressed, type: "view_submission" })),
    ).toBeUndefined();
    expect(
      readSlackButtonPress(
        interaction({
          ...pressed,
          actions: [{ type: "button", action_id: "button-1-0", url: "https://x" }],
        }),
      ),
    ).toBeUndefined();
    expect(readSlackButtonPress("payload=not-json")).toBeUndefined();
    expect(readSlackButtonPress("")).toBeUndefined();
  });
});
