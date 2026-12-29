# Changelog

## 0.5.3

### Patch Changes

- An answer can quote the message it answers. `loopzero-gateway-whatsapp` now honours `OutboundMessage.replyTo` on the Cloud API and Baileys backends; Baileys keeps the last 200 received messages in memory and sends without a quote when the message is gone. The web backend still does not quote. `deliverText` takes `{ replyTo }`. Telegram quotes on the first part of a long answer instead of on every part.

## 0.5.2

### Patch Changes

- 6b63c1b: The published `.d.ts` and `.d.cts` keep every import their declarations use, straight from the build. A module header tagged `@internal` was attached by TypeScript to the `import` below it, so `stripInternal` dropped that import and five packages named types they never imported. The package descriptions no longer cite internal decision ids.

## 0.5.1

### Patch Changes

- daca8dd: A long message is never split between the two characters of `**`, `__` or `~~`, which left both parts with broken formatting ([#29](https://github.com/getloopscale/loopzero-gateways/issues/29)).
- daca8dd: Commands, callback queries and other handlers registered through `getBot()` run, before `onInbound` and `onButtonPress`. One that does not call `next()` keeps the update to itself ([#28](https://github.com/getloopscale/loopzero-gateways/issues/28)).
- 77ab497: Messages that arrive by webhook go through `allowedUsers` and the filter that ignores other bots, as polled ones do. `deliver()` skipped both, so anyone could reach the handler ([#27](https://github.com/getloopscale/loopzero-gateways/issues/27)).

## 0.5.0

### Minor Changes

- 25e4edd: Send cards. `OutboundMessage.card` takes a title and sections of text, fields, metric, table, image or link, and each platform draws it in its own layout: Block Kit on Slack, an Adaptive Card on Teams, embeds on Discord and HTML on Telegram. A platform without cards refuses one with `cards_unsupported`, and a card over a platform's limits is refused with `invalid_card` and the list of problems, before anything is sent. `renderCardTool` in `loopzero-gateway-agent` gives the model a tool to send one ([#18](https://github.com/getloopscale/loopzero-gateways/issues/18)). The four adapters and `loopzero-gateway-agent` now need `loopzero-gateway` 0.7.0 or later.
- The oldest supported Node is 22.19. It was 22.12.

## 0.4.0

### Minor Changes

- 9edaf98: Send video attachments through `sendVideo` with `supports_streaming`, so the clip plays in the chat while it loads. `capabilities.attachments` lists `"video"`. A video must be `video/mp4`, the format Telegram clients play, and at most 50 MiB; anything else is refused with `invalid_attachment` before any call.

## 0.3.0

### Minor Changes

- 86c760f: Receive presses of `callback` buttons. `TelegramAdapter` now sends `callback` buttons (data up to Telegram's 64 bytes, in any chat) and declares them in `capabilities.buttons` with `maxCallbackDataBytes: 64`. A press reaches the handler registered with `onButtonPress`: by itself in polling mode, and through `deliverButtonPress(parseButtonPress(update))` in webhook mode. A press from someone outside `allowedUsers` is dropped. `answerButtonPress(id, { text, alert })` answers it, returning a `SendResult` instead of throwing. `parseButtonPress` reads who pressed, the data, and the chat, topic and message of the button.

## 0.2.0

### Minor Changes

- 31c4c2d: Send `file` attachments through `sendDocument` (any media type, up to 50 MiB, from bytes or a `Blob`), in the same order and caption rule as photos and voice notes, and read a polled message's `document` as `event.files`, downloaded on demand through `getFile` (up to 20 MB). `capabilities.attachments` is now `["image", "audio", "file"]`.
- 414ebff: Read a polled message's audio file (`message.audio`, a recording or music file sent as audio rather than as a voice note) as `event.audio`, the same field a voice note fills. It is downloaded only when `audio.read()` is called, through `getFile`, up to 20 MB and under the 30 s deadline voice notes use. A file with no media type is labelled `audio/mpeg`. A failed read rejects with an error naming the reason, never the download URL, which holds the bot token, and writes `[telegram] audio not read: <reason>` to stderr.
- 414ebff: Send `OutboundMessage.buttons` as an inline keyboard: URL buttons, and `web_app` buttons that open a Telegram Mini App in a private chat. The keyboard goes on the last part of a split text and is kept by an edit. A `web_app` button in a group, a `callback` button (the adapter does not receive `callback_query` yet) and buttons with attachments are refused as `buttons_unsupported`; a blank label, a URL that is not absolute or a `web_app` URL that is not HTTPS as `invalid_buttons`, all before any request. `capabilities.buttons` is `{ actionKinds: ["url", "web_app"] }` (#4).
- fd8af16: Declare `streamingPreview` (one edit a second, 4096 characters a message), so `ctx.stream()` edits a reply in place as it arrives (OC-49). The `loopzero-gateway` peer floor rises to 0.2.0.

## 0.15.0

### Minor Changes

- c0a55b8: `MessageEvent` gains an optional `addressed` flag, set by these adapters on group and thread events whether or not `requireMention` is on, and `loopzero-gateway` adds `groupActivationHook({ mode, modeFor? })`, which blocks unaddressed group messages per chat.

## 0.14.0

### Minor Changes

- 4defb5a: `InboundAudio` is read on demand: `data` is replaced by `read(): Promise<Uint8Array>` and an optional `size`. The Telegram adapter downloads a voice note on the first `read()`, so a `pre_inbound` hook that blocks the message causes no download. `withMediaUnderstanding` reads the audio only when a transcriber is configured.

## 0.13.0

### Minor Changes

- 73a9b87: Send errors use the shared `SendErrorCode` strings. Discord and Telegram `rate_limited` is now `rate_limit`, and Slack, Discord and Telegram `no_permission` is now `permission_denied`. A rate limit carries `retryAfterMs` when the platform reports it (Slack `retry_after`, Telegram `parameters.retry_after`, discord.js `RateLimitError`), and a permission error keeps the platform's own code in `platformCode`. The `loopzero-gateway` peer range is now `>=0.25.0`.

## 0.12.1

### Patch Changes

- 8585427: README status lines say "0.x, pre-1.0" instead of a hard-coded version.

## 0.12.0

### Minor Changes

- c395723: Accept an `apiBase` option (and `TELEGRAM_API_BASE` in the channel descriptor) for the Bot API root; voice-note downloads use the same root.

## 0.11.0

### Minor Changes

- 4a4c25d: Ship `ChannelDescriptor`s with env bindings for `configFromEnv`: `discordChannel` and `slackChannel` are new, and `telegramChannel` and `lineChannel` gain `env` names. `create` accepts comma-separated list strings and `"true"`/`"false"` strings.

## 0.10.0

### Minor Changes

- 2831ca3: Report `capabilities.maxMessageChars` from the splitter limit, and `capabilities.threads` (true for Discord, Telegram and Slack).

## 0.9.0

### Minor Changes

- 9c832b2: Add `AdapterCapabilities` and `BasePlatformAdapter.capabilities` (edit, attachment kinds, typing, reactions, threads, max length), derived by default. Telegram reports `image` and `audio` attachments.
- 0bc525c: Add a `requireMention` option: when true, group messages reach the handler only if they mention the bot, reply to it or are slash commands, on both the polled and the `deliver()` paths. Default false.
- 56bb1d8: Declare whether a channel's sender id is authenticated with `senderIdentity`.

## 0.8.0

### Minor Changes

- 4ae0506: `TelegramAdapter` takes `inbound: "webhook"`: `connect()` checks the token without starting long polling, and `disconnect()` does not call `bot.stop()`. Updates arrive through `deliver()`. The default stays `"polling"`.

### Patch Changes

- 66646fc: A chunk (or photo caption) that Telegram refuses with a legacy Markdown parse error is now resent once as plain text, so the reply arrives and later chunks are no longer dropped.

## 0.7.1

### Patch Changes

- b5941b6: `sendMessage` and `editMessage` no longer throw a `TypeError` when Telegram (or a proxy) answers with an error body that has no `description`. The failure now comes back as a `SendResult` with code `telegram_<error_code>`.

## 0.7.0

### Minor Changes

- 00af16f: `BasePlatformAdapter` gains `react(channelId, messageId, emoji)`, which adds an emoji reaction to an inbound message. The default resolves `react_unsupported`; the Discord, Slack, Telegram and Matrix adapters implement it.

## 0.6.0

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

### Patch Changes

- 17c0713: Keep Markdown table rows whole when Discord, Slack, Teams, Telegram, WhatsApp and Mattermost split a long reply. A cut that fell inside a table row now moves back to the start of that row when the row fits in a part, so each row reaches the platform byte-identical. `chunkText` gains the opt-in `keepTableRows` option; text with no table row splits into the same chunks as before.

## 0.5.0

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

## 0.4.0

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

## 0.3.1

### Patch Changes

- 1e215ab: The peer floor on `loopzero-gateway` is `>=0.9.0`, which is what these packages have needed since
  they gained `deliver`.

  `deliver` and `runHandler` arrived in the core at 0.9.0, and the previous release shipped these
  adapters still declaring `>=0.6.0` — a floor `dep-check` had already proven false by building the
  workspace against it: TS4113 on the override, TS2551 on `runHandler`, in all ten packages.

  It could not be corrected in that release. `dep-check`'s install check packs an adapter and installs
  it the way a consumer would, and until 0.9.0 was on npm no consumer could resolve a package asking
  for it — the check was right about the world as it stood. The floor is raised here, against a
  registry where the version it names exists.

  Between the two releases a consumer installing against an older core got a build error rather than a
  resolution error: the same failure, later and less clearly. That window is closed.

## 0.3.0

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

## 0.2.3

### Patch Changes

- 7c422d9: A unit test no longer calls the real Telegram API.

  `EC-I: connect() with bad token resolves to false` produced its failure by sending a bogus token to
  `api.telegram.org` and waiting for the 401. That made the suite depend on the network: it failed
  when the network was slow and passed when a proxy answered.

  The contract worth covering is `init() rejects → connect() returns false, never throws`, and a bogus
  token was only a way to produce the rejection. Producing it directly is the same assertion in
  milliseconds, and covers the failures a bad token never reaches — a DNS failure, a 5xx, a socket
  reset.

## 0.2.2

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

## 0.2.1

### Patch Changes

- Every credential field now says what the platform calls it and where it is issued.

  Measured: a developer who wires one adapter and carries its field name to the next gets
  `error TS2353: … 'token' does not exist in type 'SlackAdapterOptions'`. That names the wrong field
  and the type, and never the right one — so the answer was always one file away.

  These docblocks are on published option types, so an editor now shows the answer on hover and
  completion. All 15 credential-bearing fields across the ten packages are covered, including the ones
  beyond each adapter's primary token: Slack's `appToken`, LINE's `channelSecret`, Vonage's
  `apiSecret` and `signatureSecret`, WhatsApp's `appSecret`.

  **Nothing was renamed.** Six of the ten primary names are the platform's own key, pinned against the
  SDK's own declaration — `channelAccessToken` in `@line/bot-sdk`, `clientSecret` in
  `@microsoft/teams.apps`, `accessToken` in `matrix-js-sdk`, `token` in `grammy` and `discord.js`,
  `authToken` in `twilio`. Where ours diverges, the docblock says so rather than implying otherwise:
  `botToken` (deliberate — the adapter also takes an `appToken`), Mattermost's `accessToken` against
  its client's `token`, and `password` against nodemailer's `pass`.

## 0.2.0

### Minor Changes

- `parseInbound` — translate a raw webhook payload without re-declaring the platform's wire format.

  An app receiving a message through LoopZero's channel seam gets `payload: unknown` and, until now,
  had to parse it by hand. Measured against the published packages: wiring Telegram took 35 lines, 27
  of them the app re-declaring Telegram's own format — that `caption` is the fallback for `text`, that
  `message_thread_id` distinguishes a forum topic. It is now 13 lines and none.

  ```ts
  import { parseInbound } from "loopzero-gateway-telegram";

  const event = parseInbound(await request.json());
  if (event !== null) console.log(event.text);
  ```

  **Telegram** — `parseInbound(payload)`. One mapping serves both this and the polling path, so a
  webhook-delivered message and a polled one cannot produce different events.

  **SMS** — `parseInbound(options, ctx)`. Takes the adapter options an app already holds, because
  parsing is provider-specific and, for Twilio, country-dependent. `createBackend` runs outside the
  error boundary, so an unsupported backend surfaces instead of becoming the same `null` a malformed
  body produces.

  Both return `null` and never throw. `onMessage` runs after LoopZero has already answered 200, so a
  throw there is an unhandled rejection with no status left to change. Every field either translator
  copies is narrowed at the boundary: a payload with `text: 5` yields `text: ""`, and one with a
  non-finite `date`, `message_id`, `chat.id`, thread id, sender id or reply id is rejected or dropped
  rather than producing an event whose declared types are lies.

  `loopzero-gateway-line` and `loopzero-gateway-whatsapp` already shipped this shape and are unchanged.

## 0.1.4

### Patch Changes

- Drop the unused `loopzero-sdk` peer dependency, so a LoopZero app can install an adapter.

  Every adapter declared `peer loopzero-sdk@^2.18.0` and imported the SDK in **zero** source files.
  The framework ships `loopzero-sdk@4.x`, so `npm install loopzero-gateway-line` into a LoopZero app
  failed outright with `ERESOLVE`.

  The core's range was widened in `loopzero-gateway@0.7.0`, which was not enough on its own: an
  adapter's own manifest still carried the pin, so installing one still failed even against the fixed
  core. Measured in a real app before and after.

## 0.1.3

### Patch Changes

- e682180: **A message whose handler throws no longer kills the bot.** On Teams and on WhatsApp's web backend it did — not degraded delivery, an exit code. `Error: ... / Node.js v22.22.2`, and the next message never arrived.

  Both dispatched with `void handler(event)`. `void` reads as "I am not waiting for this"; what it tells the runtime is "I am not handling the error", and under Node 22's default an unhandled rejection ends the process. Measured against both adapters through their own injection seams before the fix, and again after: the throw is now contained, named, and delivery continues.

  **Discord and Telegram contained it but blamed the wrong thing.** The rejection escaped into the platform library's error channel, so a bug in the consumer's own handler surfaced as `[discord] client error` / `[telegram] bot error`. Anyone debugging that went looking in discord.js and grammy for a fault that was in their own code. Both now report `handler threw` and return `"handler_threw"` from the internal dispatch seam.

  **WhatsApp Cloud dropped the rest of the batch, and made the platform resend it.** Meta packs several messages and their delivery receipts into one webhook, and the dispatch loop awaited each handler with nothing around it. One throw skipped every remaining message in the payload, skipped the status receipts, and rejected `handleWebhookPayload` — so the caller's route answered 500 and Meta redelivered the whole batch, replaying the messages that had already been handled. That is a duplicate-reply bug reached through a different door than the one fixed in #11. The same method also now answers `false` on a signed body that is not JSON, instead of throwing out of a method whose contract is `true`/`false`.

  **Email gained a net it did not strictly need.** Its drain is written never to reject, and it does not — but both launch sites discard the promise, so that property was the only thing between a future edit and the same fatal rejection, and nothing enforced it. The catch now lives at the site that would pay for it.

  **The contract is written down, and held to.** `BasePlatformAdapter.onInbound` now states it: a handler may throw, and an adapter must contain that throw, report it as the handler's failure rather than the platform's, and keep delivering. Eight of ten adapters had converged on exactly that with nothing recording it. `tests/lint/adapter-contract.test.ts` gains two invariants — every adapter names a handler throw as the handler's, and no adapter launches a user callback with a bare `void` — and both were checked against a deliberately reverted adapter to confirm they fire rather than pass vacuously.

- 8cbf136: **Every published export now carries documentation.** Forty-seven public symbols shipped with no docblock at all, so a consumer hovering `DiscordAdapter`, `SlackAdapter`, `WhatsAppCloudBackend`, `ThreadStore` or any of the error classes got an empty tooltip. Coverage across the eleven packages went from 71.2% to 100% (163/163), measured over the published declarations rather than the source, because a docblock is not documentation until it survives the build.

  The text says what each symbol is for and what constrains it, not what its name already says. `TelegramAdapter` records that a bot cannot enumerate its chats nor speak into one that has not spoken first. `DiscordAdapter` records that reading message content needs a privileged intent enabled in the developer portal, without which every `event.text` arrives empty and nothing says why. `WhatsAppWebBackend` records that it is unofficial and can get a number banned. `shouldDispatchSyncEvent` records that Matrix replays history on sync, which is why a freshly started bot would otherwise answer every message it can still see.

  **`gateway-slack`'s README documented a type that does not exist.** Its usage example imported `GatewayMessageEvent` from `loopzero-gateway`. That name is an internal alias inside the Discord and Telegram adapters (`MessageEvent as GatewayMessageEvent`), never an export. A reader who copied the example got code that did not compile. It now imports `MessageEvent`, which is what `onInbound` actually hands the handler.

  Two docblocks that attached to nothing were reattached: `acquirePidLock` in `gateway-whatsapp` had its documentation stranded thirty lines above, over a different function, and shipped undocumented as a result.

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

## 0.1.2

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

## 0.1.1

### Patch Changes

- e926cd9: Align the gateway cluster to the hardened `loopzero-sdk` 2.18.0 Harness (ecosystem M6). Bumped the `loopzero-sdk` peer + dev dependency from `^1.9.0` to `^2.18.0` across all 11 packages. The only consumed SDK surface is `Security.redact` (in the gateway core runner) — a stable public API (ADR D68) unchanged across 1.x→2.x — so the alignment is a pin bump, not a migration. Validated: all 11 packages typecheck + build + test green against 2.18.0 (543 tests passed). No dead/unwired surfaces (`no-stubs-no-mocks-no-wired` checklist clean).

## 2.0.0

### Patch Changes

- Updated dependencies
  - loopzero-sdk@1.3.0
  - loopzero-gateway@2.0.0

## 1.0.0

### Patch Changes

- Updated dependencies
  - loopzero-sdk@1.2.0
  - loopzero-gateway@1.0.0

## [0.1.0] — 2026-05-20

### Added

- Initial release. `TelegramAdapter` wraps grammy in the `loopzero-gateway` `BasePlatformAdapter` contract.
- `shouldRespondInChat(ctx, policy)` helper for group-chat filtering.
- `splitForTelegram(text)` helper for auto-splitting >4096-char messages.
- EC-I: invalid token resolves `connect()` to `false` (never throws).
- EC-J: `splitForTelegram` preserves markdown pair integrity.
- EC-K: ignores messages where `ctx.from.is_bot === true`.
