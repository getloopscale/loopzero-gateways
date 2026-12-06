/**
 * signal-cli `receive` envelope → `SignalMessageEvent`.
 *
 * @public
 */

import type { InboundAudio, SignalMessageEvent } from "loopzero-gateway";

import { type AttachmentOrigin, audioAttachmentOf, type SignalAttachment } from "./read-audio.js";

/** The fields of a signal-cli envelope this package reads. Everything else stays in `raw`. */
export interface SignalEnvelope {
  readonly source?: string;
  readonly sourceNumber?: string;
  readonly sourceUuid?: string;
  readonly sourceName?: string;
  readonly timestamp?: number;
  readonly dataMessage?: {
    readonly timestamp?: number;
    readonly message?: string | null;
    readonly groupInfo?: { readonly groupId?: string };
    /** The message's attachments, as signal-cli's `JsonAttachment` lists them. */
    readonly attachments?: readonly SignalAttachment[] | null;
  };
}

/**
 * Builds `event.audio` for an audio attachment and the conversation it came from. The adapter
 * passes one bound to its signal-cli child; without it an audio attachment is not read.
 */
export type SignalAudioReader = (
  attachment: SignalAttachment & { id: string },
  origin: AttachmentOrigin,
) => InboundAudio;

/** The `channel.id` prefix that marks a Signal group, so `sendMessage` can tell the two apart. */
export const GROUP_PREFIX = "group.";

/**
 * Build the event for one envelope, or `undefined` when it carries neither message text nor, with
 * `readAudio`, an audio attachment (row H-2). A voice note, or the first `audio/*` attachment,
 * becomes `event.audio`, read on demand; a voice note with no caption gives an event with empty
 * text.
 *
 * Receipts, typing notices, reactions and sync messages have no `dataMessage.message`, so they
 * produce no event rather than an empty one.
 *
 * @param envelope - the `params.envelope` of a signal-cli `receive` notification
 * @param receivedAt - when the adapter read it, in ms since the epoch
 * @param senderKey - which field becomes `sender.id`, falling back to the other when absent
 * @param readAudio - builds `event.audio` for an audio attachment; absent, none is read
 */
export function signalEnvelopeToMessageEvent(
  envelope: SignalEnvelope,
  receivedAt: number,
  senderKey: "uuid" | "number" = "uuid",
  readAudio?: SignalAudioReader,
): SignalMessageEvent | undefined {
  const number = envelope.sourceNumber ?? envelope.source;
  const senderId = senderIdOf(envelope, number, senderKey);
  if (senderId === undefined) return undefined;
  const groupId = envelope.dataMessage?.groupInfo?.groupId;
  const audio = audioOf(envelope, readAudio, groupId, number ?? envelope.sourceUuid);
  const text = messageText(envelope) ?? (audio === undefined ? undefined : "");
  if (text === undefined) return undefined;
  const timestamp = sentAt(envelope, receivedAt);
  return {
    id: `${senderId}:${timestamp}`,
    platform: "signal",
    sender: senderOf(senderId, envelope.sourceName),
    channel: channelOf(groupId, number ?? senderId),
    text,
    receivedAt,
    ...(audio === undefined ? {} : { audio }),
    signal: signalFields(envelope, timestamp, number, groupId),
  };
}

/** The message text, or `undefined` for an envelope with none (receipt, typing, reaction, sync). */
function messageText(envelope: SignalEnvelope): string | undefined {
  const text = envelope.dataMessage?.message;
  return typeof text === "string" && text !== "" ? text : undefined;
}

/** The field `senderKey` names, falling back to the other one when it is absent. */
function senderIdOf(
  envelope: SignalEnvelope,
  number: string | undefined,
  senderKey: "uuid" | "number",
): string | undefined {
  return senderKey === "number" ? (number ?? envelope.sourceUuid) : (envelope.sourceUuid ?? number);
}

/**
 * The deferred audio of the envelope's audio attachment, or `undefined` with no reader, no audio
 * attachment, or no sender to name in the request.
 */
function audioOf(
  envelope: SignalEnvelope,
  readAudio: SignalAudioReader | undefined,
  groupId: string | undefined,
  sender: string | undefined,
): InboundAudio | undefined {
  if (readAudio === undefined) return undefined;
  const attachment = audioAttachmentOf(envelope.dataMessage?.attachments ?? undefined);
  if (attachment === undefined) return undefined;
  if (groupId !== undefined) return readAudio(attachment, { groupId });
  return sender === undefined ? undefined : readAudio(attachment, { recipient: sender });
}

/** When the sender sent it: the envelope's timestamp, the data message's, else `receivedAt`. */
function sentAt(envelope: SignalEnvelope, receivedAt: number): number {
  return envelope.timestamp ?? envelope.dataMessage?.timestamp ?? receivedAt;
}

/** The sender, with a display name only when the envelope carried a non-empty one. */
function senderOf(senderId: string, sourceName: string | undefined): SignalMessageEvent["sender"] {
  return sourceName ? { id: senderId, displayName: sourceName } : { id: senderId };
}

/** A group channel when the envelope names a group, else a dm addressed to `dmId`. */
function channelOf(groupId: string | undefined, dmId: string): SignalMessageEvent["channel"] {
  return groupId === undefined
    ? { id: dmId, type: "dm" }
    : { id: `${GROUP_PREFIX}${groupId}`, type: "group" };
}

/** The `signal` block, with each optional field present only when the envelope carried it. */
function signalFields(
  envelope: SignalEnvelope,
  timestamp: number,
  number: string | undefined,
  groupId: string | undefined,
): SignalMessageEvent["signal"] {
  return {
    timestamp,
    ...(number === undefined ? {} : { sourceNumber: number }),
    ...(envelope.sourceUuid === undefined ? {} : { sourceUuid: envelope.sourceUuid }),
    ...(groupId === undefined ? {} : { groupId }),
    raw: envelope,
  };
}
