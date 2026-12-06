/**
 * Public option types + minimal Matrix shape narrowing (kept local so
 * we don't force `matrix-js-sdk` types on consumers).
 *
 * @public
 */

import type { MatrixEncryptionOptions } from "./encryption.js";

export interface MatrixAdapterOptions {
  /** Homeserver URL (e.g. `https://matrix.org`). No trailing slash. (D414) */
  readonly homeserverUrl: string;
  /**
   * The Matrix user's access token.
   *
   * @platform-term Matrix calls this an **access token**, and `matrix-js-sdk` names the field
   * `accessToken`, so the name here is theirs.
   * @issued-at A login against the homeserver, or the admin API for an application service.
   */
  readonly accessToken: string;
  /** Bot's full Matrix user id (`@bot:matrix.org`). */
  readonly userId: string;
  /**
   * EC-3 freshness window in milliseconds — events older than this on
   * initial sync are dropped. Default 60000 (60s).
   */
  readonly freshnessWindowMs?: number;
  /**
   * Deliver a room message only when it mentions the bot. Default `true`.
   *
   * A mention is the bot's `userId` in the event's `m.mentions.user_ids`. An event with no
   * `m.mentions` (an older client) is read for the id in `body` or `formatted_body`, where a
   * mention pill carries it. `m.mentions.room` alone is not a mention. A direct message (a room
   * of two members) is always delivered. Pass `false` to deliver every message, as the adapter
   * did before this option existed.
   */
  readonly requireMention?: boolean;
  /**
   * Decide whether to join a room the bot is invited to. Called with the inviter's user id and the
   * room id; return `true` to join. Without it the bot joins nothing, and an invite stays pending,
   * so a stranger cannot pull the bot into a room. A host applies its owner and allowlist rules here.
   */
  readonly acceptInvite?: (inviter: string, roomId: string) => boolean | Promise<boolean>;
  /**
   * Join and talk in end-to-end encrypted rooms (the Matrix default for direct messages and
   * private rooms). Uses matrix-js-sdk's Rust crypto, with its store kept in `storeDir` through
   * the optional peer `indexeddbshim`. The access token must belong to a device (a login gives
   * one); `whoami` names it. Without this option an encrypted room is refused with
   * `encrypted_room_unsupported`, as before.
   */
  readonly encryption?: MatrixEncryptionOptions;
  /**
   * The largest file or image, in bytes, the adapter uploads or reads. Default 50 MiB
   * (52_428_800), Synapse's default `max_upload_size` of `50M`. A homeserver configured lower
   * refuses a larger upload with `M_TOO_LARGE`, which a send answers as `attachment_too_large`;
   * its limit is `m.upload.size` in `GET /_matrix/client/v1/media/config`.
   */
  readonly maxFileBytes?: number;
  /**
   * Test seam — the `fetch` the content repository calls (upload and download) go through.
   *
   * @internal
   */
  readonly __fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /**
   * Test seam — inject a client instead of building one from the SDK.
   *
   * Mirrors `__imapFactory` in gateway-email and `__appFactory` in
   * gateway-teams. It exists so `connect()` itself can be unit-tested, including
   * the credential check: `_installClient` bypasses connect() entirely, so
   * without this the only coverage of that path was the live suite.
   *
   * @internal
   */
  readonly __clientFactory?: (opts: {
    baseUrl: string;
    accessToken: string;
    userId: string;
    deviceId?: string;
  }) => unknown;
  /**
   * Test seam — replace the installer of the on-disk IndexedDB store.
   *
   * @internal
   */
  readonly __installCryptoStore?: (storeDir: string) => Promise<void>;
}

/**
 * Minimal subset of `MatrixEvent` we read. Real events from
 * `matrix-js-sdk` carry many more methods — preserved via
 * `event.matrix.raw`.
 *
 * @public
 */
export interface MatrixEventLike {
  getId(): string | undefined;
  getSender(): string | undefined;
  getRoomId(): string | undefined;
  getType(): string;
  getContent(): {
    body?: string;
    msgtype?: string;
    formatted_body?: string;
    "m.mentions"?: { user_ids?: string[]; room?: boolean };
  };
  getTs(): number;
  /** True when matrix-js-sdk could not decrypt the event; present on its `MatrixEvent`. */
  isDecryptionFailure?(): boolean;
  /** Why decryption failed, such as `HISTORICAL_MESSAGE_NO_KEY_BACKUP`; `null` when it did not. */
  readonly decryptionFailureReason?: string | null;
}

/**
 * Minimal subset of `Room` (sync timeline target).
 *
 * @public
 */
export interface MatrixRoomLike {
  readonly roomId: string;
  getJoinedMemberCount(): number;
  name?: string;
}
