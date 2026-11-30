/**
 * The attachment path of `MattermostAdapter.sendMessage`: each attachment is uploaded with
 * `Client4.uploadFile` and the file ids ride on a post (`file_ids`).
 *
 * Every attachment is checked before the first request, and every upload is done before the first
 * post, so a refusal or a failed upload leaves nothing in the channel. An uploaded file that no
 * post names is not shown anywhere, and the server removes it on its own schedule.
 */

import type { OutboundAttachment, OutboundMessage, SendResult } from "loopzero-gateway";

/** Mattermost's default bound on the files of one post (`MaxFilesPerPost`); a longer list goes out as further posts. */
export const MAX_FILES_PER_POST = 10;

/** Mattermost's default bound on one uploaded file (`FileSettings.MaxFileSize`). */
const MAX_FILE_BYTES = 100 * 1024 * 1024;

/** The part of `Client4` this path uses. */
export interface FileClient {
  uploadFile(form: FormData): Promise<{ file_infos?: ReadonlyArray<{ id: string }> }>;
  createPost(post: {
    channel_id: string;
    message: string;
    root_id?: string;
    file_ids?: string[];
  }): Promise<{ id: string }>;
}

/**
 * Whether an outbound carries attachments to send. Absent, `null` and an empty list do not. `!== 0`,
 * not `> 0`: any other non-array value has no numeric length and is taken down this path, where it
 * is refused rather than dropped.
 */
export function hasAttachments(out: OutboundMessage): boolean {
  return out.attachments != null && out.attachments.length !== 0;
}

function refuse(code: string, message: string): SendResult {
  return { ok: false, error: { code, message } };
}

/** The refusal for one entry of the list, or `undefined` when Mattermost can take it. */
function validateAttachment(attachment: OutboundAttachment | null): SendResult | undefined {
  if (typeof attachment !== "object" || attachment === null) {
    return refuse("invalid_attachment", "an attachment is not an object");
  }
  if (attachment.kind !== "image" && attachment.kind !== "audio") {
    return refuse(
      "attachments_unsupported",
      "mattermost adapter sends only image and audio attachments",
    );
  }
  if (!(attachment.data instanceof Uint8Array) || attachment.data.length === 0) {
    return refuse("invalid_attachment", `an ${attachment.kind} attachment has no bytes`);
  }
  if (attachment.data.length > MAX_FILE_BYTES) {
    return refuse(
      "invalid_attachment",
      `an ${attachment.kind} attachment is ${attachment.data.length} bytes; Mattermost takes at most 100 MiB`,
    );
  }
  return undefined;
}

/** The refusal for an attachment list Mattermost cannot take, or `undefined`. */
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

/** The name the channel shows: the attachment's own, or `<kind>-<position>.<extension>`. */
function nameOf(attachment: OutboundAttachment, position: number): string {
  return (
    attachment.filename ?? `${attachment.kind}-${position}.${extensionOf(attachment.mediaType)}`
  );
}

async function upload(
  client: FileClient,
  channelId: string,
  attachment: OutboundAttachment,
  position: number,
): Promise<string> {
  const form = new FormData();
  form.append("channel_id", channelId);
  form.append(
    "files",
    new File([attachment.data as Uint8Array<ArrayBuffer>], nameOf(attachment, position), {
      type: attachment.mediaType,
    }),
  );
  const id = (await client.uploadFile(form)).file_infos?.[0]?.id;
  if (id === undefined) throw new Error("Mattermost answered the upload with no file id");
  return id;
}

/** The file ids in the groups one post takes each. */
function batchesOf(ids: readonly string[]): string[][] {
  const batches: string[][] = [];
  for (let start = 0; start < ids.length; start += MAX_FILES_PER_POST) {
    batches.push(ids.slice(start, start + MAX_FILES_PER_POST));
  }
  return batches;
}

/**
 * Upload the attachments of `out`, then post `messages` with the file ids on the last of them; a
 * list longer than one post takes continues on further posts with no text. Returns the id of the
 * last post. Throws what the client throws, for the adapter to map.
 */
export async function sendWithFiles(
  client: FileClient,
  out: OutboundMessage,
  messages: readonly string[],
): Promise<string | undefined> {
  const ids: string[] = [];
  for (const [index, attachment] of (out.attachments ?? []).entries()) {
    ids.push(await upload(client, out.channel.id, attachment, index + 1));
  }
  const [first, ...rest] = batchesOf(ids);
  const texts = messages.length === 0 ? [""] : [...messages];
  const thread =
    out.channel.type === "thread" && out.channel.topicId !== undefined
      ? { root_id: out.channel.topicId }
      : {};
  // One post per text, the first batch on the last of them, then one post per further batch.
  const posts = [
    ...texts.map((message, index) => ({
      message,
      ...(index === texts.length - 1 && first !== undefined ? { file_ids: first } : {}),
    })),
    ...rest.map((files) => ({ message: "", file_ids: files })),
  ];
  let lastId: string | undefined;
  for (const post of posts) {
    lastId = (await client.createPost({ channel_id: out.channel.id, ...thread, ...post })).id;
  }
  return lastId;
}
