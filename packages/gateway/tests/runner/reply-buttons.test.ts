/**
 * Buttons through the runner: `ctx.reply(text, { buttons })` and a blocking hook's auto reply
 * (`HookDecision.buttons`), so a chat command can answer with a button (issue #4).
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import type { ButtonCapability, OutboundButtonRows } from "../../src/adapter/base.js";
import { commandHook } from "../../src/hooks/chat-command.js";
import type { GatewayHook, PostOutboundContext } from "../../src/hooks/types.js";
import type { GatewayContext } from "../../src/runner/gateway-runner.js";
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

/** A mock that renders link and Mini App buttons, as the Telegram adapter does. */
class ButtonMockAdapter extends MockAdapter {
  override readonly buttonSupport: ButtonCapability = { actionKinds: ["url", "web_app"] };
}

const openPanel: OutboundButtonRows = [
  [{ label: "Open panel", action: { kind: "web_app", url: "https://panel.example/app" } }],
];

async function run(
  adapter: MockAdapter,
  options: {
    readonly reply?: (ctx: GatewayContext) => Promise<unknown>;
    readonly hooks?: ReadonlyArray<GatewayHook>;
    readonly text?: string;
  },
): Promise<void> {
  const runner = new GatewayRunner({
    adapters: [adapter],
    handler: async (_event, ctx) => {
      await options.reply?.(ctx);
    },
    hooks: options.hooks ?? [],
  });
  await runner.start();
  await adapter.emit(tg(options.text));
  // stop() drains in-flight handlers, so the assertions below see the finished send.
  await runner.stop();
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ctx.reply buttons", () => {
  it("a reply's buttons reach sendMessage unchanged", async () => {
    const adapter = new ButtonMockAdapter("telegram");
    await run(adapter, { reply: (ctx) => ctx.reply("Open the panel.", { buttons: openPanel }) });
    expect(adapter.sent[0]?.buttons).toBe(openPanel);
  });

  it("a reply without buttons builds an outbound with no buttons key", async () => {
    const adapter = new ButtonMockAdapter("telegram");
    await run(adapter, { reply: (ctx) => ctx.reply("plain") });
    expect("buttons" in (adapter.sent[0] ?? {})).toBe(false);
  });

  it("a reply with buttons to an adapter that declares none answers buttons_unsupported without sending", async () => {
    const adapter = new MockAdapter("telegram");
    let answer: unknown;
    await run(adapter, {
      reply: async (ctx) => {
        answer = await ctx.reply("Open the panel.", { buttons: openPanel });
      },
    });
    expect(answer).toEqual({
      ok: false,
      error: { code: "buttons_unsupported", message: "telegram adapter cannot send buttons" },
    });
    expect(adapter.sendAttempts).toBe(0);
  });
});

describe("a blocking hook's auto reply with buttons", () => {
  it("a chat command answers with its message and its buttons", async () => {
    const adapter = new ButtonMockAdapter("telegram");
    const command = commandHook(
      [
        {
          name: "panel",
          description: "open the panel",
          run: () => ({ block: true, message: "Open the panel.", buttons: openPanel }),
        },
      ],
      { helpCommand: false },
    );
    await run(adapter, { hooks: [command], text: "/panel" });
    expect(adapter.sent).toHaveLength(1);
    expect(adapter.sent[0]?.text).toBe("Open the panel.");
    expect(adapter.sent[0]?.buttons).toBe(openPanel);
  });

  it("an auto reply the adapter refuses is reported on stderr and to post_outbound", async () => {
    const writes: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((s: string | Uint8Array) => {
      writes.push(typeof s === "string" ? s : Buffer.from(s).toString("utf8"));
      return true;
    });
    const seen: PostOutboundContext[] = [];
    const adapter = new MockAdapter("telegram");
    await run(adapter, {
      hooks: [
        {
          name: "panel",
          pre_inbound: () => ({ block: true, message: "Open.", buttons: openPanel }),
        },
        { name: "audit", post_outbound: (ctx) => void seen.push(ctx) },
      ],
    });
    expect(adapter.sendAttempts).toBe(0);
    expect(seen[0]?.result.error?.code).toBe("buttons_unsupported");
    expect(writes.join("")).toContain(
      "auto-reply refused: buttons_unsupported: telegram adapter cannot send buttons",
    );
  });
});
