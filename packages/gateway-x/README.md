# loopzero-gateway-x

X (Twitter) platform adapter for [`loopzero-gateway`](../gateway). Mentions of the bot account are
polled from the X API v2 and become group-thread conversations, with the tweets they reply to and
the tweet they quote. Replies are public replies, and can carry up to four images, one GIF or one
MP4 video. No DMs or likes.

## Quick start

```ts
import { GatewayRunner } from "loopzero-gateway";
import { createFileCredentialStore } from "loopzero-gateway";
import { XAdapter } from "loopzero-gateway-x";

const adapter = new XAdapter({
  userId: process.env.X_USER_ID!,
  username: process.env.X_USERNAME!,
  clientId: process.env.X_CLIENT_ID!,
  clientSecret: process.env.X_CLIENT_SECRET!,
  refreshToken: process.env.X_REFRESH_TOKEN!,
  allowFrom: ["alice"], // handles or user ids; everyone else gets no reply
  guest: { dailyLimit: 3 }, // optional: other authors, per author per UTC day
  credentialStore: createFileCredentialStore("./state"), // keeps the rotated refresh token
  onRefreshToken: (token) => console.log("rotated"), // optional; still called
});
const runner = new GatewayRunner({ adapters: [adapter], handler: async (_e, ctx) => ctx.reply("hello") });
await runner.start();
```

## Keeping the rotated refresh token

X rotates the refresh token on every refresh and the old one stops working. Pass a
`credentialStore` (`createFileCredentialStore(dir)` from `loopzero-gateway`) and the adapter reads
the saved token before its first refresh (it wins over `refreshToken`) and saves each new one.
`credentialKey` names the entry; the default is `x-refresh-token:<userId>`. `onRefreshToken` is
still called.

## Behaviour

- **Auth**: an OAuth 2.0 confidential app. The refresh token (scopes `tweet.read tweet.write
  users.read offline.access`, plus `media.write` to reply with media) is exchanged for an access
  token; X issues a new refresh token each time, handed to `onRefreshToken`. `bearerToken` may read
  mentions instead; it cannot upload media. A token authorized before media replies existed has
  to be authorized again with `media.write`.
- **Inbound**: `connect()` notes the newest existing mention, so the backlog is not answered. Then
  mentions are polled every `pollIntervalMs` (default 60 s; `0` leaves it to `poll()`). The event's
  channel is the conversation id (`group`); `event.x.thread` holds up to `maxThreadDepth` (5)
  ancestors, oldest first, and `event.x.quoted` the quoted tweet. Leading handles are removed from
  `text`.
- **Who is answered**: only `allowFrom` authors. A mention from anyone else produces no event and
  no reply, unless `guest` is set, which answers each other author up to `dailyLimit` times per
  UTC day (`event.x.guest` is `true`).
- **Outbound**: a reply is a public reply to the latest mention of the conversation (or `replyTo`,
  when it is a delivered mention), split at 280 characters into a chain.
- **Media**: `out.attachments` may hold up to four images (`image/jpeg`, `image/png`,
  `image/webp`, 5 MiB each), or one GIF (`image/gif`, 15 MiB), or one MP4 video as an attachment
  of kind `file` with media type `video/mp4` (100 MiB; `data` may be bytes or a `Blob`, such as
  `fs.openAsBlob(path)`). X's own video limit is larger (8 GB on a post); 100 MiB bounds what the
  adapter holds in memory. The rules are checked before any request: a mix X refuses, or a fifth
  image, is `invalid_attachment`; a file over its limit is `attachment_too_large`; audio or another
  media type is `attachments_unsupported`. Each item goes through X's chunked upload
  (`POST /2/media/upload/initialize`, `/{id}/append` in 4 MiB segments, `/{id}/finalize`, then
  `GET /2/media/upload?command=STATUS` every `check_after_secs` until processing succeeds, for at
  most five minutes). The media ids go on the first post of the chain. A refused or failed upload
  posts nothing; there is no text-only fallback. A 403 on upload answers `permission_denied`
  naming the `media.write` scope; processing that fails or does not end answers
  `media_processing_failed`.

Status: unverified against the live X API; no run with real credentials has been recorded. Wire
shapes are written from X's public API reference, read on 2026-12-01:
[chunked media upload](https://docs.x.com/x-api/media/quickstart/media-upload-chunked),
[media best practices](https://docs.x.com/x-api/media/quickstart/best-practices),
[initialize](https://docs.x.com/x-api/media/initialize-media-upload),
[append](https://docs.x.com/x-api/media/append-media-upload),
[finalize](https://docs.x.com/x-api/media/finalize-media-upload),
[upload status](https://docs.x.com/x-api/media/get-media-upload-status) and
[create post](https://docs.x.com/x-api/posts/create-post). Inbound media on a mention is not read.

## Capabilities

`adapter.capabilities.maxMessageChars` is `280` (the splitter limit) and `threads` is `false`.
`attachments` is `["image", "file"]`, and `files` is `{ maxBytes: 104857600, mediaTypes: ["video/mp4"] }`. See `loopzero-gateway` for the field meanings.

## Channel descriptor

`xChannel` describes the channel as data, for `createChannels` and `configFromEnv` from
`loopzero-gateway`.

| Field | Env | Required | Secret |
| --- | --- | --- | --- |
| `userId` | `X_USER_ID` | yes | no |
| `username` | `X_USERNAME` | yes | no |
| `clientId` | `X_CLIENT_ID` | yes | no |
| `clientSecret` | `X_CLIENT_SECRET` | yes | yes |
| `refreshToken` | `X_REFRESH_TOKEN` | yes | yes |
| `allowFrom` | `X_ALLOW_FROM` | yes (non-empty list) | no |
| `bearerToken` | `X_BEARER_TOKEN` | no | yes |
| `guestDailyLimit` | `X_GUEST_DAILY_LIMIT` | no | no |

```ts
import { configFromEnv, createChannels } from "loopzero-gateway";
import { xChannel } from "loopzero-gateway-x";

const { config, missing } = configFromEnv(xChannel, process.env, "APP_");
const { adapters, rejected } = createChannels([
  { descriptor: xChannel, config, envPrefix: "APP_" },
]);
```

Pass the same prefix as `envPrefix` to `createChannels`: a missing required value is then rejected with
`missing_required_config` naming the full variable (for example `APP_X_USER_ID`).

Objects that are not configuration go in `deps`, the entry's second `create` argument: `{ credentialStore }` keeps
the rotated refresh token (see above).

```ts
createChannels([{ descriptor: xChannel, config, deps: { credentialStore } }]);
```

An empty `allowFrom` answers nobody, so `create` refuses it; `X_GUEST_DAILY_LIMIT` must be a positive integer.

`create` refuses a value of the wrong type with a `GatewayConfigurationError` (`invalid_config`,
naming the key) and makes no network call.
