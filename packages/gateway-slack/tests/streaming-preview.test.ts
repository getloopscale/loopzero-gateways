/**
 * Streaming preview on Slack: `StreamingReply` posts one message and edits it through `chat.update`.
 *
 * `@slack/bolt` is mocked at module level, as `adapter.test.ts` does, with `chat.update` added to
 * the mock client; the mock is local to this file.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const updateMock = vi.fn(async (_args: Record<string, unknown>) => ({ ok: true, ts: "111.222" }));
const postMessageMock = vi.fn(async () => ({ ts: "111.222" }));

vi.mock("@slack/bolt", () => {
  class MockApp {
    public client = {
      auth: { test: async () => ({ user_id: "UBOT1234" }) },
      chat: { postMessage: postMessageMock, update: updateMock },
    };
    event = vi.fn();
    start = async () => undefined;
    stop = async () => undefined;
  }
  return { default: { App: MockApp }, App: MockApp };
});

import { StreamingReply } from "loopzero-gateway";
import { SlackAdapter } from "../src/adapter.js";
import { SLACK_MAX_TEXT } from "../src/split.js";

const CHANNEL = { id: "C123", type: "group" } as const;
const SENTENCE = "The quick brown fox jumps over the lazy dog. ";

async function connected(): Promise<SlackAdapter> {
  const adapter = new SlackAdapter({ botToken: "xoxb-x", appToken: "xapp-x" });
  expect(await adapter.connect()).toBe(true);
  return adapter;
}

beforeEach(() => {
  updateMock.mockReset().mockImplementation(async () => ({ ok: true, ts: "111.222" }));
  postMessageMock.mockReset().mockImplementation(async () => ({ ts: "111.222" }));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("SlackAdapter streaming preview", () => {
  it("declares a 1.5-second interval and the SLACK_MAX_TEXT message", () => {
    const adapter = new SlackAdapter({ botToken: "xoxb-x", appToken: "xapp-x" });
    const preview = adapter.capabilities.streamingPreview;

    expect(preview?.minUpdateIntervalMs).toBe(1500);
    expect(preview?.maxCharsPerMessage("markdown")).toBe(SLACK_MAX_TEXT);
  });

  it("accepts an edit of maxCharsPerMessage characters as one chat.update", async () => {
    const adapter = await connected();
    const limit = adapter.streamingPreview?.maxCharsPerMessage(undefined) ?? 0;

    const result = await adapter.editMessage("111.222", {
      channel: CHANNEL,
      text: "a".repeat(limit),
    });

    expect(result).toEqual({ ok: true, messageId: "111.222" });
  });

  it("posts the preview once and updates that message into the final text", async () => {
    const adapter = await connected();
    vi.useFakeTimers();
    const reply = new StreamingReply(adapter, { channel: CHANNEL, format: "markdown" });

    reply.append(SENTENCE);
    await vi.advanceTimersByTimeAsync(0);
    reply.append("And the end.");
    const finished = reply.finish();
    await vi.advanceTimersByTimeAsync(1500);

    expect(await finished).toEqual({ ok: true, messageId: "111.222" });
    expect(postMessageMock).toHaveBeenCalledTimes(1);
    expect(postMessageMock).toHaveBeenCalledWith({ channel: "C123", text: SENTENCE, mrkdwn: true });
    expect(updateMock).toHaveBeenCalledTimes(1);
    expect(updateMock).toHaveBeenCalledWith({
      channel: "C123",
      ts: "111.222",
      text: `${SENTENCE}And the end.`,
    });
  });
});
