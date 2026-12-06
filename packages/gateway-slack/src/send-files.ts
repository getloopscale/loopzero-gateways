/**
 * The attachment path of `SlackAdapter.sendMessage`, through Slack's external upload flow:
 *
 * 1. `files.getUploadURLExternal` with the file's name and length, once per attachment;
 * 2. a `POST` of the raw bytes to the `upload_url` it returns (HTTP 200 is success);
 * 3. one `files.completeUploadExternal` naming every file id, the channel, the thread and, when the
 *    text fits one message, the text as `initial_comment`.
 *
 * Read from https://docs.slack.dev/reference/methods/files.getUploadURLExternal and
 * https://docs.slack.dev/reference/methods/files.completeUploadExternal on 2026-12-01. Both need the
 * `files:write` scope.
 *
 * Every attachment is checked and every file read before the first request, and the share happens
 * only after every upload: a refusal, an unreadable file or a failed upload leaves nothing in the
 * channel (Slack aborts an upload that is never completed).
 */

import {
  type FileUploadCapability,
  type OutboundAttachment,
  type OutboundMessage,
  readFileAttachment,
  refuseFileAttachment,
  type SendResult,
} from "loopzero-gateway";

/**
 * What Slack takes as a file: any media type, up to 1 GB ("Add files to Slack", Slack Help Center:
 * files up to 1 GB). Counted as 10^9 bytes, the smaller reading of "1 GB". A workspace that
 * restricts uploads further answers `file_upload_size_restricted`, mapped to
 * `attachment_too_large`.
 */
export const SLACK_FILE_UPLOAD: FileUploadCapability = { maxBytes: 1_000_000_000 };

/** The part of Bolt's `WebClient` this path calls. */
export interface SlackFileClient {
  files: {
    getUploadURLExternal(args: {
      filename: string;
      length: number;
    }): Promise<{ ok?: boolean; upload_url?: string; file_id?: string }>;
    completeUploadExternal(args: {
      files: Array<{ id: string; title: string }>;
      channel_id: string;
      thread_ts?: string;
      initial_comment?: string;
    }): Promise<{ ok?: boolean; files?: Array<{ id?: string }> }>;
  };
}

/** The `fetch` that posts bytes to an upload URL; injected in tests. */
export type UploadFetch = (
  url: string,
  init: { method: "POST"; body: Uint8Array<ArrayBuffer>; signal: AbortSignal },
) => Promise<{ status: number }>;

/** How long one upload `POST` may take. */
const UPLOAD_TIMEOUT_MS = 120_000;

/** One attachment ready to upload. */
interface Upload {
  readonly name: string;
  readonly bytes: Uint8Array;
}

/** A failure on Slack's side of the flow, already mapped. */
export class SlackUploadError extends Error {
  override readonly name = "SlackUploadError";
  constructor(readonly result: SendResult) {
    super(result.error?.message ?? "upload failed");
  }
}

function refuse(code: string, message: string): SendResult {
  return { ok: false, error: { code, message } };
}

/** Whether an outbound carries attachments to send; a non-array value is taken, to be refused. */
export function hasAttachments(out: OutboundMessage): boolean {
  return out.attachments != null && out.attachments.length !== 0;
}

/** The refusal for one entry Slack cannot take, or `undefined`. */
function validateAttachment(attachment: OutboundAttachment | null): SendResult | undefined {
  if (typeof attachment !== "object" || attachment === null) {
    return refuse("invalid_attachment", "an attachment is not an object");
  }
  if (attachment.kind === "file") {
    return refuseFileAttachment(attachment, SLACK_FILE_UPLOAD, "slack");
  }
  if (attachment.kind !== "image" && attachment.kind !== "audio") {
    return refuse(
      "attachments_unsupported",
      "slack adapter sends only image, audio and file attachments",
    );
  }
  if (!(attachment.data instanceof Uint8Array) || attachment.data.length === 0) {
    return refuse("invalid_attachment", `an ${attachment.kind} attachment has no bytes`);
  }
  if (attachment.data.length > SLACK_FILE_UPLOAD.maxBytes) {
    return refuse(
      "attachment_too_large",
      `an ${attachment.kind} attachment is ${attachment.data.length} bytes; Slack takes at most 1 GB`,
    );
  }
  return undefined;
}

/** The refusal for an attachment list Slack cannot take, or `undefined`. Makes no request. */
export function validateAttachments(attachments: unknown): SendResult | undefined {
  if (!Array.isArray(attachments)) return refuse("invalid_attachment", "attachments is not a list");
  for (const attachment of attachments as ReadonlyArray<OutboundAttachment | null>) {
    const refusal = validateAttachment(attachment);
    if (refusal !== undefined) return refusal;
  }
  return undefined;
}

/** `image/png` → `png`; a media type with no usable subtype gives `bin`. */
function extensionOf(mediaType: string): string {
  const subtype = /^[a-z]+\/([a-z0-9]+)/i.exec(mediaType)?.[1];
  return subtype === undefined ? "bin" : subtype.toLowerCase();
}

/**
 * Every attachment's name and bytes, a file's read from its source, or the error of the first
 * file that cannot be read. An image or audio clip with no name is `<kind>-<position>.<ext>`.
 */
export async function uploadsOf(
  attachments: ReadonlyArray<OutboundAttachment>,
): Promise<Upload[] | SendResult> {
  const uploads: Upload[] = [];
  for (const [index, attachment] of attachments.entries()) {
    if (attachment.kind === "file") {
      const read = await readFileAttachment(attachment, SLACK_FILE_UPLOAD.maxBytes);
      if (!read.ok) return { ok: false, error: read.error };
      uploads.push({ name: attachment.filename, bytes: read.bytes });
      continue;
    }
    const name =
      attachment.filename ?? `${attachment.kind}-${index + 1}.${extensionOf(attachment.mediaType)}`;
    uploads.push({ name, bytes: attachment.data });
  }
  return uploads;
}

/** Steps 1 and 2 for one file; returns its file id. Throws what the client throws. */
async function uploadOne(
  client: SlackFileClient,
  upload: Upload,
  fetchImpl: UploadFetch,
): Promise<string> {
  const ticket = await client.files.getUploadURLExternal({
    filename: upload.name,
    length: upload.bytes.length,
  });
  if (typeof ticket.upload_url !== "string" || typeof ticket.file_id !== "string") {
    throw new SlackUploadError(
      refuse("platform_error", "files.getUploadURLExternal answered no upload_url or file_id"),
    );
  }
  let status: number;
  try {
    ({ status } = await fetchImpl(ticket.upload_url, {
      method: "POST",
      body: upload.bytes as Uint8Array<ArrayBuffer>,
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    }));
  } catch (cause) {
    const why = cause instanceof Error ? cause.name : "unknown";
    throw new SlackUploadError(
      refuse("network_error", `upload of "${upload.name}" failed (${why})`),
    );
  }
  if (status !== 200) {
    throw new SlackUploadError(
      refuse("platform_error", `Slack answered ${status} to the upload of "${upload.name}"`),
    );
  }
  return ticket.file_id;
}

/**
 * Upload `uploads` and share them in the channel of `out`, in its thread when it has one, with
 * `comment` as the message that introduces them. Throws `SlackUploadError` for a failure this path
 * detects and what the client throws otherwise, for the adapter to map; nothing is shared unless
 * every upload succeeded.
 */
export async function shareFiles(
  client: SlackFileClient,
  out: OutboundMessage,
  uploads: readonly Upload[],
  comment: string | undefined,
  fetchImpl: UploadFetch,
): Promise<void> {
  const files: Array<{ id: string; title: string }> = [];
  for (const upload of uploads) {
    files.push({ id: await uploadOne(client, upload, fetchImpl), title: upload.name });
  }
  await client.files.completeUploadExternal({
    files,
    channel_id: out.channel.id,
    ...(out.channel.topicId !== undefined ? { thread_ts: out.channel.topicId } : {}),
    ...(comment !== undefined ? { initial_comment: comment } : {}),
  });
}
