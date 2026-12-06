/**
 * Streaming preview on Telegram: `StreamingReply` sends one message through `sendMessage` and edits
 * it through `editMessageText`. Every platform call is a spy on the bot's own `api`.
 */

import { StreamingReply } from "loopzero-gateway";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TelegramAdapter } from "../src/adapter.js";
import { TELEGRAM_MAX_MESSAGE } from "../src/split.js";

const CHANNEL = { id: "100", type: "dm" } as const;
const SENTENCE = "The quick brown fox jumps over the lazy dog. ";

describe("TelegramAdapter streaming preview", () => {
  let adapter: TelegramAdapter;
  let send: ReturnType<typeof vi.fn>;
  let edit: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    adapter = new TelegramAdapter({ token: "fake:token" });
    send = vi.fn(async () => ({ message_id: 7 }));
    edit = vi.fn(async () => true);
    vi.spyOn(adapter.getBot().api, "sendMessage").mockImplementation(send as never);
    vi.spyOn(adapter.getBot().api, "editMessageText").mockImplementation(edit as never);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await adapter.disconnect();
    vi.restoreAllMocks();
  });

  it("declares a one-second preview interval and the 4096-character message", () => {
    const preview = adapter.capabilities.streamingPreview;

    expect(preview?.minUpdateIntervalMs).toBe(1000);
    expect(preview?.maxCharsPerMessage("markdown")).toBe(TELEGRAM_MAX_MESSAGE);
  });

  it("accepts an edit of maxCharsPerMessage characters as one editMessageText", async () => {
    const limit = adapter.streamingPreview?.maxCharsPerMessage(undefined) ?? 0;

    const result = await adapter.editMessage("7", { channel: CHANNEL, text: "a".repeat(limit) });

    expect(result).toEqual({ ok: true, messageId: "7" });
  });

  it("sends the preview once and edits that message into the final text", async () => {
    const reply = new StreamingReply(adapter, { channel: CHANNEL, format: "markdown" });

    reply.append(SENTENCE);
    await vi.advanceTimersByTimeAsync(0);
    reply.append("And the end.");
    const finished = reply.finish();
    await vi.advanceTimersByTimeAsync(1000);

    expect(await finished).toEqual({ ok: true, messageId: "7" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(100, SENTENCE, { parse_mode: "Markdown" });
    expect(edit).toHaveBeenCalledTimes(1);
    expect(edit).toHaveBeenCalledWith(100, 7, `${SENTENCE}And the end.`, {
      parse_mode: "Markdown",
    });
  });
});
