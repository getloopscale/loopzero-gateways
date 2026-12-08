/**
 * Outbox: a reply is written to a job queue before it is sent, and a queued job sends it.
 *
 * A reply sent straight from the code that wrote it is lost when the process stops before the
 * platform answers, and sent twice when that code runs again after a crash. Written to a durable
 * queue under a key first, it is sent by whichever process runs the job, retried on a network
 * failure, held back by a 429 for as long as the platform asked, and queued once however many
 * times the same key is given.
 *
 * The queue is anything with loopzero's `JobBackend.enqueue` shape; `PostgresJobBackend` fits as
 * is, and this package does not depend on loopzero. The app defines the job that calls
 * {@link deliverQueued}; the errors it throws carry what loopzero's runner reads: a
 * `retryAfterSeconds` for the wait, and `nonRetryable` for a refusal a retry cannot fix.
 *
 * A process that stops after the platform accepted the message and before the job is marked done
 * sends it again when the job is retried: platforms take no idempotency key for a message, so the
 * window is the time between their answer and the queue's acknowledgement.
 *
 * @public
 */

import type { OutboundAttachment, SendError, SendResult } from "../adapter/base.js";
import type { DeliveryRequest, DeliveryRouter } from "./router.js";

/** The job the outbox writes. Its `input` is the request, with attachment bytes in base64. */
export interface OutboxJob {
  readonly name: string;
  readonly input: unknown;
  readonly idempotencyKey: string;
  readonly keepKeyForSeconds: number;
  readonly concurrencyKey: string;
}

/** The part of a job queue the outbox uses. loopzero's `PostgresJobBackend` fits it. */
export interface OutboxQueue {
  enqueue(job: OutboxJob): Promise<{ jobId: string }>;
}

/** Where an {@link Outbox} writes, and the job and key retention it writes with. */
export interface OutboxOptions {
  readonly queue: OutboxQueue;
  /** The job name the app handles with {@link deliverQueued} (default `gateway-outbox`). */
  readonly job?: string;
  /** How long a sent message's key stays taken (default 7 days). */
  readonly keepKeyForSeconds?: number;
}

const DEFAULT_JOB = "gateway-outbox";
const DEFAULT_KEEP_KEY_SECONDS = 7 * 24 * 60 * 60;

/** Queues replies to be sent by a job. */
export class Outbox {
  private readonly queue: OutboxQueue;
  private readonly job: string;
  private readonly keepKeyForSeconds: number;

  constructor(opts: OutboxOptions) {
    this.queue = opts.queue;
    this.job = opts.job ?? DEFAULT_JOB;
    this.keepKeyForSeconds = opts.keepKeyForSeconds ?? DEFAULT_KEEP_KEY_SECONDS;
  }

  /**
   * Queue `req` to be sent once. `key` names the message, such as `reply:<event id>` or
   * `weekly:<week>`: the same key queued again, before or after the send, is not sent again.
   * Messages to one channel are sent in the order they were queued.
   *
   * Rejects with a `TypeError` for a file attachment read from a stream, which a queue cannot hold.
   */
  async send(req: DeliveryRequest, opts: { readonly key: string }): Promise<{ jobId: string }> {
    const topic = req.channel.topicId === undefined ? "" : `:${req.channel.topicId}`;
    return this.queue.enqueue({
      name: this.job,
      input: toQueued(req),
      idempotencyKey: `outbox:${opts.key}`,
      keepKeyForSeconds: this.keepKeyForSeconds,
      concurrencyKey: `${req.platform}:${req.channel.id}${topic}`,
    });
  }
}

/** A send the platform may accept later: loopzero's runner waits `retryAfterSeconds`, or backs off. */
export class DeliveryRetryLaterError extends Error {
  readonly code = "DELIVERY_RETRY_LATER";
  readonly retryAfterSeconds?: number;
  readonly sendError: SendError;
  constructor(sendError: SendError) {
    super(`delivery failed and will be retried: ${sendError.code}: ${sendError.message}`);
    this.name = "DeliveryRetryLaterError";
    this.sendError = sendError;
    if (sendError.retryAfterMs !== undefined)
      this.retryAfterSeconds = sendError.retryAfterMs / 1000;
  }
}

/** A send no retry can fix (no permission, bad channel, malformed input). Not retried. */
export class DeliveryRefusedError extends Error {
  readonly code = "DELIVERY_REFUSED";
  readonly nonRetryable = true;
  readonly sendError: SendError;
  constructor(sendError: SendError) {
    super(`delivery refused: ${sendError.code}: ${sendError.message}`);
    this.name = "DeliveryRefusedError";
    this.sendError = sendError;
  }
}

const RETRYABLE = new Set([
  "rate_limit",
  "timeout",
  "server_error",
  "network_error",
  "not_connected",
]);

/**
 * Send one queued message: call it from the job the outbox queues. Resolves with the platform's
 * answer once it accepted the message; throws {@link DeliveryRetryLaterError} for a failure a
 * retry may fix and {@link DeliveryRefusedError} for one it cannot.
 *
 * With `minIntervalMs`, it resolves only that long after the send, so the job keeps the channel
 * and the next message to it waits: the queue runs one job per channel at a time.
 */
export async function deliverQueued(
  router: DeliveryRouter,
  input: unknown,
  opts: { readonly minIntervalMs?: number; readonly signal?: AbortSignal } = {},
): Promise<SendResult> {
  const req = fromQueued(input);
  const result = await router.send(req);
  if (!result.ok) {
    const error = result.error ?? { code: "platform_error", message: "send failed with no error" };
    throw RETRYABLE.has(error.code)
      ? new DeliveryRetryLaterError(error)
      : new DeliveryRefusedError(error);
  }
  if (opts.minIntervalMs !== undefined && opts.minIntervalMs > 0) {
    await pause(opts.minIntervalMs, opts.signal);
  }
  return result;
}

function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/** An attachment as the queue holds it: the bytes in base64, so they survive JSON. */
type QueuedAttachment = Omit<OutboundAttachment, "data"> & {
  readonly data: { readonly base64: string };
};

function toQueued(req: DeliveryRequest): unknown {
  if (req.attachments === undefined) return { ...req };
  return {
    ...req,
    attachments: req.attachments.map((a) => {
      if (!(a.data instanceof Uint8Array)) {
        throw new TypeError(
          `Outbox.send: the ${a.kind} attachment is read from a stream, which a queue cannot hold. ` +
            "Read it into a Uint8Array first, or send it without the outbox.",
        );
      }
      return { ...a, data: { base64: Buffer.from(a.data).toString("base64") } };
    }),
  };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function fromQueued(input: unknown): DeliveryRequest {
  const channel = isObject(input) ? input.channel : undefined;
  if (
    !isObject(input) ||
    typeof input.platform !== "string" ||
    typeof input.text !== "string" ||
    !isObject(channel) ||
    typeof channel.id !== "string"
  ) {
    throw new DeliveryRefusedError({
      code: "invalid_channel",
      message: "the queued input is not a delivery request (platform, channel.id and text)",
    });
  }
  // The queue holds what `toQueued` wrote: a request whose attachment bytes are base64.
  const queued = input as unknown as Omit<DeliveryRequest, "attachments"> & {
    readonly attachments?: ReadonlyArray<QueuedAttachment>;
  };
  const { attachments, ...rest } = queued;
  if (attachments === undefined) return rest;
  return {
    ...rest,
    attachments: attachments.map(
      (a) =>
        ({
          ...a,
          data: new Uint8Array(Buffer.from(a.data.base64, "base64")),
        }) as OutboundAttachment,
    ),
  };
}
