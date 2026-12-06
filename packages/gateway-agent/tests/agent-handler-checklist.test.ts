import {
  BasePlatformAdapter,
  GatewayRunner,
  type MessageEvent,
  type OutboundMessage,
  type SendResult,
  type StreamingPreviewCapability,
} from "loopzero-gateway";
import { describe, expect, it } from "vitest";

import { createAgentHandler, type TurnAgent } from "../src/index.js";

/** An adapter that edits, so a checklist is shown; the interval is short enough for real timers. */
class EditingAdapter extends BasePlatformAdapter {
  readonly platform = "telegram" as const;
  override readonly supportsEdit = true;
  override readonly streamingPreview: StreamingPreviewCapability = {
    minUpdateIntervalMs: 1,
    maxCharsPerMessage: () => 4000,
  };
  sent: OutboundMessage[] = [];
  edits: Array<{ id: string; out: OutboundMessage }> = [];
  private handler?: (event: MessageEvent) => Promise<void>;
  override async connect(): Promise<boolean> {
    return true;
  }
  override async disconnect(): Promise<void> {}
  override async sendMessage(out: OutboundMessage): Promise<SendResult> {
    this.sent.push(out);
    return { ok: true, messageId: `m${this.sent.length}` };
  }
  override async editMessage(id: string, out: OutboundMessage): Promise<SendResult> {
    this.edits.push({ id, out });
    return { ok: true, messageId: id };
  }
  override async deliver(e: MessageEvent): Promise<"ok" | "no_handler" | "handler_threw"> {
    return this.runHandler(this.handler, e);
  }
  override onInbound(handler: (event: MessageEvent) => Promise<void>): () => void {
    this.handler = handler;
    return () => {};
  }
  async emit(e: MessageEvent): Promise<void> {
    await this.handler?.(e);
  }
  /** The last text of message `id`. */
  shown(id: string): string | undefined {
    const edit = this.edits.filter((e) => e.id === id).at(-1);
    return edit?.out.text ?? this.sent[Number(id.slice(1)) - 1]?.text;
  }
}

const EVENT = {
  id: "tg-1-5",
  platform: "telegram",
  sender: { id: "100" },
  channel: { id: "1", type: "group" },
  text: "@bot check the rivals",
  receivedAt: 0,
  telegram: { chatId: 1, messageId: 5, raw: {} },
} as unknown as MessageEvent;

const toolUse = (name: string) => ({
  type: "assistant",
  message: { content: [{ type: "tool_use", id: name, name, input: {} }] },
});
const text = (t: string) => ({
  type: "assistant",
  message: { content: [{ type: "text", text: t }] },
});
const pause = () => new Promise((resolve) => setTimeout(resolve, 5));

function agentOf(frames: unknown[], status = "finished"): TurnAgent {
  return {
    async send() {
      return {
        stream: () =>
          (async function* () {
            for (const f of frames) {
              await pause();
              yield f as { type: string };
            }
            // The model takes a moment after its last call, as a real one does.
            await pause();
          })(),
        wait: async () => ({ status }),
      };
    },
  };
}

async function turn(agent: TurnAgent, extra: Record<string, unknown>) {
  const adapter = new EditingAdapter();
  const runner = new GatewayRunner({
    adapters: [adapter],
    handler: createAgentHandler({
      agentFor: async () => ({ agent, release: () => {} }),
      ...extra,
    }),
  });
  await runner.start();
  await adapter.emit(EVENT);
  await runner.stop();
  return adapter;
}

describe("createAgentHandler with progressChecklist", () => {
  it("shows each tool call as a step of one list, then the answer as its own message", async () => {
    const agent = agentOf([
      toolUse("read_news"),
      toolUse("search_x"),
      text("Two rivals changed prices."),
    ]);

    const adapter = await turn(agent, { progressChecklist: true });

    expect(adapter.sent.map((m) => m.text)).toEqual([
      expect.stringContaining("read_news"),
      "Two rivals changed prices.",
    ]);
    expect(adapter.shown("m1")).toBe("✅ read_news\n✅ search_x");
  });

  it("names the steps with the progress function when the app gives one", async () => {
    const agent = agentOf([toolUse("read_news"), text("Done.")]);

    const adapter = await turn(agent, {
      progressChecklist: { title: "Rival check" },
      progress: (output: { type: string; name?: string }) =>
        output.type === "tool-call" ? `Reading the news (${output.name})` : undefined,
    });

    expect(adapter.shown("m1")).toBe("Rival check\n✅ Reading the news (read_news)");
  });

  it("marks the step that was running failed when the turn fails", async () => {
    const agent = agentOf([toolUse("read_news")], "error");

    const adapter = await turn(agent, { progressChecklist: true });

    expect(adapter.shown("m1")).toBe("❌ read_news");
  });

  it("sends no list for a turn that calls no tool", async () => {
    const adapter = await turn(agentOf([text("Hi.")]), { progressChecklist: true });

    expect(adapter.sent.map((m) => m.text)).toEqual(["Hi."]);
  });
});
