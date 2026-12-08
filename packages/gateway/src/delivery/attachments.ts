/**
 * How the core's two outbound builders treat `attachments` (B-674): `GatewayRunner`'s `ctx.reply`
 * and `DeliveryRouter.send` both carry a non-empty list and both refuse it for an adapter that
 * does not declare `supportsAttachments`, or that does not send one of the list's kinds.
 *
 * The refusal here is defence in depth: every adapter in this repository refuses on its own, but an
 * adapter written elsewhere inherits `supportsAttachments = false` and may ignore the field, sending
 * the text alone and reporting success. Refusing before the adapter is called keeps the image from
 * being dropped in silence whichever adapter receives it. The same holds for the `file` kind, added
 * after most adapters were written: an adapter that does not declare `fileUpload` never sees a file.
 */

import type {
  BasePlatformAdapter,
  FileUploadCapability,
  OutboundAttachment,
  OutboundFileAttachment,
  OutboundMessage,
  SendError,
  SendResult,
} from "../adapter/base.js";

/**
 * The non-empty `attachments` of a request, or nothing for absent, `null` or empty. `!== 0`, not
 * `> 0`: another non-array value from a JavaScript caller has no numeric length and is carried on,
 * to be refused, rather than dropped (EC-1).
 *
 * @internal
 */
export function attachmentsOf(attachments: ReadonlyArray<OutboundAttachment> | undefined): {
  attachments?: ReadonlyArray<OutboundAttachment>;
} {
  return attachments != null && attachments.length !== 0 ? { attachments } : {};
}

function refusal(code: string, message: string): SendResult {
  return { ok: false, error: { code, message } };
}

/**
 * `attachments_unsupported` when `outbound` carries attachments and `adapter` does not declare
 * `supportsAttachments`, carries a video and `adapter.capabilities.attachments` does not list it,
 * or carries a file and `adapter.capabilities.files` is absent. A file the
 * adapter does take is also held to its limits ({@link refuseFileAttachment}). Otherwise
 * `undefined`. Makes no platform call.
 *
 * Only the `file` and `video` kinds are checked against the capabilities: they are newer than most
 * adapters, which cannot know to refuse them. Images and audio reach an adapter that declares
 * `supportsAttachments` as they always did, and it answers for the kinds it does not send.
 *
 * `GatewayRunner` and `DeliveryRouter` call it before they reach an adapter; an adapter calls it
 * (or {@link BasePlatformAdapter.refuseAttachments}) to refuse on a direct `sendMessage`. Absent,
 * `null` and empty `attachments` pass; any other value without a zero length, such as `{}` from a
 * JavaScript caller, is refused by an adapter without `supportsAttachments`, and left to the
 * adapter's own validation by one with it.
 */
export function refuseUnsupportedAttachments(
  adapter: BasePlatformAdapter,
  outbound: OutboundMessage,
): SendResult | undefined {
  const { attachments } = outbound;
  if (attachments == null || attachments.length === 0) return undefined;
  if (!adapter.supportsAttachments) {
    return refusal(
      "attachments_unsupported",
      `${adapter.platform} adapter cannot send attachments`,
    );
  }
  if (!Array.isArray(attachments)) return undefined;
  return refuseVideos(adapter, attachments) ?? refuseFiles(adapter, attachments);
}

/**
 * `attachments_unsupported` when `attachments` holds a video and `adapter.capabilities.attachments`
 * does not list `"video"`, or `undefined`. The kind is newer than most adapters, which would read a
 * video as an image or drop it, so the core answers for them.
 */
function refuseVideos(
  adapter: BasePlatformAdapter,
  attachments: ReadonlyArray<OutboundAttachment | null>,
): SendResult | undefined {
  const hasVideo = attachments.some(
    (attachment) =>
      typeof attachment === "object" && attachment !== null && attachment.kind === "video",
  );
  if (!hasVideo || adapter.capabilities.attachments.includes("video")) return undefined;
  return refusal("attachments_unsupported", `${adapter.platform} adapter cannot send video`);
}

/** The refusal for the first file of `attachments` that `adapter` does not take, or `undefined`. */
function refuseFiles(
  adapter: BasePlatformAdapter,
  attachments: ReadonlyArray<OutboundAttachment | null>,
): SendResult | undefined {
  const files = attachments.filter(
    (attachment): attachment is OutboundFileAttachment =>
      typeof attachment === "object" && attachment !== null && attachment.kind === "file",
  );
  if (files.length === 0) return undefined;
  const capability = adapter.capabilities.files;
  if (capability === undefined) {
    return refusal("attachments_unsupported", `${adapter.platform} adapter cannot send files`);
  }
  for (const file of files) {
    const refused = refuseFileAttachment(file, capability, adapter.platform);
    if (refused !== undefined) return refused;
  }
  return undefined;
}

/** The length in bytes of a file attachment's data, as declared before any read. */
export function fileAttachmentSize(file: OutboundFileAttachment): number {
  return file.data instanceof Uint8Array ? file.data.length : file.data.size;
}

/** Whether `mediaType` is one `accepted` lists: an exact match or a `type/*` entry, without case. */
export function mediaTypeAccepted(
  mediaType: string,
  accepted: ReadonlyArray<string> | undefined,
): boolean {
  if (accepted === undefined) return true;
  const type = mediaType.toLowerCase().split(";")[0]?.trim() ?? "";
  return accepted.some((entry) => {
    const wanted = entry.toLowerCase();
    return wanted.endsWith("/*") ? type.startsWith(wanted.slice(0, -1)) : type === wanted;
  });
}

function isFileSource(data: unknown): data is { size: number; stream(): unknown } {
  return (
    typeof data === "object" &&
    data !== null &&
    typeof (data as { size?: unknown }).size === "number" &&
    typeof (data as { stream?: unknown }).stream === "function"
  );
}

/**
 * The refusal for a file `capability` does not take, or `undefined` when it may be sent. Makes no
 * platform call and reads no byte.
 *
 * - no file name, no media type, or data that is neither bytes nor a source, or is empty:
 *   `invalid_attachment`;
 * - a media type outside `capability.mediaTypes`: `attachments_unsupported`;
 * - more than `capability.maxBytes`: `attachment_too_large`.
 *
 * `platform` names the adapter in the message.
 */
export function refuseFileAttachment(
  file: OutboundFileAttachment,
  capability: FileUploadCapability,
  platform: string,
): SendResult | undefined {
  if (typeof file.filename !== "string" || file.filename.trim().length === 0) {
    return refusal("invalid_attachment", "a file attachment has no filename");
  }
  if (typeof file.mediaType !== "string" || file.mediaType.length === 0) {
    return refusal("invalid_attachment", `file "${file.filename}" has no media type`);
  }
  if (!(file.data instanceof Uint8Array) && !isFileSource(file.data)) {
    return refusal(
      "invalid_attachment",
      `file "${file.filename}" has data that is neither bytes nor a source with size and stream()`,
    );
  }
  const size = fileAttachmentSize(file);
  if (!Number.isFinite(size) || size <= 0) {
    return refusal("invalid_attachment", `file "${file.filename}" has no bytes`);
  }
  if (!mediaTypeAccepted(file.mediaType, capability.mediaTypes)) {
    return refusal(
      "attachments_unsupported",
      `${platform} adapter cannot send a file of media type "${file.mediaType}"`,
    );
  }
  if (size > capability.maxBytes) {
    return refusal(
      "attachment_too_large",
      `file "${file.filename}" is ${size} bytes; ${platform} takes at most ${capability.maxBytes}`,
    );
  }
  return undefined;
}

/** What reading a file attachment produced: its bytes, or the error to answer the send with. */
export type FileAttachmentBytes =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly error: SendError };

/**
 * The bytes of `file`, read at most once from its source, and never more than `maxBytes` of them.
 *
 * Bytes already in memory are returned as they are. A source is streamed and stopped as soon as it
 * passes `maxBytes` (`attachment_too_large`), because a declared `size` is the caller's word, not
 * the stream's. A stream that fails, or that ends at a length other than its declared `size`,
 * answers `invalid_attachment` with the cause; nothing has been sent at that point.
 */
export async function readFileAttachment(
  file: OutboundFileAttachment,
  maxBytes: number,
): Promise<FileAttachmentBytes> {
  if (file.data instanceof Uint8Array) {
    if (file.data.length <= maxBytes) return { ok: true, bytes: file.data };
    return failed(
      "attachment_too_large",
      `file "${file.filename}" is ${file.data.length} bytes; at most ${maxBytes} are sent`,
    );
  }
  let reader: ReadableStreamDefaultReader<Uint8Array>;
  try {
    reader = file.data.stream().getReader();
  } catch (cause) {
    return failed(
      "invalid_attachment",
      `file "${file.filename}" could not be opened: ${why(cause)}`,
    );
  }
  let chunks: Uint8Array[] | undefined;
  try {
    chunks = await readChunksUpTo(reader, maxBytes);
  } catch (cause) {
    return failed("invalid_attachment", `file "${file.filename}" could not be read: ${why(cause)}`);
  }
  if (chunks === undefined) {
    return failed(
      "attachment_too_large",
      `file "${file.filename}" passed ${maxBytes} bytes while being read`,
    );
  }
  const bytes = joinChunks(chunks);
  if (bytes.length !== file.data.size) {
    return failed(
      "invalid_attachment",
      `file "${file.filename}" declared ${file.data.size} bytes and its stream gave ${bytes.length}`,
    );
  }
  return { ok: true, bytes };
}

function failed(code: string, message: string): FileAttachmentBytes {
  return { ok: false, error: { code, message } };
}

/**
 * Every chunk `reader` gives, or `undefined` as soon as more than `maxBytes` have arrived, after
 * cancelling the stream. A failed read is thrown.
 */
async function readChunksUpTo(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array[] | undefined> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return chunks;
    total += value.length;
    if (total > maxBytes) {
      // The answer is already attachment_too_large; a stream that also fails to cancel adds nothing.
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
}

function joinChunks(chunks: readonly Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

function why(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
