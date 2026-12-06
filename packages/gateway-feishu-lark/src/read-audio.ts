/**
 * The audio of an inbound Feishu/Lark audio message, read on demand as `event.audio` (row H-2).
 *
 * An `audio` message's `content` is JSON naming the audio by key, with its length in milliseconds
 * (Message content description, "audio",
 * https://open.larksuite.com/document/server-docs/im-v1/message-content-description/message_content,
 * read 2026-12-03): `{"file_key": "...", "duration": 2000}`. The bytes come from "Obtain resource
 * files in messages", `GET /open-apis/im/v1/messages/{message_id}/resources/{file_key}?type=file`
 * with a tenant access token as a bearer token; `type=file` covers files, audio and video, and the
 * endpoint serves at most 100 MB (https://open.larksuite.com/document/server-docs/im-v1/message/get,
 * read 2026-12-03). The request goes only to the app's own open platform host over HTTPS.
 *
 * The read goes through `deferInboundAudio`: nothing is requested until `read()`, at most 20 MiB
 * within 30 s, and a failure rejects with `InboundAudioReadError` naming a reason code, never the
 * token.
 */

import { type AudioRequestRefusal, deferInboundAudio, type InboundAudio } from "loopzero-gateway";

/**
 * The media type `event.audio` reports. The resource answer carries no media type before it is
 * requested; Lark's upload API takes audio only as Opus ("file_type": "opus"), and Opus in a file
 * is Ogg Opus, whose registered media type is `audio/ogg` (RFC 7845).
 */
const LARK_AUDIO_MEDIA_TYPE = "audio/ogg";

/**
 * Sends the one resource request for `fileKey` of `messageId`, with the tenant access token, or
 * answers why it did not.
 *
 * @public
 */
export type LarkResourceDownload = (
  messageId: string,
  fileKey: string,
  signal: AbortSignal,
) => Promise<Response | AudioRequestRefusal>;

/**
 * The deferred audio of an `audio` message whose JSON `content` is `content`, or `undefined` when
 * the content names no `file_key`.
 */
export function deferLarkAudio(
  messageId: string,
  content: unknown,
  download: LarkResourceDownload,
): InboundAudio | undefined {
  const parsed = parseContent(content);
  const fileKey = parsed?.file_key;
  if (typeof fileKey !== "string" || fileKey.length === 0) return undefined;
  const duration = parsed?.duration;
  return deferInboundAudio({
    platform: "feishu_lark",
    mediaType: LARK_AUDIO_MEDIA_TYPE,
    ...(typeof duration === "number" ? { durationSeconds: duration / 1000 } : {}),
    request: (signal) => download(messageId, fileKey, signal),
  });
}

function parseContent(content: unknown): { file_key?: unknown; duration?: unknown } | undefined {
  if (typeof content !== "string") return undefined;
  try {
    const parsed: unknown = JSON.parse(content);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as { file_key?: unknown; duration?: unknown })
      : undefined;
  } catch {
    // Content that is not JSON names no file; the caller reports the message as invalid.
    return undefined;
  }
}
