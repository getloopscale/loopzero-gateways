/**
 * The audio of an inbound Cloud API message, read on demand as `event.audio` (row H-2).
 *
 * Meta's webhook names an audio message's media by id (Cloud API webhooks reference, "audio"
 * messages, https://developers.facebook.com/docs/whatsapp/cloud-api/webhooks/reference/messages/audio,
 * read 2026-12-02): `audio.id`, `audio.mime_type`, `audio.sha256`, `audio.voice` (true for a
 * voice note) and, on webhooks sent since Meta began rolling it out on 2025-11-12, `audio.url`.
 * The bytes take one or two requests, both with the access token as a bearer token (Media
 * reference, https://developers.facebook.com/docs/whatsapp/cloud-api/reference/media, read
 * 2026-12-02): `GET /<API_VERSION>/<MEDIA_ID>` answers `{ url, mime_type, sha256, file_size, id }`,
 * and `GET <url>` answers the bytes. A media URL expires after 5 minutes, so the lookup runs at
 * read time, not when the webhook arrives. Meta caps audio at 16 MB.
 *
 * The token is sent only to Meta: the lookup goes to graph.facebook.com, and a media URL, from the
 * webhook or from the lookup, is downloaded only over HTTPS from a host under `fbsbx.com`,
 * `facebook.com` or `whatsapp.net`. Any other URL is refused with `untrusted_host` and nothing is
 * sent. The read goes through `deferInboundAudio`: at most 20 MiB within 30 s, and a failure that
 * rejects with `InboundAudioReadError` naming a reason code, never the token or the URL.
 *
 * @internal
 */

import { type AudioRequestRefusal, deferInboundAudio, type InboundAudio } from "loopzero-gateway";

import type { MetaIncomingAudio } from "./types.js";

/** The hosts a media URL may be on for the access token to be sent there. */
const TRUSTED_MEDIA_DOMAINS = ["fbsbx.com", "facebook.com", "whatsapp.net"] as const;

/** The media type of a voice note whose webhook names none; Meta's example is Opus in Ogg. */
const DEFAULT_AUDIO_MEDIA_TYPE = "audio/ogg";

/**
 * Where an inbound Cloud media file is read from. Each request carries the access token, which the
 * source holds and never hands out.
 *
 * @public
 */
export interface CloudMediaSource {
  /** `GET /<API_VERSION>/<mediaId>`, the lookup that answers the media URL. */
  lookup(mediaId: string, signal: AbortSignal): Promise<Response>;
  /** `GET <url>` with the access token, for a URL the caller already checked is Meta's. */
  download(url: string, signal: AbortSignal): Promise<Response>;
}

/** The access token, API version and `fetch` a {@link CloudMediaSource} is built from. */
export interface CloudMediaCredentials {
  readonly accessToken: string;
  readonly apiVersion: string;
  readonly fetch: typeof fetch;
}

/** A {@link CloudMediaSource} over the Graph API with `credentials`. */
export function cloudMediaSource(credentials: CloudMediaCredentials): CloudMediaSource {
  const authorization = `Bearer ${credentials.accessToken}`;
  return {
    lookup: (mediaId, signal) =>
      credentials.fetch(
        `https://graph.facebook.com/${credentials.apiVersion}/${encodeURIComponent(mediaId)}`,
        { headers: { authorization }, signal },
      ),
    download: (url, signal) => credentials.fetch(url, { headers: { authorization }, signal }),
  };
}

/** Whether the access token may be sent to `url`: HTTPS, on a Meta media host. */
export function isTrustedMediaUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // An unparseable URL is not a trusted one; the caller refuses it with a reason code.
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  return TRUSTED_MEDIA_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

/** `audio` as `event.audio`, with nothing requested yet. */
export function deferCloudAudio(audio: MetaIncomingAudio, source: CloudMediaSource): InboundAudio {
  const mediaType = audio.mime_type;
  return deferInboundAudio({
    platform: "whatsapp",
    mediaType:
      typeof mediaType === "string" && mediaType.length > 0 ? mediaType : DEFAULT_AUDIO_MEDIA_TYPE,
    request: (signal) => requestAudio(audio, source, signal),
  });
}

/** The response with the bytes, or the reason there is none. */
async function requestAudio(
  audio: MetaIncomingAudio,
  source: CloudMediaSource,
  signal: AbortSignal,
): Promise<Response | AudioRequestRefusal> {
  const url = typeof audio.url === "string" ? audio.url : await lookupUrl(audio.id, source, signal);
  if (typeof url !== "string") return url;
  if (!isTrustedMediaUrl(url)) return { reason: "untrusted_host" };
  return source.download(url, signal);
}

/** The media URL Meta answers for `mediaId`, or the reason it did not. */
async function lookupUrl(
  mediaId: string,
  source: CloudMediaSource,
  signal: AbortSignal,
): Promise<string | AudioRequestRefusal> {
  const response = await source.lookup(mediaId, signal);
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return { reason: `media_lookup_status_${response.status}` };
  }
  const body = (await response.json().catch(() => undefined)) as { url?: unknown } | undefined;
  return typeof body?.url === "string" && body.url.length > 0
    ? body.url
    : { reason: "media_lookup_no_url" };
}
