/**
 * `RaftAdapter` against a fake Raft CLI: the bridge it starts, the loopback wake endpoint the
 * bridge calls, and the `message send` a reply runs.
 *
 * The request shapes are the documented ones (see `src/wake-server.ts` and `src/send.ts` for the
 * sources and the date they were read). The endpoint is a real HTTP server on 127.0.0.1; only the
 * CLI process is faked.
 */

import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import {
  createMemoryDeliveryLedger,
  type DeliveryLedger,
  GatewayRunner,
  type MessageEvent,
  type OutboundMessage,
} from "loopzero-gateway";
import { afterEach, describe, expect, it } from "vitest";

import { RaftAdapter, type RaftChild, type RaftSpawn } from "../src/index.js";

class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  stdin = new PassThrough();
  written = "";
  signals: (NodeJS.Signals | undefined)[] = [];
  constructor() {
    super();
    this.stdin.on("data", (c: Buffer) => {
      this.written += c.toString();
    });
  }
  kill(signal?: NodeJS.Signals): boolean {
    this.signals.push(signal);
    setImmediate(() => this.emit("close", null));
    return true;
  }
}

interface Spawned {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly child: FakeChild;
}

/** How the fake `raft message send` ends: its exit code and what it prints. */
interface SendScript {
  readonly exit: number;
  readonly stdout?: string;
  readonly stderr?: string;
}

function harness(
  options: {
    profile?: string;
    expectedAgentId?: string;
    /** How each `raft message send` ends, in order; the last one repeats. */
    send?: SendScript | SendScript[];
    /** What the fake `raft message resolve` prints; absent, it fails. */
    resolve?: SendScript;
    /** Where wake ids are claimed; absent, the adapter's own in-memory ledger. */
    wakes?: DeliveryLedger;
  } = {},
  now: () => number = Date.now,
) {
  const spawned: Spawned[] = [];
  const spawn: RaftSpawn = (command, args, { env }) => {
    const child = new FakeChild();
    spawned.push({ command, args, env, child });
    setImmediate(() => child.emit("spawn"));
    if (args.includes("resolve")) {
      const script = options.resolve ?? { exit: 1, stderr: "Error: message not found" };
      setImmediate(() => {
        if (script.stdout !== undefined) child.stdout.write(script.stdout);
        if (script.stderr !== undefined) child.stderr.write(script.stderr);
        setImmediate(() => child.emit("close", script.exit));
      });
    }
    if (args.includes("send")) {
      const scripts = [options.send ?? { exit: 0, stdout: "{}" }].flat();
      const sends = spawned.filter((s) => s.args.includes("send")).length;
      const script = scripts[Math.min(sends - 1, scripts.length - 1)] as SendScript;
      child.stdin.on("finish", () =>
        setImmediate(() => {
          if (script.stdout !== undefined) child.stdout.write(script.stdout);
          if (script.stderr !== undefined) child.stderr.write(script.stderr);
          setImmediate(() => child.emit("close", script.exit));
        }),
      );
    }
    return child as unknown as RaftChild;
  };
  const adapter = new RaftAdapter({
    spawn,
    now,
    holdRetryDelayMs: 1,
    ...(options.profile === undefined ? {} : { profile: options.profile }),
    ...(options.expectedAgentId === undefined ? {} : { expectedAgentId: options.expectedAgentId }),
    ...(options.wakes === undefined ? {} : { wakes: options.wakes }),
  });
  const bridge = (): Spawned => {
    const found = spawned.find((s) => s.args.includes("bridge"));
    if (found === undefined) throw new Error("no bridge was spawned");
    return found;
  };
  const endpoint = (): string => {
    const args = bridge().args;
    return args[args.indexOf("--wake-channel-endpoint") + 1] as string;
  };
  const token = (): string => bridge().env.RAFT_CHANNEL_TOKEN as string;
  const post = (
    body: unknown,
    headers: Record<string, string> = { "x-raft-bridge-token": token() },
  ) =>
    fetch(endpoint(), {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  return { adapter, spawned, bridge, endpoint, token, post };
}

/** Resolve once `condition` holds; fail naming `what` after two seconds. */
async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 2000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`never happened: ${what}`);
    await new Promise((r) => setImmediate(r));
  }
}
const dm = (id: string, text = "hello"): OutboundMessage => ({
  channel: { id, type: "dm" },
  text,
});

let open: RaftAdapter[] = [];
afterEach(async () => {
  await Promise.all(open.map((a) => a.disconnect()));
  open = [];
});

async function connected(h: ReturnType<typeof harness>) {
  open.push(h.adapter);
  expect(await h.adapter.connect()).toBe(true);
  return h;
}

describe("RaftAdapter bridge", () => {
  it("starts raft agent bridge with the wake-channel adapter, the loopback endpoint and a token in RAFT_CHANNEL_TOKEN", async () => {
    const h = await connected(harness({ profile: "support-agent", expectedAgentId: "agt_42" }));
    const { command, args, env } = h.bridge();
    expect(command).toBe("raft");
    expect(args).toEqual([
      "--profile",
      "support-agent",
      "agent",
      "bridge",
      "--expected-agent",
      "agt_42",
      "--wake-adapter",
      "wake-channel",
      "--wake-channel-endpoint",
      h.endpoint(),
    ]);
    expect(h.endpoint()).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/wake$/);
    expect(env.RAFT_CHANNEL_TOKEN).toMatch(/^[0-9a-f]{64}$/);
  });

  it("leaves --profile out when no profile is configured, so the CLI reads RAFT_PROFILE", async () => {
    const h = await connected(harness());
    expect(h.bridge().args.slice(0, 2)).toEqual(["agent", "bridge"]);
  });

  it("gives each connection a different token", async () => {
    const h = await connected(harness());
    const first = h.token();
    await h.adapter.disconnect();
    expect(await h.adapter.connect()).toBe(true);
    const second = h.spawned.filter((s) => s.args.includes("bridge"))[1]?.env.RAFT_CHANNEL_TOKEN;
    expect(second).toMatch(/^[0-9a-f]{64}$/);
    expect(second).not.toBe(first);
  });

  it("answers connect() false when the CLI cannot be run, and closes the endpoint", async () => {
    let endpoint = "";
    const spawn: RaftSpawn = (_command, args) => {
      const child = new FakeChild();
      endpoint = args[args.indexOf("--wake-channel-endpoint") + 1] as string;
      setImmediate(() => child.emit("error", new Error("spawn raft ENOENT")));
      return child as unknown as RaftChild;
    };
    const adapter = new RaftAdapter({ spawn });
    expect(await adapter.connect()).toBe(false);
    await expect(fetch(endpoint, { method: "POST", body: "{}" })).rejects.toThrow();
  });

  it("is disconnected, with the endpoint closed, once the bridge exits", async () => {
    const h = await connected(harness());
    const endpoint = h.endpoint();
    h.bridge().child.emit("close", 1);
    expect((await h.adapter.sendMessage(dm("#general"))).error?.code).toBe("not_connected");
    await expect(fetch(endpoint, { method: "POST", body: "{}" })).rejects.toThrow();
  });

  it("stops the bridge with SIGTERM on disconnect", async () => {
    const h = await connected(harness());
    await h.adapter.disconnect();
    expect(h.bridge().child.signals).toEqual(["SIGTERM"]);
  });
});

describe("RaftAdapter wake endpoint", () => {
  it("answers 401 to a wake with no token or a wrong one, and delivers nothing", async () => {
    const h = await connected(harness());
    const events: MessageEvent[] = [];
    h.adapter.onInbound(async (e) => {
      events.push(e);
    });
    expect((await h.post({ eventId: "w1" }, {})).status).toBe(401);
    expect(
      (await h.post({ eventId: "w1" }, { "x-raft-bridge-token": "0".repeat(64) })).status,
    ).toBe(401);
    expect(events).toEqual([]);
  });

  it("answers 401 to an activity drain without the token", async () => {
    const h = await connected(harness());
    const res = await fetch(new URL("/activity/drain", h.endpoint()));
    expect(res.status).toBe(401);
  });

  it("answers the activity drain with an empty raft-activity-drain.v1 batch", async () => {
    const h = await connected(harness());
    const res = await fetch(new URL("/activity/drain", h.endpoint()), {
      headers: { "x-raft-bridge-token": h.token() },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ schema: "raft-activity-drain.v1", events: [], dropped: 0 });
  });

  it("answers health without a token and 404 for any other route", async () => {
    const h = await connected(harness());
    expect(await (await fetch(new URL("/health", h.endpoint()))).json()).toEqual({ ok: true });
    expect((await fetch(new URL("/other", h.endpoint()), { method: "POST" })).status).toBe(404);
  });

  it("turns an accepted wake into one dm event telling the agent how to read Raft", async () => {
    const h = await connected(harness({ profile: "support-agent" }, () => 1_700_000_000_000));
    const events: MessageEvent[] = [];
    h.adapter.onInbound(async (e) => {
      events.push(e);
    });
    const res = await h.post({ eventId: "wake-1", target: "#general:0a1b2c3d" });
    expect(res.status).toBe(202);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, accepted: true });
    expect(typeof body.runtimeSession).toBe("string");
    expect(body.duplicate).toBeUndefined();
    await until(() => events.length === 1, "the wake reached the handler");
    expect(events[0]).toMatchObject({
      id: "wake-1",
      platform: "raft",
      sender: { id: "support-agent" },
      channel: { id: "#general:0a1b2c3d", type: "dm" },
      receivedAt: 1_700_000_000_000,
      raft: { messageId: "wake-1", senderId: "support-agent" },
    });
    expect(events[0]?.text).toContain(
      'raft --profile support-agent inbox read --target "#general:0a1b2c3d"',
    );
  });

  it("reads the message a wake names with raft message resolve, and delivers its text, author and conversation", async () => {
    const h = await connected(
      harness(
        {
          profile: "support-agent",
          resolve: {
            exit: 0,
            stdout:
              "[target=dm:@ana msg=e06cc34e time=2026-12-06 17:38:16Z type=human] @ana (America/Sao_Paulo): what is on today?\n",
          },
        },
        () => 1_700_000_000_000,
      ),
    );
    const events: MessageEvent[] = [];
    h.adapter.onInbound(async (e) => {
      events.push(e);
    });
    const wake = {
      schema: "raft-channel-wake.v1",
      eventId: "event_1",
      messageId: "e06cc34e-12c8-4234-8f27-900899d0236f",
      agentId: "agt_42",
      profile: "support-agent",
    };
    expect((await h.post(wake)).status).toBe(202);
    await until(() => events.length === 1, "the resolved message reached the handler");

    const resolve = h.spawned.find((s) => s.args.includes("resolve"));
    expect(resolve?.args).toEqual([
      "--profile",
      "support-agent",
      "message",
      "resolve",
      "e06cc34e-12c8-4234-8f27-900899d0236f",
    ]);
    expect(events[0]).toMatchObject({
      id: "event_1",
      platform: "raft",
      sender: { id: "ana", username: "ana" },
      channel: { id: "dm:@ana", type: "dm" },
      text: "what is on today?",
      addressed: true,
      receivedAt: 1_700_000_000_000,
      raft: { messageId: "e06cc34e-12c8-4234-8f27-900899d0236f", senderId: "ana", raw: wake },
    });
  });

  it("delivers a message from a channel thread as a thread event in that thread", async () => {
    const h = await connected(
      harness({
        resolve: {
          exit: 0,
          stdout:
            "[target=#general:0a1b2c3d msg=12ab34cd time=2026-12-06 18:00:00Z type=human] @ana: @support-agent can you look?\n",
        },
      }),
    );
    const events: MessageEvent[] = [];
    h.adapter.onInbound(async (e) => {
      events.push(e);
    });
    await h.post({ eventId: "event_2", messageId: "m-2" });
    await until(() => events.length === 1, "the resolved message reached the handler");
    expect(events[0]?.channel).toEqual({ id: "#general:0a1b2c3d", type: "thread" });
  });

  it("falls back to the wake text when raft message resolve fails", async () => {
    const h = await connected(harness({ profile: "support-agent" }));
    const events: MessageEvent[] = [];
    h.adapter.onInbound(async (e) => {
      events.push(e);
    });
    await h.post({ eventId: "event_3", messageId: "m-3" });
    await until(() => events.length === 1, "the wake reached the handler");
    expect(events[0]?.sender.id).toBe("support-agent");
    expect(events[0]?.text).toContain("raft --profile support-agent inbox check");
  });

  it("delivers a message once when Raft wakes for it twice under two event ids", async () => {
    const h = await connected(
      harness({
        resolve: {
          exit: 0,
          stdout:
            "[target=dm:@ana msg=12ab34cd time=2026-12-06 18:00:00Z type=human] @ana: hello\n",
        },
      }),
    );
    const events: MessageEvent[] = [];
    h.adapter.onInbound(async (e) => {
      events.push(e);
    });
    await h.post({ eventId: "event_a", messageId: "m-4" });
    const second = (await (await h.post({ eventId: "event_b", messageId: "m-4" })).json()) as {
      duplicate?: boolean;
    };
    expect(second.duplicate).toBe(true);
    await until(() => events.length >= 1, "the first wake reached the handler");
    await new Promise((r) => setTimeout(r, 50));
    expect(events.map((e) => e.id)).toEqual(["event_a"]);
  });

  it("acknowledges a repeated wake id as a duplicate and delivers it once", async () => {
    const h = await connected(harness());
    const events: MessageEvent[] = [];
    h.adapter.onInbound(async (e) => {
      events.push(e);
    });
    const first = (await (await h.post({ wake_id: "w-7" })).json()) as Record<string, unknown>;
    const second = (await (await h.post({ wake_id: "w-7" })).json()) as Record<string, unknown>;
    expect(first.duplicate).toBeUndefined();
    expect(second).toMatchObject({ accepted: true, duplicate: true });
    expect(second.runtimeSession).toBe(first.runtimeSession);
    await until(() => events.length >= 1, "the first wake reached the handler");
    expect(events.map((e) => e.id)).toEqual(["w-7"]);
  });

  it("acknowledges as a duplicate a wake id a previous adapter claimed in the same ledger", async () => {
    const wakes = createMemoryDeliveryLedger();
    const before = await connected(harness({ wakes }));
    before.adapter.onInbound(async () => {});
    await before.post({ wake_id: "w-9" });
    await before.adapter.disconnect();

    const after = await connected(harness({ wakes }));
    const events: MessageEvent[] = [];
    after.adapter.onInbound(async (e) => {
      events.push(e);
    });
    const answer = (await (await after.post({ wake_id: "w-9" })).json()) as Record<string, unknown>;

    expect(answer).toMatchObject({ accepted: true, duplicate: true });
    await new Promise((r) => setTimeout(r, 50));
    expect(events).toEqual([]);
  });

  it("handles a repeated wake id again once 24 hours have passed", async () => {
    let clock = 0;
    const h = await connected(harness({}, () => clock));
    const events: MessageEvent[] = [];
    h.adapter.onInbound(async (e) => {
      events.push(e);
    });
    await h.post({ id: "w-1" });
    clock = 24 * 60 * 60 * 1000 + 1;
    expect(
      ((await (await h.post({ id: "w-1" })).json()) as { duplicate?: boolean }).duplicate,
    ).toBe(undefined);
    await until(() => events.length === 2, "both wakes reached the handler");
  });

  it("answers 400 to a wake with no event id", async () => {
    const h = await connected(harness());
    h.adapter.onInbound(async () => undefined);
    const res = await h.post({ target: "#general" });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("eventId");
  });

  it("answers 400 to a wake that carries message content, at any depth", async () => {
    const h = await connected(harness());
    h.adapter.onInbound(async () => undefined);
    expect((await h.post({ id: "w1", text: "secret" })).status).toBe(400);
    expect((await h.post({ id: "w2", meta: [{ Preview: "x" }] })).status).toBe(400);
  });

  it("answers 400 to a body that is not a JSON object", async () => {
    const h = await connected(harness());
    h.adapter.onInbound(async () => undefined);
    expect((await h.post("not json")).status).toBe(400);
    expect((await h.post([1, 2])).status).toBe(400);
  });

  it("answers 413 to a wake body over 16 KiB", async () => {
    const h = await connected(harness());
    h.adapter.onInbound(async () => undefined);
    const res = await h.post({ id: "big", pad: "x".repeat(17 * 1024) });
    expect(res.status).toBe(413);
  });

  it("answers 503 while no handler is subscribed and handles the retry once one is", async () => {
    const h = await connected(harness());
    expect((await h.post({ eventId: "early" })).status).toBe(503);
    const events: MessageEvent[] = [];
    h.adapter.onInbound(async (e) => {
      events.push(e);
    });
    expect((await h.post({ eventId: "early" })).status).toBe(202);
    await until(() => events.length === 1, "the retried wake reached the handler");
    expect(events.map((e) => e.id)).toEqual(["early"]);
  });

  it("keeps delivering after a handler throws", async () => {
    const h = await connected(harness());
    const seen: string[] = [];
    h.adapter.onInbound(async (e) => {
      seen.push(e.id);
      if (e.id === "a") throw new Error("boom");
    });
    await h.post({ id: "a" });
    await h.post({ id: "b" });
    await until(() => seen.length === 2, "the wake after the throw reached the handler");
    expect(seen).toEqual(["a", "b"]);
  });

  it("delivers a wake to a GatewayRunner handler", async () => {
    const h = harness();
    open.push(h.adapter);
    const events: MessageEvent[] = [];
    const runner = new GatewayRunner({
      adapters: [h.adapter],
      handler: async (e) => {
        events.push(e);
      },
    });
    await runner.start();
    expect((await h.post({ messageId: "m-1" })).status).toBe(202);
    await until(() => events.length === 1, "the runner's handler received the wake");
    expect(events.map((e) => e.id)).toEqual(["m-1"]);
    await runner.stop();
  });
});

describe("RaftAdapter sendMessage", () => {
  it("runs raft message send with the target and --json, with the text on stdin", async () => {
    const h = await connected(harness({ profile: "support-agent" }));
    const result = await h.adapter.sendMessage(dm("dm:@richard", "on it"));
    expect(result).toEqual({ ok: true, messageId: "" });
    const send = h.spawned.find((s) => s.args.includes("send"));
    expect(send?.args).toEqual([
      "--profile",
      "support-agent",
      "message",
      "send",
      "--target",
      "dm:@richard",
      "--json",
    ]);
    expect(send?.child.written).toBe("on it");
  });

  it("reports the message id when the JSON answer carries one", async () => {
    const h = await connected(harness({ send: { exit: 0, stdout: '{"messageId":"msg_1"}' } }));
    expect(await h.adapter.sendMessage(dm("#general"))).toEqual({ ok: true, messageId: "msg_1" });
  });

  it("answers a held send as raft_send_held, not as sent", async () => {
    const h = await connected(harness({ send: { exit: 0, stdout: '{"state":"held"}' } }));
    const result = await h.adapter.sendMessage(dm("#general"));
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("raft_send_held");
  });

  /** What `raft message send --json` printed on a held send, recorded 2026-12-06 (ids shortened). */
  const held = (decision: string): SendScript => ({
    exit: 1,
    stderr: JSON.stringify({
      ok: false,
      error: {
        code: "SEND_HELD_AS_DRAFT",
        message: "Message held as draft; no target delivery occurred.",
        retryable: false,
        effect: "draft_saved",
      },
      details: {
        held: {
          ok: true,
          state: "held",
          outcome: "held",
          conversationId: "a4540549",
          subtype: "freshness",
          reason: "newer_messages_available",
          decision,
        },
      },
    }),
  });

  it("sends again when Raft holds the send while it syncs, and answers the attempt that went out", async () => {
    const h = await connected(
      harness({ send: [held("syncing_hold"), { exit: 0, stdout: '{"messageId":"msg_2"}' }] }),
    );
    expect(await h.adapter.sendMessage(dm("dm:@ana", "on it"))).toEqual({
      ok: true,
      messageId: "msg_2",
    });
    const sends = h.spawned.filter((s) => s.args.includes("send"));
    expect(sends.map((s) => s.child.written)).toEqual(["on it", "on it"]);
  });

  it("answers raft_send_held when the sync hold lasts through every attempt", async () => {
    const h = await connected(harness({ send: held("syncing_hold") }));
    const result = await h.adapter.sendMessage(dm("dm:@ana"));
    expect(result.error?.code).toBe("raft_send_held");
    expect(h.spawned.filter((s) => s.args.includes("send"))).toHaveLength(3);
  });

  it("answers any other hold as raft_send_held at once, with no second send", async () => {
    const h = await connected(harness({ send: held("hold") }));
    const result = await h.adapter.sendMessage(dm("dm:@ana"));
    expect(result.error?.code).toBe("raft_send_held");
    expect(h.spawned.filter((s) => s.args.includes("send"))).toHaveLength(1);
  });

  it("answers a non-zero exit as raft_send_failed with the CLI's stderr", async () => {
    const h = await connected(
      harness({ send: { exit: 2, stderr: "capability_not_authorized: send" } }),
    );
    const result = await h.adapter.sendMessage(dm("#general"));
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("raft_send_failed");
    expect(result.error?.message).toContain("exited with 2: capability_not_authorized: send");
  });

  it("answers timeout and kills a send that never exits", async () => {
    const spawned: FakeChild[] = [];
    const spawn: RaftSpawn = (_c, args) => {
      const child = new FakeChild();
      if (args.includes("send")) {
        child.kill = (signal) => {
          child.signals.push(signal);
          return true;
        };
        spawned.push(child);
      }
      setImmediate(() => child.emit("spawn"));
      return child as unknown as RaftChild;
    };
    const adapter = new RaftAdapter({ spawn, replyTimeoutMs: 30 });
    open.push(adapter);
    expect(await adapter.connect()).toBe(true);
    const result = await adapter.sendMessage(dm("#general"));
    expect(result.error?.code).toBe("timeout");
    expect(spawned[0]?.signals).toEqual(["SIGTERM"]);
  });

  it("refuses a channel id that is not a Raft send target, with no CLI call", async () => {
    const h = await connected(harness());
    const result = await h.adapter.sendMessage(dm("raft:support-agent"));
    expect(result.error?.code).toBe("invalid_channel");
    expect(h.spawned.some((s) => s.args.includes("send"))).toBe(false);
  });

  it("refuses empty text and an unconnected adapter before running the CLI", async () => {
    const h = harness();
    expect((await h.adapter.sendMessage(dm("#general", ""))).error?.code).toBe("empty_text");
    expect((await h.adapter.sendMessage(dm("#general"))).error?.code).toBe("not_connected");
    expect(h.spawned).toEqual([]);
  });

  it("refuses attachments as attachments_unsupported with no CLI call", async () => {
    const h = await connected(harness());
    const result = await h.adapter.sendMessage({
      ...dm("#general"),
      attachments: [{ kind: "image", mediaType: "image/png", data: new Uint8Array([1]) }],
    });
    expect(result.error?.code).toBe("attachments_unsupported");
    expect(h.adapter.supportsAttachments).toBe(false);
    expect(h.spawned.some((s) => s.args.includes("send"))).toBe(false);
  });
});

describe("RaftAdapter options", () => {
  it("refuses a profile that is not a Raft profile slug", () => {
    expect(() => new RaftAdapter({ profile: "main'; touch /tmp/x" })).toThrow("profile");
  });

  it("refuses an expected agent id with whitespace", () => {
    expect(() => new RaftAdapter({ expectedAgentId: "agt 1" })).toThrow("expectedAgentId");
  });
});
