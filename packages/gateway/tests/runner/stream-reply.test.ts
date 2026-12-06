/** `ctx.stream()` — a handler's reply written a piece at a time, through `GatewayRunner`. */

import { describe, expect, it } from "vitest";

import type {
  OutboundMessage,
  SendResult,
  StreamingPreviewCapability,
} from "../../src/adapter/base.js";
import type { PostOutboundContext } from "../../src/hooks/types.js";
import type { GatewayHandler } from "../../src/runner/gateway-runner.js";
import { GatewayRunner } from "../../src/runner/gateway-runner.js";
import type { MessageEvent } from "../../src/types/message-event.js";
import { MockAdapter } from "../adapter/mock-adapter.js";

function tg(text = "hi"): MessageEvent {
  return {
    id: "tg-1",
    platform: "telegram",
    sender: { id: "100" },
    channel: { id: "1", type: "dm" },
    text,
    receivedAt: 0,
    telegram: { chatId: 1, messageId: 1, raw: {} },
  };
}

/** A mock that edits and previews, with an interval short enough for real timers. */
class PreviewMockAdapter extends MockAdapter {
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

async function runOnce(
  handler: GatewayHandler,
  adapter: MockAdapter,
  seen: PostOutboundContext[] = [],
): Promise<void> {
  const runner = new GatewayRunner({
    adapters: [adapter],
    handler,
    hooks: [{ name: "audit", post_outbound: (ctx) => void seen.push(ctx) }],
  });
  await runner.start();
  await adapter.emit(tg());
  // stop() drains in-flight handlers, so the assertions below see the finished turn.
  await runner.stop();
}

const LONG = "A streamed answer that is long enough to be previewed. ";

describe("ctx.stream", () => {
  it("previews on an adapter that declares streamingPreview and ends with the whole text", async () => {
    const adapter = new PreviewMockAdapter("telegram");

    await runOnce(async (_event, ctx) => {
      const reply = ctx.stream({ format: "markdown" });
      reply.append(LONG);
      await new Promise((resolve) => setTimeout(resolve, 20));
      reply.append("Done.");
      await reply.finish();
    }, adapter);

    expect(adapter.sent.map((m) => m.text)).toEqual([LONG]);
    expect(adapter.edits.at(-1)?.out).toEqual({
      channel: { id: "1", type: "dm" },
      text: `${LONG}Done.`,
      format: "markdown",
    });
  });

  it("fires post_outbound once, on finish, with the whole text and the finish result", async () => {
    const adapter = new PreviewMockAdapter("telegram");
    const seen: PostOutboundContext[] = [];
    let finished: SendResult | undefined;

    await runOnce(
      async (_event, ctx) => {
        const reply = ctx.stream();
        reply.append(LONG);
        await new Promise((resolve) => setTimeout(resolve, 20));
        reply.append("Done.");
        finished = await reply.finish();
      },
      adapter,
      seen,
    );

    expect(seen).toHaveLength(1);
    expect(seen[0]?.outbound.text).toBe(`${LONG}Done.`);
    expect(seen[0]?.result).toBe(finished);
  });

  it("sends the whole text once on an adapter without the capability", async () => {
    const adapter = new MockAdapter("telegram");

    await runOnce(async (_event, ctx) => {
      const reply = ctx.stream();
      reply.append(LONG);
      reply.append("Done.");
      await reply.finish();
    }, adapter);

    expect(adapter.sent.map((m) => m.text)).toEqual([`${LONG}Done.`]);
  });

  it("finishes a stream the handler left open when the handler returns", async () => {
    const adapter = new MockAdapter("telegram");
    const seen: PostOutboundContext[] = [];

    await runOnce(
      async (_event, ctx) => {
        ctx.stream().append("left open");
      },
      adapter,
      seen,
    );

    expect(adapter.sent.map((m) => m.text)).toEqual(["left open"]);
    expect(seen).toHaveLength(1);
  });

  it("finishes a stream the handler left open when the handler throws", async () => {
    const adapter = new MockAdapter("telegram");

    await runOnce(async (_event, ctx) => {
      ctx.stream().append("partial answer");
      throw new Error("model failed");
    }, adapter);

    expect(adapter.sent.map((m) => m.text)).toEqual(["partial answer"]);
  });

  it("leaves a stream with no text unfinished and sends nothing", async () => {
    const adapter = new MockAdapter("telegram");
    const seen: PostOutboundContext[] = [];

    await runOnce(
      async (_event, ctx) => {
        ctx.stream();
      },
      adapter,
      seen,
    );

    expect(adapter.sendAttempts).toBe(0);
    expect(seen).toEqual([]);
  });

  it("answers no_adapter, with no send, for an event from another platform", async () => {
    const adapter = new PreviewMockAdapter("slack");
    let result: SendResult | undefined;

    await runOnce(async (_event, ctx) => {
      const reply = ctx.stream();
      reply.append(LONG);
      result = await reply.finish();
    }, adapter);

    expect(result?.error?.code).toBe("no_adapter");
    expect(adapter.sendAttempts).toBe(0);
  });
});
