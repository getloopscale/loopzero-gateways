/**
 * Inbound normalization: MatrixEvent + Room → MatrixMessageEvent.
 *
 * @public
 */

import type { MatrixMessageEvent } from "loopzero-gateway";

import {
  captionOf,
  deferAudio,
  deferMedia,
  type MatrixFileContent,
  type MediaReadSource,
} from "./read-files.js";
import { detectChannelType } from "./room-state.js";
import type { MatrixEventLike, MatrixRoomLike } from "./types.js";

/** What a media message adds to the event: its caption as `text`, and the media itself. */
interface MediaFields {
  readonly text?: string;
  readonly files?: MatrixMessageEvent["files"];
  readonly images?: MatrixMessageEvent["images"];
  readonly audio?: MatrixMessageEvent["audio"];
}

/**
 * The event's file, image or audio, when `media` says where to read it from: an `m.file` becomes
 * `files`, an `m.image` becomes `images` and an `m.audio` becomes `audio` (row H-2), each read on
 * demand. Their `text` is the caption, or empty when `body` only repeats the file name.
 */
function mediaFields(content: MatrixFileContent, media: MediaReadSource | undefined): MediaFields {
  if (content.msgtype === "m.audio") {
    const text = captionOf(content);
    const audio = media === undefined ? undefined : deferAudio(content, media);
    return audio === undefined ? { text } : { text, audio };
  }
  if (content.msgtype !== "m.file" && content.msgtype !== "m.image") return {};
  const text = captionOf(content);
  const item = media === undefined ? undefined : deferMedia(content, media);
  if (item === undefined) return { text };
  return content.msgtype === "m.file" ? { text, files: [item] } : { text, images: [item] };
}

/**
 * A Matrix room message as a gateway event. With `media`, an `m.file`, `m.image` or `m.audio`
 * event carries its file in `files`, `images` or `audio`, read on demand from the homeserver;
 * without it (the form the function had before files were read) none is attached.
 */
export function matrixEventToMessageEvent(
  event: MatrixEventLike,
  room: MatrixRoomLike,
  media?: MediaReadSource,
): MatrixMessageEvent | undefined {
  const eventId = event.getId();
  const sender = event.getSender();
  if (eventId === undefined || sender === undefined) return undefined;
  const channelType = detectChannelType(room);
  const content = event.getContent();
  const { text, ...attached } = mediaFields(content as MatrixFileContent, media);
  const body = text ?? content.body ?? "";
  return {
    id: eventId,
    platform: "matrix",
    sender: { id: sender },
    channel: {
      id: room.roomId,
      type: channelType,
    },
    text: body,
    receivedAt: event.getTs(),
    ...attached,
    matrix: {
      roomId: room.roomId,
      eventId,
      memberCount: room.getJoinedMemberCount(),
      raw: event,
    },
  };
}
