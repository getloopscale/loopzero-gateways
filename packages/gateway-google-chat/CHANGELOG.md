# loopzero-gateway-google-chat

## 0.3.0

### Minor Changes

- 83cf114: The oldest supported Node is 22.19. It was 22.12.

## 0.2.0

### Minor Changes

- 414ebff: Fill `event.audio` from a message's first uploaded `audio/*` attachment, and deliver the message even when it has no text. The bytes are read on demand from `media.download` (`GET https://chat.googleapis.com/v1/media/{resourceName}?alt=media`) with the service account's `chat.bot` access token, the same one sends use. A Drive file is skipped, since `media.download` does not serve it. Reads stop at 20 MiB and 30 s, and a failed read rejects with `InboundAudioReadError` naming a reason code such as `download_status_403` or `access_token_failed`, never the token. The `loopzero-gateway` peer floor is now 0.2.0.

## 0.5.0

### Minor Changes

- ec85246: Map HTTP send failures with `sendErrorFromHttp`: 429 is now `rate_limit` with `retryAfterMs`, 401 `auth_failed`, 403 `permission_denied`, 5xx `server_error`, and a rejected fetch `network_error`. The old codes move to `platformCode`: `google_chat_auth_error`, `google_chat_http_error`, `talk_unauthorized`, `talk_bad_request`, `talk_http_error`, `synology_api_error` and `twitch_api_error` (Synology body-level errors are now `platform_error`). Raises the `loopzero-gateway` peer floor to 0.25.0.

### Patch Changes

- 305ddb7: Cache access tokens with the core `createTokenCache`, so concurrent sends with an empty cache make one token request. Raises the `loopzero-gateway` peer floor to `>=0.25.0`.
- 3479b0d: Verify inbound tokens with the core `jwksKeySet` and `verifyRs256Jwt` instead of an own key-set cache and RS256 check. Both adapters now need `loopzero-gateway` >=0.26.0, which ships them.

## 0.4.0

### Minor Changes

- a0b59f4: Answer webhooks through the Fetch webhook contract: each descriptor declares `methods: ["POST"]` and a `handle`, so `createWebhookHandler` serves the route. `googleChatChannel` is now a `webhook` transport that builds its adapter with `webhook: "external"`.

## 0.3.0

### Minor Changes

- 9d477da: Export a `ChannelDescriptor` with env bindings: `whatsappChannel` (variants `cloud` and `baileys`), `teamsChannel` and `googleChatChannel`, for `createChannels` and `configFromEnv`. The `loopzero-gateway` peer range is now `>=0.20.0 <1.0.0`.

## 0.2.0

### Minor Changes

- 9abcd96: Add `webhook: "external"`: `connect()` fetches the first access token and opens no listener, so a host can serve the webhook from its own route through `handleRequest`. Combining it with `app` or `port` throws `conflicting_webhook_options`.

## 0.1.0

### Minor Changes

- e52ab4f: Add `loopzero-gateway-google-chat`, a Google Chat adapter.

  `loopzero-gateway-google-chat` (first release) exports `GoogleChatAdapter`, for a Chat app
  configured with an HTTP endpoint. Chat's requests arrive on an Express route (default port 3000,
  path `/google-chat`; `express` is an optional peer), or on the caller's own Express app given as
  `app`, which then owns listening. A port another listener holds makes `connect()` answer `false`. Every request's bearer token is checked
  before its body is read: an RS256 signature under a key from Google's published set, issuer
  `accounts.google.com`, an audience equal to the configured `audience`, the Chat service account's
  verified email, and an unexpired `exp` with 60 s of skew. A request that fails any check gets 401
  and reaches no handler. A request with no bearer token gets 401 before its body is read, and a
  body over 1 MiB gets 413 with a JSON error body. When Google's key set cannot be read the answer is 503, and no read starts
  within 60 s of the previous one. `connect()` exchanges a service-account assertion for an access
  token and only then starts the listener. It returns `false`, never a throw, when the key is
  unreadable, the exchange fails or no token arrives within `connectTimeoutMs`. A `connect()` made
  while another is pending shares its answer, and a `disconnect()` made while one is pending wins:
  the connect answers `false` and leaves no listener, and a `connect()` made after that
  `disconnect()` starts a fresh session instead of inheriting the `false`. Replies go through
  `spaces.messages.create`; `channel.id` is the space name, `spaces/<id>`, and anything else is
  refused with `invalid_space`. Long messages are not split. The package has no runtime
  dependencies and requires `loopzero-gateway` 0.12.0 or later, the first version with the
  `google_chat` key.

### Patch Changes

- e890905: Refuse an outbound that carries images with `attachments_unsupported`, making no platform call,
  instead of sending its text and dropping the images. The same refusal answers an outbound with
  attachments on every adapter that sends text only.
