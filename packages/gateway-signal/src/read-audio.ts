/**
 * The audio attachment of an inbound Signal message, read on demand as `event.audio` (row H-2).
 *
 * signal-cli lists a message's attachments in `envelope.dataMessage.attachments`, each a
 * `JsonAttachment` with `contentType`, `filename`, `id`, `size` and `isVoiceNote`
 * (signal-cli `src/main/java/org/asamk/signal/json/JsonAttachment.java`, read 2026-12-02). The
 * bytes come from the `getAttachment` command, which answers `{ "data": "<base64>" }`
 * (`JsonAttachmentData`; signal-cli manual, "getAttachment",
 * https://github.com/AsamK/signal-cli/blob/master/man/signal-cli.1.adoc, read 2026-12-02). The
 * command takes the attachment `id` and, as the manual requires, the `recipient` or `groupId` the
 * message came from.
 *
 * Nothing is requested until `read()` is called; the first call asks signal-cli, later calls
 * return the same bytes or the same rejection. A read is bounded at 20 MiB, checked against the
 * reported size before any request and against the base64 length before decoding. A failure
 * rejects with `InboundAudioReadError` whose `reason` is a code: `too_large`, `timeout`,
 * `disconnected`, `signal_cli_error_<code>`, `no_data` or `invalid_base64`.
 */

import { type InboundAudio, InboundAudioReadError, type RpcOutcome } from "loopzero-gateway";

/** The fields of a signal-cli `JsonAttachment` this module reads. */
export interface SignalAttachment {
  readonly contentType?: string | null;
  readonly filename?: string | null;
  readonly id?: string | null;
  readonly size?: number | null;
  readonly isVoiceNote?: boolean;
}

/** Whom a `getAttachment` request names: the sender of a direct message, or the group. */
export type AttachmentOrigin = { readonly recipient: string } | { readonly groupId: string };

/** Sends one `getAttachment` request and answers its outcome; the adapter binds its live child. */
export type AttachmentRequest = (params: { id: string } & AttachmentOrigin) => Promise<RpcOutcome>;

/** The largest audio read: 20 MiB, the bound every adapter puts on `event.audio`. */
export const MAX_SIGNAL_AUDIO_BYTES = 20 * 1024 * 1024;

/** The media type of a voice note whose attachment reports none; Signal records AAC in M4A. */
const VOICE_NOTE_MEDIA_TYPE = "audio/aac";

/**
 * The audio among `attachments`: the first voice note, else the first `audio/*` attachment, as
 * long as it has an id to read it by.
 */
export function audioAttachmentOf(
  attachments: readonly SignalAttachment[] | undefined,
): (SignalAttachment & { id: string }) | undefined {
  const readable = (attachments ?? []).filter(
    (a): a is SignalAttachment & { id: string } =>
      typeof a === "object" && a !== null && typeof a.id === "string" && a.id.length > 0,
  );
  return (
    readable.find((a) => a.isVoiceNote === true) ??
    readable.find((a) => typeof a.contentType === "string" && isAudio(a.contentType))
  );
}

function isAudio(contentType: string): boolean {
  return contentType.trim().toLowerCase().startsWith("audio/");
}

/** `attachment` as `event.audio`, with nothing requested yet. */
export function deferSignalAudio(
  attachment: SignalAttachment & { id: string },
  origin: AttachmentOrigin,
  request: AttachmentRequest,
  maxBytes = MAX_SIGNAL_AUDIO_BYTES,
): InboundAudio {
  const size =
    typeof attachment.size === "number" && attachment.size >= 0 ? attachment.size : undefined;
  let pending: Promise<Uint8Array> | undefined;
  const fetchBytes = async (): Promise<Uint8Array> => {
    if (size !== undefined && size > maxBytes)
      throw new InboundAudioReadError("signal", "too_large");
    const outcome = await request({ id: attachment.id, ...origin });
    return bytesOf(outcome, maxBytes);
  };
  const contentType = attachment.contentType;
  return {
    read: () => (pending ??= fetchBytes()),
    mediaType:
      typeof contentType === "string" && contentType.length > 0
        ? contentType.toLowerCase()
        : VOICE_NOTE_MEDIA_TYPE,
    // signal-cli reports no duration for an attachment.
    durationSeconds: 0,
    ...(size !== undefined ? { size } : {}),
  };
}

/** The decoded bytes of a `getAttachment` answer, or the {@link InboundAudioReadError} it is. */
function bytesOf(outcome: RpcOutcome, maxBytes: number): Uint8Array {
  if (outcome.kind === "timeout") throw new InboundAudioReadError("signal", "timeout");
  if (outcome.kind === "disconnected") throw new InboundAudioReadError("signal", "disconnected");
  if (outcome.kind === "error") {
    // The error's message is left out: signal-cli can quote the attachment's path on disk.
    throw new InboundAudioReadError("signal", `signal_cli_error_${outcome.code}`);
  }
  const data = (outcome.result as { data?: unknown } | null | undefined)?.data;
  if (typeof data !== "string") throw new InboundAudioReadError("signal", "no_data");
  if (Math.floor((data.length * 3) / 4) > maxBytes + 2) {
    throw new InboundAudioReadError("signal", "too_large");
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data) || data.length % 4 !== 0) {
    throw new InboundAudioReadError("signal", "invalid_base64");
  }
  const bytes = new Uint8Array(Buffer.from(data, "base64"));
  if (bytes.length > maxBytes) throw new InboundAudioReadError("signal", "too_large");
  return bytes;
}
