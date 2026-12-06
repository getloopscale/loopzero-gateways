/**
 * Which attachments a reply on X can carry, checked before any request.
 *
 * X attaches to one post "up to 4 photos, 1 animated GIF or 1 video" (X API v2, Media best
 * practices, read 2026-12-01). Images are JPEG, PNG or WebP of at most 5 MB, a GIF at most 15 MB.
 * A video arrives as an attachment of kind `file` with media type `video/mp4`; its bound is the
 * adapter's `fileUpload.maxBytes`.
 */

import {
  type FileUploadCapability,
  type OutboundAttachment,
  type OutboundFileAttachment,
  readFileAttachment,
  refuseFileAttachment,
  type SendResult,
} from "loopzero-gateway";

import type { XMediaCategory } from "./api.js";
import { refuseAttachments } from "./refuse-attachments.js";

/** The image media types X takes as a photo. */
const PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

/** X's limit on a photo: 5 MB. */
export const X_MAX_PHOTO_BYTES = 5 * 1024 * 1024;

/** X's limit on an animated GIF: 15 MB. */
export const X_MAX_GIF_BYTES = 15 * 1024 * 1024;

/** The most photos one post carries. */
export const X_MAX_PHOTOS = 4;

/**
 * The largest MP4 this adapter sends. X itself takes video up to 8 GB on a post (16 GB for Premium),
 * but the whole file is held in memory to be uploaded; 100 MiB is the bound OpenClaw's X channel
 * keeps for the same reason, and it covers a reply's proof clip.
 */
export const X_MAX_VIDEO_BYTES = 100 * 1024 * 1024;

/** What `XAdapter.fileUpload` declares: MP4 video only. */
export const X_FILE_UPLOAD: FileUploadCapability = {
  maxBytes: X_MAX_VIDEO_BYTES,
  mediaTypes: ["video/mp4"],
};

/** One attachment checked and ready to read: its media type and the category X uploads it as. */
export interface PlannedMedia {
  readonly attachment: OutboundAttachment;
  readonly mediaType: string;
  readonly category: XMediaCategory;
}

function refuse(code: string, message: string): SendResult {
  return { ok: false, error: { code, message } };
}

/** The refusal for one image, or its plan. */
function planImage(attachment: OutboundAttachment & { kind: "image" }): PlannedMedia | SendResult {
  const mediaType =
    typeof attachment.mediaType === "string" ? attachment.mediaType.toLowerCase() : "";
  const gif = mediaType === "image/gif";
  if (!gif && !PHOTO_TYPES.has(mediaType)) {
    return refuse(
      "attachments_unsupported",
      `x adapter sends JPEG, PNG, WebP or GIF images, not "${String(attachment.mediaType)}"`,
    );
  }
  if (!(attachment.data instanceof Uint8Array) || attachment.data.length === 0) {
    return refuse("invalid_attachment", "an image attachment has no bytes");
  }
  const limit = gif ? X_MAX_GIF_BYTES : X_MAX_PHOTO_BYTES;
  if (attachment.data.length > limit) {
    return refuse(
      "attachment_too_large",
      `${gif ? "a GIF" : "an image"} is ${attachment.data.length} bytes; X takes at most ${limit}`,
    );
  }
  return { attachment, mediaType, category: gif ? "tweet_gif" : "tweet_image" };
}

/** The refusal for one entry, or its plan. */
function planOne(attachment: OutboundAttachment | null): PlannedMedia | SendResult {
  if (typeof attachment !== "object" || attachment === null) {
    return refuse("invalid_attachment", "an attachment is not an object");
  }
  if (attachment.kind === "image") return planImage(attachment);
  if (attachment.kind === "file") {
    const refused = refuseFileAttachment(attachment, X_FILE_UPLOAD, "x");
    if (refused !== undefined) return refused;
    return { attachment, mediaType: "video/mp4", category: "tweet_video" };
  }
  return refuse(
    "attachments_unsupported",
    `x adapter cannot send ${String(attachment.kind)} attachments`,
  );
}

/**
 * The attachments as a plan, or the refusal: an unsupported kind or media type
 * (`attachments_unsupported`), a malformed entry or a mix X refuses (`invalid_attachment`), or an
 * entry over its bound (`attachment_too_large`). Makes no request.
 */
export function planMedia(attachments: unknown): PlannedMedia[] | SendResult {
  if (!Array.isArray(attachments)) return refuse("invalid_attachment", "attachments is not a list");
  const kindRefusal = refuseAttachments({
    channel: { id: "", type: "group" },
    text: "",
    attachments: attachments as OutboundAttachment[],
  });
  if (kindRefusal !== undefined) return kindRefusal;
  const plan: PlannedMedia[] = [];
  for (const attachment of attachments as ReadonlyArray<OutboundAttachment | null>) {
    const planned = planOne(attachment);
    if ("ok" in planned) return planned;
    plan.push(planned);
  }
  const single = plan.filter((p) => p.category !== "tweet_image");
  if (single.length > 0 && plan.length > 1) {
    return refuse(
      "invalid_attachment",
      "X attaches one GIF or one video to a post, and nothing else with it",
    );
  }
  if (plan.length > X_MAX_PHOTOS) {
    return refuse(
      "invalid_attachment",
      `X attaches at most ${X_MAX_PHOTOS} images to a post, got ${plan.length}`,
    );
  }
  return plan;
}

/** The bytes of one planned attachment, or the error to answer the send with. */
export async function bytesOf(
  planned: PlannedMedia,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; result: SendResult }> {
  const { attachment } = planned;
  if (attachment.kind !== "file") return { ok: true, bytes: attachment.data };
  const read = await readFileAttachment(attachment as OutboundFileAttachment, X_MAX_VIDEO_BYTES);
  return read.ok ? read : { ok: false, result: { ok: false, error: read.error } };
}
