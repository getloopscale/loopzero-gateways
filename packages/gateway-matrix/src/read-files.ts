/**
 * The file or image of an inbound `m.file` / `m.image` event, read on demand.
 *
 * Nothing is downloaded until `read()` is called, so a `pre_inbound` hook that refuses the event
 * costs no request. The first call downloads (and, for an encrypted file, checks the hash and
 * decrypts); later calls return the same promise. A failure rejects with a `MediaReadError` or an
 * `AttachmentDecryptionError`, neither of which carries the access token or the key.
 */

import type { InboundFile, InboundImage } from "loopzero-gateway";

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
  readonly info?: { readonly mimetype?: string; readonly size?: number };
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
