# loopzero-gateway-feishu-lark

## 0.3.0

### Minor Changes

- 83cf114: The oldest supported Node is 22.19. It was 22.12.

## 0.2.0

### Minor Changes

- 414ebff: Deliver an inbound audio message with empty text and `event.audio`. The bytes are read on demand from "Obtain resource files in messages" (`GET /open-apis/im/v1/messages/{message_id}/resources/{file_key}?type=file`) on the app's own open platform host with a tenant access token, which the default transport fetches through the SDK and keeps until five minutes before it expires. Reads stop at 20 MiB and 30 s, `durationSeconds` comes from the content's `duration`, and a failed read rejects with `InboundAudioReadError`, never naming the token. `LarkTransport` gains an optional `downloadResource`; a transport without it skips audio as before, and `createLarkTransport` takes an optional `fetch` as its third argument. The `loopzero-gateway` peer floor is now 0.2.0.

## 0.2.0

### Minor Changes

- 60fb3ae: Export `buzzChannel`, `clickclackChannel` and `feishuLarkChannel`: channel descriptors with env bindings for `createChannels` and `configFromEnv`.

## 0.1.1

### Patch Changes

- bca7cfd: Raise the `loopzero-gateway` peer floor to the core version that ships the APIs this adapter imports, so npm no longer installs it next to a core it cannot load.

## 0.1.0

### Minor Changes

- 67e0b78: Add `loopzero-gateway-feishu-lark`, a Feishu / Lark adapter.

  `loopzero-gateway-feishu-lark` (first release) exports `FeishuLarkAdapter`, which receives
  `im.message.receive_v1` text messages over the open platform SDK's long connection and replies with
  `im.message.create` or `im.message.reply`, on Feishu or on Lark (`domain`). `connect()` proves the
  App ID and Secret with a tenant token and waits for the connection to come up; a redelivered event
  is answered once. The SDK keeps its own reconnect. `@larksuiteoapi/node-sdk` is an optional peer,
  and `loopzero-gateway` 0.12.0 or later is required. Not yet run against a live app.

### Patch Changes

- acc8f25: Refuse an outbound that carries images with `attachments_unsupported`, making no platform call,
  instead of sending its text and dropping the images. The same refusal answers an outbound with
  attachments on every adapter that sends text only.
