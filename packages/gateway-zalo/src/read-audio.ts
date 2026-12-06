/**
 * The audio of an inbound Zalo OA audio message, read on demand as `event.audio` (row H-2).
 *
 * Zalo's webhook reports an audio message as `event_name: "user_send_audio"` whose
 * `message.attachments` holds `{ type: "audio", payload: { url } }` (Official Account API,
 * "Sự kiện người dùng gửi tin nhắn", section "4. Tin nhắn âm thanh",
 * https://developers.zalo.me/docs/official-account/webhook/tin-nhan/su-kien-nguoi-dung-gui-tin-nhan,
 * rendered from https://stc-developers.zdn.vn/docs/v2/official-account/webhook/tin-nhan/su-kien-nguoi-dung-gui-tin-nhan?lang=vi,
 * read 2026-12-03). The documented example URL is
 * `http://f1.voice.talk.zdn.vn/507667510983167001/7e00789a51e4b9bae0f5.amr`: the event names no
 * media type, no size and no duration, so the media type is taken from that example's `.amr`
 * extension (`audio/amr`), `durationSeconds` is 0, and the size is counted while the bytes arrive.
 *
 * The URL is fetched with no credential, and only from a host under `zdn.vn`, Zalo's media
 * domain; any other host is refused with `untrusted_host` and nothing is sent. Plain `http` is
 * accepted on those hosts only, because Zalo's own example is an `http` URL: refusing it would
 * refuse the audio Zalo documents sending. No token travels with the request, so `http` exposes
 * nothing the URL itself does not. The read goes through `deferInboundAudio`: nothing is requested
 * until `read()`, at most 20 MiB within 30 s, and a failure rejects with `InboundAudioReadError`
 * naming a reason code, never the URL.
 */

import { type AudioRequestRefusal, deferInboundAudio, type InboundAudio } from "loopzero-gateway";

import type { ZaloMediaFetch, ZaloWebhookEvent } from "./types.js";

/** The event name of an audio message. */
const AUDIO_EVENT_NAME = "user_send_audio";

/** Zalo's media domain; the documented example is on `f1.voice.talk.zdn.vn`. */
const TRUSTED_MEDIA_DOMAIN = "zdn.vn";

/** The media type of the documented example, an `.amr` file (AMR, registered as `audio/amr`). */
const ZALO_AUDIO_MEDIA_TYPE = "audio/amr";

/**
 * The deferred audio of a `user_send_audio` event, or `undefined` for any other event, or one
 * whose first `audio` attachment names no URL.
 */
export function deferZaloAudio(
  payload: ZaloWebhookEvent,
  fetchMedia: ZaloMediaFetch,
): InboundAudio | undefined {
  if (payload.event_name !== AUDIO_EVENT_NAME) return undefined;
  const attachment = payload.message?.attachments?.find((entry) => entry?.type === "audio");
  const url = attachment?.payload?.url;
  if (typeof url !== "string" || url.length === 0) return undefined;
  return deferInboundAudio({
    platform: "zalo",
    mediaType: ZALO_AUDIO_MEDIA_TYPE,
    request: async (signal): Promise<Response | AudioRequestRefusal> =>
      isTrustedMediaUrl(url) ? fetchMedia(url, { signal }) : { reason: "untrusted_host" },
  });
}

/** Whether `url` is `http` or `https` on a host under `zdn.vn`. */
export function isTrustedMediaUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // An unparseable URL is not a trusted one; the caller refuses it with a reason code.
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  const host = parsed.hostname.toLowerCase();
  return host === TRUSTED_MEDIA_DOMAIN || host.endsWith(`.${TRUSTED_MEDIA_DOMAIN}`);
}
