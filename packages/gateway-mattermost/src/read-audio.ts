/**
 * The audio of an inbound post, read on demand (row H-2).
 *
 * Mattermost has no voice-note type: a recording, a voice message from the voice-message plugin
 * or an MP3 is a file of the post like any other, listed in `metadata.files` as a `FileInfo` whose
 * `mime_type` says it is audio (`FileInfo` in api/v4/source/definitions.yaml of
 * github.com/mattermost/mattermost, read 2026-12-01). The first such file becomes `event.audio`
 * and is left out of `event.files`; any further audio files stay in `files`.
 *
 * The bytes come from `GET /api/v4/files/<id>` with the bot's token (operation `GetFile`, same
 * source), through `deferInboundAudio`: nothing is requested until `read()`, the read stops at
 * 20 MiB and 30 s, and a failure rejects with an `InboundAudioReadError` that names a reason and
 * never the token.
 */

import { deferInboundAudio, type InboundAudio, isAudioMediaType } from "loopzero-gateway";

import type { FetchLike, FileSource } from "./read-images.js";
import type { MattermostFileInfo, MattermostPost } from "./types.js";

/** The first file of `post` whose media type is audio, or `undefined` when it has none. */
export function firstAudioFile(post: MattermostPost): MattermostFileInfo | undefined {
  return (post.metadata?.files ?? []).find(
    (file) => typeof file?.id === "string" && isAudioMediaType(file.mime_type),
  );
}

/** The audio of `post`, with nothing fetched yet, or `undefined` when it carries none. */
export function deferAudio(
  post: MattermostPost,
  source: FileSource,
  fetchImpl: FetchLike = fetch,
): InboundAudio | undefined {
  const file = firstAudioFile(post);
  if (file === undefined) return undefined;
  const url = `${source.baseUrl.replace(/\/$/, "")}/api/v4/files/${encodeURIComponent(file.id)}`;
  return deferInboundAudio({
    platform: "mattermost",
    mediaType: (file.mime_type as string).toLowerCase(),
    ...(typeof file.size === "number" ? { size: file.size } : {}),
    request: (signal) =>
      fetchImpl(url, { headers: { authorization: `Bearer ${source.accessToken}` }, signal }),
  });
}
