# Changelog

## 0.2.3

### Patch Changes

- 6b63c1b: The published `.d.ts` and `.d.cts` keep every import their declarations use, straight from the build. A module header tagged `@internal` was attached by TypeScript to the `import` below it, so `stripInternal` dropped that import and five packages named types they never imported. The package descriptions no longer cite internal decision ids.

## 0.2.2

### Patch Changes

- 8d0523e: A reply to a message that has one `In-Reply-To` id and no `References` header lists that id before the message's own in `References`, as RFC 5322 section 3.6.4 asks. It was dropped, and mail clients that group by `References` lost the start of the conversation ([#32](https://github.com/getloopscale/loopzero-gateways/issues/32)).

## 0.2.1

### Patch Changes

- daca8dd: A message whose `X-Auto-Response-Suppress` header asks for no automatic reply (`AutoReply`, alone or in a list) is dropped, as one with `All` already was ([#19](https://github.com/getloopscale/loopzero-gateways/issues/19)).

## 0.2.0

### Minor Changes

- 83cf114: The oldest supported Node is 22.19. It was 22.12.

## 0.1.1

### Patch Changes

- 414ebff: A lost IMAP connection is reopened with growing delays (1 s doubling to 60 s) until it succeeds or `disconnect()` is called, and the mail that arrived meanwhile is dispatched from the kept cursor. Before, a reset or timeout ended inbound mail for the life of the process while `connect()` had answered true, and an `error` event on an open connection had no listener.

## 0.6.1

### Patch Changes

- 8585427: README status lines say "0.x, pre-1.0" instead of a hard-coded version.

## 0.6.0

### Minor Changes

- bc799e9: Export `matrixChannel`, `mattermostChannel` and `emailChannel`: `ChannelDescriptor`s with `MATRIX_*`, `MATTERMOST_*` and `EMAIL_*` environment bindings for `createChannels` and `configFromEnv`. The peer range on `loopzero-gateway` is now `>=0.21.0`.

### Patch Changes

- fc94485: The email, IRC, Matrix, Nextcloud Talk and Signal channel descriptors build their configuration fields with the shared `field` helper, and email and Matrix read their env-string numbers and booleans through one shared reader instead of two copies. The descriptors and the values they accept are unchanged.

## 0.5.0

### Minor Changes

- 5db4bf0: The first connect no longer dispatches the unread backlog. It records the mailbox's UIDNEXT (with its UIDVALIDITY) as a cursor and dispatches only mail that arrives after it; `connect()` resolves once the baseline is set. A new `cursorStore` option persists the cursor across restarts; a changed UIDVALIDITY resets it.

## 0.4.0

### Minor Changes

- 7aff50b: The `nodemailer` peer range is now `^10.0.6`. Every nodemailer up to 10.0.5 is inside an open advisory, and the tests already ran against 10.3.1, which the old `^9.0.1` range refused.

## 0.3.2

### Patch Changes

- 0c0328d: Tests now load against `nodemailer@9.1.1`: the vitest config inlines `mailparser`, whose ESM build imports `nodemailer/lib/addressparser` as a directory that Node's ESM resolver rejects when its nodemailer dependency is 9.x. The declared `nodemailer` range is unchanged. No runtime change.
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

## 0.2.1

### Patch Changes

- 72f5807: An email with no display name no longer carries an empty one.

  `mailparser` reports `name: ""` for a bare `From: alice@example.com` — not `undefined` — and the
  guard tested only for `undefined`. So every message without a display name arrived with
  `email.fromName: ""` and `sender.displayName: ""` present rather than absent, which is a different
  shape from the one the optional fields promise: a consumer testing `"displayName" in sender` saw a
  name that was not there.

  The convention two lines further down in the same function is already `addr.length > 0`.

  Found by mutation testing: eight mutants of the two conditional spreads survived, because no test
  read either field.

## 0.2.0

### Minor Changes

- aa2eced: The nodemailer peer range no longer admits only vulnerable versions.

  `nodemailer ^8.0.0` was declared as a peer, and the whole of `^8` is inside the range an advisory
  names vulnerable (`<=9.0.0`, "Message-level raw option bypasses disableFileAccess/disableUrlAccess").
  A consumer following our range got a vulnerable nodemailer; one who wanted a safe one got a peer
  conflict.

  The peer is now `^9.0.1`. Nodemailer 9 keeps `createTransport`, `sendMail`, `verify` and `close` —
  the entire surface this adapter uses — and its 95 tests pass against it.

  The advisory's subject is a message-level `raw` option on send, which this adapter does not use; it
  parses inbound mail. The range moved anyway: one that admits only vulnerable versions is a defect
  whether or not the vulnerable path is reachable.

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

- 4e6ae26: **The published type declarations now compile.** Five of these packages shipped a `.d.ts` (and matching `.d.cts`) containing type references that resolve to nothing — nine names, replicated across both module formats. `skipLibCheck: true` is on by default in most consumer projects, so the packages installed, imported and looked correct; under type-aware lint, which resolves the real type graph and has no such escape, every type reached through a broken reference degrades to `error`, and ordinary correct calls into these adapters come back flagged `no-unsafe-*`.

  The names, all now bound: `EmailMessageEvent` (email), `SendResult` and `SlackMessageEvent` (slack), `GatewayConfigurationError` and `GatewayConfigurationErrorOptions` (sms), `TeamsMessageEvent` (teams), `ChildProcess` and `WhatsAppSendResult` (whatsapp).

  Nothing was wrong with the source — every package's own `tsc --noEmit` was green throughout, which is exactly why this survived. The defect is in how tsup's declaration rollup emits the bundle: it re-exports a name without binding it locally, drops a type-only import from an external module while inlining the declarations that use it, or renames a declaration to avoid a collision and misses one use site. The `sms` names are the newest instance — the shared `GatewayConfigurationError` base introduced in `loopzero-gateway` 0.5.0 turned a local type into an external one, which is the shape the rollup drops.

  The public surface of every package is unchanged: the same names are exported, and the repair that rewrites a re-export verifies that before and after. What changed is where a name is bound inside the declaration file.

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

## [0.1.0] - 2026-05-24

### Added

- Initial release. Email platform adapter for `loopzero-gateway` (Roadmap v1.4 #4).
- `EmailAdapter` extending `BasePlatformAdapter` (ADRs D327-D339).
- Community-standard stack: `nodemailer@^8` (SMTP) + `imapflow@^1` (IMAP IDLE) + `mailparser@^3` (RFC 5322).
- IMAP IDLE preferred, 15s polling fallback (D328).
- Threading via `Message-ID` / `In-Reply-To` / `References` chain — RFC 5322 §3.6.4 (D329).
- `splitForEmail`-style 50000-char body truncation (EC-2).
- Automated-sender filter ON by default (regex + RFC 3834 `Auto-Submitted` header) — D332.
- Allowed-sender allowlist with bracketed-entry normalization (D333 + EC-3).
- `mapEmailError` HTTP / plain-Error mapper.
- DM-only channel mapping (D336); group threads deferred to v0.2.
- Outbound threading reciprocity with References dedup (D337 + EC-6).
- Own-address loopback drop guard (EC-1 CRITICAL).
- Concurrent dispatch serialized via Promise queue (EC-4).
- Subject fallback `"(no subject)"` when missing (EC-5).
- Seen-UID Set with FIFO cap at 5000 (D331).
