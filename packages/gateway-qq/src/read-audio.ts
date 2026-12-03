/**
 * The audio of an inbound QQ voice message, read on demand as `event.audio` (row H-2).
 *
 * A `C2C_MESSAGE_CREATE` event carries `attachments`, each a MessageAttachment ("单聊消息事件",
 * https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/c2c_message_create.html, read 2026-12-03):
 * `url` (the download URL), `filename`, `size` in bytes, `content_type` (`voice` for a voice
 * message, a MIME type such as `image/png` otherwise), and for a voice message `voice_wav_url`, the
 * SILK recording converted to WAV, and `asr_refer_text`, QQ's own transcript. QQ records voice in
 * SILK, which few transcribers read, so the WAV is read when QQ sends it and the original otherwise.
 * The event reports no duration.
 *
 * The reference documents no credential for these URLs, so none is sent: the access token stays
 * with the bot API. A URL is fetched over HTTPS only; any other is refused with `insecure_url` and
 * nothing is sent. The read goes through `deferInboundAudio`: at most 20 MiB within 30 s, and a
 * failure rejects with `InboundAudioReadError` naming a reason code, never the URL.
 */

import { deferInboundAudio, type InboundAudio, isAudioMediaType } from "loopzero-gateway";

import type { QQAttachment, QQMediaFetch } from "./types.js";

/** The `content_type` QQ gives a voice message. */
const VOICE_CONTENT_TYPE = "voice";

/** The media type of `voice_wav_url`. */
const WAV_MEDIA_TYPE = "audio/wav";

/** The media type of a voice message's own `url`: QQ records voice in SILK. */
const SILK_MEDIA_TYPE = "audio/silk";

/**
 * The deferred audio of the first voice attachment (or else the first `audio/*` one), or
 * `undefined` when there is none or it names no URL.
 */
export function deferQQAudio(
  attachments: ReadonlyArray<QQAttachment> | undefined,
  fetch: QQMediaFetch,
): InboundAudio | undefined {
  if (!Array.isArray(attachments)) return undefined;
  const voice = attachments.find((a) => a?.content_type === VOICE_CONTENT_TYPE);
  const attachment = voice ?? attachments.find((a) => isAudioMediaType(a?.content_type));
  if (attachment === undefined) return undefined;
  const source = sourceOf(attachment);
  if (source === undefined) return undefined;
  return deferInboundAudio({
    platform: "qq",
    mediaType: source.mediaType,
    ...(source.size !== undefined ? { size: source.size } : {}),
    request: async (signal) =>
      isHttps(source.url) ? fetch(source.url, { signal }) : { reason: "insecure_url" },
  });
}

/** Which URL to read, its media type, and its size when QQ reported the size of that file. */
function sourceOf(
  attachment: QQAttachment,
): { url: string; mediaType: string; size?: number } | undefined {
  const wav = attachment.voice_wav_url;
  if (typeof wav === "string" && wav.length > 0) return { url: wav, mediaType: WAV_MEDIA_TYPE };
  const url = attachment.url;
  if (typeof url !== "string" || url.length === 0) return undefined;
  const mediaType =
    attachment.content_type === VOICE_CONTENT_TYPE
      ? SILK_MEDIA_TYPE
      : String(attachment.content_type);
  // `size` describes the file at `url`, not the converted WAV.
  return {
    url,
    mediaType,
    ...(typeof attachment.size === "number" ? { size: attachment.size } : {}),
  };
}

function isHttps(url: string): boolean {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    // An unparseable URL is not an https one; the caller refuses it with a reason code.
    return false;
  }
}
