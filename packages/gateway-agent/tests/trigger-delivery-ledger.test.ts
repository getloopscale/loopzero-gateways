import {
  BasePlatformAdapter,
  createMemoryDeliveryLedger,
  type OutboundMessage,
  type SendResult,
} from "loopzero-gateway";
import { describe, expect, it } from "vitest";

import { createTrigger, type TriggerOptions, type TurnAgent } from "../src/index.js";

class FakeAdapter extends BasePlatformAdapter {
  readonly platform = "telegram" as const;
  sent: OutboundMessage[] = [];
  override async connect(): Promise<boolean> {
    return true;
  }
  override async disconnect(): Promise<void> {}
  override onInbound(): () => void {
    return () => {};
  }
  override async deliver(): Promise<"ok" | "no_handler" | "handler_threw"> {
    return "ok";
  }
  override async sendMessage(out: OutboundMessage): Promise<SendResult> {
    this.sent.push(out);
    return { ok: true, messageId: "m" };
  }
}

const frame = (t: string) => ({
  type: "assistant",
  message: { content: [{ type: "text", text: t }] },
});

function setup(extra: Partial<TriggerOptions> = {}, opts: { fail?: string; ok?: boolean } = {}) {
  const adapter = new FakeAdapter();
  const state = { prompts: [] as string[], runs: 0, released: 0, lines: [] as string[] };
  const agent: TurnAgent = {
    async send(prompt: string) {
      state.prompts.push(prompt);
      return {
        stream: () =>
          (async function* () {
            yield frame("answer");
          })(),
        wait: async () =>
          opts.fail ? { status: "error", error: { code: opts.fail } } : { status: "finished" },
      };
    },
  };
  const trigger = createTrigger({
    name: "t",
    verify: async (req) => ({ ok: req.headers.get("x-sig") === "good" }),
    deliverTo: () => ({ adapter, channelId: "1" }),
    agent: async () => {
      state.runs++;
      return { agent, release: () => void state.released++ };
    },
    write: (l) => state.lines.push(l),
    ...extra,
  });
  const post = (id: string | undefined, body = "{}", sig = "good") =>
    trigger.handle(
      new Request("http://x/hooks/t", {
        method: "POST",
        body,
        headers: { "x-sig": sig, ...(id !== undefined ? { "x-delivery-id": id } : {}) },
      }),
    );
  return { adapter, state, trigger, post };
}

describe("createTrigger with a delivery ledger", () => {
  it("answers 200 for a delivery id a previous trigger already claimed in the same ledger", async () => {
    const deliveries = createMemoryDeliveryLedger();
    const before = setup({ deliveries });
    expect((await before.post("a")).status).toBe(202);
    await before.trigger.idle();

    const after = setup({ deliveries });
    expect((await after.post("a")).status).toBe(200);
    await after.trigger.idle();

    expect(after.state.runs).toBe(0);
  });

  it("runs a delivery the ledger released after the reply adapter was not ready", async () => {
    const deliveries = createMemoryDeliveryLedger();
    const { post, trigger, state } = setup({ deliveries });
    expect((await post("a")).status).toBe(202);
    await trigger.idle();
    await deliveries.release("a");

    expect((await post("a")).status).toBe(202);
    await trigger.idle();
    expect(state.runs).toBe(2);
  });
});
