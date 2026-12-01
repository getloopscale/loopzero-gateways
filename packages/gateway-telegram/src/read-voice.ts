/**
 * Read the audio of a polled voice note (B-715, ADR D1), or of an audio file (`message.audio`,
 * OC-103), which takes the same two requests and the same bounds.
 *
 * Telegram sends a voice note as a file id. The bytes take two requests: `getFile` for the file's
 * path, then a download from `<apiBase>/file/bot<token>/<path>` (`https://api.telegram.org` by default). Only the polled
 * path holds the token, so the webhook `parseInbound` does not read voice notes.
 *
 * The read is deferred (`deferVoice`): the event reaches the hooks with metadata only, and no
 * request leaves until a hook or the handler calls `audio.read()`. A failure rejects that call with
 * a `VoiceReadError` naming a reason, and writes the reason to stderr. No reason carries the
 * download URL, which contains the bot token.
 */

import type { Context } from "grammy";
import type { InboundAudio } from "loopzero-gateway";

/** The largest voice read: Bot API `getFile` serves files of at most 20 MB. */
const MAX_VOICE_BYTES = 20 * 1024 * 1024;

/** How long the whole read, `getFile` and download, may take before it is abandoned. */
const READ_TIMEOUT_MS = 30_000;

export const DEFAULT_API_BASE = "https://api.telegram.org";

const DEFAULT_MEDIA_TYPE = "audio/ogg";

/**
 * The media type of an audio file whose sender's client reported none. Telegram's own docs say a
 * bot can send audio files "in the .MP3 or .M4A format" (sendAudio), so MP3 is the usual case.
 */
const DEFAULT_AUDIO_FILE_MEDIA_TYPE = "audio/mpeg";

/** What a read produced: the audio, or why there is none. */
type VoiceRead = { readonly audio: { readonly data: Uint8Array } } | { readonly reason: string };

/** The `fetch` this module calls; injected in tests so nothing reaches api.telegram.org. */
export type FetchLike = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

/**
 * The voice object of the message, as far as this module reads it. Every field is `unknown`: a
 * hand-built update or a change on Telegram's side may send any of them in another shape (EC-2).
 */
interface VoiceFields {
  readonly file_id?: unknown;
  readonly duration?: unknown;
  readonly mime_type?: unknown;
  readonly file_size?: unknown;
}

/** A failure, named by the reason the caller writes to stderr. */
export type Failure = { readonly reason: string };

/** Why a deferred read failed; the message holds a reason and never the download URL. */
export class VoiceReadError extends Error {
  override readonly name = "VoiceReadError";
  constructor(readonly reason: string) {
    super(`voice not read: ${reason}`);
  }
}

/**
 * Why a deferred read of an audio file (`message.audio`) failed; the message holds a reason and
 * never the download URL.
 */
export class AudioReadError extends Error {
  override readonly name = "AudioReadError";
  constructor(readonly reason: string) {
    super(`audio not read: ${reason}`);
  }
}

/**
 * The audio of `ctx.message`'s voice note, with nothing fetched yet. `read()` downloads on its
 * first call and returns the same bytes after; a failure is cached too, and is reported through
 * `onFailure` once.
 */
export function deferVoice(
  ctx: Context,
  token: string,
  onFailure: (reason: string) => void,
  fetchImpl: FetchLike = fetch,
  apiBase = DEFAULT_API_BASE,
): InboundAudio {
  const voice = (ctx.message?.voice ?? {}) as VoiceFields;
  return deferMessageAudio(ctx, voice, DEFAULT_MEDIA_TYPE, token, {
    onFailure,
    toError: (reason) => new VoiceReadError(reason),
    fetchImpl,
    apiBase,
  });
}

/**
 * The audio file of `ctx.message` (Bot API `Audio`: a music or recording file sent as audio
 * rather than as a voice note, OC-103), with nothing fetched yet. Read like a voice note: the same
 * two requests, the same 20 MB bound and deadline, and a failure that rejects `read()` with an
 * {@link AudioReadError} naming a reason, never the URL that holds the token.
 */
export function deferAudioFile(
  ctx: Context,
  token: string,
  onFailure: (reason: string) => void,
  fetchImpl: FetchLike = fetch,
  apiBase = DEFAULT_API_BASE,
): InboundAudio {
  const audio = (ctx.message?.audio ?? {}) as VoiceFields;
  return deferMessageAudio(ctx, audio, DEFAULT_AUDIO_FILE_MEDIA_TYPE, token, {
    onFailure,
    toError: (reason) => new AudioReadError(reason),
    fetchImpl,
    apiBase,
  });
}

/** How a deferred read reports a failure and reaches the Bot API. */
interface DeferredReadSettings {
  readonly onFailure: (reason: string) => void;
  readonly toError: (reason: string) => Error;
  readonly fetchImpl: FetchLike;
  readonly apiBase: string;
}

function deferMessageAudio(
  ctx: Context,
  fields: VoiceFields,
  defaultMediaType: string,
  token: string,
  settings: DeferredReadSettings,
): InboundAudio {
  let pending: Promise<Uint8Array> | undefined;
  const fetchBytes = async (): Promise<Uint8Array> => {
    const result = await readMessageFile(ctx, fields, token, settings.fetchImpl, settings.apiBase);
    if ("reason" in result) {
      settings.onFailure(result.reason);
      throw settings.toError(result.reason);
    }
    return result.data;
  };
  return {
    read: () => (pending ??= fetchBytes()),
    ...(typeof fields.file_size === "number" ? { size: fields.file_size } : {}),
    ...audioDetails(fields, defaultMediaType),
  };
}

/**
 * Read the voice note of `ctx.message`. The caller calls this only when the message has a `voice`.
 */
export async function readVoice(
  ctx: Context,
  token: string,
  fetchImpl: FetchLike = fetch,
  apiBase = DEFAULT_API_BASE,
): Promise<VoiceRead> {
  const voice = (ctx.message?.voice ?? {}) as VoiceFields;
  const read = await readMessageFile(ctx, voice, token, fetchImpl, apiBase);
  return "reason" in read ? read : { audio: { data: read.data } };
}

/** The file fields of a message's voice note or document, as far as a read uses them. */
export interface MessageFileFields {
  readonly file_id?: unknown;
  readonly file_size?: unknown;
}

/**
 * Download the file `fields` describes, which must be the file of `ctx.message`: `getFile` then
 * the file server, under one deadline, refusing more than the 20 MB `getFile` serves.
 */
export async function readMessageFile(
  ctx: Context,
  fields: MessageFileFields,
  token: string,
  fetchImpl: FetchLike = fetch,
  apiBase = DEFAULT_API_BASE,
): Promise<{ readonly data: Uint8Array } | Failure> {
  if (typeof fields.file_id !== "string") return { reason: "no_file_id" };
  if (typeof fields.file_size === "number" && fields.file_size > MAX_VOICE_BYTES) {
    return { reason: "too_large" };
  }
  // One deadline over both requests: a stalled getFile holds the polling handler, and every
  // later update, as surely as a stalled download (NFR-006).
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), READ_TIMEOUT_MS);
  try {
    const path = await filePath(ctx, controller.signal);
    if (typeof path !== "string") return path;
    const url = `${apiBase}/file/bot${token}/${path}`;
    const bytes = await download(url, fetchImpl, controller.signal);
    if (!(bytes instanceof Uint8Array)) return bytes;
    return { data: bytes };
  } finally {
    clearTimeout(timer);
  }
}

/** The media type and duration, each replaced by its default when it is not of its type. */
function audioDetails(
  voice: VoiceFields,
  defaultMediaType: string,
): { mediaType: string; durationSeconds: number } {
  const duration = voice.duration;
  return {
    mediaType: typeof voice.mime_type === "string" ? voice.mime_type : defaultMediaType,
    durationSeconds: typeof duration === "number" && Number.isFinite(duration) ? duration : 0,
  };
}

/** The file's path on Telegram's file server, or the reason it is not known. */
async function filePath(ctx: Context, signal: AbortSignal): Promise<string | Failure> {
  let file: { file_path?: string };
  try {
    // grammy types the signal with the abort-controller polyfill; a native one is what it reads.
    file = await ctx.getFile(signal as Parameters<Context["getFile"]>[0]);
  } catch {
    return { reason: signal.aborted ? "timeout" : "get_file_failed" };
  }
  return file.file_path ?? { reason: "no_file_path" };
}

/**
 * The downloaded bytes, or the reason the download failed.
 *
 * `signal` covers the body read too, not only the headers: a body that stalls after the headers
 * would otherwise hold the polling handler, and every later update, for good (EC-1).
 */
async function download(
  url: string,
  fetchImpl: FetchLike,
  signal: AbortSignal,
): Promise<Uint8Array | Failure> {
  try {
    const response = await fetchImpl(url, { signal });
    if (!response.ok) return { reason: `download_status_${response.status}` };
    if (response.body === null) return { reason: "download_failed" };
    return await readBounded(response.body, signal);
  } catch {
    return { reason: signal.aborted ? "timeout" : "download_failed" };
  }
}

/** The whole body, `too_large` as soon as it passes the bound, or `timeout` when `signal` aborts. */
async function readBounded(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): Promise<Uint8Array | Failure> {
  const reader = body.getReader();
  const cancel = (): void => void reader.cancel().catch(() => undefined);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const chunks = await readChunks(reader);
    if (signal.aborted) return { reason: "timeout" };
    return chunks ?? { reason: "too_large" };
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

/** The chunks joined into one array, or `undefined` once more than the bound has arrived. */
async function readChunks(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<Uint8Array | undefined> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_VOICE_BYTES) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}
