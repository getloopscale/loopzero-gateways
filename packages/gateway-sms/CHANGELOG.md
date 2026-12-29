# Changelog

## 0.2.3

### Patch Changes

- 6b63c1b: The published `.d.ts` and `.d.cts` keep every import their declarations use, straight from the build. A module header tagged `@internal` was attached by TypeScript to the `import` below it, so `stripInternal` dropped that import and five packages named types they never imported. The package descriptions no longer cite internal decision ids.

## 0.2.2

### Patch Changes

- da11304: Plivo and Vonage inbound numbers sent without a leading `+` are read as international, which is how both providers send them. With `defaultCountry` set, a US sender was given that country's code (`+4914155550101` with `DE`), so the reply went to another number, and a number that was not valid in that country answered 400. `defaultCountry` now applies only to outbound recipients for these two backends ([#33](https://github.com/getloopscale/loopzero-gateways/issues/33)).
- e81ac5d: An inbound SMS from the Vonage Messages API keeps its `message_uuid` as the event `id` and `sms.messageId`. Both were empty, so a retried webhook could not be told apart from a new message ([#34](https://github.com/getloopscale/loopzero-gateways/issues/34)).

## 0.2.1

### Patch Changes

- 77ab497: Callbacks signed by Plivo and Vonage are accepted. The Plivo check left out the form fields, and the Vonage one called a function its SDK does not export, so every inbound message answered 401. A Vonage token that names the hash of its payload is accepted only with that body ([#30](https://github.com/getloopscale/loopzero-gateways/issues/30)).

## 0.2.0

### Minor Changes

- 83cf114: The oldest supported Node is 22.19. It was 22.12.

## 0.7.2

### Patch Changes

- 998ad73: SMS declares `senderIdentity` as unauthenticated ("the caller id of a text message"). iMessage, Raft and Tlon still declare none, so apps treat them as not authenticated until a maintainer confirms each; their tests now assert that.

## 0.7.1

### Patch Changes

- 4c732b1: `placeCall` accepts inline `twiml` as an alternative to `url`, times out after `timeoutMs` (default 15 000), refuses redirects, and reports Twilio's error message with the status.

## 0.7.0

### Minor Changes

- 05cf222: Voice: `twiml.gather` takes `speechTimeout` and `method`, `placeCall` starts an outbound Twilio call and returns its SID, and `createVoiceCallHandler` runs the verified speech conversation loop with a caller allow-list and goodbye detection.

## 0.6.2

### Patch Changes

- ff62df5: Share the split-tables test cases of the three adapters in one module under `shared/`. Tests only; no change to the published code.

## 0.6.1

### Patch Changes

- 8585427: README status lines say "0.x, pre-1.0" instead of a hard-coded version.

## 0.6.0

### Minor Changes

- 3158f63: The `whatsappChannel` Cloud variant and `smsChannel` descriptors now declare `transport: "webhook"` with a `webhook.handle`, so a host mounts them with `createWebhookHandler`. WhatsApp answers Meta's subscription check and verifies `x-hub-signature-256`; SMS verifies Twilio's signature against the configured `publicUrl`. The Express listeners are unchanged.

## 0.5.0

### Minor Changes

- 2d91e29: Ship `tlonUrbitChannel` and `smsChannel` (Twilio) `ChannelDescriptor`s with env bindings for `createChannels` and `configFromEnv`.

## 0.4.0

### Minor Changes

- 21184a8: Export `twilioRequestVerifier` (standalone Twilio signature check for SMS and voice webhooks) and `twiml` builders.

## 0.3.3

### Patch Changes

- 6329554: The LINE and SMS webhook routes answer 413 to a request body over 1 MiB instead of buffering it without limit before the signature check.
- bca7cfd: Raise the `loopzero-gateway` peer floor to the core version that ships the APIs this adapter imports, so npm no longer installs it next to a core it cannot load.

## 0.3.2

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

- e980fb8: `loopzero-gateway` exports `SeenIds` (a bounded set of delivered ids) and `splitKeepingRows` (a
  grapheme-safe split that keeps Markdown table rows whole). The SMS and LINE adapters import
  `splitKeepingRows` instead of carrying copies; their peer floor is now `>=0.13.0`.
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

- 6f5948c: `smsWebhookVerifier(adapter)` — serve an SMS webhook through a framework channel seam.

  A webhook seam takes a map of validators, and there was no way to put SMS in one. Twilio signs the
  URL plus the sorted POST parameters, Plivo signs a different string, and Vonage uses a JWT — three
  schemes that already live in this package with their own tests. Reimplementing them in the
  framework would put security-critical code in two repositories and guarantee they drift, so the
  direction is inverted: the framework declares the shape, and the package that owns the platform
  provides the implementation.

  ```ts
  await handleChannelWebhook(request, pathname, {
    validators: { sms: smsWebhookVerifier(adapter) },
  });
  ```

  Nothing new is depended on. The return type is structural, declared here as `WebhookVerifyResult`.

  **`SMSAdapter.publicUrl` is now public, and now does something.** All three backend option shapes
  require it and document it as "used by signature verifier" — and no source file read it: it appeared
  only in the type and in test fixtures. Twilio SIGNS that URL, so it matters most in exactly the case
  the request cannot cover: behind a proxy or a tunnel, the request's own URL is the internal one and
  will not match what was signed. The verifier uses it.

  One behaviour worth knowing before wiring this: **connect the adapter first.** Each backend loads
  its provider SDK during `connect()`, and until then `verifySignature` answers `false` for
  everything — so a verifier wired earlier refuses every genuine delivery as a bad signature. The two
  are not distinguishable through the backend contract, which returns a boolean; the behaviour is
  pinned by a test rather than papered over.

### Patch Changes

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

## 0.2.3

### Patch Changes

- 5e346e1: The webhook server can be started again after being stopped.

  `started` and `stopped` were write-once. After a `stop()`, `start()` hit `if (started)` and returned
  without creating a listener — so the server was silently dead: no error, no log, just a port nothing
  answers on. The next `stop()` was a no-op for the same reason, in the other direction.

  Anything that restarts a gateway — a config reload, a reconnect after a network fault, a supervisor
  cycling the process in-band — got a server that reported success and served nothing.

  Fixed in commit 11000cc on 2026-08-29; this changeset was missing, so the fix would have stayed
  unreleased and npm would have gone on serving the broken code.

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

- 8cbf136: **Every published export now carries documentation.** Forty-seven public symbols shipped with no docblock at all, so a consumer hovering `DiscordAdapter`, `SlackAdapter`, `WhatsAppCloudBackend`, `ThreadStore` or any of the error classes got an empty tooltip. Coverage across the eleven packages went from 71.2% to 100% (163/163), measured over the published declarations rather than the source, because a docblock is not documentation until it survives the build.

  The text says what each symbol is for and what constrains it, not what its name already says. `TelegramAdapter` records that a bot cannot enumerate its chats nor speak into one that has not spoken first. `DiscordAdapter` records that reading message content needs a privileged intent enabled in the developer portal, without which every `event.text` arrives empty and nothing says why. `WhatsAppWebBackend` records that it is unofficial and can get a number banned. `shouldDispatchSyncEvent` records that Matrix replays history on sync, which is why a freshly started bot would otherwise answer every message it can still see.

  **`gateway-slack`'s README documented a type that does not exist.** Its usage example imported `GatewayMessageEvent` from `loopzero-gateway`. That name is an internal alias inside the Discord and Telegram adapters (`MessageEvent as GatewayMessageEvent`), never an export. A reader who copied the example got code that did not compile. It now imports `MessageEvent`, which is what `onInbound` actually hands the handler.

  Two docblocks that attached to nothing were reattached: `acquirePidLock` in `gateway-whatsapp` had its documentation stranded thirty lines above, over a different function, and shipped undocumented as a result.

- 82a5099: **A webhook dispatch that rejects no longer ends the process.** Both servers answer the provider before running the handler — deliberately, because LINE and the SMS providers retry a webhook they did not see a 200 for, and waiting on a slow handler turns latency into a duplicate delivery. The cost of answering early is that the dispatch is floated, and a floated rejection is an unhandled one, which terminates Node. It is now caught and written to stderr.

  This is the same defect that was fixed across the other adapters in #41; these two were missed because the gate that catches it only recognised the shape `void this.…`, and both float through a local (`void adapter.dispatch…`). The gate now matches any floated call, which is how these two surfaced.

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

## [Unreleased]

### Added — `loopzero-gateway-sms@0.1.0` (ADRs D389-D396)

- Initial release of the SMS platform adapter for `loopzero-gateway`.
- Multi-backend opt-in: Twilio + Plivo + Vonage (D389). Each peer-dep is optional; install only what you use.
- `SMSAdapter` extending `BasePlatformAdapter` with:
  - `connect()` / `disconnect()` lifecycle (idempotent)
  - `sendMessage()` outbound with multipart `(i/N)` segmentation up to 1600 chars per part (D393), Intl.Segmenter surrogate-safe
  - `onInbound()` subscription (single-handler replace semantics — EC-H)
- `createWebhookServer()` Express helper with per-backend routes (`/sms/twilio`, `/sms/plivo`, `/sms/vonage`) and per-backend HMAC signature validation (D392) — rejects with 401 BEFORE handler dispatch.
- Constructor enforces signing secret (EC-1 absorbed): missing `authToken` throws `ConfigurationError` at construction time, never permits unsigned mode.
- `normalizeE164(input, defaultCountry?)` strict phone normalization via `libphonenumber-js` (D391). Accepts mobile + toll-free US numbers (EC-6).
- `splitForSMS(text, limit=1600)` UTF-16 / grapheme-cluster safe segmentation (EC-7).
- Tracks `SMSInbound` → `SMSMessageEvent` normalization with E.164 enforcement.
- No threading model: SMS conversations are flat per phone-pair (D394). `channel.type` always `"dm"`.
- MMS, group SMS, and budget-charge-per-message are deferred to v0.2 (D395, D396).
