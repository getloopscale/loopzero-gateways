/**
 * Streaming preview on Discord: `StreamingReply` sends one message through the channel and edits
 * it with one REST PATCH. Every platform call is a spy on the client's own objects.
 */

import { Routes } from "discord.js";
import { StreamingReply } from "loopzero-gateway";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DiscordAdapter } from "../src/adapter.js";
import { DISCORD_MAX_MESSAGE } from "../src/split.js";

const CHANNEL = { id: "c1", type: "group" } as const;
const SENTENCE = "The quick brown fox jumps over the lazy dog. ";

describe("DiscordAdapter streaming preview", () => {
  let adapter: DiscordAdapter;
  let send: ReturnType<typeof vi.fn>;
  let patch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    adapter = new DiscordAdapter({ token: "fake-token" });
    send = vi.fn(async () => ({ id: "m1" }));
    patch = vi.fn(async () => ({ id: "m1" }));
    vi.spyOn(adapter.getBot().channels, "fetch").mockImplementation((async () => ({
      send,
    })) as never);
    vi.spyOn(adapter.getBot().rest, "patch").mockImplementation(patch as never);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await adapter.disconnect();
    vi.restoreAllMocks();
  });

  it("declares a one-second interval, and half the message for plain text that is escaped", () => {
    const preview = adapter.capabilities.streamingPreview;

    expect(preview?.minUpdateIntervalMs).toBe(1000);
    expect(preview?.maxCharsPerMessage("markdown")).toBe(DISCORD_MAX_MESSAGE);
    expect(preview?.maxCharsPerMessage("plain")).toBe(DISCORD_MAX_MESSAGE / 2);
  });

  it("accepts an edit of maxCharsPerMessage plain characters that all need escaping", async () => {
    const limit = adapter.streamingPreview?.maxCharsPerMessage("plain") ?? 0;

    const result = await adapter.editMessage("m1", {
      channel: CHANNEL,
      text: "*".repeat(limit),
      format: "plain",
    });

    expect(result).toEqual({ ok: true, messageId: "m1" });
  });

  it("sends the preview once and edits that message into the final text", async () => {
    const reply = new StreamingReply(adapter, { channel: CHANNEL });

    reply.append(SENTENCE);
    await vi.advanceTimersByTimeAsync(0);
    reply.append("And the end.");
    const finished = reply.finish();
    await vi.advanceTimersByTimeAsync(1000);

    expect(await finished).toEqual({ ok: true, messageId: "m1" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ content: SENTENCE });
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch).toHaveBeenCalledWith(Routes.channelMessage("c1", "m1"), {
      body: { content: `${SENTENCE}And the end.` },
    });
  });
});
