/**
 * The attachment path of `MatrixAdapter.sendMessage`: each file or image is uploaded to the
 * content repository and then sent as its own `m.file` or `m.image` room message (spec v1.19,
 * "m.file" and "m.image", https://spec.matrix.org/v1.19/client-server-api/#mroommessage-msgtypes,
 * read 2026-12-01).
 *
 * In an encrypted room the bytes are encrypted before the upload (`attachment-crypto.ts`) and the
 * event carries `file` (an `EncryptedFile`) instead of `url`; matrix-js-sdk then encrypts the event
 * itself with the room's Megolm session, as it does for text.
 *
 * Every attachment is checked and read before the first upload, and every upload finishes before
 * the first event, so a refusal or a failed upload leaves nothing in the room. An uploaded file no
 * event names is shown nowhere.
 */

import {
  type FileUploadCapability,
  type OutboundAttachment,
  type OutboundMessage,
  readFileAttachment,
  refuseFileAttachment,
  type SendResult,
} from "loopzero-gateway";

import { encryptAttachment } from "./attachment-crypto.js";
import { type MediaEndpoint, uploadMedia } from "./media.js";

/** An attachment read into memory, ready to upload. */
export interface ReadAttachment {
  readonly msgtype: "m.file" | "m.image";
  readonly filename: string;
  readonly mediaType: string;
  readonly bytes: Uint8Array;
}

function refuse(code: string, message: string): SendResult {
  return { ok: false, error: { code, message } };
}

/** Whether an outbound carries attachments. `!== 0`: a non-array value is taken down this path and refused. */
export function hasAttachments(out: OutboundMessage): boolean {
  return out.attachments != null && out.attachments.length !== 0;
}

/** `image/png` → `png`; a media type with no usable subtype gives `bin`. */
function extensionOf(mediaType: string): string {
  const subtype = /^[a-z]+\/([a-z0-9]+)/i.exec(mediaType)?.[1];
  return subtype === undefined ? "bin" : subtype.toLowerCase();
}

function refuseImage(
  image: Extract<OutboundAttachment, { kind: "image" }>,
  capability: FileUploadCapability,
): SendResult | undefined {
  if (!(image.data instanceof Uint8Array) || image.data.length === 0) {
    return refuse("invalid_attachment", "an image attachment has no bytes");
  }
  if (image.data.length > capability.maxBytes) {
    return refuse(
      "attachment_too_large",
      `an image attachment is ${image.data.length} bytes; matrix takes at most ${capability.maxBytes}`,
    );
  }
  return undefined;
}

/** The refusal for one entry of the list, or `undefined` when Matrix can take it. */
function refuseEntry(
  attachment: OutboundAttachment | null,
  capability: FileUploadCapability,
): SendResult | undefined {
  if (typeof attachment !== "object" || attachment === null) {
    return refuse("invalid_attachment", "an attachment is not an object");
  }
  if (attachment.kind === "file") return refuseFileAttachment(attachment, capability, "matrix");
  if (attachment.kind === "image") return refuseImage(attachment, capability);
  return refuse(
    "attachments_unsupported",
    `matrix adapter sends only image and file attachments, not ${String(attachment.kind)}`,
  );
}

/** One checked entry in memory: a file's source read under the bound, an image as it is. */
async function readEntry(
  attachment: OutboundAttachment,
  position: number,
  maxBytes: number,
): Promise<ReadAttachment | SendResult> {
  if (attachment.kind === "file") {
    const bytes = await readFileAttachment(attachment, maxBytes);
    if (!bytes.ok) return { ok: false, error: bytes.error };
    return {
      msgtype: "m.file",
      filename: attachment.filename,
      mediaType: attachment.mediaType,
      bytes: bytes.bytes,
    };
  }
  return {
    msgtype: "m.image",
    filename: attachment.filename ?? `image-${position}.${extensionOf(attachment.mediaType)}`,
    mediaType: attachment.mediaType,
    bytes: attachment.data as Uint8Array,
  };
}

/**
 * Every attachment of `out` checked and read, or the refusal for the first one Matrix cannot take.
 * An image or a file only: any other kind is `attachments_unsupported`. Sizes are held to
 * `capability.maxBytes`. Every entry is checked before any is read. Makes no request.
 */
export async function readAttachments(
  out: OutboundMessage,
  capability: FileUploadCapability,
): Promise<ReadAttachment[] | SendResult> {
  const list: unknown = out.attachments;
  if (!Array.isArray(list)) return refuse("invalid_attachment", "attachments is not a list");
  for (const attachment of list as ReadonlyArray<OutboundAttachment | null>) {
    const refused = refuseEntry(attachment, capability);
    if (refused !== undefined) return refused;
  }
  const read: ReadAttachment[] = [];
  for (const [index, attachment] of (list as ReadonlyArray<OutboundAttachment>).entries()) {
    const entry = await readEntry(attachment, index + 1, capability.maxBytes);
    if ("ok" in entry) return entry;
    read.push(entry);
  }
  return read;
}

/**
 * Upload `attachment` and return the content of the room message that shows it. With `encrypt`,
 * the ciphertext is uploaded as `application/octet-stream` and the content carries `file`;
 * otherwise the bytes are uploaded under their own media type and the content carries `url`. An
 * encrypted upload names no file name to the homeserver; the name travels only in the event.
 * Throws what the upload throws, for the adapter to map.
 */
export async function uploadAttachment(
  endpoint: MediaEndpoint,
  attachment: ReadAttachment,
  encrypt: boolean,
): Promise<Record<string, unknown>> {
  const info = { mimetype: attachment.mediaType, size: attachment.bytes.length };
  const common = {
    msgtype: attachment.msgtype,
    body: attachment.filename,
    filename: attachment.filename,
    info,
  };
  if (!encrypt) {
    const url = await uploadMedia(
      endpoint,
      attachment.bytes,
      attachment.mediaType,
      attachment.filename,
    );
    return { ...common, url };
  }
  const { ciphertext, file } = await encryptAttachment(attachment.bytes);
  const url = await uploadMedia(
    endpoint,
    ciphertext,
    "application/octet-stream",
    undefined,
    attachment.filename,
  );
  return { ...common, file: { ...file, url } };
}
