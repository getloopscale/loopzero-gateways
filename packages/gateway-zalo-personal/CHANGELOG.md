# loopzero-gateway-zalo-personal

## 0.3.0

### Minor Changes

- 83cf114: The oldest supported Node is 22.19. It was 22.12.

## 0.2.0

### Minor Changes

- 414ebff: Deliver an inbound voice message (zca-js `msgType` `chat.voice`) with empty text and `event.audio`, typed `audio/mp4`. The recording is read on demand from the `href` zca-js reports, over HTTPS only and with no credential, up to 20 MiB within 30 s, and a failed read rejects with `InboundAudioReadError` naming a reason code, never the URL. Zalo reports no duration, so `durationSeconds` is 0. The `loopzero-gateway` peer floor is now 0.2.0.

## 0.3.1

### Patch Changes

- 1758ec9: Replace the hand-written bounded dedup sets with `SeenIds` from `loopzero-gateway`; behavior is unchanged.

## 0.3.0

### Minor Changes

- 4107ff7: Export `synologyChatChannel`, `twitchChannel` and `zaloPersonalChannel`: `ChannelDescriptor`s with env bindings for `createChannels` and `configFromEnv`. Requires `loopzero-gateway >=0.22.0`.

## 0.2.0

### Minor Changes

- d4f0bc5: Report `capabilities.maxMessageChars` from the splitter's limit. IRC leaves it undefined because its limit is in bytes. None of these adapters produces thread events, so `threads` stays `false`.

## 0.1.1

### Patch Changes

- bca7cfd: Raise the `loopzero-gateway` peer floor to the core version that ships the APIs this adapter imports, so npm no longer installs it next to a core it cannot load.

## 0.1.0

### Minor Changes

- baadf93: Add `loopzero-gateway-zalo-personal`, a Zalo Personal adapter.

  `loopzero-gateway-zalo-personal` (first release) exports `ZaloPersonalAdapter`, which logs in to a
  personal Zalo account with a saved web session through the unofficial `zca-js` library (installed by
  the consumer, imported on `connect()`), turns direct and group text messages into events and sends
  replies, splitting one over 2000 characters into messages sent in order (`splitForZaloPersonal` is
  exported). It requires `loopzero-gateway` 0.12.0 or later. Not yet run against a live account.
