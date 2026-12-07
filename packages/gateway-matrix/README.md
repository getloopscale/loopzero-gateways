# loopzero-gateway-matrix

Matrix protocol platform adapter for [`loopzero-gateway`](../gateway).

Decentralized federation. Works with matrix.org, element.io, self-hosted Synapse/Dendrite, etc. Bot in `@bot:matrix.org` can receive from `@alice:element.io` via federation built-in.


## How inbound arrives

**Sync loop.** `startClient()` long-polls the homeserver and timeline events reach `onInbound`.
There is no webhook to host and nothing for an application to authenticate.
## Install

```bash
pnpm add loopzero-sdk loopzero-gateway loopzero-gateway-matrix
pnpm add matrix-js-sdk  # ~2MB peer-dep
pnpm add indexeddbshim  # only for encrypted rooms, see below
```

## Quick start

```ts
import { Agent } from "loopzero-sdk";
import { GatewayRunner } from "loopzero-gateway";
import { MatrixAdapter } from "loopzero-gateway-matrix";

const adapter = new MatrixAdapter({
  homeserverUrl: "https://matrix.org",
  accessToken: process.env.MATRIX_ACCESS_TOKEN!,
  userId: "@loopzero-bot:matrix.org",
});

const runner = new GatewayRunner({
  adapters: [adapter],
  handler: async (event, ctx) => {
    if (event.platform !== "matrix") return;
    await ctx.reply(`Echo: ${event.text}`);
  },
});

await runner.start();
```

## Access token

Element web UI is the easiest path:

1. Sign in as the bot account.
2. **Settings → Help & About → Advanced**.
3. Click "**Access Token**" → reveal + copy.
4. Save as `MATRIX_ACCESS_TOKEN` in `.env`.

Keep this token secret — it grants full account access.

## DM detection (D416)

Matrix has no native "DM" concept — DMs are simply rooms with 2 members. The adapter applies the canonical heuristic:

```
room.getJoinedMemberCount() === 2 → channel.type: "dm"
≥3 members                       → channel.type: "group"
```

Edge case: a user who creates a 2-person room intended as a small group will still be detected as a DM. Use `event.matrix.roomId` + Matrix's `m.direct` account-data to override if you need precision.

## Group messages and mentions

`requireMention` decides which messages in a group room (3 or more members) reach your handler.
It defaults to `true`: a message is delivered only when it mentions the bot. A mention is the
adapter's `userId` in the content's `m.mentions.user_ids`, which current clients send. When a
client sends no `m.mentions`, the full user id in `body` or in a `formatted_body` mention pill
counts instead. A mention by display name alone from such a client is not seen, so mention the bot
with a client that sends `m.mentions` or with its full id. `@room` does not count. A DM is always
delivered. `deliver()` and the sync path apply the same rule, and `deliver()` answers `"ok"` for a
message it drops.

**Upgrading:** before this option the adapter delivered every group message. Pass
`requireMention: false` to keep that behaviour.

## Initial sync flood guard (EC-3 absorbed)

On startup, `matrix-js-sdk` delivers the most recent ~10 events per room. A bot in 50 rooms = 500 events fired in seconds → 500 LLM calls = cost explosion. **The adapter filters events older than 60s** (`event.getTs() < Date.now() - 60_000`) so initial sync only delivers genuinely live messages. To replay history programmatically, use the raw `MatrixClient` via `adapter.getClient()`.

## Alias resolution (D419)

```ts
// All three accepted (caller's choice):
await ctx.reply("hi");                       // event.channel.id = room id from inbound
await adapter.sendMessage({
  channel: { id: "#general:matrix.org", type: "group" },  // alias resolved
  text: "...",
});
await adapter.sendMessage({
  channel: { id: "!abc123:matrix.org", type: "group" },   // room id direct
  text: "...",
});
```

Aliases are resolved + cached on first use. If the admin renames an alias mid-process, sends to the cached value fail (rare — restart resolves).

## Encrypted rooms

Without `encryption`, the adapter refuses an encrypted room: a send answers
`encrypted_room_unsupported` and inbound from the room is skipped with one warning on stderr.

With it, the adapter starts matrix-js-sdk's Rust crypto and keeps the crypto store (device keys,
Olm and Megolm sessions) on disk in `storeDir`. The store is IndexedDB, provided in Node by the
optional peer `indexeddbshim` over SQLite. It needs Node 22.18 or newer.

```bash
pnpm add indexeddbshim
```

```ts
const adapter = new MatrixAdapter({
  homeserverUrl: "https://matrix.example.org",
  accessToken: process.env.MATRIX_ACCESS_TOKEN!, // from a login, so it belongs to a device
  userId: "@bot:example.org",
  encryption: {
    storeDir: "/var/lib/bot/matrix-crypto",
    storageKey: Buffer.from(process.env.MATRIX_STORE_KEY!, "base64"), // 32 bytes
  },
});
```

- **One store per device.** The adapter reads the device id from `whoami`, so the access token has
  to come from a login. Keep `storeDir` across restarts: a lost store gives the device new keys,
  and the other members' clients stop trusting it. Do not point a new store at a device that has
  already uploaded keys; log in again to get a new device.
- **`storageKey`** (32 bytes) or **`storagePassword`** encrypts the store. Without one, the SQLite
  files are readable by anyone who can read the directory. A key other than the one the store was
  created with makes `connect()` answer `false` and say why on stderr.
- **One `storeDir` per process.** The store lives in the process-wide `indexedDB` global, so a
  second directory, or an `indexedDB` some other code installed, is refused with a
  `ConfigurationError`.
- `connect()` resolves after the first sync, because a message sent before the client knows a
  room's members is encrypted for nobody.
- A recent message the bot cannot decrypt is reported once on stderr with the event id, the room
  and the reason. History from before the device existed cannot be decrypted.
- **Files and images in an encrypted room** are encrypted before upload, as the spec's "Sending
  encrypted attachments" describes: a fresh AES-256 key and IV per file, AES-CTR, a SHA-256 of the
  ciphertext. The homeserver receives only the ciphertext, as `application/octet-stream` and
  without the file name; the key, IV and hash travel in the event's `file` field, and the event
  itself is Megolm-encrypted by matrix-js-sdk like any message. A room counts as encrypted when
  its state says so or the crypto API does. Without `encryption`, an attachment for an encrypted
  room is refused with `encrypted_room_unsupported` and nothing is uploaded. An inbound encrypted
  file is checked against its hash and decrypted on `read()`; a mismatch rejects with
  `AttachmentDecryptionError`.
- Not covered: device verification, cross-signing and key backup. The bot's device is unverified,
  and clients that only send to verified devices will not send it keys.

## Files and images

`sendMessage` sends attachments of kind `file` (any media type) and `image`. Each one is uploaded
to the homeserver's content repository (`POST /_matrix/media/v3/upload`) and sent as its own
`m.file` or `m.image` event with `filename`, `info.mimetype` and `info.size`. The text, when there
is any, goes first as an ordinary message; the attachments follow in order, and the result carries
the last event's id. Every attachment is checked and read before the first upload, and every
upload finishes before the first event, so a refusal or a failed upload leaves nothing in the room.

```ts
import { openAsBlob } from "node:fs";

await adapter.sendMessage({
  channel: { id: "!room:example.org", type: "group" },
  text: "Here is our conversation so far.",
  attachments: [
    {
      kind: "file",
      filename: "transcript.md",
      mediaType: "text/markdown",
      data: await openAsBlob("./transcript.md"), // or a Uint8Array
    },
  ],
});
```

- **Limit.** `maxFileBytes` (default 50 MiB, Synapse's default `max_upload_size`) bounds every
  upload and every inbound read, and is reported as `adapter.capabilities.files.maxBytes`. A larger
  file is refused with `attachment_too_large` before any request. A homeserver configured lower
  answers `M_TOO_LARGE`, which is also `attachment_too_large`; its limit is `m.upload.size` in
  `GET /_matrix/client/v1/media/config`.
- **Refusals.** Audio is `attachments_unsupported`; an empty file or one with no file name is
  `invalid_attachment`; a 401/403 on the upload is `permission_denied`; no answer is
  `network_error`. An edit carrying an attachment is still refused (`attachments_unsupported`).
- **Inbound.** An `m.file` event carries its file in `event.files` and an `m.image` event in
  `event.images`, each read on demand: nothing is downloaded until `read()`. The read uses the
  authenticated `GET /_matrix/client/v1/media/download/{serverName}/{mediaId}` with the token in
  the `Authorization` header (the deprecated unauthenticated endpoint is not used), stops past
  `maxFileBytes`, and rejects with `MediaReadError`, whose message never holds the token. The
  event's `text` is the caption: `body` when it differs from `filename`, otherwise empty.
- **Status.** Written against the Client-Server API v1.19 (read 2026-12-01) and tested against an
  in-process content repository. Not yet exercised against a live homeserver, encrypted or not.

## What's NOT supported yet

| Feature | Status | Workaround |
|---|---|---|
| Threads (MSC4140) | Deferred (D417) | All replies land at room root |
| Reactions / redactions | Inbound preserved via `event.matrix.raw` | Outbound: `adapter.getClient().sendEvent(...)` |
| Audio and video messages (`m.audio`, `m.video`) | Neither sent nor read | Send a video or a clip as a `file`; read inbound ones from `event.matrix.raw.getContent()` |
| Sync token persistence | Process-local | Restart re-syncs (mitigated by 60s freshness filter) |

## Federation transparency (D420)

The adapter doesn't handle federation — Matrix protocol does. Your bot in `@loopzero-bot:matrix.org` can be added to rooms by users on any homeserver and the conversation flows transparently. Outbound performance varies with remote homeserver latency; failure modes (e.g. remote unreachable) surface as `SendResult{send_failed}`.

## Channel descriptor

`matrixChannel` describes the channel as data for `createChannels` and `configFromEnv` from `loopzero-gateway`. Its transport is `socket`.

```ts
import { configFromEnv, createChannels } from "loopzero-gateway";
import { matrixChannel } from "loopzero-gateway-matrix";

const { config, missing, secrets } = configFromEnv(matrixChannel, process.env, "APP_");
const { adapters, rejected } = createChannels([{ descriptor: matrixChannel, config, envPrefix: "APP_" }]);
```

| Config key | Env name | Required | Secret |
| --- | --- | --- | --- |
| `homeserverUrl` | `MATRIX_HOMESERVER_URL` | yes | no |
| `accessToken` | `MATRIX_ACCESS_TOKEN` | yes | yes |
| `userId` | `MATRIX_USER_ID` | yes | no |
| `freshnessWindowMs` | `MATRIX_FRESHNESS_WINDOW_MS` | no | no |
| `requireMention` | `MATRIX_REQUIRE_MENTION` | no | no |
| `maxFileBytes` | `MATRIX_MAX_FILE_BYTES` | no | no |
| `encryptionStoreDir` | `MATRIX_ENCRYPTION_STORE_DIR` | no | no |
| `encryptionPassword` | `MATRIX_ENCRYPTION_PASSWORD` | no | yes |
| `encryption` | none (`MatrixEncryptionOptions` object) | no | no |
| `acceptInvite` | none (callback) | no | no |

`MATRIX_ENCRYPTION_STORE_DIR` turns on end-to-end encryption with that directory as the crypto store, and `MATRIX_ENCRYPTION_PASSWORD` derives the store key from a password; a password without a directory throws `invalid_config`. For a 32-byte `storageKey`, pass the `encryption` object instead, and not together with the two variables. Both need the optional peer `indexeddbshim`, as in [Encrypted rooms](#encrypted-rooms).

The `APP_` prefix is the app's choice. A value of the wrong type throws `invalid_config` naming the key; a list may be an array or a comma-separated string, a boolean `true`/`false` or the same strings, a number a number or a digit string.

## ADRs

D413 – D421 in `.claude/knowledge-base/adrs/`.
