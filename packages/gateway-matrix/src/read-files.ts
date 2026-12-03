/**
 * The file or image of an inbound `m.file` / `m.image` event, read on demand.
 *
 * Nothing is downloaded until `read()` is called, so a `pre_inbound` hook that refuses the event
 * costs no request. The first call downloads (and, for an encrypted file, checks the hash and
 * decrypts); later calls return the same promise. A failure rejects with a `MediaReadError` or an
 * `AttachmentDecryptionError`, neither of which carries the access token or the key.
 */

import type { InboundAudio, InboundFile, InboundImage } from "loopzero-gateway";

import { decryptAttachment, type EncryptedFile } from "./attachment-crypto.js";
import { downloadMedia, type MediaEndpoint, MediaReadError } from "./media.js";

/** The fields of an `m.file` or `m.image` content this module reads (spec: m.file, FileInfo). */
export interface MatrixFileContent {
  readonly msgtype?: string;
  readonly body?: string;
  readonly filename?: string;
  /** Present when the file is not encrypted. */
  readonly url?: string;
  /** Present when the file is encrypted. */
  readonly file?: EncryptedFile;
  readonly info?: {
    readonly mimetype?: string;
    readonly size?: number;
    /** `m.audio` only (spec: AudioInfo): the length of the audio in milliseconds. */
    readonly duration?: number;
  };
}

/** Where the bytes come from, and the most of them one read takes. */
export interface MediaReadSource {
  readonly endpoint: MediaEndpoint;
  readonly maxBytes: number;
}

const DEFAULT_MEDIA_TYPE = "application/octet-stream";

/** The file name a content names: `filename`, else `body` (which the spec makes the file name then). */
function filenameOf(content: MatrixFileContent): string | undefined {
  if (typeof content.filename === "string" && content.filename.length > 0) return content.filename;
  return typeof content.body === "string" && content.body.length > 0 ? content.body : undefined;
}

/**
 * The caption of a file event: `body` when it differs from `filename` (spec v1.10: "Otherwise, this
 * is a caption for the file"), else empty, since `body` is then only the file name.
 */
export function captionOf(content: MatrixFileContent): string {
  const body = typeof content.body === "string" ? content.body : "";
  if (typeof content.filename !== "string" || content.filename.length === 0) return "";
  return body === content.filename ? "" : body;
}

async function readContent(
  content: MatrixFileContent,
  source: MediaReadSource,
): Promise<Uint8Array> {
  const declared = content.info?.size;
  if (typeof declared === "number" && declared > source.maxBytes) {
    throw new MediaReadError(`the file is ${declared} bytes; at most ${source.maxBytes} are read`);
  }
  if (content.file !== undefined) {
    const ciphertext = await downloadMedia(source.endpoint, content.file.url, source.maxBytes);
    return decryptAttachment(ciphertext, content.file);
  }
  if (typeof content.url !== "string") throw new MediaReadError("the event names no url or file");
  return downloadMedia(source.endpoint, content.url, source.maxBytes);
}

/**
 * The deferred read of an `m.file` or `m.image` content, or `undefined` when it names neither an
 * unencrypted `url` nor an encrypted `file`.
 */
export function deferMedia(
  content: MatrixFileContent,
  source: MediaReadSource,
): (InboundFile & InboundImage) | undefined {
  const hasUrl = typeof content.url === "string";
  const hasFile = typeof content.file === "object" && content.file !== null;
  if (!hasUrl && !hasFile) return undefined;
  let pending: Promise<Uint8Array> | undefined;
  const filename = filenameOf(content);
  const size = content.info?.size;
  const mediaType = content.info?.mimetype;
  return {
    read: () => {
      pending ??= readContent(content, source);
      return pending;
    },
    mediaType:
      typeof mediaType === "string" && mediaType.length > 0 ? mediaType : DEFAULT_MEDIA_TYPE,
    ...(typeof size === "number" ? { size } : {}),
    ...(filename !== undefined ? { filename } : {}),
  };
}

/**
 * The largest inbound audio read: 20 MiB, the bound every other adapter puts on `event.audio`
 * and the size a transcriber is handed by default. The adapter's `maxFileBytes` still applies
 * when it is lower.
 */
const MAX_AUDIO_BYTES = 20 * 1024 * 1024;

/** The media type of an `m.audio` whose sender's client reported none. */
const DEFAULT_AUDIO_MEDIA_TYPE = "audio/ogg";

/**
 * The deferred read of an `m.audio` content as `event.audio` (row H-2), or `undefined` when it
 * names neither an unencrypted `url` nor an encrypted `file`.
 *
 * Spec v1.19, "m.audio" (https://spec.matrix.org/v1.19/client-server-api/#maudio, read
 * 2026-12-02): `info` is an AudioInfo whose `duration` is in milliseconds. A voice message sent by
 * Element is an `m.audio` with the `org.matrix.msc3245.voice` key, so it takes this path too. The
 * read is the one an `m.file` takes: the authenticated download endpoint, the hash check and
 * decryption for an encrypted file, at most 20 MiB, and a `MediaReadError` that never names the
 * token.
 */
export function deferAudio(
  content: MatrixFileContent,
  source: MediaReadSource,
): InboundAudio | undefined {
  const bounded = { ...source, maxBytes: Math.min(source.maxBytes, MAX_AUDIO_BYTES) };
  const media = deferMedia(content, bounded);
  if (media === undefined) return undefined;
  const mediaType = content.info?.mimetype;
  return {
    read: media.read,
    mediaType:
      typeof mediaType === "string" && mediaType.length > 0 ? mediaType : DEFAULT_AUDIO_MEDIA_TYPE,
    durationSeconds: durationSecondsOf(content.info?.duration),
    ...(media.size !== undefined ? { size: media.size } : {}),
  };
}

/** Milliseconds as whole seconds; 0 for a duration that is absent, negative or not a number. */
function durationSecondsOf(milliseconds: unknown): number {
  return typeof milliseconds === "number" && Number.isFinite(milliseconds) && milliseconds > 0
    ? Math.round(milliseconds / 1000)
    : 0;
}
