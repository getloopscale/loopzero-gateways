/**
 * The images and the other files of an inbound post, read on demand.
 *
 * Mattermost lists a post's files in `metadata.files`; the bytes of each come from
 * `GET /api/v4/files/<id>` with the bot's token. Nothing is requested until `read()` is called, so
 * a `pre_inbound` hook that refuses the event costs no download. A failed read rejects with an
 * `ImageReadError` whose message names the status or the cause and never the token.
 */

import type { InboundFile, InboundImage } from "loopzero-gateway";

import { firstAudioFile } from "./read-audio.js";
import type { MattermostPost } from "./types.js";

/** The largest image read. Larger files are rejected before the body is taken. */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/** The largest other file read: the server's default `MaxFileSize`, so any file it accepted. */
export const MAX_FILE_BYTES = 100 * 1024 * 1024;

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

/** Why a deferred read of a non-image file failed; the message never holds the token. */
export class FileReadError extends Error {
  override readonly name = "FileReadError";
  constructor(readonly reason: string) {
    super(`file not read: ${reason}`);
  }
}

/** The bound and the error of one kind of read. */
interface ReadKind {
  readonly maxBytes: number;
  readonly bound: string;
  readonly fail: (reason: string) => Error;
}

const IMAGE_READ: ReadKind = {
  maxBytes: MAX_IMAGE_BYTES,
  bound: "20 MiB",
  fail: (reason) => new ImageReadError(reason),
};

const FILE_READ: ReadKind = {
  maxBytes: MAX_FILE_BYTES,
  bound: "100 MiB",
  fail: (reason) => new FileReadError(reason),
};

async function download(
  source: FileSource,
  fileId: string,
  fetchImpl: FetchLike,
  kind: ReadKind,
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
    throw kind.fail(`request for file ${fileId} failed (${name})`);
  }
  if (!response.ok) {
    throw kind.fail(`Mattermost answered ${response.status} for file ${fileId}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > kind.maxBytes) {
    throw kind.fail(`file ${fileId} is ${bytes.length} bytes; at most ${kind.bound} is read`);
  }
  return bytes;
}

type PostFile = NonNullable<NonNullable<MattermostPost["metadata"]>["files"]>[number];

function isImage(file: PostFile): boolean {
  return typeof file.mime_type === "string" && file.mime_type.toLowerCase().startsWith("image/");
}

/** `file` read on demand: one request on the first `read()`, the same bytes after. */
function deferred(
  file: PostFile & { id: string },
  source: FileSource,
  fetchImpl: FetchLike,
  kind: ReadKind,
): InboundFile {
  let pending: Promise<Uint8Array> | undefined;
  return {
    read: () => {
      pending ??= download(source, file.id, fetchImpl, kind);
      return pending;
    },
    mediaType:
      typeof file.mime_type === "string" && file.mime_type.length > 0
        ? file.mime_type.toLowerCase()
        : "application/octet-stream",
    ...(typeof file.size === "number" ? { size: file.size } : {}),
    ...(typeof file.name === "string" ? { filename: file.name } : {}),
  };
}

/**
 * The files of `post` that are not images, with nothing fetched yet, or `undefined` when it has
 * none. The post's first audio file is left out too: it is the event's `audio` (`read-audio.ts`).
 * A file the server reports as larger than 100 MiB rejects its read without a request.
 */
export function deferFiles(
  post: MattermostPost,
  source: FileSource,
  fetchImpl: FetchLike = fetch,
): InboundFile[] | undefined {
  const audio = firstAudioFile(post);
  const files = (post.metadata?.files ?? []).filter(
    (file): file is PostFile & { id: string } =>
      typeof file?.id === "string" && !isImage(file) && file !== audio,
  );
  if (files.length === 0) return undefined;
  return files.map((file) => {
    if (typeof file.size === "number" && file.size > MAX_FILE_BYTES) {
      const refused = Promise.reject(
        new FileReadError(`file ${file.id} is ${file.size} bytes; at most 100 MiB is read`),
      );
      // Rejected now, observed only when read() is called: keep Node from reporting it unhandled.
      refused.catch(() => undefined);
      return { ...deferred(file, source, fetchImpl, FILE_READ), read: () => refused };
    }
    return deferred(file, source, fetchImpl, FILE_READ);
  });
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
        pending ??= download(source, file.id, fetchImpl, IMAGE_READ);
        return pending;
      },
      mediaType: (file.mime_type as string).toLowerCase(),
      ...(typeof file.size === "number" ? { size: file.size } : {}),
      ...(typeof file.name === "string" ? { filename: file.name } : {}),
    };
  });
}
