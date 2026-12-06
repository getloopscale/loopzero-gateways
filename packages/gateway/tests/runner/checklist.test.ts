/** `ctx.checklist()` — the steps of a handler's long task, through `GatewayRunner`. */

import { describe, expect, it } from "vitest";

import type {
  OutboundMessage,
  SendResult,
  StreamingPreviewCapability,
} from "../../src/adapter/base.js";
import type { GatewayHandler } from "../../src/runner/gateway-runner.js";
import { GatewayRunner } from "../../src/runner/gateway-runner.js";
import type { MessageEvent } from "../../src/types/message-event.js";
import { MockAdapter } from "../adapter/mock-adapter.js";

function tg(): MessageEvent {
  return {
    id: "tg-1-55",
    platform: "telegram",
    sender: { id: "100" },
    channel: { id: "1", type: "group", topicId: "9" },
    text: "@bot check the rivals",
    receivedAt: 0,
    telegram: { chatId: 1, messageId: 55, threadId: 9, raw: {} },
  };
}

/** A mock that edits, with an interval short enough for real timers. */
class EditingMockAdapter extends MockAdapter {
  override readonly supportsEdit = true;
  override readonly streamingPreview: StreamingPreviewCapability = {
    minUpdateIntervalMs: 1,
    maxCharsPerMessage: () => 4000,
  };
  readonly edits: Array<{ id: string; out: OutboundMessage }> = [];

  override async editMessage(messageId: string, out: OutboundMessage): Promise<SendResult> {
    this.edits.push({ id: messageId, out });
    return { ok: true, messageId };
  }
}

async function runOnce(handler: GatewayHandler, adapter: MockAdapter): Promise<void> {
  const runner = new GatewayRunner({ adapters: [adapter], handler });
  await runner.start();
  await adapter.emit(tg());
  await runner.stop();
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

describe("ctx.checklist", () => {
  it("sends the list in the event's topic, as a reply to the message that asked", async () => {
    const adapter = new EditingMockAdapter("telegram");

    await runOnce(async (_event, ctx) => {
      const list = ctx.checklist?.({ title: "Rival check" });
      list?.add("Read the pricing pages", "running");
      await settle();
      await list?.finish("done");
    }, adapter);

    expect(adapter.sent[0]).toMatchObject({
      channel: { id: "1", type: "group", topicId: "9" },
      replyTo: "55",
      text: "Rival check\n⏳ Read the pricing pages",
    });
    expect(adapter.edits.at(-1)?.out.text).toBe("Rival check\n✅ Read the pricing pages");
  });

  it("marks the running step failed when the handler throws without finishing the list", async () => {
    const adapter = new EditingMockAdapter("telegram");

    await runOnce(async (_event, ctx) => {
      ctx.checklist?.().add("Write the summary", "running");
      await settle();
      throw new Error("model unavailable");
    }, adapter);

    expect(adapter.edits.at(-1)?.out.text).toBe("❌ Write the summary");
  });

  it("marks the running step done when the handler returns without finishing the list", async () => {
    const adapter = new EditingMockAdapter("telegram");

    await runOnce(async (_event, ctx) => {
      ctx.checklist?.().add("Write the summary", "running");
      await settle();
    }, adapter);

    expect(adapter.edits.at(-1)?.out.text).toBe("✅ Write the summary");
  });
});
