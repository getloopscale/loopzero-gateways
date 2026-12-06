/**
 * The audio of an inbound LINE audio message, read on demand as `event.audio` (row H-2).
 *
 * LINE's webhook names an audio message by id (Messaging API reference, "Audio" message event
 * object, https://developers.line.biz/en/reference/messaging-api/#message-event, read 2026-12-02):
 * `message.duration` is its length in milliseconds and `message.contentProvider.type` says where
 * the bytes are. For `line`, audio a LINE user sent, they come from the "Get content" endpoint,
 * `GET https://api-data.line.me/v2/bot/message/{messageId}/content` with the channel access token
 * as a bearer token (https://developers.line.biz/en/reference/messaging-api/#get-content). For
 * `external` the bytes are at `contentProvider.originalContentUrl`, which LINE says the content
 * endpoint cannot serve; that URL belongs to whoever sent the message, so it is fetched over HTTPS
 * only and with no credential.
 *
 * The read goes through `deferInboundAudio`: nothing is requested until `read()`, at most 20 MiB
 * within 30 s, and a failure rejects with `InboundAudioReadError` naming a reason code, never
 * the token.
 */

import { deferInboundAudio, type InboundAudio } from "loopzero-gateway";

import type { LineMessage } from "./types.js";

/** LINE's host for message content, separate from the `api.line.me` host of every other call. */
const CONTENT_API_BASE = "https://api-data.line.me/v2/bot/message";

/**
 * The media type `event.audio` reports. The Get content answer carries its own `Content-Type`,
 * but the field is read before any request; LINE clients record audio as M4A (AAC in an MP4
 * container), whose registered media type is `audio/mp4`.
 */
const LINE_AUDIO_MEDIA_TYPE = "audio/mp4";

/** The `fetch` the read calls; the adapter passes its test seam or the global one. */
export type LineContentFetch = (url: string, init: RequestInit) => Promise<Response>;

/** Where an audio message's bytes are read from. */
export interface LineAudioSource {
  readonly channelAccessToken: string;
  readonly fetch: LineContentFetch;
}

/**
 * The deferred audio of `message`, or `undefined` when it is not an audio message or names
 * nowhere to read it from (no id for LINE-hosted audio, no `originalContentUrl` for external).
 */
export function deferLineAudio(
  message: LineMessage,
  source: LineAudioSource,
): InboundAudio | undefined {
  if (message.type !== "audio") return undefined;
  const request = requestFor(message, source);
  if (request === undefined) return undefined;
  const duration = message.duration;
  return deferInboundAudio({
    platform: "line",
    mediaType: LINE_AUDIO_MEDIA_TYPE,
    ...(typeof duration === "number" ? { durationSeconds: duration / 1000 } : {}),
    request,
  });
}

/** The one request that answers with the bytes, or `undefined` when there is nothing to ask. */
function requestFor(
  message: LineMessage,
  source: LineAudioSource,
): ((signal: AbortSignal) => Promise<Response | { reason: string }>) | undefined {
  const provider = message.contentProvider;
  if (provider?.type === "external") {
    const url = provider.originalContentUrl;
    if (typeof url !== "string" || url.length === 0) return undefined;
    return async (signal) =>
      isHttps(url) ? source.fetch(url, { signal }) : { reason: "insecure_url" };
  }
  const id = message.id;
  if (typeof id !== "string" || id.length === 0) return undefined;
  return async (signal) =>
    source.fetch(`${CONTENT_API_BASE}/${encodeURIComponent(id)}/content`, {
      headers: { authorization: `Bearer ${source.channelAccessToken}` },
      signal,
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
