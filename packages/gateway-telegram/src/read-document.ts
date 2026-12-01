/**
 * Read the document of a polled message: a file the sender attached as a file, such as a PDF, a
 * CSV, or a photo sent uncompressed.
 *
 * The bytes take the same two requests as a voice note (`readMessageFile` in `read-voice.ts`): the
 * Bot API's `getFile`, then the file server. `getFile` serves files of at most 20 MB, so a larger
 * document is refused before any request. The read is deferred: no request leaves until a hook or
 * the handler calls `read()`. A failure rejects that call with a `DocumentReadError` naming a
 * reason, never the download URL, which contains the bot token.
 */

import type { Context } from "grammy";
import type { InboundFile } from "loopzero-gateway";

import { DEFAULT_API_BASE, type FetchLike, readMessageFile } from "./read-voice.js";

/** The media type of a document whose sender's client reported none. */
const UNKNOWN_MEDIA_TYPE = "application/octet-stream";

/**
 * The document object of the message, as far as this module reads it. Every field is `unknown`:
 * a hand-built update or a change on Telegram's side may send any of them in another shape.
 */
interface DocumentFields {
  readonly file_id?: unknown;
  readonly file_name?: unknown;
  readonly mime_type?: unknown;
  readonly file_size?: unknown;
}

/** Why a deferred document read failed; the message holds a reason and never the download URL. */
export class DocumentReadError extends Error {
  override readonly name = "DocumentReadError";
  constructor(readonly reason: string) {
    super(`document not read: ${reason}`);
  }
}

/**
 * The document of `ctx.message`, with nothing fetched yet, or `undefined` when the message has
 * none. `read()` downloads on its first call and returns the same bytes after; a failure is cached
 * too, and is reported through `onFailure` once.
 */
export function deferDocument(
  ctx: Context,
  token: string,
  onFailure: (reason: string) => void,
  fetchImpl: FetchLike = fetch,
  apiBase = DEFAULT_API_BASE,
): InboundFile | undefined {
  const document = ctx.message?.document as DocumentFields | undefined;
  if (document === undefined || document === null) return undefined;
  let pending: Promise<Uint8Array> | undefined;
  const fetchBytes = async (): Promise<Uint8Array> => {
    const result = await readMessageFile(ctx, document, token, fetchImpl, apiBase);
    if ("reason" in result) {
      onFailure(result.reason);
      throw new DocumentReadError(result.reason);
    }
    return result.data;
  };
  return {
    read: () => {
      pending ??= fetchBytes();
      return pending;
    },
    mediaType: typeof document.mime_type === "string" ? document.mime_type : UNKNOWN_MEDIA_TYPE,
    ...(typeof document.file_size === "number" ? { size: document.file_size } : {}),
    ...(typeof document.file_name === "string" ? { filename: document.file_name } : {}),
  };
}
