/**
 * `deferInboundAudio`: the audio of an inbound message, read on demand and within bounds.
 *
 * An adapter that finds an audio attachment builds its `event.audio` with this, passing the one
 * request that fetches the bytes. Nothing is sent until `read()` is called, so a `pre_inbound`
 * hook that refuses the sender costs no download. The first call reads; later calls return the
 * same bytes, or the same rejection.
 *
 * A read is bounded twice. The size the platform reported is checked before any request, and the
 * body is counted while it streams, so a server that sends more than it announced is cut off at
 * the ceiling instead of filling memory. One deadline covers the headers and the body: a body that
 * stalls after the headers rejects at the deadline instead of holding the handler for good.
 *
 * A failure rejects with {@link InboundAudioReadError}, which names a reason code and the platform
 * and never the URL or the error that came back from `fetch`: a download URL can carry a token
 * (Telegram puts the bot token in the path), and a `fetch` error can quote the URL.
 */

import type { InboundAudio } from "../types/message-event.js";

/**
 * The largest audio read by default: 20 MiB, the size `withMediaUnderstanding` hands a transcriber
 * by default and the most Telegram's `getFile` serves.
 */
export const DEFAULT_AUDIO_MAX_BYTES = 20 * 1024 * 1024;

/** How long a read may take by default, headers and body together. */
export const DEFAULT_AUDIO_TIMEOUT_MS = 30_000;

/**
 * Why a read of inbound audio failed:
 *
 * - `too_large`: the reported size or the bytes received passed the ceiling.
 * - `timeout`: the deadline passed before the whole body arrived.
 * - `download_failed`: the request threw, or the response had no body.
 * - `download_status_<code>`: the server answered with a status that is not 2xx.
 * - any other code: what the adapter's `request` returned in place of a response, such as
 *   `untrusted_host` for a URL the adapter will not send a credential to.
 */
export type InboundAudioReadReason = string;

/** Why a deferred audio read failed. The message names the platform and the reason, nothing else. */
export class InboundAudioReadError extends Error {
  override readonly name = "InboundAudioReadError";
  constructor(
    /** The adapter's platform, such as `mattermost`. */
    readonly platform: string,
    /** The reason code; see {@link InboundAudioReadReason}. */
    readonly reason: InboundAudioReadReason,
  ) {
    super(`${platform} audio not read: ${reason}`);
  }
}

/** A refusal the adapter's `request` returns instead of a response, named by its reason code. */
export interface AudioRequestRefusal {
  readonly reason: InboundAudioReadReason;
}

/** What an adapter passes to {@link deferInboundAudio}. */
export interface DeferredAudioOptions {
  /** The adapter's platform; it prefixes the error message. */
  readonly platform: string;
  /**
   * Send the one request that answers with the bytes, under `signal`. It may return a refusal
   * instead, to stop before sending anything. It must not embed a credential in a refusal's reason.
   */
  readonly request: (signal: AbortSignal) => Promise<Response | AudioRequestRefusal>;
  /** The media type the platform reported, such as `audio/ogg`. */
  readonly mediaType: string;
  /** The size in bytes the platform reported; a size above the ceiling rejects with no request. */
  readonly size?: number;
  /** The length in seconds the platform reported; rounded to whole seconds, 0 when absent. */
  readonly durationSeconds?: number;
  /** The ceiling in bytes; {@link DEFAULT_AUDIO_MAX_BYTES} when absent. */
  readonly maxBytes?: number;
  /** The deadline in milliseconds; {@link DEFAULT_AUDIO_TIMEOUT_MS} when absent. */
  readonly timeoutMs?: number;
}

/** Whether `mediaType` names audio (`audio/*`, in any case). Anything that is not a string is not. */
export function isAudioMediaType(mediaType: unknown): boolean {
  return typeof mediaType === "string" && mediaType.trim().toLowerCase().startsWith("audio/");
}

/**
 * The audio described by `options`, with nothing fetched yet. `read()` downloads on its first
 * call; a failure rejects with an {@link InboundAudioReadError}.
 */
export function deferInboundAudio(options: DeferredAudioOptions): InboundAudio {
  const maxBytes = options.maxBytes ?? DEFAULT_AUDIO_MAX_BYTES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_AUDIO_TIMEOUT_MS;
  const size = validSize(options.size);
  let pending: Promise<Uint8Array> | undefined;
  const fetchBytes = async (): Promise<Uint8Array> => {
    if (size !== undefined && size > maxBytes) {
      throw new InboundAudioReadError(options.platform, "too_large");
    }
    const result = await readBounded(options.request, maxBytes, timeoutMs);
    if (!(result instanceof Uint8Array)) {
      throw new InboundAudioReadError(options.platform, result.reason);
    }
    return result;
  };
  return {
    read: () => (pending ??= fetchBytes()),
    mediaType: options.mediaType,
    durationSeconds: wholeSeconds(options.durationSeconds),
    ...(size !== undefined ? { size } : {}),
  };
}

function validSize(size: number | undefined): number | undefined {
  return typeof size === "number" && Number.isFinite(size) && size >= 0 ? size : undefined;
}

function wholeSeconds(seconds: number | undefined): number {
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0
    ? Math.round(seconds)
    : 0;
}

/** The body of the response `request` answers, or the reason there is none. */
async function readBounded(
  request: DeferredAudioOptions["request"],
  maxBytes: number,
  timeoutMs: number,
): Promise<Uint8Array | AudioRequestRefusal> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const { signal } = controller;
  try {
    let response: Response | AudioRequestRefusal;
    try {
      response = await request(signal);
    } catch {
      // The thrown error is dropped on purpose: a fetch error can quote the URL it was given.
      return { reason: signal.aborted ? "timeout" : "download_failed" };
    }
    if (!(response instanceof Response)) return { reason: response.reason };
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return { reason: `download_status_${response.status}` };
    }
    if (response.body === null) return { reason: "download_failed" };
    return await readBody(response.body, maxBytes, signal);
  } finally {
    clearTimeout(timer);
  }
}

/** The whole body, `too_large` once it passes `maxBytes`, `timeout` once `signal` aborts. */
async function readBody(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Uint8Array | AudioRequestRefusal> {
  const reader = body.getReader();
  const cancel = (): void => void reader.cancel().catch(() => undefined);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const chunks = await readChunks(reader, maxBytes, signal);
    return Array.isArray(chunks) ? joined(chunks) : chunks;
  } catch {
    // A read that throws was cancelled by the deadline or broken by the network; the thrown error
    // is dropped for the same reason as a failed request's.
    return { reason: signal.aborted ? "timeout" : "download_failed" };
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

/** The chunks `reader` yields, or the reason the read stopped before the end. */
async function readChunks(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Uint8Array[] | AudioRequestRefusal> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (signal.aborted) return { reason: "timeout" };
    if (done) return chunks;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return { reason: "too_large" };
    }
    chunks.push(value);
  }
}

/** `chunks` as one array. */
function joined(chunks: readonly Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}
