# Changelog

## 0.7.3

### Patch Changes

- This file no longer shows a real phone number and WhatsApp account id as examples. They are in the package from 0.1.0 to 0.7.2. The code did not change.

## 0.7.2

### Patch Changes

- A link and a fenced block no longer reach a chat as Markdown. Where the platform does not render them, a web link becomes its text with the address in parentheses, a link with a label on Slack, and a fenced block loses its language on WhatsApp and Slack and its fences everywhere else. The code inside is unchanged.

## 0.7.1

### Patch Changes

- 6b63c1b: The published `.d.ts` and `.d.cts` keep every import their declarations use, straight from the build. A module header tagged `@internal` was attached by TypeScript to the `import` below it, so `stripInternal` dropped that import and five packages named types they never imported. The package descriptions no longer cite internal decision ids.

## 0.7.0

### Minor Changes

- 25e4edd: Send cards. `OutboundMessage.card` takes a title and sections of text, fields, metric, table, image or link, and each platform draws it in its own layout: Block Kit on Slack, an Adaptive Card on Teams, embeds on Discord and HTML on Telegram. A platform without cards refuses one with `cards_unsupported`, and a card over a platform's limits is refused with `invalid_card` and the list of problems, before anything is sent. `renderCardTool` in `loopzero-gateway-agent` gives the model a tool to send one ([#18](https://github.com/getloopscale/loopzero-gateways/issues/18)). The four adapters and `loopzero-gateway-agent` now need `loopzero-gateway` 0.7.0 or later.
- The oldest supported Node is 22.19. It was 22.12.

## 0.6.0

### Minor Changes

- 0b49e01: Add `DeliveryLedger`, a record of which inbound deliveries were already handled, with an in-memory default from `createMemoryDeliveryLedger`. `createTrigger` takes it as `deliveries` (with `deliveryTtlMs`) and `RaftAdapter` as `wakes`, so a durable ledger shared across restarts makes a sender's retry run once (#14). `loopzero-gateway-agent` and `loopzero-gateway-raft` now need `loopzero-gateway` 0.6.0 or later.

## 0.5.0

### Minor Changes

- a01f725: `Outbox` and `deliverQueued` send a reply through a job queue. `outbox.send(request, { key })` writes the message as a job under that key, kept for 7 days, with one channel's messages queued behind each other; the job calls `deliverQueued(router, input)`. A failure a retry may fix throws `DeliveryRetryLaterError`, carrying a 429's `retryAfterMs` as `retryAfterSeconds`, and any other refusal throws `DeliveryRefusedError`, marked `nonRetryable`. `minIntervalMs` keeps the channel busy after a send, so messages to it are paced. The queue is anything shaped like loopzero's `JobBackend.enqueue`; this package does not depend on loopzero.

## 0.4.0

### Minor Changes

- 9edaf98: Add video attachments. `OutboundAttachment` gains the `video` kind (a `mediaType`, the bytes and an optional `filename`), for a clip the chat plays in place rather than a file to download. `ctx.reply` and `DeliveryRouter.send` refuse a video with `attachments_unsupported` before calling an adapter whose `capabilities.attachments` does not list `"video"`, so an adapter written before the kind existed never receives one; a caller can send the same bytes again as a `file`. An adapter that switches exhaustively on `OutboundAttachment["kind"]` has a new case to handle.

## 0.3.0

### Minor Changes

- 02084a8: Add `ProgressChecklist` and `ctx.checklist()`: the steps of a long task shown as one message edited in place (pending, running, done, failed, skipped). Edits are paced by the adapter's `streamingPreview.minUpdateIntervalMs`, coalesced to the latest state, and delayed by `retryAfterMs` after a `rate_limit`; `finish("done" | "failed" | "cancelled")` marks the running steps and takes the buttons off. `showAfterMs` keeps a quick task from showing a list, and the oldest finished steps fold into one line when the list would not fit. On an adapter that cannot edit nothing is sent. `GatewayRunner` sends the list as a reply to the triggering message and finishes a list the handler left open, `done` when it returned and `failed` when it threw. Also exports `renderChecklist` and `inboundMessageId`, the platform's id of an inbound message.

## 0.2.0

### Minor Changes

- 31c4c2d: Add file attachments. `OutboundAttachment` gains the `file` kind (`OutboundFileAttachment`: a required `filename`, a `mediaType`, and `data` as bytes or an `OutboundFileSource` such as a `Blob` or `fs.openAsBlob(path)`). An adapter declares the files it sends with the optional `fileUpload` member (`FileUploadCapability`: `maxBytes` and an optional `mediaTypes` list), reported as `capabilities.files`, and `capabilities.attachments` lists `"file"` exactly when it is declared. `ctx.reply` and `DeliveryRouter.send` refuse a file before calling the adapter when it declares no `fileUpload` (`attachments_unsupported`) or the file is over its limit (`attachment_too_large`), so an adapter written before files existed never receives one; images and audio pass as before. New helpers `refuseFileAttachment`, `readFileAttachment` (bounded read of a source), `fileAttachmentSize` and `mediaTypeAccepted`; `SendErrorCode` gains `invalid_attachment` and `attachment_too_large`. Inbound events gain the optional `files` list of `InboundFile`, documents read on demand like `images`. An adapter that switches exhaustively on `OutboundAttachment["kind"]` has a new case to handle.
- 414ebff: Add `deferInboundAudio`, the read behind `event.audio` for adapters that receive audio as an attachment. It sends nothing until `audio.read()` is called, stops at 20 MiB (checked against the reported size before any request and counted while the body streams) and at a 30 s deadline over headers and body, and returns the same bytes on later calls. A failed read rejects with `InboundAudioReadError`, whose `reason` is a code such as `too_large`, `timeout` or `download_status_403` and whose message never carries the URL or the `fetch` error. `isAudioMediaType` tells an `audio/*` media type apart.
- 414ebff: Send rows of buttons with a message. `OutboundMessage.buttons`, `ctx.reply(text, { buttons })`, `DeliveryRequest.buttons` and `HookDecision.buttons` carry `OutboundButtonRows`, whose actions are `url`, `callback` or `web_app`. An adapter declares what it renders as `capabilities.buttons` (`ButtonCapability`: the action kinds and any documented limits); `GatewayRunner` and `DeliveryRouter` refuse anything else before `sendMessage`, as `buttons_unsupported` or `invalid_buttons`, so a button is never dropped in silence. `refuseUnsupportedButtons(adapter, out)` runs the same check for a direct caller. A blocking hook's auto reply that the adapter refuses is now also written to stderr as `auto-reply refused: <code>: <message>` (#4).
- fd8af16: Add `ctx.stream()` and `StreamingReply` for streaming previews (OC-49). On an adapter that declares the new `streamingPreview` capability, a reply that is still arriving shows as a message edited in place, paced to the adapter's minimum interval and split at its length limit; the preview ends as the final message. Adapters without the capability send the reply once at `finish()`, as `ctx.reply` does. Also adds `splitFirstChunk`, the `StreamingPreviewCapability` type, and the optional `slack.command` field on `SlackMessageEvent` for slash commands (OC-3). `GatewayContext` gains a required `stream` member: a context built by hand, as in a test, has to supply it.
- 414ebff: `WeixinAdapterBase` gains a protected `deferVoice(fields)`, which turns a WeChat or WeCom voice message into `event.audio` read from `cgi-bin/media/get` with the adapter's access token only when read, and an optional `mediaFetch` in `WeixinAdapterConfig` (type `WeixinMediaFetch`) for the download. A JSON or text answer from the media call rejects with reason `media_error_<errcode>` instead of being read as audio, and a token that cannot be had rejects with `token_unavailable`.

## 0.1.1

### Minor Changes

- An inbound event may carry `images`, a list of the new `InboundImage`: media type, optional size and file name, and a `read()` that fetches the bytes on its first call. Nothing is downloaded until `read()` is called.

## 0.33.0

### Minor Changes

- d4c45f8: Widen the `loopzero-sdk` peer range to `>=4.62.0 <16` so `loopzero-host` installs with sdk 13 and 15. The gateway's tests and typecheck now run against `loopzero-sdk@15.0.0` and pass without source changes.

## 0.32.0

### Minor Changes

- c0a55b8: `MessageEvent` gains an optional `addressed` flag, set by these adapters on group and thread events whether or not `requireMention` is on, and `loopzero-gateway` adds `groupActivationHook({ mode, modeFor? })`, which blocks unaddressed group messages per chat.

## 0.31.0

### Minor Changes

- d7f5803: `configFromEnv` takes `{ prefix, rename, require, enabledBy }` (a string prefix still works), and a descriptor's `create(config, deps)` receives runtime dependencies from `ChannelEntry.deps`. The X descriptor reads `credentialStore`; the WhatsApp baileys variant reads `onQr` and `connectTimeoutMs`.

## 0.30.0

### Minor Changes

- 9dba293: `createAccessPolicyHook` takes an optional `messages` option (`pairingCode`, `invalidCode`, `failedSave`, `paired`, `pairingOff`) so an app can keep its own reply texts. Each entry defaults to the current wording.

## 0.29.0

### Minor Changes

- 4defb5a: `InboundAudio` is read on demand: `data` is replaced by `read(): Promise<Uint8Array>` and an optional `size`. The Telegram adapter downloads a voice note on the first `read()`, so a `pre_inbound` hook that blocks the message causes no download. `withMediaUnderstanding` reads the audio only when a transcriber is configured.
- 3bf9133: `reconnect: { retryFalse: true }` retries an adapter whose `connect()` answers `false`. A connect the runner abandoned (`connectTimeoutMs`) that rejects later is reported once through `onAdapterState` as `failed`. `runner.connected` is now a method, `runner.connected()`, returning the started adapters (it was a getter returning a set of platform names).
- dde3a3f: `scopedStrategy` accepts `keys` to override the `main` and linked-peer session keys, so apps with stored sessions can adopt it.

## 0.28.1

### Patch Changes

- 6d42c80: Widen the `loopzero-sdk` peer range to `>=4.62.0 <10` so npm admits SDK 6, 7, 8 and 9.

## 0.28.0

### Minor Changes

- 483b5d9: Add `JsonRpcLineClient`, `RpcOutcome`, `RpcNotification` and `JsonRpcChild`: a line-framed JSON-RPC client for a child process, keeping the error `data` member.
- 6ac37d3: Export `refuseUnsupportedAttachments` and add a protected `refuseAttachments` helper on `BasePlatformAdapter`, so an adapter no longer needs its own copy of the attachment refusal.
- e1f837c: Add `reportDiagnostic(tag, message, options?)` and `ReportDiagnosticOptions`: one place that redacts a diagnostic line and writes `[tag] message` to stderr. Every diagnostic line in core now goes through it, so a handler error that echoes a token is redacted in `BasePlatformAdapter.runHandler` and the Weixin connect failure too.
- c2e7954: Export `verifyHmac`, `verifyDigest`, `safeEqualString` and `DigestEncoding` for webhook signature checks, with secret rotation and constant-time comparison.

### Patch Changes

- 6f73151: Remove the two package-local copies of the line-framed JSON-RPC client: `gateway-signal` and `gateway-imessage` now use the one `JsonRpcLineClient` exported by `loopzero-gateway`, so a single implementation exists. Raises their `loopzero-gateway` peer floor to `>=0.27.0`, the first core release that exports it.
- 03c3a2c: Use the core `JsonRpcLineClient` instead of a local copy, and raise the `loopzero-gateway` peer floor to 0.27.0.
- 776b2a8: `splitKeepingRows` decides whether a straddled table row fits a part by reading only that row, instead of walking `partLimit` units from the row's start first. With `unit: "codepoint"` that walk cost as much again as the cut itself on every part a row straddled, which put `gateway-nextcloud-talk`'s `splitForTalk` at 1.55x to 1.7x of the plain cut on a 1,000,000-character table in CI, past its 1.5x budget. The parts are the same.

## 0.27.0

### Minor Changes

- e3bf8c9: Add `jwksKeySet`, `decodeJwt` and `verifyRs256Jwt`: a JWKS key-set cache (max-age, shared in-flight read, unknown-kid refetch floor, stale-while-revalidate) and RS256 JWT signature verification for adapters whose platform signs requests with a JWT.

### Patch Changes

- 8585427: README status lines say "0.x, pre-1.0" instead of a hard-coded version.

## 0.26.0

### Minor Changes

- f357dab: Export `ReconnectBackoff` and `ReconnectBackoffOptions` so adapters that hold a long-lived connection can share the runner's reconnect backoff, including a reset after a stable connection. `GatewayRunner` now uses it for its own retries.
- 770b67f: Type `SendResult.error` as `SendError` with shared `SendErrorCode` values, `retryAfterMs` and `platformCode`, and add `sendErrorFromHttp` to map an HTTP status to a `SendResult`.
- d7dbc27: `splitKeepingRows` takes an optional `{ unit: "utf16" | "codepoint" }` so `partLimit` can be measured in code points. `SplitKeepingRowsOptions` is exported.
- 28d3dd5: Add `createTokenCache` for expiring access tokens with one shared refresh, and use it in `WeixinAdapterBase`.

## 0.25.0

### Minor Changes

- a0b59f4: `ChannelWebhook.verify` may return a `Promise<boolean>`, and `createWebhookHandler` awaits it.

  `ChannelWebhook.precheck` answers a request from its method, URL and headers before the body is read.

## 0.24.0

### Minor Changes

- 35d9d91: `channelConfigReaders` gains `readNumber` (a number or a digit string), `readBooleanString` (a boolean or `"true"`/`"false"`) and `readList` (an array or a comma-separated string), the string forms `configFromEnv` yields.

## 0.22.1

### Patch Changes

- b28c508: Raise the `loopzero-sdk` peer floor from `2.18.0` to `4.62.0`: `loopzero-sdk@2.18.0` publishes declarations that reference names it never defines, so a consumer at the old floor failed declaration checking (#584).

## 0.22.0

### Minor Changes

- 963a0ff: `loopzero-gateway` exports `channelConfigReaders(prefix)`, the config readers (`invalid`, `isAbsent`, `readString`, `requiredString`, `readBoolean`, `readFunction`) that channel packages each copied. `loopzero-gateway-line` uses them and raises its `loopzero-gateway` peer floor to `>=0.21.0`.
- 4e7c21b: Add `CredentialStore` and `createFileCredentialStore` to `loopzero-gateway`, and `credentialStore` / `credentialKey` to `XAdapterOptions` so a rotated X refresh token survives a restart.
- a12e04c: Raise the `loopzero-gateway` peer floor of `loopzero-gateway-x` to 0.20.0 and bump the workspace `loopzero-gateway` version to match.

### Patch Changes

- 6c60bb6: Tidy the `configFromEnv` internals and cover more edge cases in its tests. No behaviour change.
- 2c0f560: `createChannels` now builds the environment variable names in its missing-config rejections with the same internal `envVarName` helper as `configFromEnv`, so both report the same full names.
- 8b46fb4: `createChannels` names the missing environment variable (with the optional `ChannelEntry.envPrefix`) instead of the config key in `missing_required_config` rejections.

## 0.21.0

### Minor Changes

- 6cad27f: Add `scopedStrategy` with four DM scopes (`main`, `per-peer`, `per-channel-peer`, `per-account-channel-peer`), peer links, an account label and a group scope.

### Patch Changes

- 9b4ca9f: `createChannels` rejections for missing required config now name each field's environment variable; pass `envPrefix` on a `ChannelEntry` to match the prefix given to `configFromEnv`.

## 0.20.0

### Minor Changes

- 80bbb11: Add `createAccessPolicyHook`, `createFilePairingStore` and `senderKey`: a `pre_inbound` hook that lets owners, paired and allowlisted senders through on platforms that authenticate the sender, applies a DM policy (`pairing`, `allowlist`, `open`, `disabled`) to strangers, and rate limits refusals.
- 295d6fa: Add `configFromEnv` and `selectVariant`: bind channel config fields to environment variables (`ChannelConfigField.env`), collect secret values for log masking, and pick a descriptor variant.

## 0.19.0

### Minor Changes

- 9c832b2: Add `AdapterCapabilities` and `BasePlatformAdapter.capabilities` (edit, attachment kinds, typing, reactions, threads, max length), derived by default. Telegram reports `image` and `audio` attachments.
- 6a80cc5: Add `createAgentBindings` and `bindingStrategy`: rule-based choice of agent by platform, account and peer, with session keys prefixed by the bound agent.
- 8e54100: Add `parseChatCommand`, `commandHook` and `helpText`: one `pre_inbound` hook that strips a leading mention and `@bot` suffix, matches commands exactly and answers `/help`.
- 362e4ef: Add `createWebhookHandler`, a Fetch handler that routes every webhook channel, and `statusForDeliver`. `ChannelWebhook` gains optional `methods` and `handle`, and `WebhookRequest` gains `method` and `url`.
- 9f21ff7: `GatewayRunner` gains `connectTimeoutMs`, `onAdapterState` and `secrets` options (under `connectFailure: "isolate"`), an `adapter(platform)` lookup, a live `connected` set, and an exported `maskSecrets` helper and `AdapterState` type.
- 56bb1d8: Declare whether a channel's sender id is authenticated with `senderIdentity`.

### Patch Changes

- e2a6da8: The cross-adapter lint tests no longer count `gateway-agent`, which bridges an agent to adapters and is not a platform adapter.

## 0.18.0

### Minor Changes

- 58aadd0: Add `withMediaUnderstanding`, a handler wrapper that folds a voice note's transcript into the turn text, naming any attachment it could not understand.

## 0.17.0

### Minor Changes

- 6329554: `rawBodyCapture` now refuses a body over 1 MiB with 413 when `maxBytes` is not given. The default is exported as `DEFAULT_WEBHOOK_MAX_BYTES`; pass `maxBytes: Number.POSITIVE_INFINITY` for no limit.

## 0.16.1

### Patch Changes

- f8ba934: Fix `defaultStrategy` giving two different senders the same session key. Ids that differed only by `-` versus `_` (sender, channel or topic) collided. Ids are now escaped (`_` to `__`, `-` to `_d`), so distinct ids always give distinct keys. Note: the session key of any existing session whose id contains `_` or `-` changes, so consumers with stored sessions may need a one-time migration.

## 0.16.0

### Minor Changes

- 6178f72: Make `qq` a first-party platform.

  `loopzero-gateway` gains the `qq` key in `PlatformEventRegistry`, the `QQMessageEvent` type and a
  `channelRendering` row (`plain`, markers removed). `PlatformName` grows by one member. Code that
  lists every platform in a `Record<PlatformName, …>` or in a switch with a `never` default must add
  it.

- 971efb1: Make `x` a first-party platform.

  `loopzero-gateway` gains the `x` key in `PlatformEventRegistry`, the `XMessageEvent` and
  `XThreadTweet` types and a `channelRendering` row (`plain`, markers removed). `PlatformName` grows
  by one member. Code that lists every platform in a `Record<PlatformName, …>` or in a switch with a
  `never` default must add it.

### Patch Changes

- c6ee490: Restructure the QQ adapter and write the credential-shape and platform tables as rows, so they no longer repeat the same structure entry after entry. Behaviour and exports are unchanged.

## 0.15.0

### Minor Changes

- 00af16f: `BasePlatformAdapter` gains `react(channelId, messageId, emoji)`, which adds an emoji reaction to an inbound message. The default resolves `react_unsupported`; the Discord, Slack, Telegram and Matrix adapters implement it.
- db894a4: Make `raft` a first-party platform.

  `loopzero-gateway` gains the `raft` key in `PlatformEventRegistry`, the `RaftMessageEvent` type
  and a `channelRendering` row (`plain`, markers removed). `PlatformName` grows by one member. Code
  that lists every platform in a `Record<PlatformName, …>` or in a switch with a `never` default must
  add it.

- 3efe7e7: Make `wechat` a first-party platform.

  `loopzero-gateway` gains the `wechat` key in `PlatformEventRegistry`, the `WeChatMessageEvent` type
  and a `channelRendering` row (`plain`, markers removed). `PlatformName` grows by one member. Code
  that lists every platform in a `Record<PlatformName, …>` or in a switch with a `never` default must
  add it.

- 5980e00: Make `wecom` a first-party platform.

  `loopzero-gateway` gains the `wecom` key in `PlatformEventRegistry`, the `WeComMessageEvent` type
  and a `channelRendering` row (`plain`, markers removed). `PlatformName` grows by one member. Code
  that lists every platform in a `Record<PlatformName, …>` or in a switch with a `never` default must
  add it.

- d7ed3ab: Make `yuanbao` a first-party platform.

  `loopzero-gateway` gains the `yuanbao` key in `PlatformEventRegistry`, the `YuanbaoMessageEvent`
  type and a `channelRendering` row (`plain`, markers removed). `PlatformName` grows by one member.
  Code that lists every platform in a `Record<PlatformName, …>` or in a switch with a `never`
  default must add it.

- 6555723: Make `zalo` a first-party platform.

  `loopzero-gateway` gains the `zalo` key in `PlatformEventRegistry`, the `ZaloMessageEvent` type and
  a `channelRendering` row (`plain`, markers removed). `PlatformName` grows by one member. Code that
  lists every platform in a `Record<PlatformName, …>` or in a switch with a `never` default must add
  it.

- 00733b8: `loopzero-gateway` exports `WeixinAdapterBase` and `parseFlatXml`: the token, send and dispatch flow and the XML reader that the WeChat and WeCom adapters used to carry a copy each. The WeChat and WeCom adapters now extend the base.

### Patch Changes

- bac158b: Keep the outbound checks and the inbound handler wiring in `BasePlatformAdapter`.

  `BasePlatformAdapter` gains protected `refuseUnsendable`, `outboundText`, `subscribe`, `deliverInbound`
  and `dispatchOnce`, so the `empty_text`, `not_connected` and `invalid_channel` checks, the
  markdown translation, the handler slot and the dedup-then-dispatch step exist once instead of in
  the adapters. Every adapter answers the same codes and messages as before.

## 0.14.0

### Minor Changes

- 458c34c: Wire channels from descriptors, and keep the channels that connect when another cannot.

  `loopzero-gateway` exports `createChannels` and the types `ChannelDescriptor`,
  `ChannelConfigField`, `ChannelWebhook`, `WebhookRequest`, `IngestResult`, `ChannelEntry`,
  `ChannelRejection` and `CreateChannelsResult`. `createChannels(entries)` builds an adapter per
  entry and returns `{ adapters, rejected }`: an entry whose required field is absent, `null` or
  `""` is rejected with a `GatewayConfigurationError` coded `missing_required_config` naming the
  keys, and a configuration error thrown by the descriptor's `create` is rejected the same way. Any
  other error propagates. It connects nothing and makes no network call.

  `GatewayRunner` accepts `connectFailure: "rollback" | "isolate"` (exported as `ConnectFailure`),
  and `StartResult` is exported.
  The default, `"rollback"`, is unchanged: one failed connect disconnects the adapters that did
  connect and rejects `start()`. Under `"isolate"`, `start()` connects every adapter, wires inbound
  only for the ones that connected, and reports the rest with a redacted reason.

  `start()` now resolves a `StartResult` (`{ connected, failed }`) instead of `void`, under both
  values. This is a type change: code that awaits `start()` and ignores the value is unaffected,
  but a structural type declaring `start(): Promise<void>` that a `GatewayRunner` is assigned to
  fails with TS2322, and a subclass overriding `start()` with that signature fails with TS2416.

  `loopzero-gateway-telegram` exports `telegramChannel`, a socket channel whose config has a
  required, secret `token` and an optional `allowedUsers`, and a `ConfigurationError` (a
  `GatewayConfigurationError` with the `gateway-telegram` prefix). Called directly,
  `telegramChannel.create` refuses a token that is not a string or is empty, and an `allowedUsers`
  that is not an array of strings; through `createChannels`, an absent or empty token is rejected
  first, as `missing_required_config`.

  `loopzero-gateway-line` exports `lineChannel`, a webhook channel whose `webhook.verify` checks the
  `x-line-signature` header against the raw body and whose `webhook.ingest` dispatches a verified
  payload through `dispatchWebhookBody`, so a reply uses the cached reply token, or answers
  `"malformed"` without dispatching. It answers `"no_handler"` (a member of `IngestResult`) when the
  payload holds a text message for the handler and none is subscribed: before the runner started,
  after it stopped, or when LINE's connect failed under `"isolate"`. Before, such a request answered
  `"delivered"`, a route acknowledged it, and LINE did not redeliver the lost message.
  `lineChannel.create` checks field types before the adapter's constructor.

  `LineAdapter.dispatchWebhookBody` now resolves `"ok" | "no_handler"` instead of `void`. It answers
  `"no_handler"`, dispatching nothing and caching no reply token, for a batch holding a text message
  that passes the mention guard while no handler is subscribed; an empty or follow-only batch still
  answers `"ok"`. It reads the handler once per batch, so a handler that unsubscribes while handling
  one event still receives the rest of the batch. Code that ignores the value is unaffected; a
  subclass overriding the method with `Promise<void>` fails with TS2416. `createWebhookServer` is
  unchanged and still answers 200 before it dispatches.

  Both descriptors are typed locally and import nothing `loopzero-gateway` 0.9.0 lacks, so the peer
  range stays `>=0.9.0 <1.0.0`.

- e009dc3: Pair each platform with the rendering `ChatPresenter` needs.

  `loopzero-gateway` exports `channelRendering(platform)` and the type `ChannelRendering`, a
  `{ translate, format }` pair to spread into `loopzero-presenter`'s `ChatPresenter` options.
  whatsapp and slack get single-character emphasis (`*bold*`, `_italic_`, `~strike~`), discord,
  mattermost and teams keep markdown, and telegram, matrix, email, line and sms get the four inline
  markers removed with `format: "plain"`. Before this, the presenter's defaults put `**bold**` on
  the wire as characters on matrix and email, and handed telegram and slack a bold spelled for
  another dialect.

  Only bold, italic, strikethrough and inline code are translated. Headings, links, lists and block
  quotes pass through, and fenced code blocks are not handled yet: the inline-code rule rewrites
  their backticks. A platform the table does not know throws a `RangeError`. `toDialect` is
  unchanged, and `loopzero-gateway` still does not depend on `loopzero-presenter`.

- 67e0b78: Make `nostr`, `feishu_lark`, `synology_chat`, `tlon_urbit` and `twitch` first-party platforms.

  `loopzero-gateway` gains the five keys in `PlatformEventRegistry`, the `NostrMessageEvent`,
  `FeishuLarkMessageEvent`, `SynologyChatMessageEvent`, `TlonUrbitMessageEvent` and
  `TwitchMessageEvent` types, and a `channelRendering` row for each (`plain`, markers removed).
  `PlatformName` grows by five members. Code that lists every platform in a
  `Record<PlatformName, …>` or in a switch with a `never` default must add the five, and a package
  that registered one of these keys through module augmentation now collides with the first-party
  one (TS2717) and should drop it. The ten event types added since 0.11.0 are now declared in one
  module beside the registry; every name is still exported from the package entry as before.

- 3f1788d: Send an image from a gateway handler, and refuse it wherever a platform cannot show one.

  `loopzero-gateway` exports `OutboundAttachment` (`kind: "image"`, `mediaType`, `data`, optional
  `filename`). `OutboundMessage` gains an optional `attachments` list, `ctx.reply(text, { attachments })`
  carries it to the adapter (an empty list is left out), and `BasePlatformAdapter` declares
  `supportsAttachments`, `false` by default. `DeliveryRouter.send` takes the same `attachments`
  field. The runner and the router refuse an outbound carrying attachments as
  `attachments_unsupported`, with no `sendMessage` call, when the adapter does not declare
  `supportsAttachments`.

  `loopzero-gateway-telegram` reports `supportsAttachments: true` and sends each image through
  `sendPhoto`, the text as the first photo's caption up to 1024 UTF-16 units and after the photos
  when longer. A non-image kind is refused as `attachments_unsupported`; a missing image, more
  than 10 images or an image over 10 MiB as `invalid_attachment`; all with no request.

  Every other adapter, and every adapter's `editMessage`, refuses an outbound carrying attachments
  with `attachments_unsupported` and makes no platform call, instead of sending the text and
  dropping the image.

  The runner's auto-reply to a blocking `pre_inbound` hook no longer discards a `sendMessage` that
  throws: the error reaches the `on_error` hooks with the event and is written to stderr, redacted,
  as a handler error is. Dispatch still does not throw.

- 782e448: Carry voice in both directions. The inbound event gains an optional `audio` field, an
  `InboundAudio` with the voice note's bytes, media type and duration in seconds, and
  `OutboundAttachment` gains an `audio` member beside `image`. The Telegram adapter reads a polled
  voice note through `getFile` and a download bounded at 20 MiB and 30 seconds, delivering the
  message without `audio` and one stderr line when it cannot, and sends an audio attachment through
  `sendVoice` with the reply text as its caption. Every other adapter refuses audio as it refuses an
  image. Code that switches exhaustively on `OutboundAttachment["kind"]` gains a case.
- 48b1b04: Make `buzz` a first-party platform.

  `loopzero-gateway` gains the `buzz` key in `PlatformEventRegistry`, the `BuzzMessageEvent`
  type and a `channelRendering` row (`plain`, markers removed). `PlatformName` grows by one member.
  Code that lists every platform in a `Record<PlatformName, …>` or in a switch with a `never` default
  must add it.

- 1b27d5d: Make `clickclack` a first-party platform.

  `loopzero-gateway` gains the `clickclack` key in `PlatformEventRegistry`, the `ClickClackMessageEvent`
  type and a `channelRendering` row (`plain`, markers removed). `PlatformName` grows by one member.
  Code that lists every platform in a `Record<PlatformName, …>` or in a switch with a `never` default
  must add it.

- baadf93: Make `zalo_personal` a first-party platform.

  `loopzero-gateway` gains the `zalo_personal` key in `PlatformEventRegistry`, the
  `ZaloPersonalMessageEvent` type and a `channelRendering` row (`plain`, markers removed).
  `PlatformName` grows by one member. Code that lists every platform in a `Record<PlatformName, …>`
  or in a switch with a `never` default must add it.

- e980fb8: `loopzero-gateway` exports `SeenIds` (a bounded set of delivered ids) and `splitKeepingRows` (a
  grapheme-safe split that keeps Markdown table rows whole). The SMS and LINE adapters import
  `splitKeepingRows` instead of carrying copies; their peer floor is now `>=0.13.0`.
- 17c0713: Keep Markdown table rows whole when Discord, Slack, Teams, Telegram, WhatsApp and Mattermost split a long reply. A cut that fell inside a table row now moves back to the start of that row when the row fits in a part, so each row reaches the platform byte-identical. `chunkText` gains the opt-in `keepTableRows` option; text with no table row splits into the same chunks as before.

### Patch Changes

- e9be726: Keep Markdown table rows intact through translation and splitting.

  `channelRendering(platform).translate` and `toDialect` now rewrite a table row (a line whose first
  non-blank character is `|`) one cell at a time. Before, an emphasis span could open in one cell
  and close in the next, so `| 2 x *a | b* y |` lost both stars on the ten platforms that rewrite
  markers. Text where no span crosses a row's pipe translates exactly as before. A lone `\r` counts
  as a line ending, as in GFM. Inline code that holds an unescaped pipe inside a row is split at
  that pipe, as GFM splits the cell, so its backticks no longer pair and the platforms that strip
  markers now keep them.

  `splitForLine` and `splitForSMS` no longer cut a table row in two at a part
  boundary. When a cut would fall inside a row that fits in one part, the part ends before that row
  and the row starts the next part. A row longer than a part is still cut by length. Every
  character is kept, and every part stays within its limit (with the `(i/N) ` prefix counted on
  SMS, whose numbering follows the new part count) except a single grapheme longer than the limit,
  which is emitted whole as its own part, as before. Text with no table row splits exactly as
  before. Two rows that each fill a part exactly arrive as three parts, the second holding only the
  line ending between them.

  No export, signature, dependency or peer range changes.

## 0.12.0

### Minor Changes

- 05e7fdd: Edit a message an adapter sent, so a reply can stream as a preview that the final text replaces.

  `BasePlatformAdapter` gains `supportsEdit` (`false` by default) and
  `editMessage(messageId, out)`, whose default refuses with `edit_unsupported`, makes no platform
  call and never throws. A third-party subclass that already declares a member with either name and
  a different type no longer compiles against this release, and under `noImplicitOverride` one
  that declares it without `override` does not either.

  Telegram (`editMessageText`), Discord (one REST `PATCH` of the message, without fetching the
  channel), Slack (`chat.update`), Mattermost (`patchPost`), Matrix (an `m.replace` event) and Teams
  (`updateActivity`, or `activities(conversationId).update` on `@microsoft/teams.api` below 2.0.14)
  set `supportsEdit` to `true` and replace the text of a message they sent, honouring `format` as
  `sendMessage` does (Slack's `chat.update` takes no `mrkdwn` argument, so its edit sends the text
  as it is for every format), and return `{ ok: true, messageId }` with the same id. E-mail, SMS, LINE and
  WhatsApp keep the default.

  An edit is refused with no request as `edit_too_long` when the text would need more than one
  platform message (Matrix has no length check), as `invalid_message_id` for an empty id (and on
  Telegram one that is not a safe positive integer), and as `empty_text` and `not_connected` where
  `sendMessage` answers those. Telegram answers its "message is not modified" refusal as a success.
  On Discord an unknown channel is answered by the platform, as `discord_10003`. On Matrix a
  `#alias` the adapter never resolved costs one lookup before the edit. Teams and Matrix do not
  retry a refused markup as plain text on an edit, as they do on a send.

  The six adapters keep `>=0.9.0` as their peer range on `loopzero-gateway` in this release. At run
  time they work against any core in that range, since no adapter calls the base `editMessage`. Their
  sources declare both members with `override`, so building them against a core older than this one
  reports TS4113. The floor rises to this core in the next release, once it is on npm
  (`docs/adr/0008-edit-capable-adapters-raise-their-core-floor-after-the-core-ships.md`). A
  consumer's own typecheck reads the published declarations, which carry no `override`, and passes
  on an older core.

- e646038: Make `google_chat` a first-party platform.

  `loopzero-gateway` gains the `google_chat` key in `PlatformEventRegistry`, the
  `GoogleChatMessageEvent` type, and a `channelRendering("google_chat")` row. `PlatformName` grows by
  one member. Code that lists every platform in a `Record<PlatformName, …>` or in a switch with a
  `never` default must add a `google_chat` entry, and a package that registered its own `google_chat`
  key through module augmentation now collides with the first-party one (TS2717) and should drop it.

- e646038: Make `imessage` a first-party platform.

  `loopzero-gateway` gains the `imessage` key in `PlatformEventRegistry`, the `IMessageMessageEvent`
  type, and a `channelRendering("imessage")` row (`plain`, markers removed). `PlatformName` grows by
  one member. Code that lists every platform in a `Record<PlatformName, …>` or in a switch with a
  `never` default must add an `imessage` entry, and a package that registered its own `imessage` key
  through module augmentation now collides with the first-party one (TS2717) and should drop it.

- e646038: Make `irc` a first-party platform.

  `loopzero-gateway` gains the `irc` key in `PlatformEventRegistry`, the `IrcMessageEvent` type,
  and a `channelRendering("irc")` row (`plain`, markers removed). `PlatformName` grows by one
  member. Code that lists every platform in a `Record<PlatformName, …>` or in a switch with a
  `never` default must add an `irc` entry, and a package that registered its own `irc` key through
  module augmentation now collides with the first-party one (TS2717) and should drop it.

- e646038: Make `nextcloud_talk` a first-party platform.

  `loopzero-gateway` gains the `nextcloud_talk` key in `PlatformEventRegistry`, the
  `NextcloudTalkMessageEvent` type, and a `channelRendering("nextcloud_talk")` row (`markdown`,
  passed through). `PlatformName` grows by one member. Code that lists every platform in a
  `Record<PlatformName, …>` or in a switch with a `never` default must add a `nextcloud_talk`
  entry, and a package that registered its own `nextcloud_talk` key through module augmentation now
  collides with the first-party one (TS2717) and should drop it.

- e646038: Make `signal` a first-party platform.

  `loopzero-gateway` gains the `signal` key in `PlatformEventRegistry`, the `SignalMessageEvent`
  type, and a `channelRendering("signal")` row (`markdown`, text unchanged). `PlatformName` grows by
  one member. Code that lists every platform in a `Record<PlatformName, …>` or in a switch with a
  `never` default must add a `signal` entry, and a package that registered its own `signal` key
  through module augmentation now collides with the first-party one (TS2717) and should drop it.

- b0b29d3: `rawBodyCapture(tag, { maxBytes })` refuses a body larger than `maxBytes` bytes before holding it.
  A declared `content-length` over the limit is refused before any byte is kept; a streamed body is
  refused once it passes the limit. Either way the rest of the stream is dropped, and when it ends
  the middleware answers 413 with the JSON body `{ "error": "request body too large" }` and one
  stderr line naming the router. `next` is not called, so no error reaches Express's final handler,
  which would answer with an HTML page carrying the stack outside production. The middleware
  answers once: data, the end of the stream or a stream error after a refusal do nothing. A
  `maxBytes` that is not a finite number of zero or more throws a `RangeError` when the middleware is
  built. Without the option the middleware keeps no limit, as before. `RawBodyCaptureOptions` is
  exported.

### Patch Changes

- d3f359a: `createChannels` builds one adapter per platform. In 0.11.0 it built every entry, so two entries
  for one platform gave a `GatewayRunner` two adapters of that platform: the runner sent the first
  one's replies through the second and never disconnected the first. A later entry for a platform
  it already built is now rejected with a `GatewayConfigurationError` coded `duplicate_channel`, and
  its `create` is not called. If your app lists two entries for one platform, the second one now
  lands in `rejected` instead of being built. The first entry built for a platform wins, and an
  entry rejected for its configuration does not claim its platform.

  An entry whose `create` returns an adapter reporting another platform than its descriptor declares
  is rejected with the code `platform_mismatch`, and the adapter it built is dropped unconnected.
  The runner keys adapters by the adapter's own platform, so such an adapter would otherwise reach
  it as a second adapter for a platform the duplicate check never saw.

- 7bea3d4: Two overlapping `start()` calls on one `GatewayRunner` now share one connect. A call made while
  the first is still connecting no longer connects every adapter again; both calls resolve the same
  `StartResult`, or reject with the same error. A start that rejects is not remembered, so a later
  `start()` connects again.

  A `stop()` during an in-flight `start()` no longer leaves an adapter connected on a stopped runner.
  The start disconnects what connected, wires no inbound dispatch, and resolves
  `{ connected: [], failed }` instead of naming the platforms it connected. Under `"rollback"`, a
  connect that fails still rejects it.

  Under the default `connectFailure: "rollback"`, the rollback waits for every connect to settle, so
  an adapter that connects after another refused is disconnected as well. The rejection therefore
  comes only once the slowest connect settles. With one adapter refusing and another whose connect
  hangs, `start()` used to reject at once and now stays pending, as a successful rollback start and
  an `"isolate"` start already did.

  When `stop()`, a rollback, or a start that `stop()` overtook disconnects an adapter and that
  `disconnect()` fails, the runner now writes one line to stderr naming the platform, with any
  credential in the error redacted. The failure used to be discarded, so an adapter that might still
  hold its platform session left no trace. How `start()` and `stop()` resolve or reject is unchanged.

- 9a8b81b: `listenerLifecycle(...).start()` rejects with the bind error when the port is taken, instead of
  resolving over no listener. Under Express 5 the error reached the `listen` callback, which ignored
  it, so a second server on a port another one held reported itself started and answered nothing;
  under Express 4 the error was emitted on the server with no listener attached. The
  `createWebhookServer` of `loopzero-gateway-line` and `loopzero-gateway-sms` returns this lifecycle,
  so their `start()` now rejects with `EADDRINUSE` in that case, and a later `start()` tries again.
  `ListenableApp.listen` declares the error argument Express 5 passes, and `ListenerLike` the
  optional `once("error")` Express 4's server has.

## 0.11.0

### Minor Changes

- 39d06f8: Wire channels from descriptors, and keep the channels that connect when another cannot.

  `loopzero-gateway` exports `createChannels` and the types `ChannelDescriptor`,
  `ChannelConfigField`, `ChannelWebhook`, `WebhookRequest`, `IngestResult`, `ChannelEntry`,
  `ChannelRejection` and `CreateChannelsResult`. `createChannels(entries)` builds an adapter per
  entry and returns `{ adapters, rejected }`: an entry whose required field is absent, `null` or
  `""` is rejected with a `GatewayConfigurationError` coded `missing_required_config` naming the
  keys, and a configuration error thrown by the descriptor's `create` is rejected the same way. Any
  other error propagates. It connects nothing and makes no network call.

  `GatewayRunner` accepts `connectFailure: "rollback" | "isolate"` (exported as `ConnectFailure`),
  and `StartResult` is exported.
  The default, `"rollback"`, is unchanged: one failed connect disconnects the adapters that did
  connect and rejects `start()`. Under `"isolate"`, `start()` connects every adapter, wires inbound
  only for the ones that connected, and reports the rest with a redacted reason.

  `start()` now resolves a `StartResult` (`{ connected, failed }`) instead of `void`, under both
  values. This is a type change: code that awaits `start()` and ignores the value is unaffected,
  but a structural type declaring `start(): Promise<void>` that a `GatewayRunner` is assigned to
  fails with TS2322, and a subclass overriding `start()` with that signature fails with TS2416.

  `loopzero-gateway-telegram` exports `telegramChannel`, a socket channel whose config has a
  required, secret `token` and an optional `allowedUsers`, and a `ConfigurationError` (a
  `GatewayConfigurationError` with the `gateway-telegram` prefix). Called directly,
  `telegramChannel.create` refuses a token that is not a string or is empty, and an `allowedUsers`
  that is not an array of strings; through `createChannels`, an absent or empty token is rejected
  first, as `missing_required_config`.

  `loopzero-gateway-line` exports `lineChannel`, a webhook channel whose `webhook.verify` checks the
  `x-line-signature` header against the raw body and whose `webhook.ingest` dispatches a verified
  payload through `dispatchWebhookBody`, so a reply uses the cached reply token, or answers
  `"malformed"` without dispatching. It answers `"no_handler"` (a member of `IngestResult`) when the
  payload holds a text message for the handler and none is subscribed: before the runner started,
  after it stopped, or when LINE's connect failed under `"isolate"`. Before, such a request answered
  `"delivered"`, a route acknowledged it, and LINE did not redeliver the lost message.
  `lineChannel.create` checks field types before the adapter's constructor.

  `LineAdapter.dispatchWebhookBody` now resolves `"ok" | "no_handler"` instead of `void`. It answers
  `"no_handler"`, dispatching nothing and caching no reply token, for a batch holding a text message
  that passes the mention guard while no handler is subscribed; an empty or follow-only batch still
  answers `"ok"`. It reads the handler once per batch, so a handler that unsubscribes while handling
  one event still receives the rest of the batch. Code that ignores the value is unaffected; a
  subclass overriding the method with `Promise<void>` fails with TS2416. `createWebhookServer` is
  unchanged and still answers 200 before it dispatches.

  Both descriptors are typed locally and import nothing `loopzero-gateway` 0.9.0 lacks, so the peer
  range stays `>=0.9.0 <1.0.0`.

- e13abe8: Pair each platform with the rendering `ChatPresenter` needs.

  `loopzero-gateway` exports `channelRendering(platform)` and the type `ChannelRendering`, a
  `{ translate, format }` pair to spread into `loopzero-presenter`'s `ChatPresenter` options.
  whatsapp and slack get single-character emphasis (`*bold*`, `_italic_`, `~strike~`), discord,
  mattermost and teams keep markdown, and telegram, matrix, email, line and sms get the four inline
  markers removed with `format: "plain"`. Before this, the presenter's defaults put `**bold**` on
  the wire as characters on matrix and email, and handed telegram and slack a bold spelled for
  another dialect.

  Only bold, italic, strikethrough and inline code are translated. Headings, links, lists and block
  quotes pass through, and fenced code blocks are not handled yet: the inline-code rule rewrites
  their backticks. A platform the table does not know throws a `RangeError`. `toDialect` is
  unchanged, and `loopzero-gateway` still does not depend on `loopzero-presenter`.

## 0.10.0

### Minor Changes

- 1754a0e: Add `toDialect(text, platform)` — markdown into the target channel's own dialect.

  Measured across every `adapter.ts` and `split.ts` in the ten packages: no package transforms a
  single character of text. What exists is markdown escape, HTML escape, phone normalisation and
  post-cut newline cleanup. All ten READ `OutboundMessage.format`, but reading a flag is not
  translating a body — so the agent answered `**Bom Sucesso (MG)**` and both LINE and WhatsApp
  delivered the asterisks to a real phone.

  The adapters refuse the translation deliberately and correctly: `gateway-whatsapp` reads `format`
  only to warn once, because emphasis there is inline in the text rather than a transport flag. An
  adapter is transport; translation depends on what was said AND where it is going, which makes it
  presentation. It ships here as a pure function so the channel presenter in `loopzero` can call it
  without `loopzero-gateway` ever depending on `loopzero-presenter` (B-019 FR-005 / AC-004).

  Taught three dialects — WhatsApp (`*bold*`, `_em_`, `~strike~`), LINE and SMS (markers dropped, no
  rich text). A platform it has not been taught passes through UNCHANGED: inventing a mapping is
  wrong invisibly, passing `**bold**` through is wrong where somebody can see it.

- e05b146: The `loopzero-sdk` peer range admits the published `latest`. `>=2.18.0 <5` excluded `5.9.0`, so the
  dependency gate counted this package among those a release would strand
  (getloopscale/shared-workflows#64).

  **Both ends were installed and run, not reasoned about:**

  | sdk                                                               | typecheck | suite      |
  | ----------------------------------------------------------------- | --------- | ---------- |
  | 2.18.0 — the declared floor, three majors below the devDependency | clean     | 164 passed |
  | 5.9.0 — the published latest                                      | clean     | 164 passed |

  The floor is the surprise: `>=2.18.0` had never been exercised here — the devDependency was
  `^4.62.0` — and it holds. This package makes one import from `loopzero-sdk`, and it has not moved
  across three majors.

  No code changed. A clean consumer install of the tarball with `loopzero-sdk@5.9.0` reports no
  `ERESOLVE` and resolves one copy.

## 0.9.0

### Minor Changes

- b38172b: **The peer floor on `loopzero-gateway` rises with this release.** Every adapter now implements
  `deliver` over `runHandler`, and neither exists in an older core — an adapter installed against one
  does not build. `dep-check` caught that by building the whole workspace against the floor each
  package claimed, which is the one thing a version range cannot tell you by reading it.

  The floor is set in the version commit rather than here, because a range cannot name a version that
  does not exist yet: raised in the workspace, the same gate then fails the other way round — every
  adapter declaring a floor above the core installed beside it. That is the shape `fa70153` used when
  these ranges were first written.

  `deliver(event)` — every adapter can now be handed an event that arrived out of band (#83).

  `onInbound` was the seam every adapter implemented and it had no public counterpart. Six platforms
  self-deliver once connected — long polling, a gateway socket, Socket Mode, a sync loop, IMAP — so
  the asymmetry stayed invisible: `GatewayRunner` worked for eight platforms and silently did nothing
  for LINE and WhatsApp Cloud, whose payloads arrive on an HTTP route the application owns. Every app
  wired those two by hand, beside the runner rather than through it.

  ```ts
  const outcome = await adapter.deliver(event); // "ok" | "no_handler" | "handler_threw"
  ```

  The three outcomes are distinguished because a caller acts on them differently: answering a webhook
  200 when nobody was subscribed tells the provider to stop retrying a message nothing received.

  `BasePlatformAdapter.runHandler` holds the containment once, where ten copies of it used to live —
  a handler is user code, its throw is named as the handler's failure rather than the platform's, and
  delivery continues. Each adapter's `deliver` is one line over it.

  Also: `gateway-sms`'s `createWebhookServer` now signs against the configured `publicUrl` (#90).
  Twilio verifies against the URL it POSTed to, and behind a proxy that rewrites `host` — a tunnel, an
  ingress, a load balancer terminating TLS — the reconstruction from headers yields the internal
  address, so a correct signature fails on every delivery. `publicUrl` is required by all three
  backend option shapes and documented as "used by signature verifier"; until now no source file read
  it. The header reconstruction stays as the fallback for an app served directly.

- 4b1d4bb: The half of an Express webhook server that is the same everywhere now lives in one place (#89).

  `gateway-line` and `gateway-sms` each shipped one and shared 101 of ~170 lines: the lazy `express`
  load, the raw-body capture with the hang it documents, and the start/stop lifecycle. What differs —
  signature verification, body parsing, routing — stayed where it belongs.

  It had already been paid for. A write-once latch made `start()` after `stop()` return without
  creating a listener, which is a port nothing answers on with no error and no log, and the fix had to
  be applied to both files by one commit because the latch lived in the copied half.

  `loopzero-gateway` now exports `loadPeer`, `rawBodyCapture` and `listenerLifecycle`. **This does not
  make express a dependency of the core**: nothing in that module imports it. Every shape is
  structural — a request is whatever has `readableEnded` and `on`, a listener is whatever has `listen`
  and `close` — so the two packages that use express keep declaring it and the core never learns the
  name.

  Every adapter README now states how inbound reaches it (#91): a webhook the application must
  authenticate, a WebSocket, a sync loop, or an SDK that owns its own HTTP server. The three that have
  no webhook say so with the reason, because an absence that is a decision should not read as a gap.

- 348bc02: WhatsApp: send to the address that routes, and answer where the message came from (#82, #84).

  **A send that WhatsApp discards no longer reports success.** Baileys hands back a
  locally-generated `wamid` whether or not the JID routes anywhere, and the backend treated that id
  as proof of delivery — so a message nobody received was recorded as a success by the caller's log,
  its metrics and its retry logic. Measured on a real account: `5535900000001` and `553500000001` are
  the same Brazilian line, both answered `ok: true`, and only the second arrived.

  `send` now asks WhatsApp which form it routes to before sending, and refuses a number the server
  does not know with `undeliverable` naming the number. That fixes the Brazilian ninth digit without a
  Brazil-specific rule anywhere in this package — the answer is whatever the server says, for any
  country. The lookup is cached for the life of the session, so it costs one round-trip per recipient.

  **An inbound event now carries the address it arrived on**, as `whatsapp.channelJid`. `channel.id`
  is normalised to digits — which is what an allowlist compares — and that normalisation strips the
  domain, the part that says whether an address is a phone, a group, or an account's linked identity.
  A note-to-self arrives addressed by LID, so replying to `channel.id` rebuilt `…@s.whatsapp.net`, an
  address that does not exist.

  **`send` accepts a qualified JID verbatim.** A `to` containing `@` is already an address and is
  passed through untouched, where it used to become `100000000000001@lid@s.whatsapp.net`. So
  answering an inbound event is now:

  ```ts
  await adapter.sendMessage({
    channel: { id: event.whatsapp.channelJid ?? event.channel.id, type: "dm" },
    text,
  });
  ```

  Not affected: the Cloud backend. Meta rejects an unroutable recipient with an error code, so the
  same mistake surfaces there instead of vanishing.

## 0.8.0

### Minor Changes

- 9729ab3: The redactor covers this domain's credentials, and says which it does not.

  `Security.redact` ships patterns for AI and cloud provider keys. Measured across the sixteen
  credential fields these ten adapters declare, it masked one: Slack's `xoxb-`, which is one of its
  built-ins. On a Telegram token it was worse than absent — a token is `<bot_id>:<secret>`, the numeric
  prefix is the bot's PUBLIC user id, and the SDK's `key=value` matcher stops at the colon, so
  `token=8123456789:AAF…` came out as `token=***:AAF…`.

  Six shapes with a distinctive structure — Telegram, Discord, Slack's app token, Matrix, WhatsApp,
  Teams — are now replaced entirely before the text reaches the SDK. Entirely rather than the SDK's
  `first6…last4`, because the six leading characters of a token identify the account it belongs to.

  Ten fields are recorded as deliberately uncovered, each with its reason. 32 lowercase hex is also an
  md5 digest and a dashless UUID; 26 lowercase alphanumerics is a ULID; a passphrase is
  indistinguishable from prose. A pattern wide enough to catch those eats the correlation ids and
  trace ids a developer reads an error log to find, and losing one costs a debugging session.

  `redactSecrets` masks locally rather than registering with `Security.addPattern`. Registering did two
  things wrong: the SDK applies extra patterns before its own `key=value` rule, so claiming a value
  there DOWNGRADED `password=***` to `password=hunter…aple`; and it mutates module state inside the
  SDK, so an app importing this package inherited these shapes in its own unrelated redaction.

  New exports: `redactSecrets`, `maskShapes`, `CREDENTIAL_SHAPES`.

## 0.7.1

### Patch Changes

- 29e2e28: The seam between the three repositories is documented, and the reason given for one contract was corrected.

  `loopzero-gateway`'s README — the npm page — now says which repository owns which half: LoopZero the
  HTTP route and the signature check, these packages the translation of the payload it hands over, the
  SDK one redaction helper. A `quality:integration-story` gate fails when that disappears and passes
  when the prose is rewritten around the same facts.

  Both adapters' published docblocks stated that a LoopZero app's `onMessage` runs AFTER the 200 is
  answered, so a throw there had no status left to change. Measured against `loopzero@0.48.14`,
  `handleChannelWebhook` awaits `onMessage` BEFORE building the response and catches nothing around
  it: a throw means the 200 is never built, and mounted in a LoopZero route the rejection reaches that
  route's error boundary and is answered 500 where the platform expected an acknowledgement. `parseInbound` returning `null`
  is unchanged and still the right contract — only the stated reason was wrong, and it was reaching
  users through the `.d.ts` on hover.

  `loopzero-gateway-sms`'s docblocks also named the wrong seam. Its `parseInbound` is
  `(options, ctx)`, and the `SignatureContext` it needs carries the raw body, the headers and the URL
  — none of which LoopZero's `ChannelMessage` provides, so the signature check cannot be performed
  from inside `onMessage` for any provider. SMS goes through its own `createWebhookServer`, and the
  published `.d.ts` says so now instead of claiming to be the gateway half of the channel seam.

## 0.7.0

### Minor Changes

- 74a79b5: A gateway can now be authored, published and consumed outside this repository.

  `PlatformName` and `MessageEvent` derive from a new exported `PlatformEventRegistry`, an interface
  other packages extend through TypeScript declaration merging:

  ```ts
  declare module "loopzero-gateway" {
    interface PlatformEventRegistry {
      signal: SignalMessageEvent;
    }
  }
  ```

  Exhaustive narrowing survives, including over platforms the core has never heard of: forget a
  `case` for a third-party platform and the build breaks, exactly as it does for the ten shipped
  here. A misspelled platform name is still a compile error — the union is opened to extension, not
  to arbitrary strings.

  Both sides of an augmentation are gated. An entry typed `any`, registered under an index signature,
  carrying a non-literal discriminator, or disagreeing with its own key is excluded rather than
  admitted. Each of those was measured to break narrowing for **every** consumer before the guards
  existed — an index signature made the whole union resolve to `never`, and an optional entry injected
  `undefined` into it. Twelve augmentation shapes are compiled in CI against the published
  declaration to keep it that way.

  **Behaviour change:** `BaseMessageEvent.platform` is now `string` rather than `PlatformName`. Every
  concrete variant still narrows it to its own literal, so code holding a `MessageEvent` is
  unaffected. Code that assigns `.platform` off a bare `BaseMessageEvent` into a `PlatformName` slot
  will need a narrowing step. This is required by the derivation: `PlatformName` now comes from the
  guarded union, and naming it on the base would make the two reference each other.

  See `docs/adr/0002-platform-event-registry.md`, which supersedes `docs/adr/0001-message-event-closed-union.md`.

## 0.6.1

### Patch Changes

- b631af7: **The integration bootstrap scripts now name reused container state as the cause.** Both create a server and then create accounts inside it, so both are idempotent only against a _fresh_ container. Run either against one that survived a previous run and it fails in a voice that does not name the cause — and Matrix's is actively misleading:

  ```
  matrix:      register loopzero-bot failed: {… "error":"Invalid registration token"}
  mattermost:  create first user failed (400): An account with that username already exists.
  ```

  The token was read from the log and sent correctly. It is "invalid" only because the server consumed it at its first boot, so the message sends the reader hunting the one thing that is not wrong. Measured: two round-trips before the remedy — a `:down` — became obvious, and the remedy is one command.

  Each failure now prints it, and only when the failure actually matches a reused-state signature. Attaching the advice to every failure would send someone to recreate a container over a network blip and would train them to skip the line, which is how a helpful message becomes noise.

  The decision is a pure function with its own tests, kept out of both scripts: the scripts boot containers and call `process.exit`, so they are untestable by construction, and "is this reused state?" is the only part with a right answer.

- 58d302e: **A behavioural conformance suite now runs the `PlatformAdapter` contract against all nine credential-based adapters at once**, in `integration/tests/unit/`. It needs no credential and no network — every assertion is about what an adapter does _before_ it connects, because a conformance suite that needs provisioning is a conformance suite that does not run.

  The existing cross-adapter gate reads source text, which is the right tool for what it catches and the wrong one for this. Getting that file honest took five attempts in this repository, four of which passed while checking nothing: a regex matching zero declarations, a window reaching into the neighbouring method and accepting its guard, a brace matcher fooled by a string literal, a floor that only fired when the count dropped. Each was a statement about text that read like a statement about behaviour.

  What the new suite asserts, per adapter: it declares the platform it is (the routing key — an adapter naming itself wrong is silently unreachable rather than broken); `disconnect()` on one that never connected resolves rather than throwing, and again on a second call; and the unsubscribe `onInbound` returns is safe to call twice. All nine conform today, verified by mutation — a wrong `platform`, a throwing `disconnect()`, and an `off()` that throws on reuse each fail it.

  One invariant is **deliberately absent and says so in the file**: "a stale unsubscribe does not deafen a live subscription". It was written, it passed, and mutation showed it could not fail — the only assertion available without a connection is that `onInbound` returns a function, which holds either way. It stays covered textually for all ten and behaviourally for WhatsApp, whose adapter takes a backend and therefore has a dispatch seam. A file arguing that behaviour beats text should not make the argument with an assertion that cannot fail.

## 0.6.0

### Minor Changes

- 08abaed: **`GatewayRunner.stop()` is now terminal, and says so instead of leaving a runner nothing can stop.**

  `start()` and `stop()` were each written to be idempotent, but they guarded on different flags. `stop()` cleared `connected` and set `stopped`; nothing ever cleared `stopped`. So a second `start()` sailed past its `connected` guard, reconnected every adapter and rewired inbound dispatch — while the next `stop()` returned at its own `stopped` guard without disconnecting anything. Measured on the previous release: two connects, one disconnect, and a live inbound handler that no call could take down.

  Nothing reported this. The adapters stayed connected, the events kept arriving, and both methods returned normally. A process that reloads configuration or reconnects after a network failure by restarting the runner leaked a connection every cycle.

  `start()` on a stopped runner now throws `GatewayLifecycleError` with `code: "runner_stopped"`, and the message says to construct a new runner. That is the whole of the behaviour change: a call that previously appeared to succeed while corrupting state now fails at the call that cannot be honoured, which is the only point where a caller can still do something about it.

  Adds `GatewayLifecycleError` and `GatewayLifecycleErrorOptions` to the public API. It is deliberately separate from `GatewayConfigurationError`: that one reports a bad setting, this one reports a fine setting used at an impossible moment.

- 66e08ba: **A third WhatsApp backend: `WhatsAppBaileysBackend`.** It speaks the WhatsApp Web multi-device protocol over a WebSocket. Where the `web` backend drives a headless Chromium through `whatsapp-web.js`, this holds a socket — that is the whole difference in kind.

  Reach it with `WhatsAppAdapter.fromBaileys({ sessionDir })`, or through `WhatsAppAdapter.from({ backend: "baileys", baileys: { … } })` when the choice arrives as configuration rather than as a decision in code. `baileys` is an **optional peer dependency** (`>=7.0.0-rc14`), loaded lazily at connect: a consumer who never constructs this never needs it installed.

  **Added rather than replacing**, for three reasons a substitution would not give. Nobody loses a paired session — a Puppeteer profile and a multi-file auth state are not interchangeable. The comparison against the incumbent becomes measurable rather than asserted, which is the whole point: no comparison has been made yet, and this changeset does not claim one. And retreat stays cheap, because nobody is forced onto it.

  **Unofficial, and no amount of code changes that.** It automates a WhatsApp Web session, which Meta's terms do not sanction and which can get a number banned. Use a number created for this and nothing else, never a personal one.

  Three decisions worth naming:

  _Sends are serialised_ — one `sendMessage` in flight per socket, including when one times out. That last clause was not true when this was first written: the queue advanced on the raced result, and a timeout does not cancel a `sendMessage`, so a timed-out send stayed on the socket while the next one started — reaching the exact hazard the serialisation exists to prevent, through the timeout meant to bound it. A review found it; there is now a test that fails if the queue goes back to advancing on the race. Honest about provenance: both peer gateways studied do this and one records that concurrent sends on a single socket can misdeliver to the wrong chat. **We have not measured that in our own code**, so it is precaution rather than a reproduction of our own bug. Kept because the cost is one promise chain and the failure it guards against is a message reaching the wrong person.

  _A timed-out send reports undetermined delivery, and is never retried._ A local timeout says the acknowledgement did not arrive, not that the message did not; retrying can duplicate — the failure this repository already shipped once, in the email backend re-answering its inbox.

  _A connect that fails or is superseded tears its socket down._ A timed-out connect used to leave a live socket behind: it kept feeding inbound into the handler, and the retry opened a second live session — which on an unofficial automation is ban surface, not merely a leak. The same generation counter makes `disconnect()` during an in-flight `connect()` safe; without it the late success set `connected` over a backend with no socket, and every later send was refused until the object was rebuilt.

  _The backend depends on a three-member socket contract we declare_, not on Baileys' types. That is what lets every test in this backend drive a fake and run with `baileys` absent — which matters, because a backend that could only be exercised with the real library installed is a backend exercised by nothing, and that is exactly how the `web` backend reached production unable to start.

  _A retired connection attempt is ended, not merely silenced._ Retiring by generation made an abandoned attempt's listeners no-ops — including the one that resolves it — so nothing could settle it but the timeout. A `disconnect()` during pairing therefore blocked shutdown for the full 60s default while the socket it asked to close stayed live. And a socket that closed under the backend kept its reference until the next `connect()` overwrote it, so it was never ended and no later `disconnect()` could reach it. Both are fixed, as is a third window a later round found: a `disconnect()` landing while the factory itself was still awaiting — a dynamic import, the auth state off disk, and a network round-trip for the protocol version all happen before a socket exists — could not see an attempt that had no socket yet. Each has a test that fails when its fix alone is reverted.

  _A failed connect says why._ `false` with no output cannot distinguish a network blip from a device the operator unlinked from their phone, and only one of those is worth retrying — a supervisor that cannot tell them apart retries forever against a session that can only be re-paired.

  _Pairing has somewhere to go._ `printQRInTerminal` stays off — a library writing to stdout decides where a host's output goes — so the QR is handed to an `onQr` callback, defaulting to stderr. Without it a fresh session directory could only ever time out: there is no other way to pair.

  **What no test here proves.** Nothing in this repository touches WhatsApp. Pairing needs a QR scan by a human and there is no WhatsApp in Docker, so protocol conformance, delivery, receipts and ban behaviour are unproven by this changeset and by every gate in this repository. A green suite means our logic does what we think — not that WhatsApp agrees.

  The socket contract this backend depends on lost a member: `logout()` was declared and called by nothing, and on WhatsApp `logout()` **unpairs the device** — the opposite of what `disconnect()` means here. A dead member advertising a destructive capability is worse than an absent one.

  `WhatsAppMessageEvent.whatsapp.backend` and `WhatsAppBackend.kind` gain a third member, so an exhaustive `switch` over either stops compiling until the case is handled. No call site in this repository switches on them.

### Patch Changes

- e682180: **A message whose handler throws no longer kills the bot.** On Teams and on WhatsApp's web backend it did — not degraded delivery, an exit code. `Error: ... / Node.js v22.22.2`, and the next message never arrived.

  Both dispatched with `void handler(event)`. `void` reads as "I am not waiting for this"; what it tells the runtime is "I am not handling the error", and under Node 22's default an unhandled rejection ends the process. Measured against both adapters through their own injection seams before the fix, and again after: the throw is now contained, named, and delivery continues.

  **Discord and Telegram contained it but blamed the wrong thing.** The rejection escaped into the platform library's error channel, so a bug in the consumer's own handler surfaced as `[discord] client error` / `[telegram] bot error`. Anyone debugging that went looking in discord.js and grammy for a fault that was in their own code. Both now report `handler threw` and return `"handler_threw"` from the internal dispatch seam.

  **WhatsApp Cloud dropped the rest of the batch, and made the platform resend it.** Meta packs several messages and their delivery receipts into one webhook, and the dispatch loop awaited each handler with nothing around it. One throw skipped every remaining message in the payload, skipped the status receipts, and rejected `handleWebhookPayload` — so the caller's route answered 500 and Meta redelivered the whole batch, replaying the messages that had already been handled. That is a duplicate-reply bug reached through a different door than the one fixed in #11. The same method also now answers `false` on a signed body that is not JSON, instead of throwing out of a method whose contract is `true`/`false`.

  **Email gained a net it did not strictly need.** Its drain is written never to reject, and it does not — but both launch sites discard the promise, so that property was the only thing between a future edit and the same fatal rejection, and nothing enforced it. The catch now lives at the site that would pay for it.

  **The contract is written down, and held to.** `BasePlatformAdapter.onInbound` now states it: a handler may throw, and an adapter must contain that throw, report it as the handler's failure rather than the platform's, and keep delivering. Eight of ten adapters had converged on exactly that with nothing recording it. `tests/lint/adapter-contract.test.ts` gains two invariants — every adapter names a handler throw as the handler's, and no adapter launches a user callback with a bare `void` — and both were checked against a deliberately reverted adapter to confirm they fire rather than pass vacuously.

- 9c35372: **Slack now answers `empty_text` for empty text, like the other nine adapters.** The contract states it without a condition — `sendMessage` with empty text returns `{ ok: false, code: "empty_text" }` — but Slack checked the connection first, so the same call answered `not_connected` there and `empty_text` everywhere else.

  Nobody lost a delivery over it: both results are already `ok: false`. What broke is code that branches on the code — treating a caller's bad input one way and an unavailable transport another, with a retry or an alert behind the second. Written against the contract, that code did the right thing on nine platforms and the wrong thing on the tenth, with nothing to say why.

  The connection guard keeps its reason (`this.app` is set before `app.start()` resolves, so a send in that window would otherwise leak through); only the order changed. Input first, transport second, which is what `rules/error-handling.md` § 2 asks for and what the other nine already did.

  The cross-adapter gate gains the invariant, and it is checked against a deliberately reverted adapter. That check earned its keep immediately: the first version of the invariant read a window of raw source that its own explanatory comment filled, so it passed against the reverted adapter by matching the prose describing the rule. It now strips comments before asking — a gate answered by a comment is worse than no gate, because it reports coverage it does not have.

- b8ef098: **Every package now ships the licence it declares.** All twelve manifests in this repository declare `Apache-2.0`, and the repository had no `LICENSE` file at all — not at the root, and not in any package directory except `gateway-email`. So each published tarball asserted a licence while carrying none of its terms, and §4(a) of that licence requires a copy to travel with the distribution. Worse than a missing file: with no licence text anywhere, everything outside the manifests fell back to default copyright, which grants a recipient nothing.

  The text is now at the repository root and inside every publishable package, byte-identical to the canonical Apache License 2.0 with the appendix filled in (`Copyright 2026 getloopscale.com`). The one pre-existing copy, in `gateway-email`, was replaced along with the rest: it carried the same truncated paragraph 4(d) found across the ecosystem, dropping "reasonable and customary use" from the NOTICE clause — a modified body under an unmodified SPDX identifier.

  **The repository moved to the official `getloopscale` organization.** Existing clones and published URLs keep working through GitHub's permanent redirect; the root manifest now declares `Apache-2.0` explicitly rather than leaving the workspace root silent.

- 5bae032: Six defects that broke real conversations, found by testing the adapters against the live platforms instead of against fakes.

  **LINE — no outbound message was ever delivered.** The adapter called the v9 SDK client with positional arguments while that client takes a single request object, so LINE received an empty request and rejected every send with a 400. Upgrade if you use this adapter at all: nothing it sent reached anyone.

  **Telegram — the bot froze on long replies.** Any message over 4096 characters that began with an unclosed code span (a stray backtick) put the splitter into an infinite loop, hanging the process until it ran out of memory. Long agent answers now split correctly whatever markdown they contain.

  **Mattermost — long messages silently vanished.** The adapter never split anything, so any reply over 16,383 characters was rejected by the server and the user simply saw nothing. Long replies are now split into parts Mattermost accepts.

  **SMS — long messages were rejected from the hundredth part onward.** The `(i/N)` prefix outgrew the space reserved for it, pushing every later part past the provider's limit.

  **Matrix and LINE — `connect()` reported success with an invalid token.** Both now verify the credential with the server before returning `true`, so a wrong token fails at startup instead of silently receiving nothing forever.

  **Email and Teams — the bot could go permanently deaf.** Replacing an inbound handler and then disposing of the previous one removed the new handler as well, and the gateway stopped receiving messages with nothing logged.

  Also: a `pre_inbound` hook that threw put its raw error text into the user's chat, which could expose internal details such as connection strings or tokens. Users now see only which hook failed; the detail goes to the server log, redacted.

  WhatsApp additionally stops opening a second session when `connect()` is called twice, and its group mention filter no longer treats unrelated digits scattered through a message as a mention of the bot.

- 144b2ba: **The `post_outbound` hook now fires.** It is one of the three fire points `GatewayHook` documents and exports, and no production code had ever called it: `HookExecutor.firePostOutbound` existed, was typed, was unit-tested, and had exactly one caller in the repository — its own test.

  That is the worst shape a broken contract can take. Registering a `post_outbound` hook for delivery auditing, outbound metrics or reply logging raised no error and produced no warning. The hook was simply never invoked, and the instrumentation a consumer believed they had did not exist.

  Every reply now leaves through one path that sends and then reports, so the hook fires exactly once per attempt with `{ event, outbound, result }` — including the EC-D auto-reply sent when a `pre_inbound` hook blocks with a message, and including the attempt that finds no adapter registered for the event's platform. That last case matters more than it looks: a hook counting deliveries would otherwise omit precisely the replies that went nowhere.

  The hook observes; it does not intercept. The adapter's `SendResult` reaches the caller of `reply` unchanged, and a hook that throws is contained by `HookExecutor`, so a broken observer cannot turn a delivered reply into a failed one.

- 111f837: **`stop()` no longer holds the process open for the whole drain window.** A bot that stopped on `SIGINT` sat there for ten more seconds before the process exited, with nothing running and nothing to wait for.

  `stop()` drains in-flight handlers by racing them against a `drainTimeoutMs` timer. `Promise.race` settles on whichever branch finishes first and abandons the other — but an abandoned `setTimeout` is still a scheduled timer, and a scheduled timer keeps Node's event loop alive. The drain finished in under a millisecond; the timer it beat kept the process running for the remaining ten seconds. Measured before the fix: `stop()` returned after 0 ms, the process exited after 10 001 ms. After: 1 ms.

  The delay only appeared once at least one event had been dispatched, since the drain branch is guarded on there being something in flight — which is to say, on every real bot rather than on any test that stopped a runner it had never used. Under an orchestrator that sends `SIGTERM` and then `SIGKILL`, the difference is whether shutdown is clean or forced.

  The timer handle is now cleared in a `finally`, so the cleanup does not depend on which branch of the race won.

## 0.5.1

### Patch Changes

- b8ef098: **Every package now ships the licence it declares.** All twelve manifests in this repository declare `Apache-2.0`, and the repository had no `LICENSE` file at all — not at the root, and not in any package directory except `gateway-email`. So each published tarball asserted a licence while carrying none of its terms, and §4(a) of that licence requires a copy to travel with the distribution. Worse than a missing file: with no licence text anywhere, everything outside the manifests fell back to default copyright, which grants a recipient nothing.

  The text is now at the repository root and inside every publishable package, byte-identical to the canonical Apache License 2.0 with the appendix filled in (`Copyright 2026 getloopscale.com`). The one pre-existing copy, in `gateway-email`, was replaced along with the rest: it carried the same truncated paragraph 4(d) found across the ecosystem, dropping "reasonable and customary use" from the NOTICE clause — a modified body under an unmodified SPDX identifier.

  **The repository moved to the official `getloopscale` organization.** Existing clones and published URLs keep working through GitHub's permanent redirect; the root manifest now declares `Apache-2.0` explicitly rather than leaving the workspace root silent.

- 5bae032: Six defects that broke real conversations, found by testing the adapters against the live platforms instead of against fakes.

  **LINE — no outbound message was ever delivered.** The adapter called the v9 SDK client with positional arguments while that client takes a single request object, so LINE received an empty request and rejected every send with a 400. Upgrade if you use this adapter at all: nothing it sent reached anyone.

  **Telegram — the bot froze on long replies.** Any message over 4096 characters that began with an unclosed code span (a stray backtick) put the splitter into an infinite loop, hanging the process until it ran out of memory. Long agent answers now split correctly whatever markdown they contain.

  **Mattermost — long messages silently vanished.** The adapter never split anything, so any reply over 16,383 characters was rejected by the server and the user simply saw nothing. Long replies are now split into parts Mattermost accepts.

  **SMS — long messages were rejected from the hundredth part onward.** The `(i/N)` prefix outgrew the space reserved for it, pushing every later part past the provider's limit.

  **Matrix and LINE — `connect()` reported success with an invalid token.** Both now verify the credential with the server before returning `true`, so a wrong token fails at startup instead of silently receiving nothing forever.

  **Email and Teams — the bot could go permanently deaf.** Replacing an inbound handler and then disposing of the previous one removed the new handler as well, and the gateway stopped receiving messages with nothing logged.

  Also: a `pre_inbound` hook that threw put its raw error text into the user's chat, which could expose internal details such as connection strings or tokens. Users now see only which hook failed; the detail goes to the server log, redacted.

  WhatsApp additionally stops opening a second session when `connect()` is called twice, and its group mention filter no longer treats unrelated digits scattered through a message as a mention of the bot.

## 0.5.0

### Minor Changes

- Architecture-hardening (roadmap M0–M3): three new public primitives on the core barrel, plus a hook-engine relocation. No breaking changes.

  - `chunkText(text, options)` — transport-agnostic, boundary-preferring text chunker. Single-sources the message-splitting logic the platform adapters share; reproduces the Slack-family (fixed window, space boundary, UTF-16 surrogate guard) and Telegram-family (soft window, newline-only) algorithms via options. Validates inputs (positive-integer `limit`, `safeLimit <= limit`) and throws `RangeError` on misuse (fail-fast — no infinite loop).
  - `chunkByGrapheme(text, options)` — grapheme-cluster-safe (`Intl.Segmenter`) chunker shared by the LINE/SMS adapters; never severs an emoji, regional-indicator pair, or combining sequence.
  - `GatewayConfigurationError` base + `GatewayConfigurationErrorOptions` — shared base for per-adapter `ConfigurationError` classes.
  - `HookExecutor` moved from `hooks/types.ts` to `hooks/executor.ts` (public API byte-identical; re-exported unchanged from the barrel).

## 0.4.1

### Patch Changes

- e926cd9: Align the gateway cluster to the hardened `loopzero-sdk` 2.18.0 Harness (ecosystem M6). Bumped the `loopzero-sdk` peer + dev dependency from `^1.9.0` to `^2.18.0` across all 11 packages. The only consumed SDK surface is `Security.redact` (in the gateway core runner) — a stable public API (ADR D68) unchanged across 1.x→2.x — so the alignment is a pin bump, not a migration. Validated: all 11 packages typecheck + build + test green against 2.18.0 (543 tests passed). No dead/unwired surfaces (`no-stubs-no-mocks-no-wired` checklist clean).

## [Unreleased]

### Changed

- **Documentation only:** added `src/README.md` documenting the 6 single-file sub-folder cluster (`adapter/`, `delivery/`, `hooks/`, `runner/`, `session/`, `types/`) as intentional bounded future-extensibility scaffold (T10.2 of plan `arch-review-fixes-2026-06-06`; FO#4 of 2026-06-06 architecture audit). Rationale + ADR cross-references (D170-D177) + 12-month re-evaluation trigger documented. No code change.

## 2.0.0

### Patch Changes

- Updated dependencies
  - loopzero-sdk@1.3.0

## 1.0.0

### Patch Changes

- Updated dependencies
  - loopzero-sdk@1.2.0

## [Unreleased]

### Added — Tier 1 Expansion variants (T0.1, ADRs D389/D397/D405/D413)

- `SMSMessageEvent` variant added to the `MessageEvent` discriminated union. Required for `loopzero-gateway-sms`.
- `MattermostMessageEvent` variant added to the `MessageEvent` discriminated union. Required for `loopzero-gateway-mattermost`.
- `LineMessageEvent` variant added to the `MessageEvent` discriminated union. Required for `loopzero-gateway-line`.
- `MatrixMessageEvent` variant added to the `MessageEvent` discriminated union. Required for `loopzero-gateway-matrix`.
- `PlatformName` union opened to include `"sms" | "mattermost" | "line" | "matrix"` (10 platforms total).

### Changed

- Backward-compatible additive change — existing adapters / consumers continue to compile. The single `exhaustive switch` test was updated to cover the new 4 cases (EC-5 absorbed).

## [0.4.0] - 2026-05-24

### Added

- `EmailMessageEvent` variant added to the `MessageEvent` discriminated union (ADR D339). Required for `loopzero-gateway-email`.
- `PlatformName` union opened to include `"email"`.

### Changed

- Minor version bump (additive change — existing adapters / consumers unaffected).

## [0.3.0] - 2026-05-23

### Added

- `TeamsMessageEvent` variant added to the `MessageEvent` discriminated union (ADR D325). Required for `loopzero-gateway-teams`.
- `PlatformName` union opened to include `"teams"`.

### Changed

- Minor version bump (additive change — existing adapters / consumers unaffected).

## [0.2.0] - 2026-05-23

### Added

- `WhatsAppMessageEvent` variant added to the `MessageEvent` discriminated union (ADR D308). Required for `loopzero-gateway-whatsapp`.
- `PlatformName` union opened to include `"whatsapp"`.

### Changed

- Minor version bump (additive change — existing adapters / consumers unaffected).

## [0.1.0] — 2026-05-20

### Added

- Initial release. Core gateway primitives for `loopzero-sdk`.
- `BasePlatformAdapter` abstract class — contract for transport adapters (ADR D172).
- `MessageEvent` discriminated union with `platform` discriminator (ADR D173).
- `GatewayRunner` — top-level orchestrator with drain timeout on `stop()` (EC-E).
- `SessionRouter` — pure routing strategy; composes `Agent.resume` (ADR D174).
- `DeliveryRouter` — outbound dispatch; composes `Cron` (ADR D175).
- `HookExecutor` with `pre_inbound` / `post_outbound` / `on_error` (ADRs D176, D177).
- `ctx.reply` auto-routes to the adapter matching `event.platform` (EC-G).
- `{ block: true, message }` from `pre_inbound` triggers auto-reply before short-circuit (EC-D).
- All runner error log paths wrap text in `Security.redact(...)` from `loopzero-sdk` (EC-F, ADR D68).
