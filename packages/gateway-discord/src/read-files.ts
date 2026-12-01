/**
 * The attachments of an inbound Discord message, read on demand.
 *
 * discord.js lists them in `message.attachments`, each with a CDN `url`, a `name`, a
 * `contentType` and a `size`. The URL is signed and needs no token, so a read sends no credential;
 * it is still fetched only from Discord's CDN hosts. Images (`image/*`) become `images`, every other
 * file `files`. Nothing is requested until `read()` is called.
 */

import type { InboundFile, InboundImage } from "loopzero-gateway";

/** The largest image read. */
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/** The largest other file read; a larger one is refused before any request. */
export const MAX_FILE_BYTES = 100 * 1024 * 1024;

const READ_TIMEOUT_MS = 60_000;

/** The hosts Discord serves attachments from. */
const DISCORD_CDN_HOSTS: ReadonlySet<string> = new Set([
  "cdn.discordapp.com",
  "media.discordapp.net",
]);

/** One attachment of a message, as far as this module reads it (discord.js `Attachment`). */
export interface DiscordAttachmentFields {
  readonly id?: string;
  readonly url?: string;
  readonly name?: string | null;
  readonly contentType?: string | null;
  readonly size?: number;
}

/** The `fetch` this module calls; injected in tests. */
export type AttachmentFetch = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

/** Why a deferred attachment read failed. */
export class AttachmentReadError extends Error {
  override readonly name = "AttachmentReadError";
  constructor(readonly reason: string) {
    super(`attachment not read: ${reason}`);
  }
}

function isDiscordCdn(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && DISCORD_CDN_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

async function download(
  attachment: DiscordAttachmentFields & { url: string },
  maxBytes: number,
  fetchImpl: AttachmentFetch,
): Promise<Uint8Array> {
  const label = attachment.id ?? attachment.name ?? "attachment";
  if (typeof attachment.size === "number" && attachment.size > maxBytes) {
    throw new AttachmentReadError(
      `${label} is ${attachment.size} bytes; at most ${maxBytes} are read`,
    );
  }
  if (!isDiscordCdn(attachment.url)) {
    throw new AttachmentReadError(`${label} is not on Discord's CDN`);
  }
  let response: Response;
  try {
    response = await fetchImpl(attachment.url, { signal: AbortSignal.timeout(READ_TIMEOUT_MS) });
  } catch (cause) {
    throw new AttachmentReadError(
      `request for ${label} failed (${cause instanceof Error ? cause.name : "unknown"})`,
    );
  }
  if (!response.ok)
    throw new AttachmentReadError(`Discord answered ${response.status} for ${label}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > maxBytes) {
    throw new AttachmentReadError(
      `${label} is ${bytes.length} bytes; at most ${maxBytes} are read`,
    );
  }
  return bytes;
}

function deferred(
  attachment: DiscordAttachmentFields & { url: string },
  maxBytes: number,
  fetchImpl: AttachmentFetch,
): InboundFile {
  let pending: Promise<Uint8Array> | undefined;
  return {
    read: () => {
      pending ??= download(attachment, maxBytes, fetchImpl);
      return pending;
    },
    mediaType:
      typeof attachment.contentType === "string" && attachment.contentType.length > 0
        ? attachment.contentType.toLowerCase()
        : "application/octet-stream",
    ...(typeof attachment.size === "number" ? { size: attachment.size } : {}),
    ...(typeof attachment.name === "string" ? { filename: attachment.name } : {}),
  };
}

function isImage(attachment: DiscordAttachmentFields): boolean {
  return (attachment.contentType ?? "").toLowerCase().startsWith("image/");
}

/** The images and other files among `attachments`, each read on demand; empty lists left out. */
export function deferAttachments(
  attachments: Iterable<DiscordAttachmentFields> | undefined,
  fetchImpl: AttachmentFetch = fetch,
): { images?: InboundImage[]; files?: InboundFile[] } {
  const readable = [...(attachments ?? [])].filter(
    (a): a is DiscordAttachmentFields & { url: string } => typeof a?.url === "string",
  );
  const images = readable.filter(isImage).map((a) => deferred(a, MAX_IMAGE_BYTES, fetchImpl));
  const files = readable
    .filter((a) => !isImage(a))
    .map((a) => deferred(a, MAX_FILE_BYTES, fetchImpl));
  return {
    ...(images.length > 0 ? { images } : {}),
    ...(files.length > 0 ? { files } : {}),
  };
}
