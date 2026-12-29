/**
 * `WhatsAppBaileysBackend` — lifecycle, inbound dispatch and outbound.
 *
 * Every test drives an injected fake socket. `baileys` is an OPTIONAL peer dependency and CI
 * does not install it, so a suite that needed the real library would be a suite that never
 * runs — which is exactly how the `web` backend reached production unable to start (B-002).
 *
 * What this suite does NOT prove: that any of it speaks WhatsApp. Pairing needs a QR scan by
 * a human and there is no WhatsApp in Docker, so protocol conformance, delivery and ban
 * behaviour are unproven here and by every gate in this repository.
 */

import { describe, expect, it, vi } from "vitest";
import { WhatsAppAdapter } from "../src/adapter.js";
import { WhatsAppBaileysBackend } from "../src/backend/baileys/index.js";
import type {
  BaileysConnectionUpdate,
  BaileysEventMap,
  BaileysSocketLike,
  BaileysSocketOptions,
} from "../src/backend/baileys/socket.js";

/** A socket a test can drive, recording what the backend asked of it. */
class FakeSocket implements BaileysSocketLike {
  readonly sent: Array<{ jid: string; text: string; at: number; done?: number }> = [];
  /** The message each send quoted, in the order of `sent`. */
  readonly quoted: unknown[] = [];
  ended = false;
  private listeners: { [K in keyof BaileysEventMap]?: Array<(p: BaileysEventMap[K]) => void> } = {};
  /** Resolve a send by hand; when unset, sends resolve immediately. */
  gate?: () => Promise<void>;
  sendError?: Error;
  /** What the socket answers a send with. Overridden to reach the id-less acknowledgement. */
  ack?: () => { key?: { id?: string } } | undefined;
  /**
   * Who this socket logged in as. Unset by default, which is the honest default: a socket that
   * never opened has no identity, and the backend must treat "unknown" as "answer nobody".
   */
  user?: { id?: string; lid?: string };

  /**
   * What the server says about each number.
   *
   * `null` is the default and means "every number is registered, and routes to itself" — which is
   * what a real account sees for almost every recipient. A test that cares assigns an object, and
   * then only the numbers it lists route.
   */
  registry: Record<string, string> | null = null;
  /** Every number the backend asked about, in order. */
  readonly asked: string[] = [];

  async onWhatsApp(
    ...numbers: string[]
  ): Promise<Array<{ exists: boolean; jid: string }> | undefined> {
    this.asked.push(...numbers);
    return numbers.map((n) => {
      if (this.registry === null) return { exists: true, jid: `${n}@s.whatsapp.net` };
      const jid = this.registry[n];
      return jid === undefined ? { exists: false, jid: "" } : { exists: true, jid };
    });
  }

  readonly ev = {
    on: <K extends keyof BaileysEventMap>(
      event: K,
      listener: (payload: BaileysEventMap[K]) => void,
    ): void => {
      const existing = this.listeners[event] ?? [];
      existing.push(listener as never);
      this.listeners[event] = existing;
    },
  };

  async sendMessage(
    jid: string,
    content: { text: string },
    options?: { quoted?: unknown },
  ): Promise<{ key?: { id?: string } } | undefined> {
    this.quoted.push(options?.quoted);
    const record: { jid: string; text: string; at: number; done?: number } = {
      jid,
      text: content.text,
      at: Date.now(),
    };
    this.sent.push(record);
    if (this.sendError !== undefined) throw this.sendError;
    if (this.gate !== undefined) await this.gate();
    record.done = Date.now();
    if (this.ack !== undefined) return this.ack();
    return { key: { id: `wamid.${this.sent.length}` } };
  }

  end(): void {
    this.ended = true;
  }

  /** Test helper: emit an event the way Baileys would. */
  emit<K extends keyof BaileysEventMap>(event: K, payload: BaileysEventMap[K]): void {
    for (const listener of this.listeners[event] ?? []) listener(payload as never);
  }

  open(): void {
    this.emit("connection.update", { connection: "open" } satisfies BaileysConnectionUpdate);
  }
}

function makeBackend(overrides: Record<string, unknown> = {}) {
  const socket = new FakeSocket();
  let created = 0;
  const backend = new WhatsAppBaileysBackend({
    sessionDir: "/tmp/does-not-matter",
    connectTimeoutMs: 500,
    sendTimeoutMs: 500,
    socketFactory: async () => {
      created += 1;
      return socket;
    },
    ...overrides,
  });
  return { backend, socket, created: () => created };
}

/** An inbound envelope the normaliser accepts. */
function inbound(text: string, id = "M1"): unknown {
  return {
    key: { remoteJid: "5511999999999@s.whatsapp.net", fromMe: false, id },
    messageTimestamp: 1_700_000_000,
    pushName: "Ana",
    message: { conversation: text },
  };
}

/** A backend already through `connect()`, which most tests need before they can say anything. */
async function connected(overrides: Record<string, unknown> = {}) {
  const { backend, socket } = makeBackend(overrides);
  const connecting = backend.connect();
  await new Promise((r) => setTimeout(r, 10));
  socket.open();
  await connecting;
  return { backend, socket };
}

describe("WhatsAppBaileysBackend — lifecycle", () => {
  it("declares itself as the third backend kind", () => {
    expect(makeBackend().backend.kind).toBe("baileys");
  });

  it("resolves connect when the socket reports open", async () => {
    const { backend, socket } = makeBackend();
    const connecting = backend.connect();
    await new Promise((r) => setTimeout(r, 10));
    socket.open();

    expect(await connecting).toBe(true);
    await backend.disconnect();
  });

  it("returns false rather than hanging when the socket never opens", async () => {
    // Failure scenario from the plan: the socket that never reports open. A hang here would
    // be worse than a failure — the caller has nothing to time out against.
    const { backend } = makeBackend({ connectTimeoutMs: 120 });

    expect(await backend.connect()).toBe(false);
    await backend.disconnect();
  });

  it("opens one socket for two connect() calls issued at once", async () => {
    // A concurrent test, and the only kind that can observe a double-open: two callers in
    // parallel racing the same guard. WhatsApp's own adapter shipped without this guard once
    // and opened two live sessions (its test asserted connectCalls === 2 and called that
    // idempotent).
    const { backend, socket, created } = makeBackend();
    const both = Promise.all([backend.connect(), backend.connect()]);
    await new Promise((r) => setTimeout(r, 10));
    socket.open();
    await both;

    expect(created()).toBe(1);
    await backend.disconnect();
  });

  it("is idempotent on disconnect", async () => {
    const { backend, socket } = makeBackend();
    const connecting = backend.connect();
    await new Promise((r) => setTimeout(r, 10));
    socket.open();
    await connecting;

    await backend.disconnect();
    await backend.disconnect();

    expect(socket.ended).toBe(true);
  });

  it("returns to disconnected when the socket closes under it", async () => {
    const { backend, socket } = makeBackend();
    const connecting = backend.connect();
    await new Promise((r) => setTimeout(r, 10));
    socket.open();
    await connecting;

    socket.emit("connection.update", { connection: "close" });

    const result = await backend.send({ to: "5511888888888", isGroup: false, text: "hi" });
    expect(result.ok).toBe(false);
    await backend.disconnect();
  });
});

describe("WhatsAppBaileysBackend — inbound", () => {
  it("dispatches a normalised event to the handler", async () => {
    const { backend, socket } = await connected();
    const seen: string[] = [];
    backend.onInbound(async (event) => void seen.push(event.text));

    socket.emit("messages.upsert", { messages: [inbound("hello")], type: "notify" });
    await new Promise((r) => setTimeout(r, 10));

    expect(seen).toEqual(["hello"]);
    await backend.disconnect();
  });

  it("drops what the normaliser refuses, without disturbing the batch", async () => {
    const { backend, socket } = await connected();
    const seen: string[] = [];
    backend.onInbound(async (event) => void seen.push(event.text));

    socket.emit("messages.upsert", {
      messages: [
        {
          key: { remoteJid: "status@broadcast", fromMe: false, id: "S" },
          message: { conversation: "noise" },
        },
        inbound("kept", "M2"),
      ],
    });
    await new Promise((r) => setTimeout(r, 10));

    expect(seen).toEqual(["kept"]);
    await backend.disconnect();
  });

  it("contains a handler that throws, and keeps delivering", async () => {
    // This claimed the cross-adapter invariant already covered it. Measured: the gate matched
    // `void this.…` only, so it read this backend's floated call and passed — and widening it
    // then caught two live offenders in gateway-line and gateway-sms. The gate now sees any
    // floated call; this test stays because the gate proves the shape while only this proves the
    // behaviour: that the next message still arrives after a handler throws (#41).
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const { backend, socket } = await connected();
    const seen: string[] = [];
    backend.onInbound(async (event) => {
      seen.push(event.text);
      if (event.text === "boom") throw new Error("handler exploded");
    });

    socket.emit("messages.upsert", { messages: [inbound("boom", "M3")] });
    await new Promise((r) => setTimeout(r, 10));
    socket.emit("messages.upsert", { messages: [inbound("after", "M4")] });
    await new Promise((r) => setTimeout(r, 10));

    expect(seen).toEqual(["boom", "after"]);
    expect(stderr.mock.calls.map((c) => String(c[0])).join("")).toContain("handler threw");
    stderr.mockRestore();
    await backend.disconnect();
  });

  it("replaces the handler rather than stacking it (EC-H)", async () => {
    const { backend, socket } = await connected();
    const first: string[] = [];
    const second: string[] = [];
    backend.onInbound(async (e) => void first.push(e.text));
    backend.onInbound(async (e) => void second.push(e.text));

    socket.emit("messages.upsert", { messages: [inbound("once", "M5")] });
    await new Promise((r) => setTimeout(r, 10));

    expect(first).toEqual([]);
    expect(second).toEqual(["once"]);
    await backend.disconnect();
  });
});

describe("WhatsAppBaileysBackend — outbound", () => {
  it("sends to the JID the recipient implies", async () => {
    const { backend, socket } = await connected();

    const result = await backend.send({ to: "5511888888888", isGroup: false, text: "hi" });

    expect(result.ok).toBe(true);
    expect(result.wamid).toBe("wamid.1");
    expect(socket.sent[0]).toMatchObject({ jid: "5511888888888@s.whatsapp.net", text: "hi" });
    await backend.disconnect();
  });

  it("addresses a group with the group suffix", async () => {
    const { backend, socket } = await connected();

    await backend.send({ to: "120363012345678901", isGroup: true, text: "hi" });

    expect(socket.sent[0]?.jid).toBe("120363012345678901@g.us");
    await backend.disconnect();
  });

  it("runs sends one at a time, in issue order", async () => {
    // A parallel test: three sends issued at once against a socket that reports when each
    // enters and leaves. Two assertions, because a queue that serialises but reorders would
    // satisfy the first alone and still deliver out of order.
    const { backend, socket } = await connected();
    socket.gate = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

    const all = Promise.all([
      backend.send({ to: "1", isGroup: false, text: "a" }),
      backend.send({ to: "2", isGroup: false, text: "b" }),
      backend.send({ to: "3", isGroup: false, text: "c" }),
    ]);
    await all;

    expect(socket.sent.map((s) => s.text)).toEqual(["a", "b", "c"]);
    // No two intervals intersect: each send finished before the next started.
    for (let i = 1; i < socket.sent.length; i += 1) {
      const previous = socket.sent[i - 1];
      const current = socket.sent[i];
      expect(previous?.done, "a send started before its predecessor finished").toBeDefined();
      expect(current?.at ?? 0).toBeGreaterThanOrEqual(previous?.done ?? 0);
    }
    await backend.disconnect();
  });

  it("reports an unacknowledged send as undetermined, and does not retry", async () => {
    // A local timeout says the acknowledgement did not arrive, not that the message did not.
    // Retrying can duplicate — the failure this repository already shipped once, in the email
    // backend re-answering its inbox (#11).
    const { backend, socket } = await connected({ sendTimeoutMs: 60 });
    socket.gate = () => new Promise<void>(() => undefined);

    const result = await backend.send({ to: "5511888888888", isGroup: false, text: "hi" });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("timeout");
    expect(result.error?.message).toMatch(/undetermined/i);
    expect(socket.sent).toHaveLength(1);
    await backend.disconnect();
  });

  it("returns a structured error when the socket rejects, never a throw", async () => {
    const { backend, socket } = await connected();
    socket.sendError = new Error("connection closed");

    const result = await backend.send({ to: "5511888888888", isGroup: false, text: "hi" });

    expect(result.ok).toBe(false);
    expect(result.error?.message).toContain("connection closed");
    await backend.disconnect();
  });

  it("refuses to send while disconnected", async () => {
    const { backend } = makeBackend();

    const result = await backend.send({ to: "5511888888888", isGroup: false, text: "hi" });

    expect(result.ok).toBe(false);
    // `not_connected` since the backend contract gave this state one code across all three
    // implementations — see tests/backend-conformance.test.ts. It said `server_error` here and
    // in the web backend, and nothing in Cloud, which sent anyway.
    expect(result.error?.code).toBe("not_connected");
  });
});

describe("WhatsAppBaileysBackend — what the review found", () => {
  it("does not start a second send while a timed-out one is still on the socket", async () => {
    // F1. The queue used to advance on the RACED result, and a timeout does not cancel
    // `sendMessage`. So a timed-out send stayed in flight while the next one started — the
    // exact concurrent-send hazard D320 exists to prevent, reached through D321.
    const socket = new FakeSocket();
    let inFlight = 0;
    let peak = 0;
    let releaseFirst: (() => void) | undefined;
    socket.gate = () =>
      new Promise<void>((resolve) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        const done = () => {
          inFlight -= 1;
          resolve();
        };
        if (releaseFirst === undefined) releaseFirst = done;
        else setTimeout(done, 5);
      });

    const backend = new WhatsAppBaileysBackend({
      sessionDir: "/tmp/x",
      connectTimeoutMs: 500,
      sendTimeoutMs: 40,
      socketFactory: async () => socket,
    });
    const connecting = backend.connect();
    await new Promise((r) => setTimeout(r, 10));
    socket.open();
    await connecting;

    const first = backend.send({ to: "1", isGroup: false, text: "a" });
    await new Promise((r) => setTimeout(r, 80)); // first has timed out, still in flight
    const second = backend.send({ to: "2", isGroup: false, text: "b" });
    await new Promise((r) => setTimeout(r, 20));
    releaseFirst?.();
    await Promise.all([first, second]);

    expect(peak, "two sends were concurrently in flight on one socket").toBe(1);
    await backend.disconnect();
  }, 30_000);

  it("tears down the socket a failed connect opened", async () => {
    // F2. A timed-out connect left a LIVE socket behind: it kept feeding inbound into the
    // handler, and the retry would then open a second live session — which on an unofficial
    // automation is ban surface, not only a leak.
    //
    // The title used to promise "and does not adopt a second one" while calling `connect()`
    // exactly once, which cannot observe retry behaviour at all. The retry half is covered by
    // "ends the socket a close event retired, and does not strand it" below; this one proves
    // the teardown, which is what it can actually see.
    const sockets: FakeSocket[] = [];
    const backend = new WhatsAppBaileysBackend({
      sessionDir: "/tmp/x",
      connectTimeoutMs: 60,
      socketFactory: async () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
    });

    expect(await backend.connect()).toBe(false);

    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.ended, "the abandoned socket was left running").toBe(true);

    // And the abandoned socket must not be able to speak for the backend afterwards.
    const seen: string[] = [];
    backend.onInbound(async (event) => void seen.push(event.text));
    sockets[0]?.emit("messages.upsert", {
      messages: [inbound("from the ghost", "G")],
      type: "notify",
    });
    await new Promise((r) => setTimeout(r, 10));

    expect(seen, "an abandoned socket delivered inbound").toEqual([]);
    await backend.disconnect();
  }, 30_000);

  it("does not wedge when disconnect arrives while connect is still opening", async () => {
    // F3. `disconnect` cleared the socket, then the in-flight open set `connected = true`
    // over a backend with no socket: every later `connect()` short-circuited on the flag and
    // every `send` was refused. Only reconstruction recovered. Same class as the Slack
    // teardown-during-connect leak fixed two commits before this backend existed.
    const sockets: FakeSocket[] = [];
    const backend = new WhatsAppBaileysBackend({
      sessionDir: "/tmp/x",
      connectTimeoutMs: 5_000,
      socketFactory: async () => {
        const next = new FakeSocket();
        sockets.push(next);
        return next;
      },
    });

    const connecting = backend.connect();
    await new Promise((r) => setTimeout(r, 10));
    const startedAt = Date.now();
    await backend.disconnect();
    expect(await connecting).toBe(false);

    // Two properties, and the first is the one a first version of this test missed. Retiring an
    // attempt used to leave nothing able to settle it but the timeout, so `disconnect()` blocked
    // for the full window while the socket it asked to close stayed live. A 5s timeout against a
    // teardown that must be immediate is what makes that visible.
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(sockets[0]?.ended, "the socket disconnect asked to close was left running").toBe(true);

    const result = await backend.send({ to: "1", isGroup: false, text: "hi" });
    expect(result.ok).toBe(false);

    // And THIS backend must be reusable — not a freshly built one, which connects trivially and
    // proves nothing about the object that was torn down mid-connect.
    const reconnecting = backend.connect();
    await new Promise((r) => setTimeout(r, 10));
    sockets[1]?.open();
    expect(await reconnecting, "the torn-down backend could not be reconnected").toBe(true);
    await backend.disconnect();
  }, 30_000);

  it("ignores a replayed history batch", async () => {
    // F9. `messages.upsert` carries `type: "append"` when WhatsApp replays history on
    // reconnect. Answering it is the defect #11 records in the email backend, arriving
    // through a different door.
    const socket = new FakeSocket();
    const backend = new WhatsAppBaileysBackend({
      sessionDir: "/tmp/x",
      connectTimeoutMs: 500,
      socketFactory: async () => socket,
    });
    const connecting = backend.connect();
    await new Promise((r) => setTimeout(r, 10));
    socket.open();
    await connecting;

    const seen: string[] = [];
    backend.onInbound(async (event) => void seen.push(event.text));
    socket.emit("messages.upsert", { messages: [inbound("old", "H1")], type: "append" });
    socket.emit("messages.upsert", { messages: [inbound("live", "H2")], type: "notify" });
    await new Promise((r) => setTimeout(r, 10));

    expect(seen).toEqual(["live"]);
    await backend.disconnect();
  }, 30_000);
});

describe("WhatsAppBaileysBackend — pairing", () => {
  it("routes the QR to the caller's sink instead of stderr", async () => {
    // `onQr` exists on the socket options so a host that is not a terminal can show the code to
    // the person holding the phone. It was unreachable from the backend's config — the factory
    // was called with `sessionDir` alone — which made the option dead rather than optional.
    let received: BaileysSocketOptions | undefined;
    const sink: string[] = [];
    const backend = new WhatsAppBaileysBackend({
      sessionDir: "/tmp/x",
      connectTimeoutMs: 200,
      onQr: (qr) => void sink.push(qr),
      socketFactory: async (opts) => {
        received = opts;
        return new FakeSocket();
      },
    });
    await backend.connect();

    expect(received?.onQr).toBeDefined();
    received?.onQr?.("2@abc");
    expect(sink).toEqual(["2@abc"]);
    await backend.disconnect();
  }, 30_000);
});

describe("WhatsAppBaileysBackend — guards a test audit found unpinned", () => {
  it("opens nothing on a second sequential connect", async () => {
    // The concurrent path was covered; this one was not. `connect()` on an already-connected
    // backend must short-circuit — without it a supervisor calling connect() twice builds a
    // second socket and abandons the first, which on an unofficial automation is a second live
    // session, the exact thing `connect()`'s own docblock says it guards.
    const sockets: FakeSocket[] = [];
    const backend = new WhatsAppBaileysBackend({
      sessionDir: "/tmp/x",
      connectTimeoutMs: 400,
      socketFactory: async () => {
        const next = new FakeSocket();
        sockets.push(next);
        setTimeout(() => next.open(), 5);
        return next;
      },
    });
    const first = await backend.connect();
    const second = await backend.connect();

    expect([first, second]).toEqual([true, true]);
    expect(sockets, "a second sequential connect opened another live session").toHaveLength(1);
    await backend.disconnect();
  }, 30_000);

  it("stops the abandoned attempt at the guard, not at the timeout", async () => {
    // Two guards protect the abandoned-attempt path — the listener's `isCurrent()` and the one
    // before adoption — and each masked the other: deleting either alone left the suite green,
    // because with the listener guard present the open never resolves and the old test passed
    // through the TIMEOUT. Timing separates them: a 5s timeout with a teardown that must be
    // immediate cannot be satisfied by waiting.
    const socket = new FakeSocket();
    const backend = new WhatsAppBaileysBackend({
      sessionDir: "/tmp/x",
      connectTimeoutMs: 5_000,
      socketFactory: async () => socket,
    });
    const connecting = backend.connect();
    await new Promise((r) => setTimeout(r, 10));
    await backend.disconnect();
    socket.open(); // the retired attempt reports success; adoption must refuse it

    const startedAt = Date.now();
    expect(await connecting).toBe(false);
    expect(Date.now() - startedAt, "resolved by timeout, not by the guard").toBeLessThan(1_000);
    expect((await backend.send({ to: "1", isGroup: false, text: "x" })).ok).toBe(false);
  }, 30_000);

  it("ends the socket a close event retired, and does not strand it", async () => {
    // A socket that closed under the backend kept its reference until the next connect
    // overwrote it — so it was never ended, and a later disconnect could no longer reach it.
    // Baileys sockets carry their own keep-alive, so that is a live session, not a dead object.
    const sockets: FakeSocket[] = [];
    const backend = new WhatsAppBaileysBackend({
      sessionDir: "/tmp/x",
      connectTimeoutMs: 400,
      socketFactory: async () => {
        const next = new FakeSocket();
        sockets.push(next);
        return next;
      },
    });
    const connecting = backend.connect();
    await new Promise((r) => setTimeout(r, 10));
    sockets[0]?.open();
    await connecting;

    sockets[0]?.emit("connection.update", { connection: "close" });
    await new Promise((r) => setTimeout(r, 10));
    expect((await backend.send({ to: "1", isGroup: false, text: "x" })).ok).toBe(false);
    expect(sockets[0]?.ended, "the closed socket was left running").toBe(true);

    const reconnecting = backend.connect();
    await new Promise((r) => setTimeout(r, 10));
    sockets[1]?.open();
    await reconnecting;
    expect(sockets).toHaveLength(2);
    await backend.disconnect();
    expect(sockets.map((s) => s.ended)).toEqual([true, true]);
  }, 30_000);

  it("names why the connection closed, instead of a bare false", async () => {
    // A 401 from an unlinked device and a network blip both produced `false` with no output.
    // Only one is worth retrying, and a supervisor that cannot tell them apart retries forever
    // against a session that can only be fixed by re-pairing (rules/error-handling.md § 3).
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const socket = new FakeSocket();
    const backend = new WhatsAppBaileysBackend({
      sessionDir: "/tmp/x",
      connectTimeoutMs: 400,
      socketFactory: async () => socket,
    });
    const connecting = backend.connect();
    await new Promise((r) => setTimeout(r, 10));
    socket.emit("connection.update", {
      connection: "close",
      lastDisconnect: { error: new Error("Stream Errored (conflict): 401 loggedOut") },
    });
    expect(await connecting).toBe(false);

    const written = stderr.mock.calls.map((c) => String(c[0])).join("");
    expect(written).toContain("401 loggedOut");
    stderr.mockRestore();
    await backend.disconnect();
  }, 30_000);

  it("unsubscribes the inbound handler when the returned function is called", async () => {
    // The returned closure was never invoked by any test: replacing it with `() => undefined`
    // left the suite green. It is the identity-guarded unsubscribe the cross-adapter gate
    // requires of every adapter, and it was the only one nothing exercised.
    const { backend, socket } = await connected();
    const seen: string[] = [];
    const off = backend.onInbound(async (event) => void seen.push(event.text));
    socket.emit("messages.upsert", { messages: [inbound("before", "U1")], type: "notify" });
    await new Promise((r) => setTimeout(r, 10));
    off();
    socket.emit("messages.upsert", { messages: [inbound("after", "U2")], type: "notify" });
    await new Promise((r) => setTimeout(r, 10));

    expect(seen).toEqual(["before"]);
    await backend.disconnect();
  }, 30_000);

  it("reports ok with no wamid when the socket acknowledges without one", async () => {
    // The id-less branch was unreachable in the suite: the fake always answered with a key.
    // A send that succeeded without an id must still be `ok` — reporting failure would make a
    // caller retry a message WhatsApp already accepted.
    const { backend, socket } = await connected();
    socket.ack = () => undefined;
    const result = await backend.send({ to: "1", isGroup: false, text: "hi" });

    expect(result).toEqual({ ok: true });
    await backend.disconnect();
  }, 30_000);
});

describe("WhatsAppBaileysBackend — the defensive constructs, pinned", () => {
  it("survives a socket whose end() throws", async () => {
    // `endQuietly` wraps `end()` because a socket mid-teardown can throw, and a throw here
    // would propagate out of `disconnect()` — turning a clean shutdown into a crash. No test
    // had an `end()` that throws, so the try/catch was unfalsifiable.
    const socket = new FakeSocket();
    socket.end = () => {
      throw new Error("socket already destroyed");
    };
    const backend = new WhatsAppBaileysBackend({
      sessionDir: "/tmp/x",
      connectTimeoutMs: 400,
      socketFactory: async () => socket,
    });
    const connecting = backend.connect();
    await new Promise((r) => setTimeout(r, 10));
    socket.open();
    await connecting;

    await expect(backend.disconnect()).resolves.toBeUndefined();
  }, 30_000);

  it("leaves no timer holding the event loop open after a connect or a send", async () => {
    // Both races schedule a timeout, and the loser stays scheduled unless cleared — which keeps
    // Node alive after the work is done, the defect fixed in the core runner (#37). Counting
    // live handles is what makes that observable; asserting the code contains `clearTimeout`
    // would only assert the code contains `clearTimeout`.
    const before = process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;
    const { backend } = await connected();
    await backend.send({ to: "1", isGroup: false, text: "a" });
    await backend.disconnect();

    const after = process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;
    expect(after).toBeLessThanOrEqual(before);
  }, 30_000);

  it("stops dispatching to handlers a disconnect cleared", async () => {
    // `disconnect()` clears both handlers, and the generation guard ALSO blocks dispatch — so
    // the two mask each other. A first version of this test emitted on the old socket and
    // passed with the clearing removed, proving nothing; the guard was doing all the work.
    //
    // Re-connecting the same backend is what separates them: the second socket's generation is
    // current, so the guard lets its events through, and only the cleared handler can stop
    // them. A consumer that reconnects and forgets to re-register is the real scenario.
    const sockets: FakeSocket[] = [];
    const backend = new WhatsAppBaileysBackend({
      sessionDir: "/tmp/x",
      connectTimeoutMs: 400,
      socketFactory: async () => {
        const next = new FakeSocket();
        sockets.push(next);
        setTimeout(() => next.open(), 5);
        return next;
      },
    });
    await backend.connect();
    const seen: string[] = [];
    backend.onInbound(async (event) => void seen.push(event.text));
    await backend.disconnect();
    await backend.connect();

    sockets[1]?.emit("messages.upsert", {
      messages: [inbound("after teardown", "D1")],
      type: "notify",
    });
    await new Promise((r) => setTimeout(r, 10));

    expect(seen, "a handler disconnect cleared was still being dispatched to").toEqual([]);
    await backend.disconnect();
  }, 30_000);
});

describe("WhatsAppBaileysBackend — the window before a socket exists", () => {
  it("ends a socket the factory delivers after disconnect already ran", async () => {
    // `disconnect()` cannot see an attempt still parked inside `factory()`: it is not yet in
    // `pendingAttempts` and `this.socket` is undefined, so the teardown ends nothing. Not a
    // hypothetical window — the real factory awaits a dynamic import, the auth state off disk
    // and a network round-trip for the protocol version before any socket exists.
    let deliver: ((socket: FakeSocket) => void) | undefined;
    const socket = new FakeSocket();
    const backend = new WhatsAppBaileysBackend({
      sessionDir: "/tmp/x",
      connectTimeoutMs: 5_000,
      socketFactory: () =>
        new Promise<FakeSocket>((resolve) => {
          deliver = resolve;
        }),
    });

    const connecting = backend.connect();
    await new Promise((r) => setTimeout(r, 10)); // parked inside the factory
    await backend.disconnect();
    deliver?.(socket); // the factory finally returns, into a backend already closed

    const startedAt = Date.now();
    expect(await connecting).toBe(false);
    expect(Date.now() - startedAt, "waited out the connect timeout").toBeLessThan(1_000);
    expect(socket.ended, "a socket delivered after disconnect was left running").toBe(true);
  }, 30_000);
});

describe("WhatsAppBaileysBackend — a note the account owner wrote to themselves", () => {
  /**
   * The pattern the whole gateway family exists for, and the one WhatsApp made hardest: you
   * write to yourself and an agent answers there.
   *
   * MEASURED against a real paired account on 2026-08-30 — the envelope arrives as live traffic
   * (`upsert type=notify`, with content) and used to be discarded solely for `fromMe`. These
   * tests cover the BACKEND half of the narrowed guard: learning which JIDs are this account,
   * and remembering the ids it sent so it never answers its own reply.
   */
  const SELF_PN = "553500000001@s.whatsapp.net";
  const SELF_LID = "100000000000001:51@lid";

  /** An envelope the account owner typed to themselves, addressed the way the self-chat is. */
  function selfNote(id: string, jid: string = SELF_LID): unknown {
    return {
      key: { remoteJid: jid, fromMe: true, id },
      messageTimestamp: 1_700_000_000,
      pushName: "Paulo",
      message: { conversation: "o que e o LoopZero?" },
    };
  }

  it("answers a note to self once it has learned its own JIDs", async () => {
    const { backend, socket } = makeBackend();
    socket.user = { id: "553500000001:51@s.whatsapp.net", lid: "100000000000001:51@lid" };
    const seen: string[] = [];
    backend.onInbound(async (event) => {
      seen.push(event.text);
    });

    const connecting = backend.connect();
    await new Promise((r) => setTimeout(r, 10));
    socket.open();
    await connecting;

    socket.emit("messages.upsert", { type: "notify", messages: [selfNote("TYPED")] });
    await vi.waitFor(() => expect(seen).toHaveLength(1));

    expect(seen[0]).toBe("o que e o LoopZero?");
  });

  it("refuses the reply it sent itself, which is the loop the old blanket rule prevented", async () => {
    const { backend, socket } = makeBackend();
    socket.user = { id: "553500000001:51@s.whatsapp.net", lid: "100000000000001:51@lid" };
    const seen: string[] = [];
    backend.onInbound(async (event) => {
      seen.push(event.text);
    });

    const connecting = backend.connect();
    await new Promise((r) => setTimeout(r, 10));
    socket.open();
    await connecting;

    // Send, then feed the very id the socket acknowledged straight back as inbound — which is
    // exactly what WhatsApp does with our own message on every linked device.
    const sent = await backend.send({ to: "553500000001", isGroup: false, text: "answer" });
    expect(sent.ok).toBe(true);
    const ourId = (sent as { wamid?: string }).wamid;
    expect(ourId).toBeDefined();

    socket.emit("messages.upsert", { type: "notify", messages: [selfNote(ourId as string)] });
    await new Promise((r) => setTimeout(r, 20));

    expect(seen).toHaveLength(0);
  });

  it("answers nobody while it has not learned who it is", async () => {
    // A socket that reports no identity leaves `selfJids` empty, and empty must mean "refuse",
    // never "treat every chat as the self-chat" — the difference between silence and the agent
    // speaking inside a stranger's conversation.
    const { backend, socket } = makeBackend();
    const seen: string[] = [];
    backend.onInbound(async (event) => {
      seen.push(event.text);
    });

    const connecting = backend.connect();
    await new Promise((r) => setTimeout(r, 10));
    socket.open();
    await connecting;

    socket.emit("messages.upsert", { type: "notify", messages: [selfNote("TYPED", SELF_PN)] });
    await new Promise((r) => setTimeout(r, 20));

    expect(seen).toHaveLength(0);
  });
});

describe("WhatsAppBaileysBackend — pairing a caller can ASK about", () => {
  // `onQr` is PUSH: it fires when WhatsApp issues a code, which is a moment the caller does not
  // choose. A screen is PULL — it loads whenever someone opens it and has to ask what the state is
  // right now. With only the callback, showing a QR in a UI means the app keeping its own copy and
  // its own notion of whether the pairing already succeeded, which is the framework's bookkeeping
  // living in every consumer.
  const tick = () => new Promise((r) => setTimeout(r, 10));

  function pairingBackend() {
    const socket = new FakeSocket();
    let issue: ((qr: string) => void) | undefined;
    const backend = new WhatsAppBaileysBackend({
      sessionDir: "/tmp/does-not-matter",
      connectTimeoutMs: 500,
      socketFactory: async (opts) => {
        // The backend must ALWAYS supply one, or it cannot record what it never sees.
        issue = opts.onQr;
        return socket;
      },
    });
    return { backend, socket, issue: (qr: string) => issue?.(qr) };
  }

  it("is idle before connect, holds the newest QR while waiting, and clears it once open", async () => {
    const { backend, socket, issue } = pairingBackend();
    expect(backend.pairing).toEqual({ status: "idle" });

    const connecting = backend.connect();
    await tick();

    issue("QR-ONE");
    expect(backend.pairing.status).toBe("awaiting_scan");
    expect(backend.pairing.qr).toBe("QR-ONE");
    expect(typeof backend.pairing.qrAt).toBe("number");

    // WhatsApp reissues every ~20s, and a screen showing the previous square is a screen showing
    // something that no longer works.
    issue("QR-TWO");
    expect(backend.pairing.qr).toBe("QR-TWO");

    socket.open();
    await connecting;
    expect(backend.pairing.status).toBe("connected");
    expect(backend.pairing.qr, "a connected pairing still offered a code to scan").toBeUndefined();
  });

  it("still delivers every QR to a caller's own onQr", async () => {
    // Recording must not replace. An app wiring `onQr` to a log or a websocket keeps working.
    const seen: string[] = [];
    const socket = new FakeSocket();
    let issue: ((qr: string) => void) | undefined;
    const backend = new WhatsAppBaileysBackend({
      sessionDir: "/tmp/does-not-matter",
      connectTimeoutMs: 500,
      onQr: (qr) => seen.push(qr),
      socketFactory: async (opts) => {
        issue = opts.onQr;
        return socket;
      },
    });
    const connecting = backend.connect();
    await tick();
    issue?.("QR-A");
    issue?.("QR-B");
    socket.open();
    await connecting;
    expect(seen, "the caller's own onQr stopped being called").toEqual(["QR-A", "QR-B"]);
  });

  it("reports closed when the socket dies before anyone scans", async () => {
    const { backend, socket, issue } = pairingBackend();
    const connecting = backend.connect();
    await tick();
    issue("QR-ONE");
    socket.emit("connection.update", { connection: "close" });
    await connecting;
    expect(backend.pairing.status).toBe("closed");
    expect(backend.pairing.qr, "a dead socket still advertised its stale QR").toBeUndefined();
  });
});

describe("WhatsAppBaileysBackend — the recipient WhatsApp actually routes to (#82)", () => {
  it("sends to the JID the server resolves, not the string the caller typed", async () => {
    // MEASURED on a real paired account, 2026-08-30. Two sends seconds apart, same recipient:
    //
    //   5535900000001  (with the Brazilian ninth digit)  -> ok: true, wamid ...  NOT delivered
    //   553500000001   (without)                          -> ok: true, wamid ...  delivered
    //
    // Brazil has two live spellings of one line and only one of them routes. `send` built the JID
    // from whatever string it was given and reported the locally-generated wamid as proof — so the
    // caller's log, its metrics and its retry logic all recorded a success for a message nobody
    // received. `rules/error-handling.md` § 5 names that failure first.
    //
    // `onWhatsApp` asks the server which form it routes to, which fixes the ninth digit without a
    // Brazil-specific rule anywhere in this package: the answer is whatever the server says.
    const { backend, socket } = await connected();
    socket.registry = { "5535900000001": "553500000001@s.whatsapp.net" };

    const result = await backend.send({ to: "5535900000001", isGroup: false, text: "hi" });

    expect(result.ok).toBe(true);
    expect(socket.sent[0]?.jid, "sent to the number as typed, which does not route").toBe(
      "553500000001@s.whatsapp.net",
    );
  });

  it("refuses a number WhatsApp does not know, instead of reporting success", async () => {
    // The half that matters more than the ninth digit: a contract that reports success for a
    // message it discarded is not a documentation problem. The error names the number so the log
    // says which one, rather than leaving a wamid that resolves to nothing.
    const { backend, socket } = await connected();
    socket.registry = {};

    const result = await backend.send({ to: "5511900000000", isGroup: false, text: "hi" });

    expect(result.ok).toBe(false);
    // `undeliverable` rather than a new code: the union already says "the payload was fine and no
    // retry will change it", which is what a number that is not on WhatsApp is.
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("undeliverable");
    expect(result.error?.message).toContain("5511900000000");
    expect(socket.sent, "a message was sent to a number that does not resolve").toHaveLength(0);
  });

  it("asks once per recipient, then remembers for the life of the session", async () => {
    // One round-trip is the cost of the fix; paying it per message would make every send slower
    // for a fact that cannot change while the session lives.
    const { backend, socket } = await connected();
    socket.registry = { "5511999999999": "5511999999999@s.whatsapp.net" };

    await backend.send({ to: "5511999999999", isGroup: false, text: "one" });
    await backend.send({ to: "5511999999999", isGroup: false, text: "two" });

    expect(socket.asked).toEqual(["5511999999999"]);
    expect(socket.sent).toHaveLength(2);
  });

  it("does not ask about a group, which is not a phone number", async () => {
    // `onWhatsApp` answers about registered NUMBERS. A group JID is not one, and asking would
    // refuse every group message.
    const { backend, socket } = await connected();

    const result = await backend.send({ to: "120363000000000000", isGroup: true, text: "hi" });

    expect(result.ok).toBe(true);
    expect(socket.asked).toHaveLength(0);
    expect(socket.sent[0]?.jid).toBe("120363000000000000@g.us");
  });
});

describe("WhatsAppBaileysBackend — replying to the address a message came from (#84)", () => {
  it("sends to a qualified JID verbatim, instead of appending a domain to it", () => {
    // The other half of #84. Carrying `channelJid` back is useless if `send` cannot accept it:
    // `${to}@s.whatsapp.net` applied to `100000000000001@lid` produces
    // `100000000000001@lid@s.whatsapp.net`, which routes nowhere and reports ok.
    //
    // A string containing `@` is already an address. Pass it through.
    return connected().then(async ({ backend, socket }) => {
      const result = await backend.send({
        to: "100000000000001@lid",
        isGroup: false,
        text: "note",
      });

      expect(result.ok).toBe(true);
      expect(socket.sent[0]?.jid).toBe("100000000000001@lid");
    });
  });

  it("does not ask WhatsApp about a qualified JID, which is not a phone number", async () => {
    // `onWhatsApp` answers about NUMBERS. Asking it about a LID would get "not registered" and
    // refuse a message to an address that is perfectly valid.
    const { backend, socket } = await connected();
    socket.registry = {};

    const result = await backend.send({ to: "100000000000001@lid", isGroup: false, text: "note" });

    expect(result.ok).toBe(true);
    expect(socket.asked).toHaveLength(0);
  });
});

describe("WhatsAppAdapter — answering where a message came from", () => {
  it.each([
    ["a chat WhatsApp addresses by LID", "100000000000001:51@lid", "100000000000001@lid"],
    ["a chat addressed by number", "5511999999999@s.whatsapp.net", "5511999999999@s.whatsapp.net"],
  ])("reaches %s with the channel of the event", async (_kind, remoteJid, address) => {
    const { backend, socket } = makeBackend();
    // A LID is not a number, so WhatsApp knows nobody by its digits.
    socket.registry = { "5511999999999": "5511999999999@s.whatsapp.net" };
    const adapter = new WhatsAppAdapter(backend);
    const replies: Promise<unknown>[] = [];
    adapter.onInbound(async (event) => {
      replies.push(adapter.sendMessage({ channel: event.channel, text: "answer" }));
    });
    const connecting = adapter.connect();
    await new Promise((r) => setTimeout(r, 10));
    socket.open();
    await connecting;

    const envelope = {
      key: { remoteJid, fromMe: false, id: "M1" },
      messageTimestamp: 1_700_000_000,
      message: { conversation: "hello" },
    };
    socket.emit("messages.upsert", { type: "notify", messages: [envelope] });
    await vi.waitFor(() => expect(replies).toHaveLength(1));

    expect(await replies[0]).toMatchObject({ ok: true });
    expect(socket.sent.map((one) => one.jid)).toEqual([address]);
    await adapter.disconnect();
  });
});

describe("WhatsAppBaileysBackend — a connection WhatsApp closes", () => {
  const closed = (statusCode: number): BaileysConnectionUpdate => ({
    connection: "close",
    lastDisconnect: {
      error: Object.assign(new Error("Stream Errored"), { output: { statusCode } }),
    },
  });
  const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

  function fresh() {
    const sockets: FakeSocket[] = [];
    const backend = new WhatsAppBaileysBackend({
      sessionDir: "/tmp/does-not-matter",
      connectTimeoutMs: 500,
      reconnect: { initialDelayMs: 5 },
      socketFactory: async () => {
        const next = new FakeSocket();
        sockets.push(next);
        return next;
      },
    });
    return { backend, sockets };
  }

  it("finishes a pairing on the new connection WhatsApp asks for after the scan", async () => {
    const { backend, sockets } = fresh();
    const connecting = backend.connect();
    await tick();
    sockets[0]?.emit("connection.update", closed(515));
    await tick();
    expect(sockets).toHaveLength(2);
    sockets[1]?.open();

    expect(await connecting).toBe(true);
    expect(backend.pairing.status).toBe("connected");
    await backend.disconnect();
  });

  it("comes back after a dropped connection and still delivers messages", async () => {
    const { backend, sockets } = fresh();
    const heard: string[] = [];
    backend.onInbound(async (event) => void heard.push(event.text));
    const connecting = backend.connect();
    await tick();
    sockets[0]?.open();
    await connecting;

    sockets[0]?.emit("connection.update", closed(428));
    expect(backend.pairing.status).toBe("reconnecting");
    await tick(30);
    sockets[1]?.open();
    await tick();
    sockets[1]?.emit("messages.upsert", { type: "notify", messages: [inbound("back")] });
    await tick();

    expect(backend.pairing.status).toBe("connected");
    expect(heard).toEqual(["back"]);
    await backend.disconnect();
  });

  it("keeps trying while the network is away", async () => {
    const { backend, sockets } = fresh();
    const connecting = backend.connect();
    await tick();
    sockets[0]?.open();
    await connecting;
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    sockets[0]?.emit("connection.update", closed(408));
    await tick(30);
    sockets[1]?.emit("connection.update", closed(408));
    await tick(40);
    expect(sockets).toHaveLength(3);
    stderr.mockRestore();
    await backend.disconnect();
  });

  it("stays closed when the phone removed this device", async () => {
    const { backend, sockets } = fresh();
    const connecting = backend.connect();
    await tick();
    sockets[0]?.open();
    await connecting;

    sockets[0]?.emit("connection.update", closed(401));
    await tick(40);

    expect(backend.pairing.status).toBe("closed");
    expect(sockets).toHaveLength(1);
    await backend.disconnect();
  });

  it("does not come back after disconnect", async () => {
    const { backend, sockets } = fresh();
    const connecting = backend.connect();
    await tick();
    sockets[0]?.open();
    await connecting;

    sockets[0]?.emit("connection.update", closed(428));
    await backend.disconnect();
    await tick(40);

    expect(sockets).toHaveLength(1);
  });
});

describe("WhatsAppBaileysBackend: quoting the message it answers", () => {
  async function received(...messages: unknown[]) {
    const setup = await connected();
    const adapter = new WhatsAppAdapter(setup.backend);
    adapter.onInbound(async () => undefined);
    setup.socket.emit("messages.upsert", { messages, type: "notify" });
    return { ...setup, adapter };
  }

  it("quotes the message named by replyTo, on the first part only", async () => {
    const question = inbound("how much is it?", "Q1");
    const { adapter, backend, socket } = await received(question, inbound("another", "Q2"));

    const result = await adapter.sendMessage({
      channel: { id: "5511999999999", type: "dm" },
      text: "long answer ".repeat(500),
      replyTo: "Q1",
    });

    expect(result.ok).toBe(true);
    expect(socket.sent.length).toBeGreaterThan(1);
    expect(socket.quoted[0]).toBe(question);
    expect(socket.quoted.slice(1).every((quoted) => quoted === undefined)).toBe(true);
    await backend.disconnect();
  });

  it("sends the answer without a quote when it no longer has the message", async () => {
    const { adapter, backend, socket } = await received();

    const result = await adapter.sendMessage({
      channel: { id: "5511999999999", type: "dm" },
      text: "answer",
      replyTo: "GONE",
    });

    expect(result.ok).toBe(true);
    expect(socket.sent).toHaveLength(1);
    expect(socket.quoted).toEqual([undefined]);
    await backend.disconnect();
  });

  it("forgets the oldest messages", async () => {
    const many = Array.from({ length: 300 }, (_, i) => inbound(`m${i}`, `N${i}`));
    const { backend, socket } = await received(...many);
    const to = { to: "5511999999999", isGroup: false, text: "answer" };

    await backend.send({ ...to, replyTo: "N0" });
    await backend.send({ ...to, replyTo: "N299" });

    expect(socket.quoted).toEqual([undefined, many[299]]);
    await backend.disconnect();
  });
});
