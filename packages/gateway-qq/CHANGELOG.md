# loopzero-gateway-qq

## 0.3.1

### Patch Changes

- daca8dd: An empty required option throws `ConfigurationError` with the code `invalid_config` and the field in `detail`. It was a plain `Error`, which `createChannels` callers could not tell from a crash ([#20](https://github.com/getloopscale/loopzero-gateways/issues/20)).

## 0.3.0

### Minor Changes

- 83cf114: The oldest supported Node is 22.19. It was 22.12.

## 0.2.0

### Minor Changes

- 414ebff: Deliver a C2C voice message with `event.audio`, even when it has no text. The first `voice` attachment (or else the first `audio/*` one) is read on demand from its `voice_wav_url`, the WAV QQ converts from SILK, or from its `url` when QQ sends no WAV, over HTTPS only and with no credential. Reads stop at 20 MiB and 30 s, and a failed read rejects with `InboundAudioReadError` naming a reason code, never the URL. `QQAdapterOptions.mediaFetch` replaces the `fetch` the bytes are read with, and `QQAttachment` and `QQMediaFetch` are exported. The `loopzero-gateway` peer floor is now 0.2.0.

## 0.5.0

### Minor Changes

- 7da088b: Send failures use the shared `SendErrorCode` values instead of `x_send_failed`, `qq_send_failed`, `zalo_send_failed` and `yuanbao_send_failed`. An HTTP failure maps by status through `sendErrorFromHttp` (429 is `rate_limit` with `retryAfterMs` from `Retry-After`, 401 is `auth_failed`, and so on); a 200 answer with a platform error code is `platform_error` with that code in `platformCode`; a rejected fetch is `network_error`. The fetch seam's response may now carry optional `headers`. The `loopzero-gateway` peer floor is now `>=0.25.0`.

### Patch Changes

- 305ddb7: Cache access tokens with the core `createTokenCache`, so concurrent sends with an empty cache make one token request. Raises the `loopzero-gateway` peer floor to `>=0.25.0`.
- e517dc8: Share the HTTP failure handling (non-2xx answers, rejected fetches, send-error mapping) in one internal module instead of three copies. No behaviour change.
- 6331c13: Share the concurrent token-request test between the adapters. Test-only change.

## 0.4.0

### Minor Changes

- a0b59f4: Answer webhooks through the Fetch webhook contract: each descriptor declares `methods: ["POST"]` and a `handle`, so `createWebhookHandler` serves the route. `googleChatChannel` is now a `webhook` transport that builds its adapter with `webhook: "external"`.

## 0.3.0

### Minor Changes

- 87ce9f8: `yuanbaoChannel`, `qqChannel` and `zaloChannel` bind their config fields to environment variables for `configFromEnv`, validate values with the package `ConfigurationError` (`invalid_config`), and expose optional endpoint overrides. Peer range on `loopzero-gateway` is now `>=0.20.0`. The Zalo access token variable is `ZALO_ACCESS_TOKEN`.

### Patch Changes

- 58829a4: Export `yuanbaoChannel`, `qqChannel` and `zaloChannel`: webhook channel descriptors whose `verify` and `ingest` check the signed request and dispatch the event, so `createWebhookHandler` serves them over Fetch. `qqChannel` also answers the callback URL validation.

## 0.2.0

### Minor Changes

- 2831ca3: Report `capabilities.maxMessageChars` from the splitter limit, and `capabilities.threads` (true for Discord, Telegram and Slack).

## 0.1.2

### Patch Changes

- bca7cfd: Raise the `loopzero-gateway` peer floor to the core version that ships the APIs this adapter imports, so npm no longer installs it next to a core it cannot load.

## 0.1.1

### Patch Changes

- 7ebf807: Harden the QQ webhook input checks. A webhook body that is JSON but not an object, and a callback URL validation whose `plain_token` or `event_ts` is not in the expected token or timestamp shape, are now answered with 400.

## 0.1.0

### Minor Changes

- 6178f72: Add `loopzero-gateway-qq`, a QQ Bot adapter.

  `QQAdapter` verifies the Ed25519-signed webhook (`handleWebhook`, which also answers the callback
  URL validation), turns C2C text messages into direct-message events and replies through the QQ Bot
  message API as passive replies, splitting a reply over 2000 characters. Direct messages only.
  Requires `loopzero-gateway` 0.15.0 or later. The wire shapes are written from the QQ Bot open
  platform docs and the adapter has not been run against a live QQ Bot.

### Patch Changes

- c6ee490: Restructure the QQ adapter and write the credential-shape and platform tables as rows, so they no longer repeat the same structure entry after entry. Behaviour and exports are unchanged.
- 48215ce: Keep the message splitter inside the adapter and shorten the attachment refusal, so the two adapters no longer repeat the shared helpers line for line. Behaviour and exports are unchanged.
