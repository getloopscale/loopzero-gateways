/** `ProgressChecklist` — the steps of a long task, shown as one message edited in place. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  OutboundMessage,
  SendResult,
  StreamingPreviewCapability,
} from "../../src/adapter/base.js";
import { ProgressChecklist } from "../../src/delivery/progress-checklist.js";
import { GatewayLifecycleError } from "../../src/errors/lifecycle-error.js";
import { MockAdapter } from "../adapter/mock-adapter.js";

interface Call {
  readonly kind: "send" | "edit";
  readonly at: number;
  readonly id: string;
  readonly out: OutboundMessage;
}

/** An adapter that edits, paces at one request a second, and records every request in order. */
class EditingAdapter extends MockAdapter {
  override readonly supportsEdit = true;
  override readonly streamingPreview: StreamingPreviewCapability = {
    minUpdateIntervalMs: 1000,
    maxCharsPerMessage: () => 4096,
  };
  readonly calls: Call[] = [];
  /** Answers for the next edits, consumed in order; an edit with none queued succeeds. */
  readonly editAnswers: SendResult[] = [];
  private nextId = 0;

  constructor() {
    super("telegram");
  }

  override async sendMessage(out: OutboundMessage): Promise<SendResult> {
    this.nextId += 1;
    const id = `m${this.nextId}`;
    this.calls.push({ kind: "send", at: Date.now(), id, out });
    return { ok: true, messageId: id };
  }

  override async editMessage(messageId: string, out: OutboundMessage): Promise<SendResult> {
    const answer = this.editAnswers.shift();
    if (answer !== undefined && !answer.ok) return answer;
    this.calls.push({ kind: "edit", at: Date.now(), id: messageId, out });
    return { ok: true, messageId };
  }

  /** The last text and buttons of each message. */
  screen(): Map<string, OutboundMessage> {
    const shown = new Map<string, OutboundMessage>();
    for (const call of this.calls) shown.set(call.id, call.out);
    return shown;
  }
}

const channel = { id: "-100", type: "group", topicId: "7" } as const;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ProgressChecklist on an adapter that edits", () => {
  it("sends the list once and edits that one message as the steps move", async () => {
    const adapter = new EditingAdapter();
    const list = new ProgressChecklist(adapter, { channel, title: "Weekly rival check" });

    const read = list.add("Read the pricing pages", "running");
    await vi.advanceTimersByTimeAsync(0);
    list.set(read, "done");
    list.add("Write the summary", "running");
    await vi.advanceTimersByTimeAsync(1000);

    expect(adapter.calls.map((c) => c.kind)).toEqual(["send", "edit"]);
    expect(adapter.calls[1]?.id).toBe("m1");
    expect(adapter.screen().get("m1")?.text).toBe(
      "Weekly rival check\n✅ Read the pricing pages\n⏳ Write the summary",
    );
    expect(adapter.calls[0]?.out.channel).toEqual(channel);
  });

  it("sends only the latest state when the steps change faster than the platform allows", async () => {
    const adapter = new EditingAdapter();
    const list = new ProgressChecklist(adapter, { channel });

    const a = list.add("One", "running");
    await vi.advanceTimersByTimeAsync(0);
    list.set(a, "done");
    const b = list.add("Two", "running");
    list.set(b, "done");
    list.add("Three", "running");
    await vi.advanceTimersByTimeAsync(999);
    expect(adapter.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);

    expect(adapter.calls).toHaveLength(2);
    expect(adapter.calls[1]?.at).toBe(1000);
    expect(adapter.calls[1]?.out.text).toBe("✅ One\n✅ Two\n⏳ Three");
  });

  it("waits as long as the platform asks after a rate limit, then shows the latest state", async () => {
    const adapter = new EditingAdapter();
    const list = new ProgressChecklist(adapter, { channel });
    const a = list.add("One", "running");
    await vi.advanceTimersByTimeAsync(0);

    adapter.editAnswers.push({
      ok: false,
      error: { code: "rate_limit", message: "Too Many Requests", retryAfterMs: 5000 },
    });
    list.set(a, "done");
    await vi.advanceTimersByTimeAsync(1000);
    expect(adapter.calls).toHaveLength(1);
    list.add("Two", "running");
    await vi.advanceTimersByTimeAsync(4999);
    expect(adapter.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);

    expect(adapter.calls[1]?.at).toBe(6000);
    expect(adapter.calls[1]?.out.text).toBe("✅ One\n⏳ Two");
  });

  it("ends with every step that was running marked done, and the buttons taken off", async () => {
    const adapter = new EditingAdapter();
    const stop = [[{ label: "Stop", action: { kind: "callback", data: "stop:1" } }]] as const;
    const list = new ProgressChecklist(adapter, { channel, buttons: stop });
    list.add("Read", "done");
    list.add("Write", "running");
    list.add("Post");
    await vi.advanceTimersByTimeAsync(0);
    expect(adapter.calls[0]?.out.buttons).toEqual(stop);

    const finishing = list.finish("done");
    await vi.advanceTimersByTimeAsync(1000);
    const result = await finishing;

    expect(result).toEqual({ ok: true, messageId: "m1" });
    const last = adapter.screen().get("m1");
    expect(last?.text).toBe("✅ Read\n✅ Write\n▫️ Post");
    expect(last?.buttons).toBeUndefined();
  });

  it("marks the running step failed when the task failed", async () => {
    const adapter = new EditingAdapter();
    const list = new ProgressChecklist(adapter, { channel });
    list.add("Read", "done");
    list.add("Write", "running");
    await vi.advanceTimersByTimeAsync(0);

    const finishing = list.finish("failed");
    await vi.advanceTimersByTimeAsync(1000);
    await finishing;

    expect(adapter.screen().get("m1")?.text).toBe("✅ Read\n❌ Write");
  });

  it("marks the running step skipped when someone stopped the task", async () => {
    const adapter = new EditingAdapter();
    const list = new ProgressChecklist(adapter, { channel });
    list.add("Read", "done");
    list.add("Write", "running");
    await vi.advanceTimersByTimeAsync(0);

    const finishing = list.finish("cancelled");
    await vi.advanceTimersByTimeAsync(1000);
    await finishing;

    expect(adapter.screen().get("m1")?.text).toBe("✅ Read\n➖ Write");
  });

  it("sends nothing for a task that ends before the list is due, so a quick answer stays alone", async () => {
    const adapter = new EditingAdapter();
    const list = new ProgressChecklist(adapter, { channel, showAfterMs: 3000 });
    list.add("Read", "running");
    await vi.advanceTimersByTimeAsync(2000);

    const result = await list.finish("done");

    expect(adapter.calls).toEqual([]);
    expect(result).toEqual({ ok: true });
    expect(list.messageId).toBeUndefined();
  });

  it("shows the list once the task runs past the delay", async () => {
    const adapter = new EditingAdapter();
    const list = new ProgressChecklist(adapter, { channel, showAfterMs: 3000 });
    list.add("Read", "running");
    await vi.advanceTimersByTimeAsync(3000);

    expect(adapter.calls.map((c) => c.kind)).toEqual(["send"]);
    expect(list.messageId).toBe("m1");
  });

  it("folds the oldest finished steps into one line when the list would not fit in a message", async () => {
    const adapter = new EditingAdapter();
    const list = new ProgressChecklist(adapter, { channel, maxChars: 40 });
    for (const n of [1, 2, 3, 4, 5]) list.add(`Step number ${n}`, "done");
    list.add("Last step", "running");
    await vi.advanceTimersByTimeAsync(0);

    const text = adapter.calls[0]?.out.text ?? "";
    expect(text.length).toBeLessThanOrEqual(40);
    expect(text).toBe("✅ 5 steps done\n⏳ Last step");
  });

  it("refuses a second finish", async () => {
    const adapter = new EditingAdapter();
    const list = new ProgressChecklist(adapter, { channel });
    list.add("Read", "running");
    await list.finish("done");

    await expect(list.finish("done")).rejects.toBeInstanceOf(GatewayLifecycleError);
    expect(() => list.add("More")).toThrow(GatewayLifecycleError);
  });
});

describe("ProgressChecklist on an adapter that cannot edit", () => {
  it("sends nothing, since a new message per step would flood the chat", async () => {
    const adapter = new MockAdapter("telegram");
    const sent = vi.spyOn(adapter, "sendMessage");
    const list = new ProgressChecklist(adapter, { channel });
    list.add("Read", "running");
    await vi.advanceTimersByTimeAsync(5000);

    const result = await list.finish("done");

    expect(sent).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: true });
    expect(list.isLive).toBe(false);
  });
});
