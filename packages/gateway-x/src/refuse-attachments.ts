/**
 * Refuses an outbound attachment whose kind X cannot carry (B-674). X posts images and video, so an
 * audio clip is refused here; images and MP4 files go on to `media.ts`, which checks their media
 * types and sizes. Local to the package so the refusal reads the same in every adapter.
 */

import type { OutboundMessage, SendResult } from "loopzero-gateway";

/** The attachment kinds a post on X carries. */
const SENDABLE_KINDS: ReadonlySet<string> = new Set(["image", "file"]);

/**
 * `attachments_unsupported` when `out` carries an attachment whose kind is neither `image` nor
 * `file`, otherwise `undefined`. Absent, `null`, empty and non-array lists pass: `media.ts`
 * refuses a non-array as `invalid_attachment`.
 */
export function refuseAttachments(out: OutboundMessage): SendResult | undefined {
  if (!Array.isArray(out.attachments)) return undefined;
  const unsendable = out.attachments.find(
    (attachment) =>
      typeof attachment === "object" &&
      attachment !== null &&
      !SENDABLE_KINDS.has(String(attachment.kind)),
  );
  if (unsendable === undefined) return undefined;
  const message = `x adapter cannot send ${String(unsendable.kind)} attachments`;
  return { ok: false, error: { code: "attachments_unsupported", message } };
}
