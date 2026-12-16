/**
 * Inbound normalization: LINE webhook event → LineMessageEvent.
 *
 * EC-4 absorbed: LINE webhook delivers 9 event types. Only `message`
 * events of `text` type are dispatched, plus `audio` ones when the caller says where to read the
 * audio from (row H-2); other types (`follow`, `unfollow`, `postback`, image/sticker messages,
 * etc.) return `undefined` so `adapter.dispatchEvent` skips them silently.
 *
 * D410: source.type mapping `user` → `dm`; `group`/`room` → `group`.
 */

import type { LineMessageEvent } from "loopzero-gateway";

import { deferLineAudio, type LineAudioSource } from "./read-audio.js";
import type { LineWebhookEvent } from "./types.js";

export function mapSourceType(sourceType: string): "dm" | "group" | "thread" {
  if (sourceType === "user") return "dm";
  return "group";
}

/**
 * Turn one LINE webhook event into a `LineMessageEvent`, or `undefined` when it is not a text
 * message, nor an audio message with an `audioSource` to read it from. An audio message becomes an
 * event with empty `text` and `audio` read on demand.
 *
 * A LINE delivery carries a batch of heterogeneous events — follows, joins, stickers, images.
 * Returning `undefined` for the ones this adapter does not handle is the normal path, not an error.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: EC-4 event-type filter + source-shape narrowing + mentionee extraction are intentionally co-located so the dispatch contract stays linear.
export function lineEventToMessageEvent(
  event: LineWebhookEvent,
  audioSource?: LineAudioSource,
): LineMessageEvent | undefined {
  // EC-4: filter at the top — non-message events have undefined fields downstream.
  if (event.type !== "message") return undefined;
  if (event.message == null) return undefined;
  const audio = audioSource === undefined ? undefined : deferLineAudio(event.message, audioSource);
  if (event.message.type !== "text" && audio === undefined) return undefined;

  const source = event.source;
  if (source == null) return undefined;

  const sourceId = source.userId ?? source.groupId ?? source.roomId;
  const sourceType = source.type as "user" | "group" | "room";
  if (sourceId === undefined || sourceId.length === 0) return undefined;

  const channelId = source.groupId ?? source.roomId ?? source.userId ?? sourceId;
  const channelType = mapSourceType(sourceType);

  const mentionees: string[] = [];
  for (const m of event.message.mention?.mentionees ?? []) {
    if (m.userId !== undefined && m.userId.length > 0) mentionees.push(m.userId);
  }

  return {
    id: event.message.id ?? `line-${event.timestamp ?? Date.now()}`,
    platform: "line",
    sender: source.userId !== undefined ? { id: source.userId } : { id: sourceId },
    channel: { id: channelId, type: channelType },
    text: event.message.text ?? "",
    receivedAt: event.timestamp ?? Date.now(),
    ...(audio !== undefined ? { audio } : {}),
    line: {
      sourceType,
      sourceId,
      messageId: event.message.id ?? "",
      mentionees,
      ...(event.replyToken !== undefined ? { replyToken: event.replyToken } : {}),
      raw: event,
    },
  };
}
