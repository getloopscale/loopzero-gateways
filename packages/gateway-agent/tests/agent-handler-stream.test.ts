import {
  BasePlatformAdapter,
  type GatewayContext,
  type MessageEvent,
  type OutboundMessage,
  type SendResult,
  StreamingReply,
} from "loopzero-gateway";
import { describe, expect, it } from "vitest";

import { type AgentHandlerOptions, createAgentHandler, type TurnAgent } from "../src/index.js";

/** A Telegram-like adapter that edits messages and previews streamed replies, with no wait between requests. */
class EditingAdapter extends BasePlatformAdapter {
  readonly platform = "telegram" as const;
  /** Every request in order: a send, or an edit of a message sent earlier. */
  readonly requests: Array<{ kind: "send" | "edit"; id: string; text: string }> = [];
  override readonly supportsEdit = true;
  override readonly streamingPreview = { minUpdateIntervalMs: 1, maxCharsPerMessage: () => 4000 };
  override async connect(): Promise<boolean> {
    return true;
  }
  override async disconnect(): Promise<void> {}
  override onInbound(): () => void {
    return () => {};
  }
  override async deliver(): Promise<"ok" | "no_handler" | "handler_threw"> {
    return "no_handler";
  }
  override async sendMessage(out: OutboundMessage): Promise<SendResult> {
    const id = `m${this.requests.filter((r) => r.kind === "send").length + 1}`;
    this.requests.push({ kind: "send", id, text: out.text });
    return { ok: true, messageId: id };
  }
  override async editMessage(id: string, out: OutboundMessage): Promise<SendResult> {
    this.requests.push({ kind: "edit", id, text: out.text });
    return { ok: true, messageId: id };
  }
  /** The text each message holds at the end, in the order the messages were sent. */
  final(): string[] {
    const texts = new Map<string, string>();
    for (const request of this.requests) texts.set(request.id, request.text);
    return [...texts.values()];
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

function contextFor(adapter: EditingAdapter): GatewayContext {
  return {
    event: EVENT,
    reply: (text, opts) => adapter.sendMessage({ channel: EVENT.channel, text, ...(opts ?? {}) }),
    stream: (opts) => new StreamingReply(adapter, { channel: EVENT.channel, ...(opts ?? {}) }),
  } as GatewayContext;
}

/**
 * An agent whose run hands `deltas` to `onDelta` one at a time, a tick apart, and then streams the
 * whole answer as one assistant message, as the SDK does.
 */
function deltaAgent(deltas: string[], status = "finished"): TurnAgent {
  return {
    async send(_prompt, options) {
      const onDelta = options?.onDelta as
        | ((args: { update: { type: string; text: string } }) => void)
        | undefined;
      for (const delta of deltas) {
        onDelta?.({ update: { type: "text-delta", text: delta } });
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      const whole = deltas.join("");
      return {
        stream: () =>
          (async function* () {
            yield { type: "assistant", message: { content: [{ type: "text", text: whole }] } };
          })(),
        wait: async () => ({
          status,
          ...(status === "error" ? { error: { code: "model_error" } } : {}),
        }),
      };
    },
  };
}

const PARAGRAPHS = [
  "The **moon** pulls on the oceans, and the water bulges toward it.\n\n",
  "The earth turns under that bulge, so a coast meets it twice a day.\n\n",
  "The sun adds a smaller pull of its own.",
];

async function run(
  adapter: EditingAdapter,
  agent: TurnAgent,
  extra: Partial<AgentHandlerOptions> = {},
): Promise<void> {
  const handler = createAgentHandler({
    agentFor: async () => ({ agent, release() {} }),
    streamReply: true,
    ...extra,
  });
  await handler(EVENT, contextFor(adapter));
}

describe("createAgentHandler with streamReply", () => {
  it("sends the start of the answer and edits that message as the rest arrives", async () => {
    const adapter = new EditingAdapter();

    await run(adapter, deltaAgent(PARAGRAPHS));

    // One message, sent early and edited; it ends as the whole answer, rendered for Telegram.
    expect(adapter.requests.filter((r) => r.kind === "send")).toHaveLength(1);
    expect(adapter.requests.filter((r) => r.kind === "edit").length).toBeGreaterThanOrEqual(1);
    expect(adapter.requests[0]?.text.length).toBeLessThan(PARAGRAPHS.join("").length);
    expect(adapter.final()).toEqual([PARAGRAPHS.join("").replace("**moon**", "moon")]);
  });

  it("ends the streamed message with what decorateReply appends", async () => {
    const adapter = new EditingAdapter();

    await run(adapter, deltaAgent(PARAGRAPHS), {
      decorateReply: (reply) => `${reply}\n\n12 tokens`,
    });

    expect(adapter.requests.some((r) => r.kind === "edit")).toBe(true);
    expect(adapter.final()).toHaveLength(1);
    expect(adapter.final()[0]).toMatch(/12 tokens$/);
  });

  it("sends the whole reply after the preview when the final text does not continue it", async () => {
    const adapter = new EditingAdapter();

    await run(adapter, deltaAgent(PARAGRAPHS), {
      decorateReply: (reply) => `Summary first.\n\n${reply}`,
    });

    // Nothing is lost: the reply the app decorated arrives whole, after the preview as it stood.
    const final = adapter.final();
    expect(final.length).toBeGreaterThanOrEqual(2);
    expect(final[final.length - 1]).toBe(
      `Summary first.\n\n${PARAGRAPHS.join("").replace("**moon**", "moon")}`,
    );
  });

  it("never shows a secret, even split across two deltas", async () => {
    const adapter = new EditingAdapter();
    const secret = "sk-live-0123456789";
    const deltas = [
      `${PARAGRAPHS[0]}The key is sk-live-01`,
      `23456789, kept here.\n\n`,
      PARAGRAPHS[2] as string,
    ];

    await run(adapter, deltaAgent(deltas), { secrets: [secret] });

    expect(adapter.requests.some((r) => r.kind === "edit")).toBe(true);
    for (const request of adapter.requests) expect(request.text).not.toContain("0123456789");
    expect(adapter.final().join("")).toContain("[redacted]");
  });

  it("replies once, with no edit, without streamReply", async () => {
    const adapter = new EditingAdapter();

    await run(adapter, deltaAgent(PARAGRAPHS), { streamReply: false });

    expect(adapter.requests.map((r) => r.kind)).toEqual(["send"]);
  });

  it("still sends errorText when a turn fails after its preview started", async () => {
    const adapter = new EditingAdapter();

    await expect(
      run(adapter, deltaAgent(PARAGRAPHS, "error"), { errorText: "Failed." }),
    ).rejects.toThrow();

    // The preview stays as it stood, and the error comes after it.
    expect(adapter.final().length).toBeGreaterThanOrEqual(2);
    expect(adapter.final()[adapter.final().length - 1]).toBe("Failed.");
  });
});
