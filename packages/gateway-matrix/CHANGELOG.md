# Changelog

## 0.4.1

### Patch Changes

- 6b63c1b: The published `.d.ts` and `.d.cts` keep every import their declarations use, straight from the build. A module header tagged `@internal` was attached by TypeScript to the `import` below it, so `stripInternal` dropped that import and five packages named types they never imported. The package descriptions no longer cite internal decision ids.

## 0.4.0

### Minor Changes

- 83cf114: The oldest supported Node is 22.19. It was 22.12.

## 0.3.0

### Minor Changes

- 29439b7: `matrixChannel` takes end-to-end encryption: `MATRIX_ENCRYPTION_STORE_DIR` (`encryptionStoreDir`) turns it on with that directory as the crypto store, `MATRIX_ENCRYPTION_PASSWORD` (`encryptionPassword`, a secret) derives the store key from a password, and a programmatic `encryption` object takes a 32-byte `storageKey`. Until now the descriptor dropped these, so an app built through `createChannels` could not talk in an encrypted room (#5).

## 0.2.0

### Minor Changes

- fd8af16: Talk in end-to-end encrypted rooms with the new `encryption` option (OC-8). The adapter starts matrix-js-sdk's Rust crypto and keeps its store on disk in `encryption.storeDir`, through the new optional peer `indexeddbshim`, so the device keeps its keys across restarts; `storageKey` or `storagePassword` encrypts the store. Without the option, encrypted rooms are refused as before.
- 31c4c2d: Send and read files and images. `sendMessage` uploads `file` and `image` attachments to the content repository and sends each as an `m.file` or `m.image` event after the text; in an encrypted room with `encryption` set, the bytes are encrypted before upload as the spec's encrypted attachments describe, and without it the send is refused with `encrypted_room_unsupported` and nothing is uploaded. The new `maxFileBytes` option (`MATRIX_MAX_FILE_BYTES`, default 50 MiB) bounds uploads and reads and is reported as `capabilities.files.maxBytes`; `M_TOO_LARGE` answers `attachment_too_large`. Inbound `m.file` and `m.image` events carry `files` and `images`, read on demand from the authenticated media endpoint and decrypted when encrypted. Such an event's `text` is now its caption, empty when `body` only repeats the file name. The `loopzero-gateway` peer floor rises to 0.2.0.
- 414ebff: Fill `event.audio` from an inbound `m.audio` message, which includes an Element voice message. It is read on demand from the authenticated media endpoint, decrypted and hash-checked when the room is encrypted, capped at 20 MiB or `maxFileBytes` when that is lower, and `durationSeconds` comes from `info.duration`. A failed read rejects with `MediaReadError`, never naming the access token.

## 0.8.0

### Minor Changes

- c0a55b8: `MessageEvent` gains an optional `addressed` flag, set by these adapters on group and thread events whether or not `requireMention` is on, and `loopzero-gateway` adds `groupActivationHook({ mode, modeFor? })`, which blocks unaddressed group messages per chat.

## 0.7.1

### Patch Changes

- 8585427: README status lines say "0.x, pre-1.0" instead of a hard-coded version.

## 0.7.0

### Minor Changes

- bc799e9: Export `matrixChannel`, `mattermostChannel` and `emailChannel`: `ChannelDescriptor`s with `MATRIX_*`, `MATTERMOST_*` and `EMAIL_*` environment bindings for `createChannels` and `configFromEnv`. The peer range on `loopzero-gateway` is now `>=0.21.0`.

### Patch Changes

- fc94485: The email, IRC, Matrix, Nextcloud Talk and Signal channel descriptors build their configuration fields with the shared `field` helper, and email and Matrix read their env-string numbers and booleans through one shared reader instead of two copies. The descriptors and the values they accept are unchanged.

## 0.6.0

### Minor Changes

- fab6127: Join room and DM invites. A new `acceptInvite(inviter, roomId)` option decides which invites the
  bot joins, both live ones and those pending at start; without it nothing is joined, so a stranger
  cannot pull the bot into a room.
- 00af16f: `BasePlatformAdapter` gains `react(channelId, messageId, emoji)`, which adds an emoji reaction to an inbound message. The default resolves `react_unsupported`; the Discord, Slack, Telegram and Matrix adapters implement it.

## 0.5.0

### Minor Changes

- e5a2603: Group messages that do not mention the bot are no longer delivered by default on Discord, Matrix
  and Teams; pass `requireMention: false` to keep the old behaviour.

  Discord, Matrix and Teams gain a `requireMention` option that defaults to `true`. With it on, a
  group or thread message reaches the handler only when it mentions the bot, and a DM always does.
  Discord reads the bot's id in `mentions.users` (a direct mention or a reply that pings it; not
  `@everyone`, `@here` or roles), and drops group messages with one stderr line until the client is
  ready. Matrix reads `m.mentions.user_ids`, and falls back to the full user id in `body` or
  `formatted_body` when a client sends no `m.mentions`. Teams reads `mention` entities against the
  activity's `recipient.id`, and drops a group activity that names no recipient with one stderr line.

  LINE's `deliver()` now applies the mention guard its webhook route already applied.

  On all four adapters `deliver()` and the adapter's own inbound path use one rule, and `deliver()`
  answers `"ok"` for an event the rule drops, with or without a handler subscribed.

### Patch Changes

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

## 0.4.0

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

## 0.3.0

### Minor Changes

- a2fb95e: Widen the platform SDK peer ranges, each major verified against the real platform.

  `gateway-matrix` accepts `matrix-js-sdk ^32.0.0 || ^42.0.0`, and `gateway-line` accepts
  `@line/bot-sdk ^9.0.0 || ^11.0.0`.

  For Matrix this is a security fix for consumers rather than a convenience. The old `^32.0.0`
  floor could not reach any version carrying the five advisories' fixes — including a HIGH, where
  key history sharing could share keys to malicious devices, fixed in `>=34.8.0`. A consumer could
  not patch it alone: raising their own dependency put them outside the range this package
  declared.

  Both majors of both ranges were exercised against the real platform, not only typechecked. The
  Matrix live contracts pass 7/7 against a Synapse homeserver at 32.4.0 and at 42.2.0, with
  per-test timings within 5ms of each other; the LINE live contracts pass 6/6 against the real
  LINE API at 9.9.0 and at 11.2.0.

  Each package now declares the SDK as an explicit devDependency. Until now neither did, so what
  their suite ran against was whatever pnpm's peer auto-install happened to pick — the test target
  was an accident rather than a decision.

## 0.2.1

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

## 0.2.0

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

## 0.1.5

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

- 7ccb21b: Two defects that only a real server could show, both found by the live suites.

  **Email — the bot re-answered its whole unread inbox after every restart.** Nothing ever flagged a message as read on the server, and the only record of what had already been handled lived in memory and was thrown away on disconnect. So each reconnect fetched the entire unread backlog again and delivered all of it a second time: on the test mailbox, 166 messages meant 166 duplicate replies to the people who had written in. It got worse over time, because the backlog only ever grew. Messages are now flagged on the server once handled, in a single command per batch, so a restart picks up where it left off.

  **Matrix — `disconnect()` could kill your process.** Shutting the client down cancels the requests it has open, and one of those cancellations surfaced as an unhandled rejection, which Node treats as fatal. An application that reconnects — the well-behaved kind, with retry on connection loss — could be terminated by its own clean shutdown. Measured against a real homeserver before the fix: 7 occurrences in 8 connect/disconnect cycles. Cancellations during shutdown are now contained, while any cancellation you request yourself through `getClient()` still reaches you unchanged.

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

- 7ccb21b: Two defects that only a real server could show, both found by the live suites.

  **Email — the bot re-answered its whole unread inbox after every restart.** Nothing ever flagged a message as read on the server, and the only record of what had already been handled lived in memory and was thrown away on disconnect. So each reconnect fetched the entire unread backlog again and delivered all of it a second time: on the test mailbox, 166 messages meant 166 duplicate replies to the people who had written in. It got worse over time, because the backlog only ever grew. Messages are now flagged on the server once handled, in a single command per batch, so a restart picks up where it left off.

  **Matrix — `disconnect()` could kill your process.** Shutting the client down cancels the requests it has open, and one of those cancellations surfaced as an unhandled rejection, which Node treats as fatal. An application that reconnects — the well-behaved kind, with retry on connection loss — could be terminated by its own clean shutdown. Measured against a real homeserver before the fix: 7 occurrences in 8 connect/disconnect cycles. Cancellations during shutdown are now contained, while any cancellation you request yourself through `getClient()` still reaches you unchanged.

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

## [Unreleased]

### Added — `loopzero-gateway-matrix@0.1.0` (ADRs D413-D421)

- Initial release of the Matrix protocol adapter for `loopzero-gateway`.
- `matrix-js-sdk@^32.0.0` peer-dep (lazy import — full SDK is ~2MB).
- `MatrixAdapter` extending `BasePlatformAdapter`:
  - `connect()` initializes `MatrixClient` with `homeserverUrl + accessToken + userId`; starts sync loop with `initialSyncLimit: 10` (D414, D415).
  - `disconnect()` stops client gracefully; idempotent.
  - `sendMessage()` posts via `client.sendTextMessage(roomId, text)`; reply to alias resolves to room id via `getRoomIdForAlias` (D419).
  - `onInbound()` replace semantics (EC-H).
- Sync loop wrapper (`sync.ts`) filters out:
  - Non-`m.room.message` events (D413).
  - Bot's own messages (loop guard).
  - **EC-3 absorbed**: events older than 60s (initial sync flood prevention — a bot in 50 rooms × 10 events = 500 LLM calls on boot).
- Room state (`room-state.ts`):
  - DM detection (D416): `room.getJoinedMemberCount() === 2` → `channel.type: "dm"`; else `"group"`.
- Alias resolution (D419): caller passes `#general:matrix.org` OR `!abc123:matrix.org`; adapter resolves alias → room id on first use, caches.
- E2EE rooms refused with warn stderr (D418) — v0.1 only operates on unencrypted rooms.
- Federation transparent (D420) — Matrix SDK handles cross-homeserver routing.
- Matrix events preserved in `event.matrix.raw` (D421) for caller access to redactions, relations, etc.
- Threads (MSC4140) deferred to v0.2 (D417).
- E2EE (Olm/Megolm) deferred to v0.2 (D418).
