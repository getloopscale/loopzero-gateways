/** DiscordAdapter.sendAs and startThread — REST calls are stubbed; nothing reaches discord.com. */

import { DiscordAPIError, Routes } from "discord.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DiscordAdapter } from "../src/adapter.js";
import { PERSONA_WEBHOOK_NAME } from "../src/persona.js";

const PERSONA = { username: "Compass", avatarUrl: "https://gtm.example/api/avatars/a.png" };

type Call = { route: string; options?: { body?: unknown; query?: URLSearchParams } };

/** An adapter whose channel fetch answers `channel` and whose REST calls are recorded. */
function setup(
  channel: Record<string, unknown> | null,
  answers: { listed?: unknown[]; post?: (route: string, n: number) => unknown } = {},
) {
  const adapter = new DiscordAdapter({ token: "fake-token" });
  const bot = adapter.getBot();
  vi.spyOn(bot.channels, "fetch").mockResolvedValue(channel as never);
  const gets: Call[] = [];
  const posts: Call[] = [];
  vi.spyOn(bot.rest, "get").mockImplementation((async (
    route: string,
    options?: Call["options"],
  ) => {
    gets.push({ route, options });
    return answers.listed ?? [];
  }) as never);
  vi.spyOn(bot.rest, "post").mockImplementation((async (
    route: string,
    options?: Call["options"],
  ) => {
    posts.push({ route, options });
    if (answers.post) return answers.post(route, posts.length);
    if (route === Routes.channelWebhooks("c1")) return { id: "w1", token: "tok" };
    return { id: `m${String(posts.length)}` };
  }) as never);
  const send = vi.fn(async () => ({ id: "plain" }));
  if (channel !== null) channel.send = send;
  return { adapter, gets, posts, send };
}

const textChannel = () => ({ isDMBased: () => false, isThread: () => false });

describe("DiscordAdapter.sendAs", () => {
  afterEach(() => vi.restoreAllMocks());

  it("creates a webhook in the channel once and posts under the persona's name and picture", async () => {
    const { adapter, posts } = setup(textChannel());
    const out = { channel: { id: "c1", type: "group" as const }, text: "hello" };

    expect(await adapter.sendAs(PERSONA, out)).toEqual({ ok: true, messageId: "m2" });
    expect(await adapter.sendAs(PERSONA, out)).toEqual({ ok: true, messageId: "m3" });

    expect(posts[0]).toEqual({
      route: Routes.channelWebhooks("c1"),
      options: { body: { name: PERSONA_WEBHOOK_NAME } },
    });
    expect(posts.filter((p) => p.route === Routes.channelWebhooks("c1"))).toHaveLength(1);
    expect(posts[1]?.route).toBe(Routes.webhook("w1", "tok"));
    expect(posts[1]?.options?.body).toEqual({
      content: "hello",
      username: "Compass",
      avatar_url: PERSONA.avatarUrl,
      allowed_mentions: { parse: [] },
    });
    expect(posts[1]?.options?.query?.get("wait")).toBe("true");
    expect(posts[1]?.options?.query?.has("thread_id")).toBe(false);
  });

  it("reuses the webhook this application already has, and ignores other apps' webhooks", async () => {
    const { adapter, posts } = setup(textChannel(), {
      listed: [
        { id: "other", token: "x", application_id: "someone-else" },
        { id: "w9", token: "t9", application_id: null },
      ],
    });
    Object.defineProperty(adapter.getBot(), "application", { value: { id: null } });

    await adapter.sendAs(PERSONA, { channel: { id: "c1", type: "group" }, text: "hi" });

    expect(posts.map((p) => p.route)).toEqual([Routes.webhook("w9", "t9")]);
  });

  it("posts in a thread through the parent channel's webhook", async () => {
    const thread = { isDMBased: () => false, isThread: () => true, parentId: "c1" };
    const { adapter, posts } = setup(thread);

    await adapter.sendAs(PERSONA, { channel: { id: "t1", type: "thread" }, text: "in thread" });

    expect(posts[1]?.route).toBe(Routes.webhook("w1", "tok"));
    expect(posts[1]?.options?.query?.get("thread_id")).toBe("t1");
  });

  it("sends a direct message under the bot's own name, since a DM has no webhooks", async () => {
    const dm = { isDMBased: () => true, isThread: () => false };
    const { adapter, posts, send } = setup(dm);

    const r = await adapter.sendAs(PERSONA, { channel: { id: "d1", type: "dm" }, text: "hey" });

    expect(r).toEqual({ ok: true, messageId: "plain" });
    expect(send).toHaveBeenCalledOnce();
    expect(posts).toEqual([]);
  });

  it("makes a new webhook once when the cached one was deleted", async () => {
    const unknownWebhook = new DiscordAPIError(
      { code: 10015, message: "Unknown Webhook" },
      10015,
      404,
      "POST",
      "/webhooks/w1/tok",
      {},
    );
    let creates = 0;
    const { adapter, posts } = setup(textChannel(), {
      post: (route) => {
        if (route === Routes.channelWebhooks("c1")) {
          creates += 1;
          return { id: `w${String(creates)}`, token: "tok" };
        }
        if (route === Routes.webhook("w1", "tok") && creates === 1) throw unknownWebhook;
        return { id: "sent" };
      },
    });
    const out = { channel: { id: "c1", type: "group" as const }, text: "x" };

    expect(await adapter.sendAs(PERSONA, out)).toEqual({ ok: true, messageId: "sent" });
    expect(creates).toBe(2);
    expect(posts.at(-1)?.route).toBe(Routes.webhook("w2", "tok"));
  });

  it("names a missing Manage Webhooks permission", async () => {
    const denied = new DiscordAPIError(
      { code: 50013, message: "Missing Permissions" },
      50013,
      403,
      "POST",
      "/channels/c1/webhooks",
      {},
    );
    const { adapter } = setup(textChannel(), {
      post: () => {
        throw denied;
      },
    });

    const r = await adapter.sendAs(PERSONA, { channel: { id: "c1", type: "group" }, text: "x" });

    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe("permission_denied");
  });

  it("refuses an empty text with no request", async () => {
    const { adapter, posts } = setup(textChannel());
    const r = await adapter.sendAs(PERSONA, { channel: { id: "c1", type: "group" }, text: "" });
    expect(r.error?.code).toBe("empty_text");
    expect(posts).toEqual([]);
  });
});

describe("DiscordAdapter.startThread", () => {
  afterEach(() => vi.restoreAllMocks());

  it("starts a thread on the message, with the name cut to 100 characters", async () => {
    const { adapter, posts } = setup(textChannel(), { post: () => ({ id: "th1" }) });

    const r = await adapter.startThread("c1", "m1", `  ${"a".repeat(120)}  `);

    expect(r).toEqual({ ok: true, threadId: "th1" });
    expect(posts[0]).toEqual({
      route: Routes.threads("c1", "m1"),
      options: { body: { name: "a".repeat(100), auto_archive_duration: 1440 } },
    });
  });

  it("refuses an empty name with no request", async () => {
    const { adapter, posts } = setup(textChannel());
    const r = await adapter.startThread("c1", "m1", "   ");
    expect(r.ok).toBe(false);
    expect(posts).toEqual([]);
  });
});
