/**
 * The attachment path of `DiscordAdapter.sendMessage`: the attachments ride as multipart files on
 * the last message of the text (discord.js builds the `files[n]` parts and the `attachments` list
 * of the Create Message request).
 *
 * Limits read from Discord's reference on 2026-12-01: "Uploading Files" (https://docs.discord.com/
 * developers/reference: "The default limit is 20 MiB for all users", per file, higher with Nitro
 * or a server's Boost Tier) and the JSON error codes (https://docs.discord.com/developers/topics/
 * opcodes-and-status-codes: 30015 "Maximum number of attachments in a message reached (10)",
 * 40005 "Request entity too large").
 *
 * Every attachment is checked and every file read before the first request, so a refusal or an
 * unreadable file sends nothing.
 */

import {
  type FileUploadCapability,
  type OutboundAttachment,
  type OutboundMessage,
  readFileAttachment,
  refuseFileAttachment,
  type SendResult,
} from "loopzero-gateway";

/** Discord's default per-file limit, which every bot can count on. */
export const DISCORD_FILE_UPLOAD: FileUploadCapability = { maxBytes: 20 * 1024 * 1024 };

/** The most attachments one Discord message takes (JSON error 30015). */
export const MAX_ATTACHMENTS_PER_MESSAGE = 10;

/** One file as discord.js takes it in `send({ files })`. */
export interface DiscordFilePayload {
  readonly attachment: Buffer;
  readonly name: string;
}

function refuse(code: string, message: string): SendResult {
  return { ok: false, error: { code, message } };
}

/** Whether an outbound carries attachments; a non-array value is taken, to be refused. */
export function hasAttachments(out: OutboundMessage): boolean {
  return out.attachments != null && out.attachments.length !== 0;
}

function validateAttachment(attachment: OutboundAttachment | null): SendResult | undefined {
  if (typeof attachment !== "object" || attachment === null) {
    return refuse("invalid_attachment", "an attachment is not an object");
  }
  if (attachment.kind === "file") {
    return refuseFileAttachment(attachment, DISCORD_FILE_UPLOAD, "discord");
  }
  if (attachment.kind !== "image" && attachment.kind !== "audio") {
    return refuse(
      "attachments_unsupported",
      "discord adapter sends only image, audio and file attachments",
    );
  }
  if (!(attachment.data instanceof Uint8Array) || attachment.data.length === 0) {
    return refuse("invalid_attachment", `an ${attachment.kind} attachment has no bytes`);
  }
  if (attachment.data.length > DISCORD_FILE_UPLOAD.maxBytes) {
    return refuse(
      "attachment_too_large",
      `an ${attachment.kind} attachment is ${attachment.data.length} bytes; Discord takes at most 20 MiB`,
    );
  }
  return undefined;
}

/** The refusal for an attachment list one Discord message cannot take, or `undefined`. */
export function validateAttachments(attachments: unknown): SendResult | undefined {
  if (!Array.isArray(attachments)) return refuse("invalid_attachment", "attachments is not a list");
  if (attachments.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    return refuse(
      "invalid_attachment",
      `discord adapter sends at most ${MAX_ATTACHMENTS_PER_MESSAGE} attachments at once, got ${attachments.length}`,
    );
  }
  for (const attachment of attachments as ReadonlyArray<OutboundAttachment | null>) {
    const refusal = validateAttachment(attachment);
    if (refusal !== undefined) return refusal;
  }
  return undefined;
}

/** `image/png` → `png`; a media type with no usable subtype gives `bin`. */
function extensionOf(mediaType: string): string {
  const subtype = /^[a-z]+\/([a-z0-9]+)/i.exec(mediaType)?.[1];
  return subtype === undefined ? "bin" : subtype.toLowerCase();
}

function bufferOf(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
}

/**
 * Every attachment as discord.js takes it, a file read from its source, or the refusal of the
 * first file that cannot be read. An image or audio clip with no name is `<kind>-<n>.<ext>`.
 */
export async function filePayloadsOf(
  attachments: ReadonlyArray<OutboundAttachment>,
): Promise<DiscordFilePayload[] | SendResult> {
  const payloads: DiscordFilePayload[] = [];
  for (const [index, attachment] of attachments.entries()) {
    if (attachment.kind === "file") {
      const read = await readFileAttachment(attachment, DISCORD_FILE_UPLOAD.maxBytes);
      if (!read.ok) return { ok: false, error: read.error };
      payloads.push({ attachment: bufferOf(read.bytes), name: attachment.filename });
      continue;
    }
    const name =
      attachment.filename ?? `${attachment.kind}-${index + 1}.${extensionOf(attachment.mediaType)}`;
    payloads.push({ attachment: bufferOf(attachment.data), name });
  }
  return payloads;
}
