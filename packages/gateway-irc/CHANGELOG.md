# loopzero-gateway-irc

## 0.2.0

### Minor Changes

- 83cf114: The oldest supported Node is 22.19. It was 22.12.

## 0.3.0

### Minor Changes

- 35d9d91: Export a `ChannelDescriptor` with environment variable bindings: `ircChannel`, `nextcloudTalkChannel` and `nostrChannel`, for use with `createChannels` and `configFromEnv`. The `loopzero-gateway` peer floor is `>=0.23.0`, the release that adds the `readNumber`, `readList` and `readBooleanString` readers the descriptors call.

### Patch Changes

- fc94485: The email, IRC, Matrix, Nextcloud Talk and Signal channel descriptors build their configuration fields with the shared `field` helper, and email and Matrix read their env-string numbers and booleans through one shared reader instead of two copies. The descriptors and the values they accept are unchanged.

## 0.2.0

### Minor Changes

- d4f0bc5: Report `capabilities.maxMessageChars` from the splitter's limit. IRC leaves it undefined because its limit is in bytes. None of these adapters produces thread events, so `threads` stays `false`.

## 0.1.0

### Minor Changes

- 2457568: Add `loopzero-gateway-irc`, an IRC adapter.

  `loopzero-gateway-irc` (first release) exports `IrcAdapter`, which speaks the IRC line protocol
  itself over `node:tls` (port 6697 by default) or `node:net`. `connect()` sends `PASS` when a
  server password is set, negotiates SASL PLAIN when `saslPassword` is set (ending with `CAP END`
  after numeric 903), retries a nick in use with `_` up to 3 times, joins every channel and returns
  `true` once each join is confirmed. It returns `false`, never a throw, on `ERROR`, 464, 465, a
  SASL failure, a refused join, a closed socket or when `connectTimeoutMs` passes first. A
  `connect()` made while another is registering shares its answer; after a `disconnect()` the
  pending one answers `false` and the next `connect()` opens a fresh connection. `PING` is
  answered with `PONG`. A `PRIVMSG` from another nick becomes an `IrcMessageEvent`; `/me` arrives as
  its text with `irc.action` true, other CTCP requests and the adapter's own messages are dropped.
  `sendMessage` sends one `PRIVMSG` per line and cuts a long line so each command fits 512 bytes
  with 100 bytes left for the relay prefix, never inside a UTF-8 character; `splitForIrc` is
  exported. A send answers once the socket has taken the write, and returns `irc_write_error` when
  the socket refuses it (EPIPE on a half-closed connection). A send returns no `messageId`, since
  baseline IRC has none. The package has no runtime
  dependencies and requires `loopzero-gateway` 0.12.0 or later, the first version with the `irc`
  key.

### Patch Changes

- e890905: Refuse an outbound that carries images with `attachments_unsupported`, making no platform call,
  instead of sending its text and dropping the images. The same refusal answers an outbound with
  attachments on every adapter that sends text only.
