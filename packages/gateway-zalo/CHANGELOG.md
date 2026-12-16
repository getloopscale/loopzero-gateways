# loopzero-gateway-zalo

## 0.3.1

### Patch Changes

- daca8dd: An empty required option throws `ConfigurationError` with the code `invalid_config` and the field in `detail`. It was a plain `Error`, which `createChannels` callers could not tell from a crash ([#20](https://github.com/getloopscale/loopzero-gateways/issues/20)).

## 0.3.0

### Minor Changes

- 83cf114: The oldest supported Node is 22.19. It was 22.12.

## 0.2.0

### Minor Changes

- 414ebff: Deliver an inbound `user_send_audio` event with empty text and `event.audio`. The bytes are read on demand from the attachment's `payload.url` with no credential, only from a host under `zdn.vn`; any other host rejects with `InboundAudioReadError` reason `untrusted_host` and nothing is sent. Plain `http` is accepted on those hosts because Zalo's documented example is an `http` URL. The media type is `audio/amr`, from that example's extension, and the duration is 0 because the event reports none. Reads stop at 20 MiB and 30 s. The new `mediaFetch` option replaces the `fetch` used for the download. The `loopzero-gateway` peer floor is now 0.2.0.

## 0.5.0

### Minor Changes

- 7da088b: Send failures use the shared `SendErrorCode` values instead of `x_send_failed`, `qq_send_failed`, `zalo_send_failed` and `yuanbao_send_failed`. An HTTP failure maps by status through `sendErrorFromHttp` (429 is `rate_limit` with `retryAfterMs` from `Retry-After`, 401 is `auth_failed`, and so on); a 200 answer with a platform error code is `platform_error` with that code in `platformCode`; a rejected fetch is `network_error`. The fetch seam's response may now carry optional `headers`. The `loopzero-gateway` peer floor is now `>=0.25.0`.

### Patch Changes

- a9940a8: Compare webhook signatures and callback tokens with the core `verifyDigest` and `safeEqualString` instead of local `timingSafeEqual` copies. Raises the `loopzero-gateway` peer floor to `>=0.26.0`.
- e517dc8: Share the HTTP failure handling (non-2xx answers, rejected fetches, send-error mapping) in one internal module instead of three copies. No behaviour change.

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

- d4f0bc5: Report `capabilities.maxMessageChars` from the splitter's limit. IRC leaves it undefined because its limit is in bytes. None of these adapters produces thread events, so `threads` stays `false`.

## 0.1.1

### Patch Changes

- bca7cfd: Raise the `loopzero-gateway` peer floor to the core version that ships the APIs this adapter imports, so npm no longer installs it next to a core it cannot load.

## 0.1.0

### Minor Changes

- 6555723: Add `loopzero-gateway-zalo`, a Zalo Official Account adapter.

  `ZaloAdapter` verifies the OA webhook signature (`handleWebhook`), turns `user_send_text` events
  into messages and replies through the OA customer-service message API, splitting a reply over 2000
  characters. Requires `loopzero-gateway` 0.12.0 or later. Not yet run against a live OA.
