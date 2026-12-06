/** `StreamingReply` — a reply previewed as one edited message while it is written. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  OutboundMessage,
  SendResult,
  StreamingPreviewCapability,
} from "../../src/adapter/base.js";
import { StreamingReply } from "../../src/delivery/streaming-reply.js";
import { GatewayConfigurationError } from "../../src/errors/config-error.js";
import { GatewayLifecycleError } from "../../src/errors/lifecycle-error.js";
import { chunkText } from "../../src/text/chunk.js";
import { MockAdapter } from "../adapter/mock-adapter.js";

interface Call {
  readonly kind: "send" | "edit";
  readonly at: number;
  readonly id: string;
  readonly out: OutboundMessage;
}

/** An adapter that edits, declares a preview capability, and records every request in order. */
class PreviewAdapter extends MockAdapter {
  override readonly supportsEdit = true;
  override readonly streamingPreview: StreamingPreviewCapability;
  readonly calls: Call[] = [];
  /** Answers for the next edits, consumed in order; an edit with none queued succeeds. */
  readonly editAnswers: SendResult[] = [];
  /** Answers for the next sends, consumed in order; a send with none queued succeeds. */
  readonly sendAnswers: SendResult[] = [];
  private nextId = 0;

  constructor(capability: Partial<StreamingPreviewCapability> = {}) {
    super("telegram");
    this.streamingPreview = {
      minUpdateIntervalMs: capability.minUpdateIntervalMs ?? 1000,
      maxCharsPerMessage: capability.maxCharsPerMessage ?? (() => 200),
    };
  }

  override async sendMessage(out: OutboundMessage): Promise<SendResult> {
    if (out.text.length === 0) {
      return { ok: false, error: { code: "empty_text", message: "text is empty" } };
    }
    const answer = this.sendAnswers.shift();
    if (answer !== undefined && !answer.ok) return answer;
    this.nextId += 1;
    const id = `m${this.nextId}`;
    this.calls.push({ kind: "send", at: Date.now(), id, out });
    return answer ?? { ok: true, messageId: id };
  }

  override async editMessage(messageId: string, out: OutboundMessage): Promise<SendResult> {
    const answer = this.editAnswers.shift();
    if (answer !== undefined && !answer.ok) return answer;
    this.calls.push({ kind: "edit", at: Date.now(), id: messageId, out });
    return { ok: true, messageId };
  }

  /** What each message shows now: its last send or edit. */
  screen(): Map<string, string> {
    const shown = new Map<string, string>();
    for (const call of this.calls) shown.set(call.id, call.out.text);
    return shown;
  }
}

const channel = { id: "42", type: "dm" } as const;
const SENTENCE = "The quick brown fox jumps over the lazy dog. ";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("StreamingReply on an adapter that previews", () => {
  it("sends a preview, edits it as text arrives, and ends with the final text in the same message", async () => {
    const adapter = new PreviewAdapter();
    const reply = new StreamingReply(adapter, { channel });

    reply.append(SENTENCE);
    await vi.advanceTimersByTimeAsync(0);
    reply.append("More text.");
    await vi.advanceTimersByTimeAsync(1000);
    reply.append(" The end.");
    const result = await finishAfter(reply, 1000);

    expect(result).toEqual({ ok: true, messageId: "m1" });
    expect(adapter.calls.map((c) => [c.kind, c.id, c.out.text])).toEqual([
      ["send", "m1", SENTENCE],
      ["edit", "m1", `${SENTENCE}More text.`],
      ["edit", "m1", `${SENTENCE}More text. The end.`],
    ]);
  });

  it("never sends two preview requests closer than minUpdateIntervalMs, and coalesces to the latest text", async () => {
    const adapter = new PreviewAdapter({ minUpdateIntervalMs: 1000 });
    const reply = new StreamingReply(adapter, { channel });

    for (let i = 0; i < 20; i += 1) {
      reply.append(`${SENTENCE}${i} `);
      await vi.advanceTimersByTimeAsync(150);
    }
    await finishAfter(reply, 60_000);

    const times = adapter.calls.map((c) => c.at);
    for (let i = 1; i < times.length; i += 1) {
      expect((times[i] as number) - (times[i - 1] as number)).toBeGreaterThanOrEqual(1000);
    }
    expect(adapter.calls.length).toBeLessThan(20);
    expect([...adapter.screen().values()].join(" ").replace(/\s+/g, " ")).toBe(
      reply.text.replace(/\s+/g, " "),
    );
  });

  it("does not send the first preview before the text holds minInitialChars non-blank characters", async () => {
    const adapter = new PreviewAdapter();
    const reply = new StreamingReply(adapter, { channel, minInitialChars: 30 });

    reply.append("Short start   ");
    await vi.advanceTimersByTimeAsync(5000);
    expect(adapter.calls).toEqual([]);

    reply.append(SENTENCE);
    await vi.advanceTimersByTimeAsync(0);
    expect(adapter.calls.map((c) => c.kind)).toEqual(["send"]);
  });

  it("sends a reply that finishes below minInitialChars once, with no preview", async () => {
    const adapter = new PreviewAdapter();
    const reply = new StreamingReply(adapter, { channel });

    reply.append("Yes.");
    const result = await finishAfter(reply, 60_000);

    expect(result.ok).toBe(true);
    expect(adapter.calls.map((c) => [c.kind, c.out.text])).toEqual([["send", "Yes."]]);
  });

  it("continues in a new message once the text passes maxCharsPerMessage, cutting where chunkText cuts", async () => {
    const adapter = new PreviewAdapter({ maxCharsPerMessage: () => 120 });
    const reply = new StreamingReply(adapter, { channel });
    const paragraphs = ["First paragraph. ".repeat(4), "Second one here. ".repeat(4), "Third."];
    const text = paragraphs.join("\n\n");

    for (const piece of text.match(/.{1,25}/gs) ?? []) {
      reply.append(piece);
      await vi.advanceTimersByTimeAsync(400);
    }
    await finishAfter(reply, 60_000);

    const expected = chunkText(text, {
      limit: 120 - 16,
      boundaries: ["\n\n", "\n", " "],
      lastResort: "last-boundary",
      surrogateGuard: true,
      stripLeading: /^\s+/,
      keepTableRows: true,
    });
    expect([...adapter.screen().values()]).toEqual(expected);
    for (const shown of adapter.calls.map((c) => c.out.text)) {
      expect(shown.length).toBeLessThanOrEqual(120);
    }
  });

  it("closes a code fence the preview leaves open, and shows the reply's own text at the end", async () => {
    const adapter = new PreviewAdapter();
    const reply = new StreamingReply(adapter, { channel, minInitialChars: 0 });

    reply.append("Here is the code:\n```ts\nconst answer = 42;\n");
    await vi.advanceTimersByTimeAsync(0);
    expect(adapter.calls[0]?.out.text).toBe("Here is the code:\n```ts\nconst answer = 42;\n```");

    reply.append("```\nDone.");
    await finishAfter(reply, 60_000);
    expect(adapter.screen().get("m1")).toBe(
      "Here is the code:\n```ts\nconst answer = 42;\n```\nDone.",
    );
  });

  it("retries a refused preview in the adapter's default format, and keeps the reply's format for the final edit", async () => {
    const adapter = new PreviewAdapter();
    const reply = new StreamingReply(adapter, { channel, format: "markdown" });
    adapter.sendAnswers.push({
      ok: false,
      error: { code: "markdown_error", message: "bad entity" },
    });

    reply.append(`**Bold ${SENTENCE}`);
    await vi.advanceTimersByTimeAsync(0);
    reply.append("end**");
    await finishAfter(reply, 60_000);

    expect(adapter.calls.map((c) => [c.kind, c.out.format])).toEqual([
      ["send", undefined],
      ["edit", "markdown"],
    ]);
    expect(adapter.screen().get("m1")).toBe(`**Bold ${SENTENCE}end**`);
  });

  it("stops previewing after a refusal, and finish sends the final text as a new message", async () => {
    const adapter = new PreviewAdapter();
    const reply = new StreamingReply(adapter, { channel });
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    reply.append(SENTENCE);
    await vi.advanceTimersByTimeAsync(0);
    const denied: SendResult = { ok: false, error: { code: "permission_denied", message: "no" } };
    adapter.editAnswers.push(denied, denied);
    reply.append("Second sentence.");
    await vi.advanceTimersByTimeAsync(1000);
    expect(reply.isPreviewing).toBe(false);
    expect(String(stderr.mock.calls.at(-1)?.[0])).toContain("streaming preview stopped");

    adapter.editAnswers.push(denied);
    reply.append(" Third.");
    const result = await finishAfter(reply, 60_000);

    expect(result).toEqual({ ok: true, messageId: "m2" });
    expect(adapter.calls.map((c) => [c.kind, c.out.text])).toEqual([
      ["send", SENTENCE],
      ["send", `${SENTENCE}Second sentence. Third.`],
    ]);
  });

  it("waits retryAfterMs before the next preview after a rate limit, and keeps previewing", async () => {
    const adapter = new PreviewAdapter({ minUpdateIntervalMs: 1000 });
    const reply = new StreamingReply(adapter, { channel });

    reply.append(SENTENCE);
    await vi.advanceTimersByTimeAsync(0);
    adapter.editAnswers.push({
      ok: false,
      error: { code: "rate_limit", message: "slow down", retryAfterMs: 5000 },
    });
    reply.append("Two.");
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(4000);
    expect(adapter.calls.filter((c) => c.kind === "edit")).toEqual([]);

    await vi.advanceTimersByTimeAsync(1000);
    expect(adapter.calls.filter((c) => c.kind === "edit").map((c) => c.at)).toEqual([6000]);
    expect(reply.isPreviewing).toBe(true);
  });

  it("retries a final edit once after a rate limit no longer than maxRetryAfterMs", async () => {
    const adapter = new PreviewAdapter();
    const reply = new StreamingReply(adapter, { channel, maxRetryAfterMs: 3000 });

    reply.append(SENTENCE);
    await vi.advanceTimersByTimeAsync(0);
    adapter.editAnswers.push({
      ok: false,
      error: { code: "rate_limit", message: "slow down", retryAfterMs: 2000 },
    });
    reply.append("Final.");
    const result = await finishAfter(reply, 10_000);

    expect(result).toEqual({ ok: true, messageId: "m1" });
    expect(adapter.screen().get("m1")).toBe(`${SENTENCE}Final.`);
    expect(adapter.calls.map((c) => c.kind)).toEqual(["send", "edit"]);
  });

  it("uses smaller parts after edit_too_long, so an adapter that measures escaped text still gets one message per edit", async () => {
    const adapter = new PreviewAdapter({ maxCharsPerMessage: () => 200 });
    const reply = new StreamingReply(adapter, { channel });

    reply.append(SENTENCE);
    await vi.advanceTimersByTimeAsync(0);
    const tooLong: SendResult = { ok: false, error: { code: "edit_too_long", message: "2 parts" } };
    adapter.editAnswers.push(tooLong, tooLong);
    reply.append(SENTENCE.repeat(3));
    await vi.advanceTimersByTimeAsync(1000);
    expect(reply.isPreviewing).toBe(true);

    await finishAfter(reply, 60_000);
    for (const shown of adapter.screen().values()) expect(shown.length).toBeLessThanOrEqual(100);
    expect([...adapter.screen().values()].join(" ").replace(/\s+/g, " ").trim()).toBe(
      reply.text.replace(/\s+/g, " ").trim(),
    );
  });

  it("calls onFinished once with the whole text and the result", async () => {
    const adapter = new PreviewAdapter();
    const onFinished = vi.fn();
    const reply = new StreamingReply(adapter, { channel, format: "html", onFinished });

    reply.append(SENTENCE);
    await vi.advanceTimersByTimeAsync(0);
    const result = await finishAfter(reply, 60_000);

    expect(onFinished).toHaveBeenCalledTimes(1);
    expect(onFinished).toHaveBeenCalledWith({ channel, text: SENTENCE, format: "html" }, result);
  });
});

describe("StreamingReply on an adapter that does not preview", () => {
  it("sends nothing until finish, then the whole text once with sendMessage", async () => {
    const adapter = new MockAdapter("sms");
    const reply = new StreamingReply(adapter, { channel, format: "plain", replyTo: "7" });

    reply.append(SENTENCE);
    await vi.advanceTimersByTimeAsync(10_000);
    reply.append("Rest.");
    expect(adapter.sent).toEqual([]);

    const result = await reply.finish();
    expect(result).toEqual({ ok: true, messageId: "mock-1" });
    expect(adapter.sent).toEqual([
      { channel, text: `${SENTENCE}Rest.`, format: "plain", replyTo: "7" },
    ]);
  });

  it("ignores streamingPreview on an adapter whose supportsEdit is false", async () => {
    class DeclaresWithoutEdit extends MockAdapter {
      override readonly streamingPreview: StreamingPreviewCapability = {
        minUpdateIntervalMs: 1000,
        maxCharsPerMessage: () => 200,
      };
    }
    const adapter = new DeclaresWithoutEdit("sms");
    const reply = new StreamingReply(adapter, { channel });

    reply.append(SENTENCE);
    await vi.advanceTimersByTimeAsync(5000);

    expect(reply.isPreviewing).toBe(false);
    expect(adapter.sent).toEqual([]);
    expect(adapter.capabilities.streamingPreview).toBeUndefined();
  });

  it("answers empty_text when finished with no text", async () => {
    const reply = new StreamingReply(new PreviewAdapter(), { channel });

    const result = await reply.finish();

    expect(result.error?.code).toBe("empty_text");
  });
});

describe("StreamingReply misuse", () => {
  it("throws stream_finished on append after finish", async () => {
    const reply = new StreamingReply(new MockAdapter("sms"), { channel });
    reply.append("text");
    await reply.finish();

    expect(() => reply.append("more")).toThrow(GatewayLifecycleError);
    expect(() => reply.append("more")).toThrow(/already finished/);
    await expect(reply.finish()).rejects.toMatchObject({ code: "stream_finished" });
  });

  it("refuses a capability whose maxCharsPerMessage is too small to preview in", () => {
    const adapter = new PreviewAdapter({ maxCharsPerMessage: () => 20 });

    expect(() => new StreamingReply(adapter, { channel })).toThrow(GatewayConfigurationError);
    expect(() => new StreamingReply(adapter, { channel })).toThrow(/must exceed 32, received 20/);
  });

  it("refuses a minUpdateIntervalMs option that is not a positive integer", () => {
    expect(
      () => new StreamingReply(new PreviewAdapter(), { channel, minUpdateIntervalMs: 0 }),
    ).toThrow(/options.minUpdateIntervalMs must be a positive integer, received 0/);
  });
});

/** `finish()` with the clock advanced far enough for its paced requests to run. */
async function finishAfter(reply: StreamingReply, ms: number): Promise<SendResult> {
  const pending = reply.finish();
  await vi.advanceTimersByTimeAsync(ms);
  return pending;
}
