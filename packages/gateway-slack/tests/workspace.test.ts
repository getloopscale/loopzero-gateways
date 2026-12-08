/**
 * SlackWorkspaceAdapter — one workspace of an app installed in many, over HTTP: events arrive on the
 * app's own route (the Events API), and every call is made with that workspace's bot token. The
 * client is injected, so these tests need no module mock.
 */

import type { OutboundMessage } from "loopzero-gateway";
import { describe, expect, it, vi } from "vitest";

import { splitForSlack } from "../src/split.js";
import {
  readSlackEvent,
  SlackWorkspaceAdapter,
  type SlackWorkspaceClient,
} from "../src/workspace.js";

function fakeClient(change: Partial<{ postMessage: () => Promise<{ ts?: string }> }> = {}) {
  let n = 0;
  const posted: Record<string, unknown>[] = [];
  const updated: Record<string, unknown>[] = [];
  const reacted: Record<string, unknown>[] = [];
  const client: SlackWorkspaceClient = {
    auth: { test: vi.fn(async () => ({ user_id: "UBOT", team_id: "T1" })) },
    chat: {
      postMessage: vi.fn(async (args) => {
        posted.push(args);
        if (change.postMessage) return change.postMessage();
        n += 1;
        return { ts: `1712345678.00000${n}` };
      }),
      update: vi.fn(async (args) => void updated.push(args)),
    },
    reactions: { add: vi.fn(async (args) => void reacted.push(args)) },
  };
  return { client, posted, updated, reacted };
}

const inThread = (text: string): OutboundMessage => ({
  channel: { id: "C1", type: "thread", topicId: "1712345678.000100" },
  text,
});

describe("SlackWorkspaceAdapter — sending", () => {
  it("signs a message with the persona's name and picture, in the thread, and returns its ts", async () => {
    const w = fakeClient();
    const adapter = new SlackWorkspaceAdapter({
      botToken: "xoxb-1",
      botUserId: "UBOT",
      client: w.client,
    });

    const result = await adapter.sendAs(
      { username: "Quill", iconUrl: "https://example.com/quill.png" },
      inThread("Draft ready."),
    );

    expect(result).toEqual({ ok: true, messageId: "1712345678.000001" });
    expect(w.posted).toEqual([
      {
        channel: "C1",
        text: "Draft ready.",
        thread_ts: "1712345678.000100",
        username: "Quill",
        icon_url: "https://example.com/quill.png",
      },
    ]);
  });

  it("sends as the app itself through sendMessage, with no name or picture", async () => {
    const w = fakeClient();
    const adapter = new SlackWorkspaceAdapter({
      botToken: "xoxb-1",
      botUserId: "UBOT",
      client: w.client,
    });

    await adapter.sendMessage({ channel: { id: "C1", type: "group" }, text: "hello" });

    expect(w.posted).toEqual([{ channel: "C1", text: "hello" }]);
  });

  it("splits a long text the way Slack takes it, and answers with the last part's ts", async () => {
    const w = fakeClient();
    const adapter = new SlackWorkspaceAdapter({
      botToken: "xoxb-1",
      botUserId: "UBOT",
      client: w.client,
    });
    const text = "word ".repeat(2000);
    const parts = splitForSlack(text);

    const result = await adapter.sendAs({ username: "Quill" }, inThread(text));

    expect(parts.length).toBeGreaterThan(1);
    expect(w.posted.map((p) => p.text)).toEqual(parts);
    expect(w.posted.every((p) => p.username === "Quill")).toBe(true);
    expect(result).toEqual({ ok: true, messageId: `1712345678.00000${parts.length}` });
  });

  it("returns Slack's refusal as a SendResult instead of throwing", async () => {
    const w = fakeClient({
      postMessage: async () => {
        throw Object.assign(new Error("An API error occurred: not_in_channel"), {
          data: { error: "not_in_channel" },
        });
      },
    });
    const adapter = new SlackWorkspaceAdapter({
      botToken: "xoxb-1",
      botUserId: "UBOT",
      client: w.client,
    });

    const result = await adapter.sendAs({ username: "Quill" }, inThread("hi"));

    expect(result.ok).toBe(false);
  });

  it("refuses an empty text without calling Slack", async () => {
    const w = fakeClient();
    const adapter = new SlackWorkspaceAdapter({
      botToken: "xoxb-1",
      botUserId: "UBOT",
      client: w.client,
    });

    expect(await adapter.sendAs({ username: "Quill" }, inThread(""))).toEqual({
      ok: false,
      error: { code: "empty_text", message: "text is empty" },
    });
    expect(w.posted).toEqual([]);
  });

  it("reacts by the name Slack takes, and edits a sent message", async () => {
    const w = fakeClient();
    const adapter = new SlackWorkspaceAdapter({
      botToken: "xoxb-1",
      botUserId: "UBOT",
      client: w.client,
    });

    expect(await adapter.react("C1", "1712345678.000100", "👀")).toEqual({
      ok: true,
      messageId: "1712345678.000100",
    });
    expect(await adapter.editMessage("1712345678.000001", inThread("Step 2 of 3"))).toEqual({
      ok: true,
      messageId: "1712345678.000001",
    });
    expect(w.reacted).toEqual([{ channel: "C1", timestamp: "1712345678.000100", name: "eyes" }]);
    expect(w.updated).toEqual([{ channel: "C1", ts: "1712345678.000001", text: "Step 2 of 3" }]);
  });
});

describe("SlackWorkspaceAdapter — connecting", () => {
  it("checks the token and learns the bot's id when none was given", async () => {
    const w = fakeClient();
    const adapter = new SlackWorkspaceAdapter({ botToken: "xoxb-1", client: w.client });

    expect(adapter.getBotUserId()).toBeUndefined();
    expect(await adapter.connect()).toBe(true);
    expect(adapter.getBotUserId()).toBe("UBOT");
  });

  it("answers false, without throwing, when Slack refuses the token", async () => {
    const w = fakeClient();
    w.client.auth.test = vi.fn(async () => {
      throw Object.assign(new Error("invalid_auth"), { data: { error: "invalid_auth" } });
    });
    const adapter = new SlackWorkspaceAdapter({ botToken: "xoxb-bad", client: w.client });

    expect(await adapter.connect()).toBe(false);
  });
});

const envelope = (event: Record<string, unknown>) => ({
  type: "event_callback",
  team_id: "T1",
  event_id: "Ev1",
  event,
});

describe("reading an Events API delivery", () => {
  it("turns a channel message that mentions the bot into a canonical event", () => {
    const event = readSlackEvent(
      envelope({
        type: "message",
        channel: "C1",
        channel_type: "channel",
        user: "U1",
        text: "<@UBOT> how did the launch do?",
        ts: "1712345678.000100",
      }),
      "UBOT",
    );

    expect(event?.platform).toBe("slack");
    expect(event?.text).toBe("<@UBOT> how did the launch do?");
    expect(event?.slack).toMatchObject({
      teamId: "T1",
      channelId: "C1",
      userId: "U1",
      ts: "1712345678.000100",
    });
  });

  it("keeps a thread reply that does not mention the bot, so a conversation can go on there", () => {
    const event = readSlackEvent(
      envelope({
        type: "message",
        channel: "C1",
        channel_type: "channel",
        user: "U1",
        text: "make it shorter",
        ts: "1712345678.000300",
        thread_ts: "1712345678.000100",
      }),
      "UBOT",
    );

    expect(event?.channel).toEqual({ id: "C1", type: "thread", topicId: "1712345678.000100" });
  });

  it("drops what is not a person's message for the bot", () => {
    const message = { type: "message", channel: "C1", channel_type: "channel", ts: "1.1" };

    expect(
      readSlackEvent(envelope({ ...message, user: "U1", text: "lunch?" }), "UBOT"),
    ).toBeUndefined();
    expect(
      readSlackEvent(envelope({ ...message, user: "UBOT", text: "<@UBOT> hi" }), "UBOT"),
    ).toBeUndefined();
    expect(readSlackEvent({ type: "url_verification", challenge: "x" }, "UBOT")).toBeUndefined();
    expect(readSlackEvent({ type: "event_callback", team_id: "T1" }, "UBOT")).toBeUndefined();
    expect(readSlackEvent(null, "UBOT")).toBeUndefined();
  });
});
