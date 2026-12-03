/**
 * Webhook helpers for Meta WhatsApp Business Cloud API (ADR D306, D312).
 *
 * Two boundaries:
 *   1. GET handshake — `verifyWebhookSubscription` (EC-1).
 *   2. POST callbacks — `verifyWebhookSignature` (EC-3 length guard) +
 *      `normalizeInboundMessages` (EC-4 text-only filter) +
 *      `normalizeStatusReceipts`.
 *
 * The user owns the HTTP route; we expose pure helpers they call from inside it.
 *
 * @public
 */

import { safeEqualString } from "loopzero-gateway";

import type { WhatsAppInboundEvent, WhatsAppStatusReceipt } from "../../backend-types.js";
import { type CloudMediaSource, deferCloudAudio } from "./read-media.js";
import type { MetaIncomingMessage, MetaStatusUpdate, MetaWebhookEnvelope } from "./types.js";

/**
 * The Meta message types a log line may name. Anything else, including a type a forged envelope
 * made up, is named "an unknown type".
 */
const KNOWN_NON_TEXT_TYPES: ReadonlySet<string> = new Set([
  "audio",
  "button",
  "contacts",
  "document",
  "image",
  "interactive",
  "location",
  "order",
  "reaction",
  "request_welcome",
  "sticker",
  "system",
  "unsupported",
  "video",
]);

/**
 * Labels already written to stderr. Keyed by `nonTextTypeLabel`, not by the raw type, so it holds
 * at most one entry per known type plus one for "an unknown type".
 */
const warnedNonTextTypes = new Set<string>();

/**
 * A non-text message type as the log names it. `msg.type` comes from the envelope, and
 * `toDeliverableEvents` does not verify the signature, so the raw value is text anyone wrote: it
 * could carry a newline that forges a log line. Only a type from a fixed list is named.
 */
function nonTextTypeLabel(type: unknown): string {
  return typeof type === "string" && KNOWN_NON_TEXT_TYPES.has(type) ? type : "an unknown type";
}

/**
 * Verify Meta's GET `/webhook?hub.mode=subscribe&hub.challenge=...&hub.verify_token=...`
 * handshake (EC-1 absorbed).
 *
 * @returns `query["hub.challenge"]` when valid, `null` otherwise. The caller
 * echoes the challenge as `text/plain` on success.
 */
export function verifyWebhookSubscription(
  query: Record<string, string | undefined>,
  expectedVerifyToken: string,
): string | null {
  const mode = query["hub.mode"];
  const token = query["hub.verify_token"];
  const challenge = query["hub.challenge"];
  if (mode !== "subscribe") return null;
  if (expectedVerifyToken.length === 0) return null;
  if (token === undefined || !safeEqualString(expectedVerifyToken, token)) return null;
  if (challenge === undefined || challenge.length === 0) return null;
  return challenge;
}

// The signature check lives in its own module so mutation testing can measure it without the
// normalizers below (see tests/MUTATION.md); it is re-exported so the import path is unchanged.
export { verifyWebhookSignature } from "./signature.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

/** Absent, or an array whose every item is an object: what the normalizers iterate. */
function isOptionalRecordArray(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.every(isRecord));
}

/**
 * `metadata`: absent, or an object whose `phone_number_id` is absent or a string. The inbound rules
 * compare and redact that id with string methods, so a number or `null` there would throw past the
 * boundary.
 */
function isWellFormedMetadata(metadata: unknown): boolean {
  if (metadata === undefined || metadata === null) return true;
  if (!isRecord(metadata)) return false;
  return metadata.phone_number_id === undefined || typeof metadata.phone_number_id === "string";
}

/**
 * A text or audio message's fields the normalizer and the inbound rules read: `id` and `from` are
 * strings, `text` is absent or carries a string `body`, and `audio` is absent or carries a string
 * `id` with `mime_type` and `url` each absent or a string. Other types are dropped before any field
 * is read.
 */
function isReadableMessage(message: Record<string, unknown>): boolean {
  if (message.type !== "text" && message.type !== "audio") return true;
  if (typeof message.id !== "string" || typeof message.from !== "string") return false;
  if (message.type === "audio") return isReadableAudio(message.audio);
  const text = message.text;
  return text === undefined || (isRecord(text) && typeof text.body === "string");
}

/** An `audio` object the normalizer reads: absent, or a string `id` and optional string fields. */
function isReadableAudio(audio: unknown): boolean {
  if (audio === undefined) return true;
  if (!isRecord(audio) || typeof audio.id !== "string") return false;
  return (
    (audio.mime_type === undefined || typeof audio.mime_type === "string") &&
    (audio.url === undefined || typeof audio.url === "string")
  );
}

/**
 * A contact the normalizer copies into a message: a string `wa_id`, and a `profile` that is absent
 * or carries a `name` that is absent or a string. That name becomes `sender.displayName`.
 */
function isReadableContact(contact: Record<string, unknown>): boolean {
  if (typeof contact.wa_id !== "string") return false;
  const profile = contact.profile;
  if (profile === undefined) return true;
  return isRecord(profile) && (profile.name === undefined || typeof profile.name === "string");
}

/** A status the normalizer turns into a receipt: string `id`, `status` and `recipient_id`. */
function isReadableStatus(status: Record<string, unknown>): boolean {
  return (
    typeof status.id === "string" &&
    typeof status.status === "string" &&
    typeof status.recipient_id === "string"
  );
}

/** Absent, or a list of objects that each pass `isReadable`. */
function isOptionalReadableList(
  list: unknown,
  isReadable: (item: Record<string, unknown>) => boolean,
): boolean {
  if (!isOptionalRecordArray(list)) return false;
  return list === undefined || (list as Record<string, unknown>[]).every(isReadable);
}

/** A change's `value`: absent, or an object whose lists hold items the normalizers can read. */
function isWellFormedValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (!isRecord(value)) return false;
  return (
    isWellFormedMetadata(value.metadata) &&
    isOptionalReadableList(value.contacts, isReadableContact) &&
    isOptionalReadableList(value.messages, isReadableMessage) &&
    isOptionalReadableList(value.statuses, isReadableStatus)
  );
}

function isWellFormedEntry(entry: unknown): boolean {
  if (!isRecord(entry) || !Array.isArray(entry.changes)) return false;
  return entry.changes.every((change) => isRecord(change) && isWellFormedValue(change.value));
}

/**
 * Parse the raw JSON payload into a typed envelope, or `null` when its shape is not one the
 * normalizers can read: no `object`, an `entry` that is not an array, or any entry, change or
 * listed contact, message or status that is not an object (an entry with no `changes` array, a
 * `null` change, `messages: 5`). The whole body is refused rather than its bad entries skipped, so
 * nothing in a batch is dropped without the route seeing it. A body is also refused when a field the
 * inbound rules read with string methods is not a string: a `metadata.phone_number_id` that is not
 * absent or a string, a text message whose `id`, `from` or `text.body` is not a string, an audio
 * message whose `id`, `from`, `audio.id`, `audio.mime_type` or `audio.url` is not one, a contact
 * whose `wa_id` or `profile.name` is not a string, or a status whose `id`, `status` or
 * `recipient_id` is not a string. Past a non-null result neither normalizer throws, and every
 * string field of an event or receipt holds a string. Timestamps are not checked here.
 */
export function parseWebhookPayload(json: unknown): MetaWebhookEnvelope | null {
  if (!isRecord(json)) return null;
  if (json.object === undefined || !Array.isArray(json.entry)) return null;
  if (!json.entry.every(isWellFormedEntry)) return null;
  return json as unknown as MetaWebhookEnvelope;
}

function buildContactMap(
  value: NonNullable<MetaWebhookEnvelope["entry"][number]["changes"][number]["value"]>,
): Map<string, string | undefined> {
  const map = new Map<string, string | undefined>();
  for (const c of value.contacts ?? []) map.set(c.wa_id, c.profile?.name);
  return map;
}

function processChange(
  change: MetaWebhookEnvelope["entry"][number]["changes"][number],
  out: WhatsAppInboundEvent[],
  media: CloudMediaSource | undefined,
): void {
  const value = change.value;
  if (value === undefined || value === null) return;
  const phoneNumberId = value.metadata?.phone_number_id;
  const contactByWaId = buildContactMap(value);
  for (const msg of value.messages ?? []) {
    const normalized = normalizeOneMessage(msg, phoneNumberId, contactByWaId, media);
    if (normalized !== null) out.push(normalized);
  }
}

/**
 * Extract the inbound messages from one Meta webhook envelope.
 *
 * A single delivery batches entries, changes and messages, and may carry none at all — a
 * status-only delivery is normal. Returns an array, empty when there is nothing to hand on.
 *
 * Text messages are always extracted. With `media`, an audio message (a voice note or an audio
 * file) is extracted too, with empty `text` and `audio` read on demand from `media` (row H-2);
 * without it, and for every other type, the message is skipped and its type named once on stderr.
 */
export function normalizeInboundMessages(
  envelope: MetaWebhookEnvelope,
  media?: CloudMediaSource,
): WhatsAppInboundEvent[] {
  const out: WhatsAppInboundEvent[] = [];
  for (const entry of envelope.entry) {
    for (const change of entry.changes) processChange(change, out, media);
  }
  return out;
}

/** `msg`'s audio as `event.audio` when it is an audio message and `media` can read it. */
function audioOf(
  msg: MetaIncomingMessage,
  media: CloudMediaSource | undefined,
): Pick<WhatsAppInboundEvent, "audio"> | undefined {
  if (msg.type !== "audio" || media === undefined || msg.audio === undefined) return undefined;
  return { audio: deferCloudAudio(msg.audio, media) };
}

function normalizeOneMessage(
  msg: MetaIncomingMessage,
  phoneNumberId: string | undefined,
  contactByWaId: Map<string, string | undefined>,
  media: CloudMediaSource | undefined,
): WhatsAppInboundEvent | null {
  const audio = audioOf(msg, media);
  // EC-4: text, and audio when it can be read; every other type is skipped.
  if (msg.type !== "text" && audio === undefined) {
    const label = nonTextTypeLabel(msg.type);
    if (!warnedNonTextTypes.has(label)) {
      warnedNonTextTypes.add(label);
      process.stderr.write(
        `[whatsapp] ignoring ${label} message — v1 text-only (will be supported in v0.2+).\n`,
      );
    }
    return null;
  }
  const body = msg.text?.body ?? "";
  // Cloud API doesn't distinguish DM vs group at the message level — `from`
  // is the sender. We don't have a reliable group-detection signal in cloud
  // (groups need a different webhook subscription). v1 treats all inbound
  // as DM. If the user enables group webhooks, the `conversationType` heuristic
  // here is a future-extension point.
  return {
    wamid: msg.id,
    fromPhone: msg.from,
    phoneNumberId,
    contactName: contactByWaId.get(msg.from),
    conversationType: "dm",
    channelId: msg.from,
    text: body,
    receivedAt: Number(msg.timestamp) * 1000 || Date.now(),
    backend: "cloud",
    raw: msg,
    ...audio,
  };
}

/** Normalize status updates → `WhatsAppStatusReceipt[]`. */
export function normalizeStatusReceipts(envelope: MetaWebhookEnvelope): WhatsAppStatusReceipt[] {
  const out: WhatsAppStatusReceipt[] = [];
  for (const entry of envelope.entry) {
    for (const change of entry.changes) {
      const phoneNumberId = change.value?.metadata?.phone_number_id;
      for (const s of change.value?.statuses ?? []) {
        out.push(metaStatusToReceipt(s, phoneNumberId));
      }
    }
  }
  return out;
}

function metaStatusToReceipt(
  s: MetaStatusUpdate,
  phoneNumberId: string | undefined,
): WhatsAppStatusReceipt {
  const receipt = {
    wamid: s.id,
    status: s.status,
    recipient: s.recipient_id,
    timestamp: Number(s.timestamp) * 1000 || Date.now(),
  };
  return phoneNumberId === undefined ? receipt : { ...receipt, phoneNumberId };
}

/** @internal — test seam to reset the one-shot warn de-dup. */
export function __resetNonTextWarnings(): void {
  warnedNonTextTypes.clear();
}
