/**
 * The attachment path of `WhatsAppAdapter.sendMessage`, for a backend that sends files.
 *
 * WhatsApp carries one file per message, with a caption. The text rides as the caption of a single
 * attachment when it is short enough, and goes out before the attachments otherwise. Every
 * attachment is checked and every file read before the first send, so a refusal sends nothing.
 */

import {
  type FileUploadCapability,
  type OutboundAttachment,
  type OutboundMessage,
  readFileAttachment,
  refuseFileAttachment,
  type SendResult,
} from "loopzero-gateway";

import type { WhatsAppOutboundFile } from "./backend-types.js";

/** The longest caption WhatsApp shows whole. */
export const WHATSAPP_MAX_CAPTION = 1024;

const refuse = (code: string, message: string): SendResult => ({
  ok: false,
  error: { code, message },
});

/**
 * Whether an outbound carries attachments. Absent, `null` and an empty list carry nothing; any other
 * value from a JavaScript caller is taken, to be refused.
 */
export function hasAttachments(out: OutboundMessage): boolean {
  return out.attachments != null && out.attachments.length !== 0;
}

/** The refusal of a backend that sends text only. */
export const refuseAttachments = (): SendResult =>
  refuse("attachments_unsupported", "whatsapp adapter cannot send attachments");

/** Every attachment ready for the backend, or the refusal of the first that cannot go out. */
export async function outboundFilesOf(
  attachments: unknown,
  capability: FileUploadCapability,
): Promise<WhatsAppOutboundFile[] | SendResult> {
  if (!Array.isArray(attachments)) return refuse("invalid_attachment", "attachments is not a list");
  for (const attachment of attachments as ReadonlyArray<OutboundAttachment | null>) {
    const refused = refusalOf(attachment, capability);
    if (refused !== undefined) return refused;
  }
  const files: WhatsAppOutboundFile[] = [];
  for (const attachment of attachments as ReadonlyArray<OutboundAttachment>) {
    const file = await withBytes(attachment, capability.maxBytes);
    if ("ok" in file) return file;
    files.push(file);
  }
  return files;
}

/** One checked attachment with its bytes at hand, or why they could not be read. */
async function withBytes(
  attachment: OutboundAttachment,
  maxBytes: number,
): Promise<WhatsAppOutboundFile | SendResult> {
  const { mediaType, filename } = attachment;
  if (attachment.kind !== "file") {
    return { kind: "image", mediaType, filename, bytes: attachment.data as Uint8Array };
  }
  const read = await readFileAttachment(attachment, maxBytes);
  if (!read.ok) return { ok: false, error: read.error };
  return { kind: "file", mediaType, filename, bytes: read.bytes };
}

function refusalOf(
  attachment: OutboundAttachment | null,
  capability: FileUploadCapability,
): SendResult | undefined {
  if (typeof attachment !== "object" || attachment === null) {
    return refuse("invalid_attachment", "an attachment is not an object");
  }
  if (attachment.kind === "file") return refuseFileAttachment(attachment, capability, "whatsapp");
  if (attachment.kind !== "image") {
    return refuse("attachments_unsupported", "whatsapp adapter sends only images and files");
  }
  if (!(attachment.data instanceof Uint8Array) || attachment.data.length === 0) {
    return refuse("invalid_attachment", "an image attachment has no bytes");
  }
  if (attachment.data.length > capability.maxBytes) {
    return refuse(
      "attachment_too_large",
      `an image attachment is ${attachment.data.length} bytes; whatsapp takes at most ${capability.maxBytes}`,
    );
  }
  return undefined;
}
