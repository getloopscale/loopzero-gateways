/**
 * The audio of an inbound WeChat or WeCom voice message, read on demand as `event.audio` (row H-2).
 *
 * Both platforms push a voice message as flat XML with `MsgType` `voice`, a `MediaId` and a
 * `Format` such as `amr` or `speex`, and serve its bytes from the same "get temporary media" call,
 * `GET <api base>/cgi-bin/media/get?access_token=ACCESS_TOKEN&media_id=MEDIA_ID`:
 *
 * - WeChat Official Account, "Receiving standard messages", voice
 *   (https://developers.weixin.qq.com/doc/service/en/guide/product/message/Receiving_standard_messages.html)
 *   and "Get Temporary Media"
 *   (https://developers.weixin.qq.com/doc/service/api/material/temporary/api_getmedia.html), both
 *   read 2026-12-03.
 * - WeCom, "接收普通消息" (receive messages), voice
 *   (https://developer.work.weixin.qq.com/document/path/90239) and "获取临时素材" (get temporary
 *   media, https://developer.work.weixin.qq.com/document/path/90254), both read 2026-12-03.
 *
 * Neither reports a duration or a size in the message. A failed call answers a JSON body such as
 * `{"errcode":40007,"errmsg":"invalid media_id"}` in place of the file, which WeCom documents with
 * the HTTP headers left out, so a JSON or text answer is read as that error whatever its status:
 * it rejects with `media_error_<errcode>`, never handed on as audio bytes. The media id is valid
 * for 3 days, so the call runs at read time.
 *
 * The access token travels in the query string. The read goes through `deferInboundAudio`, which
 * drops the `fetch` error and names only a reason code, so neither the URL nor the token reaches an
 * error message.
 *
 * @internal
 */

import { type AudioRequestRefusal, deferInboundAudio } from "../media/inbound-audio.js";
import type { InboundAudio } from "../types/message-event.js";

/**
 * The `fetch` a voice message is downloaded with: a real `Response`, so the body can be counted as
 * it streams. Defaults to the global `fetch`.
 *
 * @public
 */
export type WeixinMediaFetch = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

/** Where a voice message is read from. */
export interface WeixinVoiceSource {
  /** The adapter's platform, `wechat` or `wecom`; it prefixes the error message. */
  readonly platform: string;
  /** The API base, such as `https://api.weixin.qq.com`. */
  readonly apiBase: string;
  /** A current access token; the adapter's token cache. */
  readonly accessToken: () => Promise<string>;
  readonly fetch: WeixinMediaFetch;
}

/** The media type when `Format` names none: both platforms' examples record AMR. */
const DEFAULT_VOICE_MEDIA_TYPE = "audio/amr";

/** What a `Format` value may look like to become `audio/<format>`. */
const FORMAT_SHAPE = /^[a-z0-9][a-z0-9.+-]{0,31}$/;

/**
 * The deferred audio of a voice message, or `undefined` when `fields` is not a voice message or
 * names no media id.
 */
export function deferWeixinVoice(
  fields: Readonly<Record<string, string>>,
  source: WeixinVoiceSource,
): InboundAudio | undefined {
  if (fields.MsgType !== "voice") return undefined;
  const mediaId = fields.MediaId;
  if (mediaId === undefined || mediaId === "") return undefined;
  return deferInboundAudio({
    platform: source.platform,
    mediaType: voiceMediaType(fields.Format),
    request: (signal) => requestVoice(mediaId, source, signal),
  });
}

/** `audio/<format>` for a plausible `Format`, else AMR. */
function voiceMediaType(format: string | undefined): string {
  const lower = format?.trim().toLowerCase();
  return lower !== undefined && FORMAT_SHAPE.test(lower)
    ? `audio/${lower}`
    : DEFAULT_VOICE_MEDIA_TYPE;
}

/** The response with the bytes, or the reason there is none. */
async function requestVoice(
  mediaId: string,
  source: WeixinVoiceSource,
  signal: AbortSignal,
): Promise<Response | AudioRequestRefusal> {
  let token: string;
  try {
    token = await source.accessToken();
  } catch {
    // The token error can quote the platform's answer; the reason code says enough.
    return { reason: "token_unavailable" };
  }
  const query = new URLSearchParams({ access_token: token, media_id: mediaId });
  const response = await source.fetch(`${source.apiBase}/cgi-bin/media/get?${query.toString()}`, {
    signal,
  });
  return isErrorAnswer(response) ? errorReason(response) : response;
}

/** Whether the answer is the JSON error body in place of a file. */
function isErrorAnswer(response: Response): boolean {
  const type = response.headers.get("content-type")?.toLowerCase() ?? "";
  return type.includes("json") || type.startsWith("text/");
}

/** The error code an error body names, as a reason code. */
async function errorReason(response: Response): Promise<AudioRequestRefusal> {
  const body = (await response.json().catch(() => undefined)) as { errcode?: unknown } | undefined;
  const code = body?.errcode;
  return typeof code === "number" && Number.isInteger(code)
    ? { reason: `media_error_${code}` }
    : { reason: "media_error_unreadable" };
}
