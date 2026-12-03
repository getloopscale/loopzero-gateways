/**
 * The audio of an inbound Zalo voice message, read on demand as `event.audio` (row H-2).
 *
 * `zca-js` reports a voice message with `data.msgType` `"chat.voice"` and an attachment object as
 * `data.content`, whose `href` is the URL of the recording (`TMessage` and `TAttachmentContent`
 * in `dist/models/Message.d.ts`, and `getClientMessageType` in `dist/utils.js`, of zca-js 2.4.0,
 * https://github.com/RFS-ADRENO/zca-js, read 2026-12-03). The library's own `sendVoice` sends a
 * voice message by passing its URL as `m4aUrl`, so the recording is M4A (AAC in an MP4
 * container), whose registered media type is `audio/mp4`. The message reports no duration and no
 * size, so `durationSeconds` is 0 and the size is counted while the bytes arrive.
 *
 * The URL is fetched over HTTPS only and with no credential: the session cookie never leaves
 * `zca-js`. The read goes through `deferInboundAudio`: nothing is requested until `read()`, at
 * most 20 MiB within 30 s, and a failure rejects with `InboundAudioReadError` naming a reason
 * code, never the URL.
 */

import { deferInboundAudio, type InboundAudio } from "loopzero-gateway";

/** The `msgType` zca-js gives a voice message. */
const VOICE_MESSAGE_TYPE = "chat.voice";

/** The media type of a Zalo voice message: M4A, as zca-js's `sendVoice` names it. */
const ZALO_VOICE_MEDIA_TYPE = "audio/mp4";

/**
 * The `fetch` an inbound voice message is read with.
 *
 * @internal
 */
export type ZaloMediaFetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * The deferred audio of a message whose `msgType` is `chat.voice` and whose content names an
 * `href`, or `undefined` for anything else.
 */
export function deferZaloVoice(
  msgType: unknown,
  content: unknown,
  fetchMedia: ZaloMediaFetch,
): InboundAudio | undefined {
  if (msgType !== VOICE_MESSAGE_TYPE || typeof content !== "object" || content === null) {
    return undefined;
  }
  const href = (content as { href?: unknown }).href;
  if (typeof href !== "string" || href.length === 0) return undefined;
  return deferInboundAudio({
    platform: "zalo_personal",
    mediaType: ZALO_VOICE_MEDIA_TYPE,
    request: async (signal) =>
      isHttps(href) ? fetchMedia(href, { signal }) : { reason: "insecure_url" },
  });
}

function isHttps(url: string): boolean {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    // An unparseable URL is not an https one; the caller refuses it with a reason code.
    return false;
  }
}
