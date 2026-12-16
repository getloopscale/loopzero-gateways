import type { MessageEvent, OutboundMessage } from "loopzero-gateway";
import { describe, expect, it, vi } from "vitest";

import { MattermostAdapter, parsePostFromWS } from "../src/adapter.js";
import type { MattermostClientHandle, WSMessage } from "../src/client.js";
import { ConfigurationError } from "../src/errors.js";
import { postToMessageEvent } from "../src/normalize.js";
import type { MattermostChannel, MattermostPost, MattermostUser } from "../src/types.js";

interface MockHandle extends MattermostClientHandle {
  posts: Array<{ channel_id: string; message: string; root_id?: string }>;
  emitted: Array<(msg: WSMessage) => void>;
  closed: number;
  failCreatePostWith?: { status_code: number; message: string };
}

function makeMockHandle(opts?: {
  botUserId?: string;
  botUsername?: string;
  channels?: Record<string, MattermostChannel>;
}): MockHandle {
  const posts: Array<{ channel_id: string; message: string; root_id?: string }> = [];
  const emitted: Array<(msg: WSMessage) => void> = [];
  const channels = opts?.channels ?? {};
  const handle = {
    botUserId: opts?.botUserId ?? "u-bot",
    botUsername: opts?.botUsername ?? "loopzero",
    channelCache: new Map<string, MattermostChannel>(),
    posts,
    emitted,
    closed: 0,
    failCreatePostWith: undefined as { status_code: number; message: string } | undefined,
    client: {
      setUrl: () => undefined,
      setToken: () => undefined,
      async getMe(): Promise<MattermostUser> {
        return { id: handle.botUserId, username: handle.botUsername };
      },
      async getChannel(channelId: string): Promise<MattermostChannel> {
        const ch = channels[channelId];
        if (ch === undefined) throw new Error("channel not found");
        return ch;
      },
      async createPost(post: {
        channel_id: string;
        message: string;
        root_id?: string;
      }): Promise<MattermostPost> {
        if (handle.failCreatePostWith !== undefined) {
          const e = handle.failCreatePostWith;
          throw Object.assign(new Error(e.message), { status_code: e.status_code });
        }
        posts.push(post);
        return {
          id: `post-${posts.length}`,
          user_id: handle.botUserId,
          channel_id: post.channel_id,
          root_id: post.root_id ?? "",
          message: post.message,
          create_at: Date.now(),
        };
      },
    },
    ws: {
      initialize: () => undefined,
      addMessageListener: (l: (msg: WSMessage) => void) => {
        emitted.push(l);
      },
      removeMessageListener: (l: (msg: WSMessage) => void) => {
        const idx = emitted.indexOf(l);
        if (idx >= 0) emitted.splice(idx, 1);
      },
      close: () => {
        handle.closed += 1;
      },
    },
  } as unknown as MockHandle;
  return handle;
}

function installMockHandle(adapter: MattermostAdapter, handle: MockHandle): void {
  // Bypass real connect — inject the mock + flip connected flag + attach listener.
  (adapter as unknown as { handle: MockHandle }).handle = handle;
  (adapter as unknown as { connected: boolean }).connected = true;
  // Subclass private — replay the same listener installation the real `connect` would do.
  (adapter as unknown as { attachWsListener: () => void }).attachWsListener();
}

describe("MattermostAdapter constructor", () => {
  // Both fields raise the SAME ConfigurationError from the same constructor, so checking the type
  // alone stays green if it reports the wrong one — and the field name is the whole diagnostic. The
  // separate "carries actionable code" case is folded in: it re-ran the accessToken path the second
  // case covers, and left `base_url_required` unverified by anything.
  const configErrorCode = (fn: () => unknown): string => {
    try {
      fn();
    } catch (err) {
      expect(err, "threw something that is not a ConfigurationError").toBeInstanceOf(
        ConfigurationError,
      );
      return (err as ConfigurationError).code;
    }
    throw new Error("expected a ConfigurationError, nothing was thrown");
  };

  it("throws on empty baseUrl", () => {
    expect(configErrorCode(() => new MattermostAdapter({ baseUrl: "", accessToken: "tok" }))).toBe(
      "base_url_required",
    );
  });

  it("throws on empty accessToken (D401)", () => {
    expect(
      configErrorCode(
        () => new MattermostAdapter({ baseUrl: "https://mm.acme.com", accessToken: "" }),
      ),
    ).toBe("access_token_required");
  });
});

describe("MattermostAdapter.sendMessage", () => {
  it("rejects empty text", async () => {
    const adapter = new MattermostAdapter({ baseUrl: "https://x.com", accessToken: "tok" });
    installMockHandle(adapter, makeMockHandle());
    const result = await adapter.sendMessage({
      channel: { id: "c-1", type: "dm" },
      text: "",
    });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("empty_text");
  });

  it("returns not_connected when adapter never connected", async () => {
    const adapter = new MattermostAdapter({ baseUrl: "https://x.com", accessToken: "tok" });
    const result = await adapter.sendMessage({
      channel: { id: "c-1", type: "dm" },
      text: "hi",
    });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("not_connected");
  });

  it("DM send does NOT set root_id", async () => {
    const adapter = new MattermostAdapter({ baseUrl: "https://x.com", accessToken: "tok" });
    const handle = makeMockHandle();
    installMockHandle(adapter, handle);
    await adapter.sendMessage({
      channel: { id: "c-1", type: "dm" },
      text: "hi",
    } satisfies OutboundMessage);
    expect(handle.posts[0]).toEqual({ channel_id: "c-1", message: "hi" });
  });

  it("Thread send sets root_id from topicId (D399)", async () => {
    const adapter = new MattermostAdapter({ baseUrl: "https://x.com", accessToken: "tok" });
    const handle = makeMockHandle();
    installMockHandle(adapter, handle);
    await adapter.sendMessage({
      channel: { id: "c-1", type: "thread", topicId: "root-7" },
      text: "reply",
    } satisfies OutboundMessage);
    expect(handle.posts[0]).toEqual({ channel_id: "c-1", message: "reply", root_id: "root-7" });
  });

  it("returns permission_denied on 403 (EC-9)", async () => {
    const adapter = new MattermostAdapter({ baseUrl: "https://x.com", accessToken: "tok" });
    const handle = makeMockHandle();
    handle.failCreatePostWith = { status_code: 403, message: "no permission" };
    installMockHandle(adapter, handle);
    const result = await adapter.sendMessage({
      channel: { id: "c-priv", type: "group" },
      text: "hi",
    });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("permission_denied");
  });

  it("returns rate_limit on 429", async () => {
    const adapter = new MattermostAdapter({ baseUrl: "https://x.com", accessToken: "tok" });
    const handle = makeMockHandle();
    handle.failCreatePostWith = { status_code: 429, message: "slow down" };
    installMockHandle(adapter, handle);
    const result = await adapter.sendMessage({
      channel: { id: "c-1", type: "dm" },
      text: "hi",
    });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("rate_limit");
  });
});

describe("MattermostAdapter inbound dispatch", () => {
  function makeWSPostedMessage(post: Partial<MattermostPost>, sender_name = "@alice"): WSMessage {
    return {
      event: "posted",
      data: {
        post: JSON.stringify({
          id: "p1",
          user_id: "u-alice",
          channel_id: "c-dm",
          root_id: "",
          message: "hi @loopzero",
          create_at: 1700000000,
          ...post,
        } satisfies MattermostPost),
        sender_name,
      },
    };
  }

  it("dispatches inbound DM event to handler", async () => {
    const adapter = new MattermostAdapter({ baseUrl: "https://x.com", accessToken: "tok" });
    const handle = makeMockHandle({
      channels: { "c-dm": { id: "c-dm", team_id: "t-1", type: "D" } },
    });
    installMockHandle(adapter, handle);
    const received: MessageEvent[] = [];
    adapter.onInbound(async (ev) => {
      received.push(ev);
    });
    // Drive the WS listener directly.
    const listener = handle.emitted[0];
    expect(listener).toBeDefined();
    listener?.(makeWSPostedMessage({ channel_id: "c-dm" }));
    await new Promise((r) => setTimeout(r, 5));
    expect(received).toHaveLength(1);
    expect(received[0]?.platform).toBe("mattermost");
    if (received[0]?.platform === "mattermost") {
      expect(received[0].channel.type).toBe("dm");
    }
  });

  it("takes an unmentioned reply in a thread of a direct message", async () => {
    const adapter = new MattermostAdapter({ baseUrl: "https://x.com", accessToken: "tok" });
    const channel = { id: "c-dm", team_id: "t-1", type: "D" };
    const handle = makeMockHandle({ channels: { "c-dm": channel } });
    installMockHandle(adapter, handle);
    const received: MessageEvent[] = [];
    adapter.onInbound(async (ev) => {
      received.push(ev);
    });
    const posted = makeWSPostedMessage({ root_id: "p0", message: "and then?" });

    handle.emitted[0]?.(posted);
    await vi.waitFor(() => expect(received).toHaveLength(1));
    const post = parsePostFromWS(posted);
    if (post === undefined) throw new Error("not parsed");
    await adapter.deliver(postToMessageEvent(post, channel, "alice"));

    expect(received).toHaveLength(2);
    for (const event of received) {
      expect(event.channel).toEqual({ id: "c-dm", type: "thread", topicId: "p0" });
      expect(event.addressed).toBeUndefined();
    }
  });

  it("reads who a post mentions from the list beside it", () => {
    const { data, event } = makeWSPostedMessage({ message: "hi all" });
    const mentions = (listed: unknown) =>
      parsePostFromWS({ event, data: { ...data, mentions: listed } } as WSMessage)?.metadata
        ?.mentions;

    expect(mentions('["u-bot","u-ana"]')).toEqual(["u-bot", "u-ana"]);
    expect(mentions("not json")).toBeUndefined();
    expect(mentions(undefined)).toBeUndefined();
  });

  it("hands the handler a post's audio file as event.audio, not among files", async () => {
    const adapter = new MattermostAdapter({ baseUrl: "https://x.com", accessToken: "tok" });
    const handle = makeMockHandle({
      channels: { "c-dm": { id: "c-dm", team_id: "t-1", type: "D" } },
    });
    installMockHandle(adapter, handle);
    const received: MessageEvent[] = [];
    adapter.onInbound(async (ev) => {
      received.push(ev);
    });
    handle.emitted[0]?.(
      makeWSPostedMessage({
        channel_id: "c-dm",
        metadata: {
          files: [
            { id: "f-voice", name: "voice.ogg", mime_type: "audio/ogg", size: 3 },
            { id: "f-doc", name: "notes.pdf", mime_type: "application/pdf", size: 9 },
          ],
        },
      }),
    );
    await new Promise((r) => setTimeout(r, 5));
    expect(received).toHaveLength(1);
    expect(received[0]?.audio).toMatchObject({ mediaType: "audio/ogg", size: 3 });
    expect(received[0]?.files?.map((file) => file.filename)).toEqual(["notes.pdf"]);
  });

  it("EC-2: ignores @loopzero_dept in a channel for a 'loopzero' bot", async () => {
    const adapter = new MattermostAdapter({ baseUrl: "https://x.com", accessToken: "tok" });
    const handle = makeMockHandle({
      channels: { "c-open": { id: "c-open", team_id: "t-1", type: "O" } },
    });
    installMockHandle(adapter, handle);
    const received: MessageEvent[] = [];
    adapter.onInbound(async (ev) => {
      received.push(ev);
    });
    const listener = handle.emitted[0];
    listener?.(
      makeWSPostedMessage({
        channel_id: "c-open",
        message: "@loopzero_dept please review",
      }),
    );
    await new Promise((r) => setTimeout(r, 5));
    expect(received).toHaveLength(0);
  });

  it("respects metadata.mentions priority (D403)", async () => {
    const adapter = new MattermostAdapter({ baseUrl: "https://x.com", accessToken: "tok" });
    const handle = makeMockHandle({
      channels: { "c-open": { id: "c-open", team_id: "t-1", type: "O" } },
    });
    installMockHandle(adapter, handle);
    const received: MessageEvent[] = [];
    adapter.onInbound(async (ev) => {
      received.push(ev);
    });
    const listener = handle.emitted[0];
    listener?.(
      makeWSPostedMessage({
        channel_id: "c-open",
        message: "fyi everyone please review",
        metadata: { mentions: ["u-bot"] },
      }),
    );
    await new Promise((r) => setTimeout(r, 5));
    expect(received).toHaveLength(1);
  });

  it("ignores bot's own posts (loop guard)", async () => {
    const adapter = new MattermostAdapter({ baseUrl: "https://x.com", accessToken: "tok" });
    const handle = makeMockHandle({
      channels: { "c-dm": { id: "c-dm", team_id: "t-1", type: "D" } },
    });
    installMockHandle(adapter, handle);
    const received: MessageEvent[] = [];
    adapter.onInbound(async (ev) => {
      received.push(ev);
    });
    const listener = handle.emitted[0];
    listener?.(makeWSPostedMessage({ user_id: "u-bot", channel_id: "c-dm" }));
    await new Promise((r) => setTimeout(r, 5));
    expect(received).toHaveLength(0);
  });

  it("EC-H: onInbound replaces previous handler", async () => {
    const adapter = new MattermostAdapter({ baseUrl: "https://x.com", accessToken: "tok" });
    const handle = makeMockHandle({
      channels: { "c-dm": { id: "c-dm", team_id: "t-1", type: "D" } },
    });
    installMockHandle(adapter, handle);
    const a = vi.fn(async () => undefined);
    const b = vi.fn(async () => undefined);
    adapter.onInbound(a);
    adapter.onInbound(b);
    const listener = handle.emitted[0];
    listener?.(makeWSPostedMessage({ channel_id: "c-dm" }));
    await new Promise((r) => setTimeout(r, 5));
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);
  });

  it("handler throw is isolated (no rethrow)", async () => {
    const adapter = new MattermostAdapter({ baseUrl: "https://x.com", accessToken: "tok" });
    const handle = makeMockHandle({
      channels: { "c-dm": { id: "c-dm", team_id: "t-1", type: "D" } },
    });
    installMockHandle(adapter, handle);
    adapter.onInbound(async () => {
      throw new Error("handler boom");
    });
    const listener = handle.emitted[0];
    expect(() => listener?.(makeWSPostedMessage({ channel_id: "c-dm" }))).not.toThrow();
    await new Promise((r) => setTimeout(r, 5));
  });

  it("requireMention=false allows respond to channel post without mention", async () => {
    const adapter = new MattermostAdapter({
      baseUrl: "https://x.com",
      accessToken: "tok",
      requireMention: false,
    });
    const handle = makeMockHandle({
      channels: { "c-open": { id: "c-open", team_id: "t-1", type: "O" } },
    });
    installMockHandle(adapter, handle);
    const received: MessageEvent[] = [];
    adapter.onInbound(async (ev) => {
      received.push(ev);
    });
    const listener = handle.emitted[0];
    listener?.(
      makeWSPostedMessage({
        channel_id: "c-open",
        message: "just a thought (no mention)",
      }),
    );
    await new Promise((r) => setTimeout(r, 5));
    expect(received).toHaveLength(1);
  });
});

describe("parsePostFromWS", () => {
  it("returns undefined when data.post is missing", () => {
    expect(parsePostFromWS({ event: "posted", data: {} })).toBeUndefined();
  });

  it("returns undefined when data.post is malformed JSON", () => {
    expect(parsePostFromWS({ event: "posted", data: { post: "{not-json" } })).toBeUndefined();
  });

  it("returns undefined when required fields missing", () => {
    expect(
      parsePostFromWS({
        event: "posted",
        data: { post: JSON.stringify({ id: "p1" }) },
      }),
    ).toBeUndefined();
  });

  it("parses well-formed post", () => {
    const post = parsePostFromWS({
      event: "posted",
      data: {
        post: JSON.stringify({
          id: "p1",
          user_id: "u",
          channel_id: "c",
          root_id: "",
          message: "hi",
          create_at: 0,
        }),
      },
    });
    expect(post?.id).toBe("p1");
  });
});

describe("MattermostAdapter lifecycle", () => {
  it("disconnect() is idempotent + closes WS once", async () => {
    const adapter = new MattermostAdapter({ baseUrl: "https://x.com", accessToken: "tok" });
    const handle = makeMockHandle();
    installMockHandle(adapter, handle);
    await adapter.disconnect();
    await adapter.disconnect();
    expect(handle.closed).toBe(1);
  });

  it("getClient returns the underlying handle (escape hatch)", () => {
    const adapter = new MattermostAdapter({ baseUrl: "https://x.com", accessToken: "tok" });
    const handle = makeMockHandle();
    installMockHandle(adapter, handle);
    expect(adapter.getClient()).toBe(handle);
  });
});

describe("MattermostAdapter — the format the caller declared", () => {
  /**
   * Mattermost renders markdown natively, so `format: "markdown"` needs nothing sent. The
   * interesting case is the opposite one: a caller declaring `plain` is saying the text is
   * NOT markup, and sending it raw makes a user's literal `*asterisks*` render as italic.
   *
   * That is why "the platform has no flag" is not the same as "the field does nothing here".
   */
  it("escapes markdown characters when the caller declares plain", async () => {
    const handle = makeMockHandle();
    const adapter = new MattermostAdapter({ baseUrl: "https://mm.acme.com", accessToken: "tok" });
    installMockHandle(adapter, handle);

    await adapter.sendMessage({
      channel: { id: "chan-1", type: "group" },
      text: "literal *asterisks* and _underscores_",
      format: "plain",
    });

    expect(handle.posts[0]?.message).toBe("literal \\*asterisks\\* and \\_underscores\\_");
  });

  it("sends markdown untouched, because the platform parses it natively", async () => {
    const handle = makeMockHandle();
    const adapter = new MattermostAdapter({ baseUrl: "https://mm.acme.com", accessToken: "tok" });
    installMockHandle(adapter, handle);

    await adapter.sendMessage({
      channel: { id: "chan-1", type: "group" },
      text: "**bold**",
      format: "markdown",
    });

    expect(handle.posts[0]?.message).toBe("**bold**");
  });

  it("sends a plain text whose escaped body passes the post cap as posts that each fit", async () => {
    // 8000 copies of `*a` are 16000 characters, one part for the splitter, and 24000 once
    // escaped. Sent as one post, the server refuses it with a 400 after the request. Split again
    // inside the 8000-character half window, it goes out as two posts of 12000 characters.
    const handle = makeMockHandle();
    const adapter = new MattermostAdapter({ baseUrl: "https://mm.acme.com", accessToken: "tok" });
    installMockHandle(adapter, handle);

    const result = await adapter.sendMessage({
      channel: { id: "chan-1", type: "group" },
      text: "*a".repeat(8000),
      format: "plain",
    });

    expect(result.ok).toBe(true);
    const messages = handle.posts.map((post) => post.message);
    expect(messages.length).toBe(2);
    for (const message of messages) expect(message.length).toBeLessThanOrEqual(16_383);
    expect(messages.join("")).toBe("\\*a".repeat(8000));
  });
});

describe("MattermostAdapter.deliver — the requireMention gate", () => {
  const post: MattermostPost = {
    id: "p9",
    user_id: "u-alice",
    channel_id: "c-open",
    root_id: "",
    message: "no mention here",
    create_at: 1700000000,
  };
  const channels = { "c-open": { id: "c-open", team_id: "t-1", type: "O" } };
  async function run(p: MattermostPost, requireMention?: boolean) {
    const adapter = new MattermostAdapter({
      baseUrl: "https://x.com",
      accessToken: "tok",
      ...(requireMention === undefined ? {} : { requireMention }),
    });
    installMockHandle(adapter, makeMockHandle({ channels }));
    const seen: MessageEvent[] = [];
    adapter.onInbound(async (e) => {
      seen.push(e);
    });
    const event = postToMessageEvent(p, channels["c-open"], "alice");
    await adapter.deliver(event);
    return seen;
  }

  it("drops an unmentioned channel post", async () => {
    expect(await run(post)).toHaveLength(0);
  });
  it("delivers a mentioned post", async () => {
    expect(await run({ ...post, message: "hi @loopzero" })).toHaveLength(1);
  });
  it("delivers everything when requireMention is false", async () => {
    expect(await run(post, false)).toHaveLength(1);
  });
  it("marks addressed true and false with requireMention off", async () => {
    const [yes] = await run({ ...post, message: "hi @loopzero" }, false);
    const [no] = await run(post, false);
    expect(yes?.addressed).toBe(true);
    expect(no?.addressed).toBe(false);
  });
});
