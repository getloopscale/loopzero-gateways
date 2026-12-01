/**
 * The files of an inbound Slack message, read on demand.
 *
 * A message with files lists them in `event.files` (the `file_share` subtype). Each file object has
 * `url_private_download`, which Slack serves only with `Authorization: Bearer <token>` and a token
 * holding `files:read` (https://docs.slack.dev/reference/objects/file-object, read 2026-12-01). The
 * token is sent only to `files.slack.com`: Slack warns that a `url_private` is not always hosted by
 * Slack. A file shared into a Slack Connect channel may arrive as `file_access: "check_file_info"`
 * with no URL; it is left out.
 *
 * Images (`image/*`) become `images`, every other file `files`. Nothing is requested until
 * `read()` is called, so a `pre_inbound` hook that refuses the sender costs no download.
 */

import type { InboundFile, InboundImage } from "loopzero-gateway";

/** The largest image read. */
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/** The largest other file read. A larger one is refused before any request when Slack reports its size. */
export const MAX_FILE_BYTES = 100 * 1024 * 1024;

/** How long one read may take. */
const READ_TIMEOUT_MS = 60_000;

/** The host Slack serves its own files from; the token is never sent anywhere else. */
const SLACK_FILE_HOST = "files.slack.com";

/** A file object of a message event, as far as this module reads it (Slack's file object). */
export interface SlackFileObject {
  readonly id?: string;
  readonly name?: string;
  readonly mimetype?: string;
  readonly size?: number;
  readonly url_private?: string;
  readonly url_private_download?: string;
  readonly file_access?: string;
}

/** The `fetch` this module calls; injected in tests so nothing reaches Slack. */
export type FileFetch = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal },
) => Promise<Response>;

/** Why a deferred read failed; the message never holds the token. */
export class SlackFileReadError extends Error {
  override readonly name = "SlackFileReadError";
  constructor(readonly reason: string) {
    super(`file not read: ${reason}`);
  }
}

function isSlackHosted(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname === SLACK_FILE_HOST;
  } catch {
    return false;
  }
}

async function download(
  file: SlackFileObject & { url: string },
  token: string,
  maxBytes: number,
  fetchImpl: FileFetch,
): Promise<Uint8Array> {
  const label = file.id ?? file.name ?? "file";
  if (typeof file.size === "number" && file.size > maxBytes) {
    throw new SlackFileReadError(`${label} is ${file.size} bytes; at most ${maxBytes} are read`);
  }
  if (!isSlackHosted(file.url)) {
    throw new SlackFileReadError(`${label} is not hosted on ${SLACK_FILE_HOST}`);
  }
  let response: Response;
  try {
    response = await fetchImpl(file.url, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    });
  } catch (cause) {
    throw new SlackFileReadError(
      `request for ${label} failed (${cause instanceof Error ? cause.name : "unknown"})`,
    );
  }
  if (!response.ok) throw new SlackFileReadError(`Slack answered ${response.status} for ${label}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > maxBytes) {
    throw new SlackFileReadError(`${label} is ${bytes.length} bytes; at most ${maxBytes} are read`);
  }
  return bytes;
}

function deferred(
  file: SlackFileObject & { url: string },
  token: string,
  maxBytes: number,
  fetchImpl: FileFetch,
): InboundFile {
  let pending: Promise<Uint8Array> | undefined;
  return {
    read: () => {
      pending ??= download(file, token, maxBytes, fetchImpl);
      return pending;
    },
    mediaType:
      typeof file.mimetype === "string" && file.mimetype.length > 0
        ? file.mimetype.toLowerCase()
        : "application/octet-stream",
    ...(typeof file.size === "number" ? { size: file.size } : {}),
    ...(typeof file.name === "string" ? { filename: file.name } : {}),
  };
}

/** A file object with the URL its bytes are read from, or `undefined` for one with none. */
function readable(raw: SlackFileObject | null): (SlackFileObject & { url: string }) | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const url = raw.url_private_download ?? raw.url_private;
  return typeof url === "string" ? { ...raw, url } : undefined;
}

/** The images and other files of a message's `files`, each read on demand; empty lists left out. */
export function deferSlackFiles(
  files: unknown,
  token: string,
  fetchImpl: FileFetch = fetch,
): { images?: InboundImage[]; files?: InboundFile[] } {
  if (!Array.isArray(files)) return {};
  const readables = (files as ReadonlyArray<SlackFileObject | null>)
    .map(readable)
    .filter((file) => file !== undefined);
  const isImage = (file: SlackFileObject) =>
    (file.mimetype ?? "").toLowerCase().startsWith("image/");
  const images = readables
    .filter(isImage)
    .map((file) => deferred(file, token, MAX_IMAGE_BYTES, fetchImpl));
  const documents = readables
    .filter((file) => !isImage(file))
    .map((file) => deferred(file, token, MAX_FILE_BYTES, fetchImpl));
  return {
    ...(images.length > 0 ? { images } : {}),
    ...(documents.length > 0 ? { files: documents } : {}),
  };
}
