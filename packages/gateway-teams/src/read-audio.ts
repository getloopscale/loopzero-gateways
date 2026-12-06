/**
 * The audio of an inbound Teams file, read on demand as `event.audio` (row H-2).
 *
 * A file a user sends a bot in a personal chat is uploaded to the user's OneDrive, and the message
 * activity carries it as an attachment whose `contentType` is
 * `application/vnd.microsoft.teams.file.download.info`, with `content.downloadUrl`,
 * `content.uniqueId` and `content.fileType`, the extension without the dot ("Send and receive files
 * from a bot", https://learn.microsoft.com/microsoftteams/platform/resources/bot-v3/bots-files,
 * read 2026-12-03). The Teams bot APIs deliver files only in the personal scope.
 *
 * Downloading follows "Authenticate bot file requests"
 * (https://learn.microsoft.com/en-us/microsoftteams/platform/bots/how-to/bots-filesv4, read
 * 2026-12-03): the bot sends `GET downloadUrl`, with the URL exactly as received, and an app-only
 * token for `https://<url host>/.default` in the file's tenant (`content.tenantId`, else the
 * activity's). That token must come from a certificate, a federated identity credential or a
 * managed identity, never a client secret, so the adapter cannot mint it from its own options: the
 * app supplies it through `TeamsAdapterOptions.fileAccessToken`. Until March 1, 2027 a URL carrying
 * a `tempauth` query parameter also works with no token, and the documented fallback applies: with
 * no token, or a token request that fails, such a URL is read without the header; any other URL is
 * refused with `file_token_unavailable` and nothing is sent.
 *
 * Only an HTTPS URL on a `sharepoint.com` host is read, so the token is never sent elsewhere; any
 * other is refused with `untrusted_host`. The media type comes from `fileType`, the only type the
 * attachment names, and Teams reports no length or size. The read goes through
 * `deferInboundAudio`: at most 20 MiB within 30 s, and a failure rejects with
 * `InboundAudioReadError` naming a reason code, never the token or the URL.
 */

import { type AudioRequestRefusal, deferInboundAudio, type InboundAudio } from "loopzero-gateway";

/** The attachment content type of a file a user sent the bot. */
export const FILE_DOWNLOAD_INFO = "application/vnd.microsoft.teams.file.download.info";

/** The domain a `downloadUrl` must be under for the file token to be sent there. */
const TRUSTED_FILE_DOMAIN = "sharepoint.com";

/** The audio media type of each audio file extension Teams may report in `fileType`. */
const AUDIO_TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
  aac: "audio/aac",
  flac: "audio/flac",
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
  oga: "audio/ogg",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  wav: "audio/wav",
  weba: "audio/webm",
  wma: "audio/x-ms-wma",
};

/**
 * What the app answers when asked for a file token: an app-only access token for
 * `https://<host>/.default` in `tenantId`, acquired with the bot's Microsoft App ID and a
 * certificate, federated identity credential or managed identity. A rejection is not an error of
 * the read: the documented `tempauth` fallback applies.
 *
 * @public
 */
export type TeamsFileAccessToken = (request: {
  readonly host: string;
  readonly tenantId: string | undefined;
  readonly signal: AbortSignal;
}) => Promise<string>;

/** Where an inbound file's bytes are read from. */
export interface TeamsFileSource {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly fileAccessToken?: TeamsFileAccessToken;
  /** The activity's tenant, used when the attachment names none. */
  readonly activityTenantId?: string;
}

interface DownloadInfoAttachment {
  readonly contentType?: unknown;
  readonly name?: unknown;
  readonly content?: {
    readonly downloadUrl?: unknown;
    readonly fileType?: unknown;
    readonly tenantId?: unknown;
  };
}

/**
 * The deferred audio of the first audio file in `attachments`, or `undefined` when there is none.
 */
export function deferTeamsAudio(
  attachments: unknown,
  source: TeamsFileSource,
): InboundAudio | undefined {
  if (!Array.isArray(attachments)) return undefined;
  for (const attachment of attachments as ReadonlyArray<DownloadInfoAttachment | null>) {
    const file = audioFileOf(attachment);
    if (file === undefined) continue;
    const tenantId = file.tenantId ?? source.activityTenantId;
    return deferInboundAudio({
      platform: "teams",
      mediaType: file.mediaType,
      request: (signal) => requestFile(file.downloadUrl, tenantId, source, signal),
    });
  }
  return undefined;
}

/** The download URL, media type and tenant of an audio file attachment, else `undefined`. */
function audioFileOf(
  attachment: DownloadInfoAttachment | null,
): { downloadUrl: string; mediaType: string; tenantId?: string } | undefined {
  if (attachment?.contentType !== FILE_DOWNLOAD_INFO) return undefined;
  const { downloadUrl, fileType, tenantId } = attachment.content ?? {};
  if (typeof downloadUrl !== "string" || typeof fileType !== "string") return undefined;
  const mediaType = AUDIO_TYPE_BY_EXTENSION[fileType.toLowerCase()];
  if (mediaType === undefined) return undefined;
  return {
    downloadUrl,
    mediaType,
    ...(typeof tenantId === "string" && tenantId.length > 0 ? { tenantId } : {}),
  };
}

/** The download answer, or why nothing was sent. */
async function requestFile(
  downloadUrl: string,
  tenantId: string | undefined,
  source: TeamsFileSource,
  signal: AbortSignal,
): Promise<Response | AudioRequestRefusal> {
  const parsed = trustedUrl(downloadUrl);
  if (parsed === undefined) return { reason: "untrusted_host" };
  const token = await fileToken(parsed.hostname, tenantId, source, signal);
  if (signal.aborted) return { reason: "timeout" };
  if (token !== undefined) {
    return source.fetch(downloadUrl, { headers: { authorization: `Bearer ${token}` }, signal });
  }
  if (!hasTempauth(parsed)) return { reason: "file_token_unavailable" };
  return source.fetch(downloadUrl, { signal });
}

/** The app's token for `host`, or `undefined` when it gives none. */
async function fileToken(
  host: string,
  tenantId: string | undefined,
  source: TeamsFileSource,
  signal: AbortSignal,
): Promise<string | undefined> {
  if (source.fileAccessToken === undefined) return undefined;
  try {
    const token = await source.fileAccessToken({ host, tenantId, signal });
    return typeof token === "string" && token.length > 0 ? token : undefined;
  } catch {
    // Documented: a failed token request falls back to `tempauth` when the URL has it, and is
    // refused with `file_token_unavailable` when it does not. The provider's error can name the
    // tenant's credential setup, which the read does not report.
    return undefined;
  }
}

/** `url` parsed, when it is HTTPS on a SharePoint host; else `undefined`. */
function trustedUrl(url: string): URL | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // An unparseable URL is not a trusted one; the caller refuses it with a reason code.
    return undefined;
  }
  const host = parsed.hostname.toLowerCase();
  const onSharePoint = host === TRUSTED_FILE_DOMAIN || host.endsWith(`.${TRUSTED_FILE_DOMAIN}`);
  return parsed.protocol === "https:" && onSharePoint ? parsed : undefined;
}

/** Whether `url` has a `tempauth` query parameter, in any case. */
function hasTempauth(url: URL): boolean {
  for (const name of url.searchParams.keys()) {
    if (name.toLowerCase() === "tempauth") return true;
  }
  return false;
}
