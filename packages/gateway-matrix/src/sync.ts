/**
 * Sync timeline filter (D415, EC-3 absorbed).
 *
 * Wraps `client.on("Room.timeline", listener)` with 3 filters:
 *
 * 1. Drop non-`m.room.message` events (D413).
 * 2. Drop bot's own messages (loop guard, D275 mirror).
 * 3. **EC-3**: drop events older than `freshnessWindowMs` (default 60s)
 *    — initial sync from `matrix-js-sdk` delivers ~10 historical events
 *    per joined room, which would otherwise trigger an LLM-call storm.
 */

import type { MatrixEventLike, MatrixRoomLike } from "./types.js";

export interface SyncFilterOpts {
  readonly botUserId: string;
  readonly freshnessWindowMs: number;
}

/**
 * Decide whether a timeline event should reach the handler.
 *
 * Matrix replays room history on sync, so a freshly started bot would otherwise answer every message
 * it can still see — which is a reply storm in a busy room and an infinite loop in a quiet one. This
 * drops the bot's own events and anything older than the freshness window. `now` is injectable so
 * the decision is testable without waiting.
 */
export function shouldDispatchSyncEvent(
  event: MatrixEventLike,
  opts: SyncFilterOpts,
  now = Date.now(),
): boolean {
  if (event.getType() !== "m.room.message") return false;
  const sender = event.getSender();
  if (sender === opts.botUserId) return false;
  if (event.getTs() < now - opts.freshnessWindowMs) return false;
  return true;
}

/** A live timeline listener, with the handle that detaches it again. */
export interface TimelineSubscription {
  unsubscribe(): void;
}

/**
 * The slice of `matrix-js-sdk`'s client this adapter actually uses.
 *
 * Narrow on purpose: it is what lets the sync logic be tested against a few lines of fake rather
 * than a running homeserver, and it states the real coupling to the SDK — two event methods.
 */
export interface MatrixClientLike {
  on(event: "Room.timeline", listener: (e: MatrixEventLike, r: MatrixRoomLike) => void): void;
  off(event: "Room.timeline", listener: (e: MatrixEventLike, r: MatrixRoomLike) => void): void;
}

/**
 * Attach `handler` to the client's room timeline, filtered by {@link shouldDispatchSyncEvent}.
 *
 * Returns the subscription rather than leaving the listener attached forever: an adapter that
 * reconnects without detaching accumulates listeners, and every inbound message is then handled
 * once per reconnect.
 */
export function subscribeToTimeline(
  client: MatrixClientLike,
  handler: (event: MatrixEventLike, room: MatrixRoomLike) => void,
  opts: SyncFilterOpts,
): TimelineSubscription {
  const wrapped = (event: MatrixEventLike, room: MatrixRoomLike): void => {
    if (!shouldDispatchSyncEvent(event, opts)) return;
    handler(event, room);
  };
  client.on("Room.timeline", wrapped);
  return {
    unsubscribe(): void {
      client.off("Room.timeline", wrapped);
    },
  };
}

/** The slice of the client that reports an encrypted event once it is decrypted (or fails to be). */
export interface DecryptedEventSource {
  on(event: "Event.decrypted", listener: (e: MatrixEventLike, err?: Error) => void): void;
  off(event: "Event.decrypted", listener: (e: MatrixEventLike, err?: Error) => void): void;
  getRoom(roomId: string): MatrixRoomLike | null;
}

/**
 * Attach `handler` to the events the client decrypts, filtered by {@link shouldDispatchSyncEvent}.
 *
 * An encrypted message reaches `Room.timeline` as `m.room.encrypted`, which that listener drops;
 * matrix-js-sdk decrypts it afterwards and emits `Event.decrypted` with the clear type and content.
 * A late key (one that arrives after the first attempt failed) emits it again for the same event,
 * which is how a message decrypted late still reaches the handler. Each event id is handled once.
 * An event that cannot be decrypted goes to `onFailure` with its id, room and reason.
 */
export function subscribeToDecryptedEvents(
  client: DecryptedEventSource,
  handler: (event: MatrixEventLike, room: MatrixRoomLike) => void,
  onFailure: (event: MatrixEventLike, reason: string) => void,
  opts: SyncFilterOpts,
): TimelineSubscription {
  const firstSighting = seenOnce(10_000);
  const wrapped = (event: MatrixEventLike, err?: Error): void => {
    if (event.isDecryptionFailure?.() === true) {
      if (event.getSender() !== opts.botUserId) onFailure(event, failureReason(event, err));
      return;
    }
    if (!shouldDispatchSyncEvent(event, opts) || !firstSighting(event.getId())) return;
    const room = roomOf(client, event);
    if (room !== null) handler(event, room);
  };
  client.on("Event.decrypted", wrapped);
  return {
    unsubscribe(): void {
      client.off("Event.decrypted", wrapped);
    },
  };
}

/** Why `event` failed to decrypt, as the SDK names it. */
function failureReason(event: MatrixEventLike, err: Error | undefined): string {
  return event.decryptionFailureReason ?? err?.message ?? "unknown reason";
}

/** The room `event` belongs to, or `null` when the client does not know it. */
function roomOf(client: DecryptedEventSource, event: MatrixEventLike): MatrixRoomLike | null {
  const roomId = event.getRoomId();
  return roomId === undefined ? null : client.getRoom(roomId);
}

/**
 * A check that answers `true` the first time it sees an id and `false` after, remembering the
 * latest `capacity` ids. An event without an id always passes: there is nothing to compare.
 */
function seenOnce(capacity: number): (id: string | undefined) => boolean {
  const seen = new Set<string>();
  return (id) => {
    if (id === undefined) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    if (seen.size > capacity) seen.delete(seen.values().next().value as string);
    return true;
  };
}

/** The slice of the client that reports its sync state (`ClientEvent.Sync`). */
export interface SyncStateSource {
  on(event: "sync", listener: (state: string) => void): void;
  off(event: "sync", listener: (state: string) => void): void;
}

/**
 * Resolve once the client's first sync is processed (`PREPARED`), and reject when the sync reports
 * `ERROR` first. Encryption needs it: until the first sync, the client knows no room's members, so
 * a message sent then is encrypted for nobody and no member can read it (observed live).
 */
export function waitForFirstSync(client: SyncStateSource): Promise<void> {
  return new Promise((resolve, reject) => {
    const listener = (state: string): void => {
      if (state !== "PREPARED" && state !== "ERROR") return;
      client.off("sync", listener);
      if (state === "PREPARED") resolve();
      else reject(new Error("matrix sync failed before the first sync completed"));
    };
    client.on("sync", listener);
  });
}
