# Changelog

## 0.5.1

### Patch Changes

- 6b63c1b: The published `.d.ts` and `.d.cts` keep every import their declarations use, straight from the build. A module header tagged `@internal` was attached by TypeScript to the `import` below it, so `stripInternal` dropped that import and five packages named types they never imported. The package descriptions no longer cite internal decision ids.
- Accepts `@slack/web-api` 8, the version `@slack/bolt` 5 brings. The peer range asked for 7 only, so installing the adapter next to bolt 5 ended in a peer warning.

## 0.5.0

### Minor Changes

- 25e4edd: Send cards. `OutboundMessage.card` takes a title and sections of text, fields, metric, table, image or link, and each platform draws it in its own layout: Block Kit on Slack, an Adaptive Card on Teams, embeds on Discord and HTML on Telegram. A platform without cards refuses one with `cards_unsupported`, and a card over a platform's limits is refused with `invalid_card` and the list of problems, before anything is sent. `renderCardTool` in `loopzero-gateway-agent` gives the model a tool to send one ([#18](https://github.com/getloopscale/loopzero-gateways/issues/18)). The four adapters and `loopzero-gateway-agent` now need `loopzero-gateway` 0.7.0 or later.
- The oldest supported Node is 22.19. It was 22.12.

## 0.4.0

### Minor Changes

- 749b17a: Both Slack adapters render buttons under a message as Block Kit `actions`, with the text in a `section` above them; `capabilities.buttons` declares URL and `callback` buttons, up to 49 rows of 25. A callback's `data` is the button's `value`, at most 2000 characters. `readSlackButtonPress(formBody)` reads a press from the `block_actions` form Slack posts to the app's interactivity URL: the data, who pressed it, the channel, the message and its thread. It checks no signature; verify the request with the signing secret first.

## 0.3.0

### Minor Changes

- d15aca7: Add `loopzero-gateway-slack/workspace` for a Slack app installed in many workspaces over HTTP. `SlackWorkspaceAdapter` sends with one workspace's bot token and no Socket Mode, and `sendAs(persona, out)` signs a message with a name and picture (`chat:write.customize`). `readSlackEvent` reads an Events API delivery into the same canonical event `SlackAdapter` emits, keeping thread replies that do not mention the bot. `slackInstallUrl` and `exchangeSlackOAuthCode` run the OAuth v2 install, and a refused exchange throws `SlackOAuthError` with Slack's code. The subpath does not load `@slack/bolt`; it needs `@slack/web-api` (an optional peer). `SlackAdapter` now posts, edits and reacts through the same calls, with no change in behaviour.

## 0.2.0

### Minor Changes

- 31c4c2d: Send images, audio and `file` attachments through Slack's external upload flow (`files.getUploadURLExternal`, an upload `POST`, then one `files.completeUploadExternal` in the channel or thread), up to 1 GB a file; this needs the `files:write` scope. Text that fits one message becomes the share's `initial_comment`. A message with files (`file_share`) is now delivered, with its images as `event.images` and its other files as `event.files`, read on demand with the bot token (`files:read`) from `files.slack.com` only. New `fetch` option for tests. `file_upload_size_restricted` answers `attachment_too_large`, and blocked file types or disabled uploads answer `attachments_unsupported`.
- 414ebff: Fill `event.audio` from the first `audio/*` file of a `file_share` message, with `durationSeconds` from the file's `duration_ms`. It is read on demand from `url_private_download` with the bot token, which is sent only to files.slack.com, up to 20 MiB and within 30 s. A failed read rejects with `InboundAudioReadError`, never naming the token. That file no longer appears in `event.files`.
- fd8af16: Receive slash commands over Socket Mode with the new `slashCommands` option (OC-3): each command is acknowledged and reaches `onInbound` as a `MessageEvent` with `slack.command` set, and `respondToCommand` answers through the command's `response_url`. Also declare `streamingPreview` (one edit every 1.5 seconds, 4000 characters a message) for `ctx.stream()` (OC-49). The `loopzero-gateway` peer floor rises to 0.2.0.

## 0.9.0

### Minor Changes

- c0a55b8: `MessageEvent` gains an optional `addressed` flag, set by these adapters on group and thread events whether or not `requireMention` is on, and `loopzero-gateway` adds `groupActivationHook({ mode, modeFor? })`, which blocks unaddressed group messages per chat.

## 0.8.0

### Minor Changes

- 73a9b87: Send errors use the shared `SendErrorCode` strings. Discord and Telegram `rate_limited` is now `rate_limit`, and Slack, Discord and Telegram `no_permission` is now `permission_denied`. A rate limit carries `retryAfterMs` when the platform reports it (Slack `retry_after`, Telegram `parameters.retry_after`, discord.js `RateLimitError`), and a permission error keeps the platform's own code in `platformCode`. The `loopzero-gateway` peer range is now `>=0.25.0`.

## 0.7.0

### Minor Changes

- 4a4c25d: Ship `ChannelDescriptor`s with env bindings for `configFromEnv`: `discordChannel` and `slackChannel` are new, and `telegramChannel` and `lineChannel` gain `env` names. `create` accepts comma-separated list strings and `"true"`/`"false"` strings.

## 0.6.0

### Minor Changes

- 2831ca3: Report `capabilities.maxMessageChars` from the splitter limit, and `capabilities.threads` (true for Discord, Telegram and Slack).

## 0.5.1

### Patch Changes

- 592891e: A bad Slack bot or app token no longer crashes the process. `connect()` now stops Bolt from starting its own background token check, so a wrong credential resolves `false` without an unhandled rejection.

## 0.5.0

### Minor Changes

- 00af16f: `BasePlatformAdapter` gains `react(channelId, messageId, emoji)`, which adds an emoji reaction to an inbound message. The default resolves `react_unsupported`; the Discord, Slack, Telegram and Matrix adapters implement it.

## 0.4.1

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

- 17c0713: Keep Markdown table rows whole when Discord, Slack, Teams, Telegram, WhatsApp and Mattermost split a long reply. A cut that fell inside a table row now moves back to the start of that row when the row fits in a part, so each row reaches the platform byte-identical. `chunkText` gains the opt-in `keepTableRows` option; text with no table row splits into the same chunks as before.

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

- 256f6c3: Another bot's `thread_broadcast` no longer reaches the handler.

  The loop guard read `bot_id !== undefined && subtype === "bot_message"`. The next line already
  drops every subtype except `thread_broadcast`, so that condition was subsumed — deleting the whole
  line left all 78 tests in the package green — and the single case it did not reach was a bot
  broadcasting into a thread. `thread_broadcast` is allowed through on purpose, because a human
  broadcasting a thread reply is a real message; a bot doing it is not, and it arrived at the agent.

  Two agents in the same channel, both replying with broadcast, answer each other indefinitely.

  The guard now drops a message that carries `bot_id` AND has no human author. Both halves matter: a
  message from a bot has a `bot_id` and nobody behind it, while `chat.postMessage` with a USER token —
  workflow posts, integrations, anything a person drives through an app — carries the app's `bot_id`
  with the human named as the author. The first attempt dropped everything with `bot_id` and took
  those with it; the live suite caught that in the release gate, and both directions now have a test.

  Found by mutation testing: every mutant of that line survived, which is what a subsumed condition
  looks like from the outside.

## 0.2.2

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

## 0.2.1

### Patch Changes

- Drop the unused `loopzero-sdk` peer dependency, so a LoopZero app can install an adapter.

  Every adapter declared `peer loopzero-sdk@^2.18.0` and imported the SDK in **zero** source files.
  The framework ships `loopzero-sdk@4.x`, so `npm install loopzero-gateway-line` into a LoopZero app
  failed outright with `ERESOLVE`.

  The core's range was widened in `loopzero-gateway@0.7.0`, which was not enough on its own: an
  adapter's own manifest still carried the pin, so installing one still failed even against the fixed
  core. Measured in a real app before and after.

## 0.2.0

### Minor Changes

- d46fd6c: **Slack — a routine reconnect from Slack could kill your process, and shutting down mid-connect leaked a socket.**

  Slack periodically asks a Socket Mode client to refresh its connection. When that message arrived while the socket was still opening, the state machine inside `@slack/socket-mode` 1.x had no transition for it and threw `Unhandled event 'server explicit disconnect' in state 'connecting'`. It threw from an asynchronous websocket handler, so nothing in this adapter — or in your application — could catch it: it surfaced as an unhandled rejection, which Node treats as fatal. Observed on 2 of 3 consecutive live runs, where it turned a fully green test suite into a red job (#31).

  The defect was never in this adapter, and there is no way to guard it from the outside. It was fixed upstream by deleting the state machine: `@slack/socket-mode` 2.x dropped the `finity` dependency entirely, and handles Slack's refresh message by simply closing the websocket. So the peer requirement moves to **`@slack/bolt` `^4.0.0 || ^5.0.0`**, the versions that carry a fixed socket-mode. Both were verified here against the adapter's full suite.

  This is a breaking change for anyone on Bolt 3: upgrade `@slack/bolt` alongside this package. Nothing in this adapter's own API changed — the same options, the same methods, the same events. Note that Bolt 5 pulls `@slack/socket-mode` 3.x, which needs `undici` `^7`; Bolt 4 has no such requirement.

  **`disconnect()` during an in-flight `connect()` stopped nothing.** The guard tested a `connected` flag that only flips after both `app.start()` and `auth.test()` resolve, so a shutdown arriving in that window returned immediately while the socket was still opening — and once `connect()` finished, no reference remained that could close it. It now waits for the in-flight connect and tears down the App itself, so a half-connected client is closed rather than left running. `disconnect()` before any `connect()`, and repeated calls, stay no-ops as before.

### Patch Changes

- 8cbf136: **Every published export now carries documentation.** Forty-seven public symbols shipped with no docblock at all, so a consumer hovering `DiscordAdapter`, `SlackAdapter`, `WhatsAppCloudBackend`, `ThreadStore` or any of the error classes got an empty tooltip. Coverage across the eleven packages went from 71.2% to 100% (163/163), measured over the published declarations rather than the source, because a docblock is not documentation until it survives the build.

  The text says what each symbol is for and what constrains it, not what its name already says. `TelegramAdapter` records that a bot cannot enumerate its chats nor speak into one that has not spoken first. `DiscordAdapter` records that reading message content needs a privileged intent enabled in the developer portal, without which every `event.text` arrives empty and nothing says why. `WhatsAppWebBackend` records that it is unofficial and can get a number banned. `shouldDispatchSyncEvent` records that Matrix replays history on sync, which is why a freshly started bot would otherwise answer every message it can still see.

  **`gateway-slack`'s README documented a type that does not exist.** Its usage example imported `GatewayMessageEvent` from `loopzero-gateway`. That name is an internal alias inside the Discord and Telegram adapters (`MessageEvent as GatewayMessageEvent`), never an export. A reader who copied the example got code that did not compile. It now imports `MessageEvent`, which is what `onInbound` actually hands the handler.

  Two docblocks that attached to nothing were reattached: `acquirePidLock` in `gateway-whatsapp` had its documentation stranded thirty lines above, over a different function, and shipped undocumented as a result.

- 9c35372: **Slack now answers `empty_text` for empty text, like the other nine adapters.** The contract states it without a condition — `sendMessage` with empty text returns `{ ok: false, code: "empty_text" }` — but Slack checked the connection first, so the same call answered `not_connected` there and `empty_text` everywhere else.

  Nobody lost a delivery over it: both results are already `ok: false`. What broke is code that branches on the code — treating a caller's bad input one way and an unavailable transport another, with a retry or an alert behind the second. Written against the contract, that code did the right thing on nine platforms and the wrong thing on the tenth, with nothing to say why.

  The connection guard keeps its reason (`this.app` is set before `app.start()` resolves, so a send in that window would otherwise leak through); only the order changed. Input first, transport second, which is what `rules/error-handling.md` § 2 asks for and what the other nine already did.

  The cross-adapter gate gains the invariant, and it is checked against a deliberately reverted adapter. That check earned its keep immediately: the first version of the invariant read a window of raw source that its own explanatory comment filled, so it passed against the reverted adapter by matching the prose describing the rule. It now strips comments before asking — a gate answered by a comment is worse than no gate, because it reports coverage it does not have.

- b8ef098: **Every package now ships the licence it declares.** All twelve manifests in this repository declare `Apache-2.0`, and the repository had no `LICENSE` file at all — not at the root, and not in any package directory except `gateway-email`. So each published tarball asserted a licence while carrying none of its terms, and §4(a) of that licence requires a copy to travel with the distribution. Worse than a missing file: with no licence text anywhere, everything outside the manifests fell back to default copyright, which grants a recipient nothing.

  The text is now at the repository root and inside every publishable package, byte-identical to the canonical Apache License 2.0 with the appendix filled in (`Copyright 2026 getloopscale.com`). The one pre-existing copy, in `gateway-email`, was replaced along with the rest: it carried the same truncated paragraph 4(d) found across the ecosystem, dropping "reasonable and customary use" from the NOTICE clause — a modified body under an unmodified SPDX identifier.

  **The repository moved to the official `getloopscale` organization.** Existing clones and published URLs keep working through GitHub's permanent redirect; the root manifest now declares `Apache-2.0` explicitly rather than leaving the workspace root silent.

- 4e6ae26: **The published type declarations now compile.** Five of these packages shipped a `.d.ts` (and matching `.d.cts`) containing type references that resolve to nothing — nine names, replicated across both module formats. `skipLibCheck: true` is on by default in most consumer projects, so the packages installed, imported and looked correct; under type-aware lint, which resolves the real type graph and has no such escape, every type reached through a broken reference degrades to `error`, and ordinary correct calls into these adapters come back flagged `no-unsafe-*`.

  The names, all now bound: `EmailMessageEvent` (email), `SendResult` and `SlackMessageEvent` (slack), `GatewayConfigurationError` and `GatewayConfigurationErrorOptions` (sms), `TeamsMessageEvent` (teams), `ChildProcess` and `WhatsAppSendResult` (whatsapp).

  Nothing was wrong with the source — every package's own `tsc --noEmit` was green throughout, which is exactly why this survived. The defect is in how tsup's declaration rollup emits the bundle: it re-exports a name without binding it locally, drops a type-only import from an external module while inlining the declarations that use it, or renames a declaration to avoid a collision and misses one use site. The `sms` names are the newest instance — the shared `GatewayConfigurationError` base introduced in `loopzero-gateway` 0.5.0 turned a local type into an external one, which is the shape the rollup drops.

  The public surface of every package is unchanged: the same names are exported, and the repair that rewrites a re-export verifies that before and after. What changed is where a name is bound inside the declaration file.

## 0.1.2

### Patch Changes

- b8ef098: **Every package now ships the licence it declares.** All twelve manifests in this repository declare `Apache-2.0`, and the repository had no `LICENSE` file at all — not at the root, and not in any package directory except `gateway-email`. So each published tarball asserted a licence while carrying none of its terms, and §4(a) of that licence requires a copy to travel with the distribution. Worse than a missing file: with no licence text anywhere, everything outside the manifests fell back to default copyright, which grants a recipient nothing.

  The text is now at the repository root and inside every publishable package, byte-identical to the canonical Apache License 2.0 with the appendix filled in (`Copyright 2026 getloopscale.com`). The one pre-existing copy, in `gateway-email`, was replaced along with the rest: it carried the same truncated paragraph 4(d) found across the ecosystem, dropping "reasonable and customary use" from the NOTICE clause — a modified body under an unmodified SPDX identifier.

  **The repository moved to the official `getloopscale` organization.** Existing clones and published URLs keep working through GitHub's permanent redirect; the root manifest now declares `Apache-2.0` explicitly rather than leaving the workspace root silent.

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

### Added

- `SlackAdapter` implementing `BasePlatformAdapter` (Roadmap #7; ADRs D267-D285).
- Socket Mode transport via `@slack/bolt` (D267, D268).
- `SlackMessageEvent` variant added to gateway `MessageEvent` union (D274).
- `splitForSlack` 4000-char + surrogate-pair guard (D272).
- `mapSlackError` SlackApiError → canonical SendResult codes (D273).
- `requireMention: true` default for channels to prevent cost explosion (D285).
- Bot loop guard via cached `botUserId` (D275, D277).
