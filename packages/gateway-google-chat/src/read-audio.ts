/**
 * The audio of an inbound Google Chat message, read on demand as `event.audio` (row H-2).
 *
 * A message's user-uploaded files are its `attachment` list (Message resource,
 * https://developers.google.com/workspace/chat/api/reference/rest/v1/spaces.messages, read
 * 2026-12-03). Each Attachment names its `contentType` (the MIME type), its `source`
 * (`UPLOADED_CONTENT` or `DRIVE_FILE`) and, for uploaded content, `attachmentDataRef.resourceName`
 * (Attachment resource,
 * https://developers.google.com/workspace/chat/api/reference/rest/v1/spaces.messages.attachments,
 * read 2026-12-03). The bytes come from `media.download`,
 * `GET https://chat.googleapis.com/v1/media/{resourceName}?alt=media`, which a Chat app calls with
 * the `chat.bot` scope and which "downloads uploaded media, but not Google Drive files"
 * (https://developers.google.com/workspace/chat/api/reference/rest/v1/media/download, read
 * 2026-12-03). A Drive file needs the Drive API, so it is not read here; `downloadUri` is meant for
 * a person and Chat apps "shouldn't use this URL".
 *
 * The first `audio/*` attachment of uploaded content becomes `event.audio`. Chat reports no length
 * or size for it, so `durationSeconds` is 0. The read goes through `deferInboundAudio`: nothing is
 * requested until `read()`, at most 20 MiB within 30 s, and a failure rejects with
 * `InboundAudioReadError` naming a reason code, never the token.
 */

import {
  type AudioRequestRefusal,
  deferInboundAudio,
  type InboundAudio,
  isAudioMediaType,
} from "loopzero-gateway";

/** The fields of a Chat Attachment this package reads. */
export interface GoogleChatAttachment {
  readonly name?: string;
  readonly contentName?: string;
  readonly contentType?: string;
  readonly source?: string;
  readonly attachmentDataRef?: { readonly resourceName?: string };
}

/** Chat's API host, the only host the app's access token is sent to. */
const MEDIA_API = "https://chat.googleapis.com/v1/media";

/**
 * Sends `GET <url>` with the app's access token under `signal`, or answers why it did not.
 */
export type GoogleChatMediaRequest = (
  url: string,
  signal: AbortSignal,
) => Promise<Response | AudioRequestRefusal>;

/**
 * The deferred audio of the first uploaded `audio/*` attachment in `attachments`, or `undefined`
 * when there is none.
 */
export function deferChatAudio(
  attachments: ReadonlyArray<GoogleChatAttachment> | undefined,
  request: GoogleChatMediaRequest,
): InboundAudio | undefined {
  if (!Array.isArray(attachments)) return undefined;
  for (const attachment of attachments as ReadonlyArray<GoogleChatAttachment>) {
    const resourceName = uploadedAudioResource(attachment);
    if (resourceName === undefined) continue;
    const url = `${MEDIA_API}/${resourceName.split("/").map(encodeURIComponent).join("/")}?alt=media`;
    return deferInboundAudio({
      platform: "google_chat",
      mediaType: attachment.contentType as string,
      request: (signal) => request(url, signal),
    });
  }
  return undefined;
}

/** The `resourceName` of an uploaded audio attachment, or `undefined` for anything else. */
function uploadedAudioResource(attachment: GoogleChatAttachment): string | undefined {
  if (typeof attachment !== "object" || attachment === null) return undefined;
  if (!isAudioMediaType(attachment.contentType)) return undefined;
  if (attachment.source === "DRIVE_FILE") return undefined;
  const resourceName = attachment.attachmentDataRef?.resourceName;
  return typeof resourceName === "string" && resourceName.length > 0 ? resourceName : undefined;
}
