/**
 * The images of an inbound post, read on demand.
 *
 * Mattermost lists a post's files in `metadata.files`; the bytes of each come from
 * `GET /api/v4/files/<id>` with the bot's token. Nothing is requested until `read()` is called, so
 * a `pre_inbound` hook that refuses the event costs no download. A failed read rejects with an
 * `ImageReadError` whose message names the status or the cause and never the token.
 */

import type { InboundImage } from "loopzero-gateway";

import type { MattermostPost } from "./types.js";

/** The largest image read. Larger files are rejected before the body is taken. */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/** How long one read may take before it is abandoned. */
const READ_TIMEOUT_MS = 30_000;

/** The `fetch` this module calls; injected in tests so nothing reaches a server. */
export type FetchLike = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal },
) => Promise<Response>;

/** Where the files are and the token that reads them. */
export interface FileSource {
  readonly baseUrl: string;
  readonly accessToken: string;
}

/** Why a deferred image read failed; the message never holds the token. */
export class ImageReadError extends Error {
  override readonly name = "ImageReadError";
  constructor(readonly reason: string) {
    super(`image not read: ${reason}`);
  }
}

async function download(
  source: FileSource,
  fileId: string,
  fetchImpl: FetchLike,
): Promise<Uint8Array> {
  const url = `${source.baseUrl.replace(/\/$/, "")}/api/v4/files/${encodeURIComponent(fileId)}`;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      headers: { authorization: `Bearer ${source.accessToken}` },
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    });
  } catch (cause) {
    const name = cause instanceof Error ? cause.name : "unknown";
    throw new ImageReadError(`request for file ${fileId} failed (${name})`);
  }
  if (!response.ok) {
    throw new ImageReadError(`Mattermost answered ${response.status} for file ${fileId}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > MAX_IMAGE_BYTES) {
    throw new ImageReadError(`file ${fileId} is ${bytes.length} bytes; at most 20 MiB is read`);
  }
  return bytes;
}

/**
 * The images among the files of `post`, with nothing fetched yet, or `undefined` when it has none.
 * A file whose `mime_type` is not `image/*` is left out.
 */
export function deferImages(
  post: MattermostPost,
  source: FileSource,
  fetchImpl: FetchLike = fetch,
): InboundImage[] | undefined {
  const files = (post.metadata?.files ?? []).filter(
    (file) =>
      typeof file?.id === "string" &&
      typeof file.mime_type === "string" &&
      file.mime_type.toLowerCase().startsWith("image/"),
  );
  if (files.length === 0) return undefined;
  return files.map((file) => {
    let pending: Promise<Uint8Array> | undefined;
    return {
      read: () => {
        pending ??= download(source, file.id, fetchImpl);
        return pending;
      },
      mediaType: (file.mime_type as string).toLowerCase(),
      ...(typeof file.size === "number" ? { size: file.size } : {}),
      ...(typeof file.name === "string" ? { filename: file.name } : {}),
    };
  });
}
