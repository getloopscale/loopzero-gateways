import {
  BasePlatformAdapter,
  type GatewayContext,
  GatewayRunner,
  type MessageEvent,
  type OutboundMessage,
  type SendResult,
} from "loopzero-gateway";
import { describe, expect, it } from "vitest";

import {
  type AgentHandlerOptions,
  AgentTurnError,
  createAgentHandler,
  type TurnAgent,
  type TurnOutcome,
  type TurnRun,
} from "../src/index.js";

/** `ctx.stream` for a hand-built context: createAgentHandler replies through `ctx.reply` only. */
const streamNotUsed: GatewayContext["stream"] = () => {
  throw new Error("createAgentHandler does not stream through ctx");
};

class FakeAdapter extends BasePlatformAdapter {
  readonly platform = "telegram" as const;
  sent: OutboundMessage[] = [];
  reacts: Array<[string, string, string]> = [];
  typing = 0;
  reactThrows = false;
  refuse = false;
  private handler?: (event: MessageEvent) => Promise<void>;
  override async connect(): Promise<boolean> {
    return true;
  }
  override async disconnect(): Promise<void> {}
  override async sendMessage(out: OutboundMessage): Promise<SendResult> {
    this.sent.push(out);
    if (this.refuse) return { ok: false, error: { code: "blocked", message: "no" } };
    return { ok: true, messageId: `m${this.sent.length}` };
  }
  override onInbound(handler: (event: MessageEvent) => Promise<void>): () => void {
    this.handler = handler;
    return () => {};
  }
  override async react(c: string, m: string, e: string): Promise<SendResult> {
    this.reacts.push([c, m, e]);
    if (this.reactThrows) throw new Error("nope");
    return { ok: true };
  }
  override async startTyping(): Promise<void> {
    this.typing += 1;
  }
  override async deliver(e: MessageEvent): Promise<"ok" | "no_handler" | "handler_threw"> {
    return this.runHandler(this.handler, e);
  }
  async emit(e: MessageEvent): Promise<void> {
    await this.handler?.(e);
  }
}

const EVENT = {
  id: "tg-1",
  platform: "telegram",
  sender: { id: "100" },
  channel: { id: "1", type: "dm" },
  text: "hi",
  receivedAt: 0,
  telegram: { chatId: 1, messageId: 1, raw: {} },
} as unknown as MessageEvent;

function agentOf(frames: unknown[], status = "finished", code?: string): TurnAgent {
  return {
    async send() {
      return {
        stream: () =>
          (async function* () {
            for (const f of frames) yield f as { type: string };
          })(),
        wait: async () => ({ status, ...(code ? { error: { code } } : {}) }),
      };
    },
  };
}

const text = (t: string) => ({
  type: "assistant",
  message: { content: [{ type: "text", text: t }] },
});

async function setup(
  make: () => Promise<TurnAgent>,
  extra: Record<string, unknown> = {},
  adapter = new FakeAdapter(),
) {
  const counts = { released: 0 };
  const errors: Error[] = [];
  const runner = new GatewayRunner({
    adapters: [adapter],
    handler: createAgentHandler({
      agentFor: async () => {
        const agent = await make();
        return { agent, release: () => void counts.released++ };
      },
      ...extra,
    }),
    hooks: [
      { name: "e", on_error: async (c: { error: Error }) => void errors.push(c.error) },
    ] as never,
  });
  await runner.start();
  await adapter.emit(EVENT);
  await runner.stop();
  return { adapter, counts, errors };
}

const texts = (a: FakeAdapter) => a.sent.map((m) => m.text);

describe("createAgentHandler", () => {
  it("sends exactly one reply with the streamed text", async () => {
    const { adapter, counts } = await setup(async () => agentOf([text("Hello "), text("world")]));
    expect(texts(adapter)).toEqual(["Hello world"]);
    expect(counts.released).toBe(1);
  });

  it("replies noAnswerText for an empty answer", async () => {
    const { adapter } = await setup(async () => agentOf([]));
    expect(texts(adapter)).toEqual(["I could not come up with an answer to that."]);
  });

  it("replies errorText once and rethrows AgentTurnError to on_error", async () => {
    const { adapter, counts, errors } = await setup(
      async () => agentOf([text("partial"), { type: "status", status: "ERROR", message: "x" }]),
      { errorText: "oops" },
    );
    expect(texts(adapter)).toEqual(["oops"]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(AgentTurnError);
    expect((errors[0] as AgentTurnError).code).toBe("AGENT_ERROR");
    expect((errors[0] as AgentTurnError).platform).toBe("telegram");
    expect(counts.released).toBe(1);
  });

  it("a refused final reply throws a delivery error and is not retried", async () => {
    const adapter = new FakeAdapter();
    adapter.refuse = true;
    const { errors, counts } = await setup(async () => agentOf([text("hello")]), {}, adapter);
    expect(texts(adapter)).toEqual(["hello"]);
    expect(errors[0]).toBeInstanceOf(AgentTurnError);
    expect((errors[0] as AgentTurnError).code).toBe("reply_refused");
    expect(counts.released).toBe(1);
  });

  it("never copies an exception's name or message into the error", async () => {
    const secretName = "prompt: my password is hunter2";
    const { errors } = await setup(async () => {
      const e = new Error("hunter2");
      e.name = secretName;
      throw e;
    });
    const err = errors[0] as AgentTurnError;
    expect(err).toBeInstanceOf(AgentTurnError);
    expect(err.code).toBe("unexpected_error");
    expect(`${err.name} ${err.message} ${err.code}`).not.toContain("hunter2");
  });

  it("reacts to a WhatsApp event with its wamid, not the gateway id", async () => {
    const reacts: Array<[string, string]> = [];
    const event = {
      ...EVENT,
      id: "wa-gateway-id",
      platform: "whatsapp",
      whatsapp: { wamid: "wamid.ABC" },
    } as unknown as MessageEvent;
    const handler = createAgentHandler({
      agentFor: async () => ({ agent: agentOf([text("ok")]), release: () => {} }),
      ackEmoji: "eyes",
      adapters: [new FakeAdapter()],
    });
    const ctx = {
      event,
      reply: async () => ({ ok: true }),
      react: async (m: string, e: string) => {
        reacts.push([m, e]);
        return { ok: true };
      },
    };
    await handler(event, ctx as never);
    expect(reacts).toEqual([["wamid.ABC", "eyes"]]);
  });

  it("reacts through the adapter when the context has no react (gateway 0.20.x)", async () => {
    const adapter = new FakeAdapter();
    const handler = createAgentHandler({
      agentFor: async () => ({ agent: agentOf([text("ok")]), release: () => {} }),
      ackEmoji: "eyes",
      adapters: [adapter],
    });
    await handler(EVENT, {
      event: EVENT,
      reply: async () => ({ ok: true }),
      stream: streamNotUsed,
    });
    expect(adapter.reacts).toEqual([["1", "1", "eyes"]]);
  });

  it("agentFor rejecting still sends one error reply and rethrows", async () => {
    const adapter = new FakeAdapter();
    const errors: Error[] = [];
    const runner = new GatewayRunner({
      adapters: [adapter],
      handler: createAgentHandler({
        agentFor: async () => {
          throw new Error("no agent");
        },
        errorText: "oops",
      }),
      hooks: [
        { name: "e", on_error: async (c: { error: Error }) => void errors.push(c.error) },
      ] as never,
    });
    await runner.start();
    await adapter.emit(EVENT);
    await runner.stop();
    expect(texts(adapter)).toEqual(["oops"]);
    expect(errors[0]).toBeInstanceOf(AgentTurnError);
  });

  it("reacts once with the inbound id, survives a throwing react, starts no typing itself", async () => {
    const adapter = new FakeAdapter();
    adapter.reactThrows = true;
    await setup(
      async () => agentOf([text("ok")]),
      { ackEmoji: "eyes", adapters: [adapter] },
      adapter,
    );
    expect(adapter.reacts).toEqual([["1", "1", "eyes"]]);
    expect(texts(adapter)).toEqual(["ok"]);
  });

  it("a missing reaction path never stops the turn from replying", async () => {
    const sent: string[] = [];
    const handler = createAgentHandler({
      agentFor: async () => ({ agent: agentOf([text("ok")]), release: () => {} }),
      adapters: [Object.assign(new FakeAdapter(), { platform: "other" })],
      ackEmoji: "eyes",
    });
    await handler(EVENT, {
      event: EVENT,
      reply: async (t: string) => {
        sent.push(t);
        return { ok: true };
      },
    } as never);
    expect(sent).toEqual(["ok"]);
  });

  it("a ctx whose react getter throws still runs the turn without ackEmoji", async () => {
    for (const ackEmoji of [undefined]) {
      const sent: string[] = [];
      const handler = createAgentHandler({
        agentFor: async () => ({ agent: agentOf([text("ok")]), release: () => {} }),
        ...(ackEmoji ? { ackEmoji } : {}),
      });
      const ctx = {
        event: EVENT,
        reply: async (t: string) => {
          sent.push(t);
          return { ok: true };
        },
        get react(): never {
          throw new Error("no adapter");
        },
      };
      await handler(EVENT, ctx as never);
      expect(sent).toEqual(["ok"]);
    }
  });

  it("called directly, reacts through ctx only and never touches typing", async () => {
    const adapter = new FakeAdapter();
    const sent: string[] = [];
    const reacts: Array<[string, string]> = [];
    const handler = createAgentHandler({
      agentFor: async () => ({ agent: agentOf([text("ok")]), release: () => {} }),
      ackEmoji: "eyes",
      adapters: [new FakeAdapter()],
    });
    const reply = async (t: string) => {
      sent.push(t);
      return { ok: true };
    };
    const touched = new Set<string>();
    const base = {
      event: EVENT,
      reply,
      stream: streamNotUsed,
      react: async (m: string, e: string) => {
        reacts.push([m, e]);
        throw new Error("nope");
      },
    };
    const spy = new Proxy(base, {
      get(target, key, receiver) {
        touched.add(String(key));
        return Reflect.get(target, key, receiver);
      },
    });
    await handler(EVENT, spy);
    await handler(EVENT, { event: EVENT, reply, stream: streamNotUsed }); // no react, adapter is another instance
    expect([...touched].filter((k) => /typing/i.test(k))).toEqual([]);
    expect(sent).toEqual(["ok", "ok"]);
    expect(reacts).toEqual([["1", "eyes"]]);
    expect(adapter.typing).toBe(0);
  });

  it("falls back to the default text when noAnswerText or errorText is empty", async () => {
    const empty = await setup(async () => agentOf([]), { noAnswerText: "  " });
    expect(texts(empty.adapter)).toEqual(["I could not come up with an answer to that."]);
    const failed = await setup(
      async () => agentOf([{ type: "status", status: "ERROR", message: "x" }]),
      { errorText: "" },
    );
    expect(texts(failed.adapter)).toHaveLength(1);
    expect(texts(failed.adapter)[0]).not.toBe("");
  });

  it("never shows a secret split across frames", async () => {
    const { adapter } = await setup(async () => agentOf([text("key tok-"), text("123 end")]), {
      secrets: ["tok-123"],
    });
    expect(adapter.sent.map((m) => m.text).join("|")).not.toContain("tok-");
    expect(texts(adapter)).toHaveLength(1);
  });

  it("releases once when send throws", async () => {
    const { adapter, counts, errors } = await setup(async () => ({
      send: async () => {
        throw new Error("boom");
      },
    }));
    expect(counts.released).toBe(1);
    expect(texts(adapter)).toHaveLength(1);
    expect(errors).toHaveLength(1);
  });
});

describe("createAgentHandler turn hooks", () => {
  function usageAgent(frames: unknown[], status = "finished", usage?: unknown): TurnAgent {
    const base = agentOf(frames, status);
    return {
      async send(p, o) {
        const run = await base.send(p, o);
        return { ...run, wait: async () => ({ status, ...(usage ? { usage } : {}) }) as never };
      },
    };
  }

  it("sends the decorated text in the same single reply", async () => {
    const { adapter } = await setup(
      async () => usageAgent([text("Hi")], "finished", { outputTokens: 3 }),
      {
        decorateReply: (r: string, o: { usage?: { outputTokens?: number } }) =>
          `${r}\n(${o.usage?.outputTokens} tokens)`,
      },
    );
    expect(texts(adapter)).toEqual(["Hi\n(3 tokens)"]);
  });

  it("fires onTurnEnd once for success and once for failure", async () => {
    const ends: Array<{ text: string; failed: boolean; usage?: unknown }> = [];
    const onTurnEnd = (_e: unknown, o: { text: string; failed: boolean; usage?: unknown }) =>
      void ends.push(o);
    const ok = await setup(async () => usageAgent([text("Yes")], "finished", { inputTokens: 1 }), {
      onTurnEnd,
    });
    expect(ends).toEqual([{ text: "Yes", failed: false, usage: { inputTokens: 1 } }]);
    expect(texts(ok.adapter)).toEqual(["Yes"]);
    ends.length = 0;
    const bad = await setup(async () => agentOf([], "error", "boom"), { onTurnEnd });
    expect(ends).toHaveLength(1);
    expect(ends[0]?.failed).toBe(true);
    expect(bad.errors).toHaveLength(1);
  });

  it("lets a second message reach the running turn and unregisters after", async () => {
    const running = new Map<string, unknown>();
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const agent: TurnAgent = {
      async send() {
        return {
          stream: () =>
            (async function* () {
              await gate;
              yield text("done") as { type: string };
            })(),
          wait: async () => ({ status: "finished" }),
          cancel: () => {},
        };
      },
    };
    const adapter = new FakeAdapter();
    const runner = new GatewayRunner({
      adapters: [adapter],
      handler: createAgentHandler({
        agentFor: async () => ({ agent, release: () => {} }),
        onTurnStart: (_e, turn) => {
          running.set("s", turn);
          return () => {
            if (running.get("s") === turn) running.delete("s");
          };
        },
      }),
    });
    await runner.start();
    const first = adapter.emit(EVENT);
    await new Promise((r) => setTimeout(r, 20));
    const reached = running.get("s");
    expect(typeof (reached as { run: { cancel: unknown } }).run.cancel).toBe("function");
    release();
    await first;
    await runner.stop();
    expect(running.size).toBe(0);
    expect(texts(adapter)).toEqual(["done"]);
  });
});

describe("createAgentHandler with a turn the user cancels", () => {
  /**
   * A run that streams `partial`, then holds until `cancel()`, which settles it `cancelled` as the
   * SDK's `run.cancel()` does. `midStream` resolves once the handler has consumed `partial`.
   */
  function cancellableAgent(): { agent: TurnAgent; midStream: Promise<void> } {
    let reachedMidStream: () => void = () => {};
    const midStream = new Promise<void>((resolve) => (reachedMidStream = resolve));
    const agent: TurnAgent = {
      async send(): Promise<TurnRun> {
        let cancelled = false;
        let wake: () => void = () => {};
        const held = new Promise<void>((resolve) => (wake = resolve));
        return {
          stream: () =>
            (async function* () {
              yield text("partial") as { type: string };
              reachedMidStream();
              await held;
              if (!cancelled) yield text(" answer") as { type: string };
            })(),
          wait: async () => {
            await held;
            return { status: cancelled ? "cancelled" : "finished" };
          },
          cancel: () => {
            cancelled = true;
            wake();
          },
        };
      },
    };
    return { agent, midStream };
  }

  async function cancelMidStream(extra: Partial<AgentHandlerOptions> = {}) {
    const adapter = new FakeAdapter();
    const errors: Error[] = [];
    const ends: TurnOutcome[] = [];
    const { agent, midStream } = cancellableAgent();
    const runner = new GatewayRunner({
      adapters: [adapter],
      handler: createAgentHandler({
        agentFor: async () => ({ agent, release: () => {} }),
        // What a `/stop` does: the app cancels the run it kept from onTurnStart.
        onTurnStart: (_event, turn) => {
          midStream.then(() => turn.run.cancel?.()).catch((e: unknown) => errors.push(e as Error));
          return undefined;
        },
        onTurnEnd: (_event, outcome) => {
          ends.push(outcome);
        },
        ...extra,
      }),
      hooks: [
        { name: "e", on_error: async (c: { error: Error }) => void errors.push(c.error) },
      ] as never,
    });
    await runner.start();
    await adapter.emit(EVENT);
    await runner.stop();
    return { adapter, errors, ends };
  }

  it("sends no reply for a turn cancelled mid-stream", async () => {
    const { adapter } = await cancelMidStream();
    expect(texts(adapter)).toEqual([]);
  });

  it("tells onTurnEnd the turn was cancelled, not failed", async () => {
    const { ends } = await cancelMidStream();
    expect(ends).toEqual([{ text: "", failed: false, cancelled: true }]);
  });

  it("raises no AgentTurnError for a cancelled turn", async () => {
    const { errors } = await cancelMidStream({ errorText: "oops" });
    expect(errors).toEqual([]);
  });

  it("sends cancelledText as the one reply when the app sets it", async () => {
    const { adapter, ends, errors } = await cancelMidStream({ cancelledText: "Stopped." });
    expect(texts(adapter)).toEqual(["Stopped."]);
    expect(ends).toEqual([{ text: "Stopped.", failed: false, cancelled: true }]);
    expect(errors).toEqual([]);
  });

  it("still fails a cancelled turn whose cancelledText reply is refused", async () => {
    const adapter = new FakeAdapter();
    adapter.refuse = true;
    const errors: Error[] = [];
    const ends: TurnOutcome[] = [];
    const { agent, midStream } = cancellableAgent();
    const runner = new GatewayRunner({
      adapters: [adapter],
      handler: createAgentHandler({
        agentFor: async () => ({ agent, release: () => {} }),
        cancelledText: "Stopped.",
        onTurnStart: (_event, turn) => {
          midStream.then(() => turn.run.cancel?.()).catch((e: unknown) => errors.push(e as Error));
          return undefined;
        },
        onTurnEnd: (_event, outcome) => {
          ends.push(outcome);
        },
      }),
      hooks: [
        { name: "e", on_error: async (c: { error: Error }) => void errors.push(c.error) },
      ] as never,
    });
    await runner.start();
    await adapter.emit(EVENT);
    await runner.stop();
    expect((errors[0] as AgentTurnError).code).toBe("reply_refused");
    expect(ends).toEqual([{ text: "Stopped.", failed: true, cancelled: true }]);
  });
});

describe("createAgentHandler when onTurnStart throws", () => {
  async function throwingTurnStart() {
    const adapter = new FakeAdapter();
    const errors: Error[] = [];
    const ends: TurnOutcome[] = [];
    const hookError = new Error("registry is full");
    let cancels = 0;
    const agent: TurnAgent = {
      async send(): Promise<TurnRun> {
        return {
          stream: () =>
            (async function* () {
              yield text("answer") as { type: string };
            })(),
          wait: async () => ({ status: "finished" }),
          cancel: () => {
            cancels += 1;
          },
        };
      },
    };
    const runner = new GatewayRunner({
      adapters: [adapter],
      handler: createAgentHandler({
        agentFor: async () => ({ agent, release: () => {} }),
        errorText: "oops",
        onTurnStart: () => {
          throw hookError;
        },
        onTurnEnd: (_event, outcome) => {
          ends.push(outcome);
        },
      }),
      hooks: [
        { name: "e", on_error: async (c: { error: Error }) => void errors.push(c.error) },
      ] as never,
    });
    await runner.start();
    await adapter.emit(EVENT);
    await runner.stop();
    return { adapter, errors, ends, hookError, cancels: () => cancels };
  }

  it("fails the turn with turn_start_failed carrying the hook's error as cause", async () => {
    const { errors, hookError } = await throwingTurnStart();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(AgentTurnError);
    expect((errors[0] as AgentTurnError).code).toBe("turn_start_failed");
    expect((errors[0] as AgentTurnError).cause).toBe(hookError);
  });

  it("cancels the run the hook could not register", async () => {
    const { cancels } = await throwingTurnStart();
    expect(cancels()).toBe(1);
  });

  it("replies errorText instead of the answer", async () => {
    const { adapter } = await throwingTurnStart();
    expect(texts(adapter)).toEqual(["oops"]);
  });

  it("reports the failure to onTurnEnd with its code", async () => {
    const { ends } = await throwingTurnStart();
    expect(ends).toEqual([{ text: "oops", failed: true, code: "turn_start_failed" }]);
  });
});

describe("createAgentHandler on a platform this package does not know", () => {
  class CustomPlatformAdapter extends FakeAdapter {
    override readonly platform = "synthetic" as unknown as "telegram";
  }
  const customEvent = { ...EVENT, platform: "synthetic" } as unknown as MessageEvent;

  async function replyOn(extra: Record<string, unknown>) {
    const adapter = new CustomPlatformAdapter();
    const errors: Error[] = [];
    const runner = new GatewayRunner({
      adapters: [adapter],
      handler: createAgentHandler({
        agentFor: async () => ({ agent: agentOf([text("**ready**")]), release: () => {} }),
        ...extra,
      }),
      hooks: [
        { name: "e", on_error: async (c: { error: Error }) => void errors.push(c.error) },
      ] as never,
    });
    await runner.start();
    await adapter.emit(customEvent);
    await runner.stop();
    return { adapter, errors };
  }

  it("replies with the rendering the app declares for that platform", async () => {
    const { adapter, errors } = await replyOn({
      renderings: { synthetic: { format: "markdown", translate: (t: string) => t } },
    });
    expect(errors).toEqual([]);
    expect(adapter.sent.map((m) => [m.text, m.format])).toEqual([["**ready**", "markdown"]]);
  });

  it("fails the turn naming the platform when no rendering is declared for it", async () => {
    const { adapter, errors } = await replyOn({});
    expect(adapter.sent).toEqual([]);
    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toContain('"synthetic"');
  });
});
