/**
 * The outbox: a reply is written to a job queue before it is sent, and a job sends it. The queue
 * (loopzero's `PostgresJobBackend`, in an app) keeps it through a restart, deduplicates it by key
 * and retries it; these tests use a queue that records what it was given.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DeliveryRefusedError,
  DeliveryRetryLaterError,
  deliverQueued,
  Outbox,
  type OutboxJob,
} from "../../src/delivery/outbox.js";
import { DeliveryRouter } from "../../src/delivery/router.js";
import { MockAdapter } from "../adapter/mock-adapter.js";

function recordingQueue(): {
  jobs: OutboxJob[];
  enqueue(job: OutboxJob): Promise<{ jobId: string }>;
} {
  const jobs: OutboxJob[] = [];
  return {
    jobs,
    enqueue(job) {
      jobs.push(job);
      return Promise.resolve({ jobId: String(jobs.length) });
    },
  };
}

const reply = {
  platform: "telegram" as const,
  channel: { id: "chat-1", type: "group" as const, topicId: "7" },
  text: "weekly report",
};

describe("Outbox.send", () => {
  it("queues the message under its key, kept after it was sent, one channel at a time", async () => {
    const queue = recordingQueue();
    await new Outbox({ queue }).send(reply, { key: "weekly:2026-49" });
    expect(queue.jobs).toEqual([
      {
        name: "gateway-outbox",
        input: { ...reply },
        idempotencyKey: "outbox:weekly:2026-49",
        keepKeyForSeconds: 7 * 24 * 60 * 60,
        concurrencyKey: "telegram:chat-1:7",
      },
    ]);
  });

  it("carries the bytes of an image through the queue's JSON and back", async () => {
    const queue = recordingQueue();
    const png = new Uint8Array([137, 80, 78, 71]);
    await new Outbox({ queue }).send(
      { ...reply, attachments: [{ kind: "image", mediaType: "image/png", data: png }] },
      { key: "chart" },
    );
    const stored = JSON.parse(JSON.stringify(queue.jobs[0]?.input)) as unknown;
    const router = new DeliveryRouter();
    const tg = new (class extends MockAdapter {
      override readonly supportsAttachments = true;
    })("telegram");
    router.register(tg);
    await deliverQueued(router, stored);
    const sent = tg.sent[0]?.attachments?.[0];
    expect(sent?.kind).toBe("image");
    expect(Array.from((sent as { data: Uint8Array }).data)).toEqual([137, 80, 78, 71]);
  });

  it("refuses a file read from a stream, which a queue cannot hold", async () => {
    const source = { size: 3, stream: () => new ReadableStream<Uint8Array>() };
    await expect(
      new Outbox({ queue: recordingQueue() }).send(
        {
          ...reply,
          attachments: [{ kind: "file", filename: "a.csv", mediaType: "text/csv", data: source }],
        },
        { key: "csv" },
      ),
    ).rejects.toThrow(/stream/);
  });
});

describe("deliverQueued", () => {
  let router: DeliveryRouter;
  let tg: MockAdapter;

  beforeEach(() => {
    router = new DeliveryRouter();
    tg = new MockAdapter("telegram");
    router.register(tg);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends once when a network failure is followed by the retry", async () => {
    tg.failNextSend = { code: "network_error", message: "socket hang up" };
    await expect(deliverQueued(router, reply)).rejects.toBeInstanceOf(DeliveryRetryLaterError);
    await deliverQueued(router, reply);
    expect(tg.sent).toHaveLength(1);
  });

  it("asks the queue to wait the retryAfterMs of a 429", async () => {
    tg.failNextSend = { code: "rate_limit", message: "Too Many Requests", retryAfterMs: 3000 };
    const err = await deliverQueued(router, reply).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DeliveryRetryLaterError);
    expect((err as DeliveryRetryLaterError).retryAfterSeconds).toBe(3);
  });

  it("refuses for good what a retry cannot fix", async () => {
    tg.failNextSend = { code: "permission_denied", message: "bot was kicked" };
    const err = await deliverQueued(router, reply).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DeliveryRefusedError);
    expect((err as DeliveryRefusedError).nonRetryable).toBe(true);
  });

  it("refuses an input that is not a queued delivery", async () => {
    await expect(deliverQueued(router, { text: "no target" })).rejects.toBeInstanceOf(
      DeliveryRefusedError,
    );
  });

  it("keeps the channel busy for minIntervalMs after a send, pacing the next one", async () => {
    vi.useFakeTimers();
    let done = false;
    const sending = deliverQueued(router, reply, { minIntervalMs: 1000 }).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(999);
    expect(tg.sent).toHaveLength(1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await sending;
    expect(done).toBe(true);
  });
});
