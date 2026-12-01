/**
 * The attachments of an inbound Discord message, read on demand.
 *
 * discord.js lists them in `message.attachments`, each with a CDN `url`, a `name`, a
 * `contentType` and a `size`. The URL is signed and needs no token, so a read sends no credential;
 * it is still fetched only from Discord's CDN hosts. Images (`image/*`) become `images`, every other
 * file `files`, except the first audio attachment, which becomes `audio` (row H-2). Nothing is
 * requested until `read()` is called.
 *
 * Audio is an attachment whose `content_type` begins with `audio/`. A voice message is a message
 * with the `IS_VOICE_MESSAGE` flag (`1 << 13`) whose attachment carries `duration_secs` and a
 * `waveform`; clients upload it as Opus in an Ogg container
 * (https://docs.discord.com/developers/resources/message, attachment object and message flags,
 * read 2026-12-01). With the flag set, the first attachment is the audio even when its content
 * type is missing, and is labelled `audio/ogg`.
 */

import {
  deferInboundAudio,
  type InboundAudio,
  type InboundFile,
  type InboundImage,
  isAudioMediaType,
} from "loopzero-gateway";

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
  /** The length in seconds of an audio or video attachment (`duration_secs`); null when none. */
  readonly duration?: number | null;
}

/** The media type of a voice message's attachment when Discord reported none. */
const VOICE_MESSAGE_MEDIA_TYPE = "audio/ogg";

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

/** The audio among `readable`: the first `audio/*` one, or the first one of a voice message. */
function audioAttachment(
  readable: ReadonlyArray<DiscordAttachmentFields & { url: string }>,
  isVoiceMessage: boolean,
): (DiscordAttachmentFields & { url: string }) | undefined {
  if (isVoiceMessage) {
    return readable.find(
      (a) => typeof a.contentType !== "string" || isAudioMediaType(a.contentType),
    );
  }
  return readable.find((a) => isAudioMediaType(a.contentType));
}

/** `attachment` as `event.audio`: read on demand, from Discord's CDN only, within 20 MiB and 30 s. */
function deferredAudio(
  attachment: DiscordAttachmentFields & { url: string },
  fetchImpl: AttachmentFetch,
): InboundAudio {
  return deferInboundAudio({
    platform: "discord",
    mediaType:
      typeof attachment.contentType === "string" && attachment.contentType.length > 0
        ? attachment.contentType.toLowerCase()
        : VOICE_MESSAGE_MEDIA_TYPE,
    ...(typeof attachment.size === "number" ? { size: attachment.size } : {}),
    ...(typeof attachment.duration === "number" ? { durationSeconds: attachment.duration } : {}),
    request: async (signal) =>
      isDiscordCdn(attachment.url)
        ? fetchImpl(attachment.url, { signal })
        : { reason: "untrusted_host" },
  });
}

/**
 * The audio, images and other files among `attachments`, each read on demand; empty lists left
 * out. `isVoiceMessage` is whether the message carries the `IS_VOICE_MESSAGE` flag.
 */
export function deferAttachments(
  attachments: Iterable<DiscordAttachmentFields> | undefined,
  fetchImpl: AttachmentFetch = fetch,
  isVoiceMessage = false,
): { audio?: InboundAudio; images?: InboundImage[]; files?: InboundFile[] } {
  const readable = [...(attachments ?? [])].filter(
    (a): a is DiscordAttachmentFields & { url: string } => typeof a?.url === "string",
  );
  const audio = audioAttachment(readable, isVoiceMessage);
  const images = readable.filter(isImage).map((a) => deferred(a, MAX_IMAGE_BYTES, fetchImpl));
  const files = readable
    .filter((a) => !isImage(a) && a !== audio)
    .map((a) => deferred(a, MAX_FILE_BYTES, fetchImpl));
  return {
    ...(audio !== undefined ? { audio: deferredAudio(audio, fetchImpl) } : {}),
    ...(images.length > 0 ? { images } : {}),
    ...(files.length > 0 ? { files } : {}),
  };
}
