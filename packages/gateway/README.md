# loopzero-gateway

Multi-platform messaging gateway for `loopzero-sdk`. Transport-agnostic primitives — adapters live in separate peer-dep packages.

> **Status: 0.x, pre-1.0.** Breaking changes allowed within the `0.x` line per semver.

## Install

```bash
pnpm add loopzero-gateway loopzero-sdk
# Plus one or more transport adapters:
pnpm add loopzero-gateway-telegram grammy
pnpm add loopzero-gateway-discord discord.js
```


## How each adapter treats `OutboundMessage.format`

**Every adapter honours it** — each reads the field and lets it decide what the platform receives. What they can DO with it differs by platform, and a consumer should not have
to read every package to learn which — so the classes are stated here.

| Platform | What it does with `format` |
|---|---|
| telegram | sets `parse_mode` |
| slack | sets `mrkdwn` |
| matrix | `html` only: sends `formatted_body` + `format: org.matrix.custom.html`, retrying as plain text if the homeserver refuses it. **`markdown` is dropped with a warning** — `formatted_body` promises HTML, and putting markdown there renders literal asterisks AND silently eats any `<tag>` in the text |
| teams | sets `textFormat` on the activity |
| email | sends an `html` part **alongside** `text`, never instead of it. `html` passes through verbatim (the caller owns that trust boundary); `markdown` is HTML-escaped into a `<pre>` block, so it is preserved and readable, not parsed |
| discord, mattermost | markdown is native, so `markdown` needs no flag; **`plain` escapes** `*_\`~` so a user's literal asterisks stay literal |
| line, sms, whatsapp | the platform carries no formatting on this message type — the adapter logs once that the declared format was dropped, rather than discarding it in silence |

**What none of them does is convert markdown to a platform's dialect.** `format` states the
caller's INTENT and lets the transport act on it; translating `**bold**` into WhatsApp's
`*bold*` is a presentation concern, and `channelRendering` (below) is where it happens.

Measured 2026-08-30: before this, two of ten read the field. An agent answered
`**Bom Sucesso (MG)**` and LINE and WhatsApp delivered literal asterisks, which is what a
declared-and-ignored field costs at the far end.


## Sending an agent's reply

`loopzero-presenter`'s `ChatPresenter` turns one agent turn into one chat message: it keeps the
answer's text, drops the model's reasoning and the tool events, and emits once, on `finish`.
`channelRendering(platform)` gives it the two things it needs to know about the destination, as
`{ translate, format }`.

```typescript
import { channelRendering, type MessageEvent } from "loopzero-gateway";
import { type AgentOutputEvent, ChatPresenter } from "loopzero-presenter";
import type { TelegramAdapter } from "loopzero-gateway-telegram";

async function reply(
  adapter: TelegramAdapter,
  event: MessageEvent,
  turn: AsyncIterable<AgentOutputEvent>,
): Promise<void> {
  const presenter = new ChatPresenter({
    channel: event.channel,
    ...channelRendering(event.platform),
  });
  for await (const output of turn) {
    for (const message of presenter.present(output)) await adapter.sendMessage(message);
  }
}
```

A hand-written loop that concatenates every event carrying `text` sends the reasoning too: one
reply reached a phone as `"TheHi! 👋"`, `"The"` being the start of the model's thinking. Build one
presenter per turn; it keeps state between `present()` calls.

| Platform | `translate` | `format` |
|---|---|---|
| whatsapp | `**b**` to `*b*`, `*i*` or `_i_` to `_i_`, `~~s~~` to `~s~`, `` `c` `` to ` ```c``` ` | `plain` |
| slack | `**b**` to `*b*`, `*i*` or `_i_` to `_i_`, `~~s~~` to `~s~`, `` `c` `` kept | `markdown` |
| discord, mattermost, teams, signal, nextcloud_talk | unchanged | `markdown` |
| telegram, matrix, email, line, sms, imessage, google_chat, irc, nostr, feishu_lark, synology_chat, tlon_urbit, twitch | the markers removed, their content kept | `plain` |

- Only the four inline markers are translated: bold, italic, strikethrough and inline code.
  Headings, links, lists and block quotes reach every platform unchanged.
- **Fenced code blocks are not handled yet, and they come out wrong.** The inline-code rule
  rewrites a fence's backticks: a three-backtick fence becomes one backtick on the plain
  platforms and seven on whatsapp. Do not send a fenced block to a platform that does not render
  markdown.
- Telegram gets plain text on purpose. Its adapter maps `markdown` to legacy Markdown, which
  refuses a reply with an unpaired `_` or `*`, and the send fails with no retry.
- These renderings are inferred from each platform's documented syntax and from what each adapter
  does with `format`; none was observed on a real client.
- The presenter never splits. Each adapter's `sendMessage` splits a long message at its own
  platform's limit, as it always has.
- `splitKeepingRows(text, partLimit, { unit })` cuts at grapheme boundaries and keeps table rows
  whole. `partLimit` counts UTF-16 units by default; `unit: "codepoint"` counts code points (it
  needs a positive integer, and throws `RangeError` for a single grapheme longer than the limit).
  Any other `unit` throws `RangeError`.
- `channelRendering` throws a `RangeError` for a platform it does not know, rather than letting
  the presenter fall back to markdown.
- `loopzero-presenter` is your dependency, not this package's: `loopzero-gateway` does not depend
  on it.

## Sending through an outbox

A reply sent straight from the code that wrote it is lost when the process stops before the platform
answers. `Outbox` writes it to a job queue first, under a key you choose, and a job sends it with
`deliverQueued`. The same key queued again is not sent again, messages to one channel go out in the
order they were queued, and a failure is retried by the queue.

The queue is anything with the shape of loopzero's `JobBackend.enqueue`; `PostgresJobBackend`
fits as is, and this package does not depend on loopzero.

```typescript
import { DeliveryRouter, deliverQueued, Outbox } from "loopzero-gateway";
import { defineJob, PostgresJobBackend } from "loopzero/server/jobs";

declare const backend: PostgresJobBackend;
declare const router: DeliveryRouter;

const outbox = new Outbox({ queue: backend });
await outbox.send(
  { platform: "slack", channel: { id: "C123", type: "group" }, text: "Weekly report" },
  { key: "weekly:2026-49" },
);

// One send per run; minIntervalMs keeps the channel busy for that long after it.
export const gatewayOutbox = defineJob("gateway-outbox", {
  maxAttempts: 5,
  handler: ({ input, signal }) => deliverQueued(router, input, { minIntervalMs: 1000, signal }),
});
```

`deliverQueued` throws `DeliveryRetryLaterError` for a failure a retry may fix (`rate_limit`,
`timeout`, `server_error`, `network_error`, `not_connected`). It carries the platform's
`retryAfterMs` as `retryAfterSeconds`, which loopzero's runner waits before the next attempt. Any
other code throws `DeliveryRefusedError`, marked `nonRetryable`. Image, audio and video bytes are
stored in base64; a file read from a stream is refused, because a queue cannot hold a stream.

A process that stops after the platform accepted a message and before the job is marked done sends
it again on the retry: platforms take no idempotency key for a message.

## Receiving an image

An inbound event may carry `images`, a list of `InboundImage`: `mediaType`, optional `size` and
`filename`, and `read()`, which fetches the bytes on its first call and returns the same bytes
after. Nothing is downloaded until a hook or the handler calls `read()`, so a `pre_inbound` hook
that refuses a sender costs no request. `read()` rejects when the platform cannot deliver the
bytes, with a message that is safe to log. Mattermost, Slack, Discord and Matrix fill `images`; an adapter that
does not read images leaves the field out.

## Sending an image

`ctx.reply` takes an optional `attachments` list of images, each an `OutboundAttachment`: its
bytes (`data`, a `Uint8Array`), their `mediaType`, and an optional `filename`. The runner carries
the list to the adapter's `sendMessage` as `OutboundMessage.attachments`, by reference, and leaves
an empty list out. `post_outbound` hooks see the same outbound, image bytes included. Do not change
the bytes or the list until the reply's promise settles: Telegram reads each image only when its
turn comes. `DeliveryRouter.send` takes the same `attachments` field for a scheduled delivery.

Discord, Matrix, Mattermost, Slack, Telegram and X send attachments today;
`adapter.capabilities.attachments` lists the kinds each one sends. Code that holds the adapter reads `supportsAttachments` before
attaching: every other adapter reports `false` and refuses an outbound carrying attachments with
`attachments_unsupported`, making no platform call, so an image is never dropped in silence. An
edit carrying attachments is refused the same way on every adapter, those two included.
`BasePlatformAdapter`, `OutboundAttachment` and `SendResult` come from `loopzero-gateway`.

```typescript
async function sendChart(
  adapter: BasePlatformAdapter,
  channel: OutboundMessage["channel"],
  chart: OutboundAttachment,
): Promise<SendResult> {
  // No image send on this platform: say so in text instead.
  if (!adapter.supportsAttachments) {
    const text = "The chart is ready, but this chat cannot show images.";
    return adapter.sendMessage({ channel, text });
  }
  return adapter.sendMessage({ channel, text: "Here is the chart.", attachments: [chart] });
}
```

The runner and the router answer `attachments_unsupported` themselves, with no `sendMessage` call,
when the adapter does not declare `supportsAttachments`, so an adapter that ignores the field
cannot drop the image and report success. A handler, which receives no adapter, branches on that
code:

```typescript
const sent = await ctx.reply("Here is the chart.", { attachments: [chart] });
if (sent.error?.code === "attachments_unsupported") {
  await ctx.reply("The chart is ready, but this chat cannot show images.");
}
```

| Code | When |
|---|---|
| `attachments_unsupported` | the adapter cannot send attachments or this kind, the outbound is an edit, or a file's media type is outside `capabilities.files.mediaTypes` |
| `attachment_too_large` | an attachment is over the platform's limit; for a file, `capabilities.files.maxBytes` |
| `invalid_attachment` | Telegram only: `attachments` is not a list, holds more than 10 attachments, an entry has no bytes, an image is over 10 MiB, or an audio clip is over 50 MiB or its `mediaType` is not `audio/*` |

An adapter that is called directly (not through `GatewayRunner` or `DeliveryRouter`) refuses attachments it cannot send with `this.refuseAttachments(out)`, a protected helper on `BasePlatformAdapter` that returns `attachments_unsupported` or `undefined`. The function behind it, `refuseUnsupportedAttachments(adapter, out)`, is exported from `loopzero-gateway`.

## Sending and receiving files

A `file` attachment hands a person a document: an exported transcript, a PDF, a CSV. It is an
`OutboundFileAttachment` with a `filename` (required: the person sees it, and most clients open a
file by its extension), a `mediaType`, and `data`, either the bytes or an `OutboundFileSource`
(`size` plus `stream()`), which a `Blob`, a `File` and `fs.openAsBlob(path)` all satisfy, so a file
on disk is sent without reading it first.

```typescript
import { openAsBlob } from "node:fs";

const transcript = await openAsBlob("./transcript.md", { type: "text/markdown" });
const sent = await ctx.reply("Here is our conversation.", {
  attachments: [{ kind: "file", filename: "transcript.md", mediaType: "text/markdown", data: transcript }],
});
if (sent.error?.code === "attachments_unsupported") {
  await ctx.reply("This channel cannot take files; ask me to paste it instead.");
} else if (sent.error?.code === "attachment_too_large") {
  await ctx.reply("The transcript is too large for this channel.");
}
```

An adapter that sends files declares `fileUpload`, a `FileUploadCapability`: `maxBytes`, the
largest file one send takes, and optionally `mediaTypes`, the types it takes (exact, or `type/*`).
It is reported as `capabilities.files`, and `capabilities.attachments` lists `"file"` exactly when
it is present. `ctx.reply` and `DeliveryRouter.send` check a file before the adapter is called:
an adapter without `fileUpload` answers `attachments_unsupported`, a file over `maxBytes`
`attachment_too_large`, a media type outside `mediaTypes` `attachments_unsupported`, and a file
with no name or no bytes `invalid_attachment`, all with no platform call. An adapter written before
files existed therefore never receives one. The same check is exported as
`refuseFileAttachment(file, capability, platform)`, and `readFileAttachment(file, maxBytes)` reads a
source once, stopping as soon as it passes `maxBytes`, whatever `size` it declared.

| Adapter | How a file goes out | Limit |
|---|---|---|
| Telegram | `sendDocument` | 50 MiB |
| Slack | `files.getUploadURLExternal`, upload, `files.completeUploadExternal` | 1 GB |
| Discord | multipart attachment of a message | 20 MiB, 10 per message |
| Mattermost | `uploadFile`, then a post naming the file id | 100 MiB (server default) |
| Matrix | media upload, then `m.file`; encrypted per the spec in an encrypted room when `encryption` is set, refused with `encrypted_room_unsupported` otherwise | `maxFileBytes`, default 50 MiB |
| X | chunked media upload; only `video/mp4` | 100 MiB |

Every other adapter refuses a file with `attachments_unsupported`.

An inbound event may carry `files`, a list of `InboundFile` shaped like `InboundImage`: what the
platform sent as a document rather than as a photo or a voice note. Nothing is downloaded until
`read()` is called. Telegram (polled messages), Slack, Discord, Mattermost and Matrix fill it.

## Sending cards

`ctx.reply` and `DeliveryRouter.send` take an optional `card`, one description that each platform draws
in its own layout. The text goes before it and may be empty.

```ts
import type { CardSpec } from "loopzero-gateway";

const card: CardSpec = {
  title: "Sales this week",
  sections: [
    { kind: "metric", label: "Orders", value: "42", change: "+12%" },
    { kind: "table", columns: ["Region", "Total"], rows: [["North", "30"], ["South", "12"]] },
    { kind: "link", label: "Open the report", url: "https://shop.example/report" },
  ],
};
const sent = await ctx.reply("", { card });
if (sent.error?.code === "cards_unsupported") await ctx.reply(cardPlainText(card));
```

A section is `text`, `fields`, `metric`, `table`, `image` or `link`. Every string is plain text: an
adapter escapes what its platform reads as markup.

| Platform | A card becomes | Limits checked before sending |
| --- | --- | --- |
| Slack | Block Kit blocks, with a `table` block | 100 rows with the header, 20 columns, 10000 characters in tables, 50 blocks |
| Teams | an Adaptive Card in a message of its own | 80 KB, 20 columns, 6 links |
| Discord | embeds, a table in a code block, links as buttons | 6000 characters, 10 embeds, 25 links |
| Telegram | an HTML message, a table in `<pre>`, links as buttons | 4096 characters, or 1024 and one image when there is an image |

An adapter that shows cards declares `capabilities.cards`, whose `problems(card)` lists what it cannot
show. The runner and the router refuse a card elsewhere as `cards_unsupported`, and one that is
malformed, over a limit or sent with attachments as `invalid_card`, with the list in
`error.problems`. Nothing is sent either way. An edit does not take a card.

## Sending buttons

`ctx.reply` and `DeliveryRouter.send` take an optional `buttons` field: rows of
`OutboundButton`, top row first, each with a `label` and an `action`. An action is one of three
kinds:

| `action.kind` | What a press does | Telegram | How other platforms could map it |
| --- | --- | --- | --- |
| `url` | opens `url` in the browser | URL button | Discord link button, Slack button `url`, LINE URI action |
| `callback` | sends `data` back to the app | not yet (see below) | Discord `custom_id`, Slack `action_id`, LINE postback |
| `web_app` | opens `url` as an app inside the chat client | Mini App button, private chats only | LINE LIFF URL |

```ts
import type { OutboundButtonRows } from "loopzero-gateway";

const panel: OutboundButtonRows = [
  [{ label: "Open panel", action: { kind: "web_app", url: "https://panel.example/app" } }],
];
const sent = await ctx.reply("Open the panel.", { buttons: panel });
if (sent.error?.code === "buttons_unsupported") {
  await ctx.reply("Open the panel at https://panel.example/app");
}
```

An adapter declares the buttons it renders as `capabilities.buttons`: the `actionKinds` it sends
and, where its platform documents them, `maxRows`, `maxButtonsPerRow` and `maxCallbackDataBytes`.
The runner and the router read it before `sendMessage`: buttons on an adapter that declares none,
or of a kind it does not list, are refused as `buttons_unsupported`; an empty row, a blank label,
an unknown kind or a row over a declared limit as `invalid_buttons`. Nothing is sent either way,
so a button is never dropped in silence. Code that calls `sendMessage` directly reads
`capabilities.buttons` first, or calls `refuseUnsupportedButtons(adapter, out)`.

A chat command answers with buttons through `HookDecision.buttons`, next to its `message`:

```ts
commandHook([
  {
    name: "panel",
    description: "open the panel",
    run: () => ({ block: true, message: "Open the panel.", buttons: panel }),
  },
]);
```

A refused auto reply reaches `post_outbound` with its `SendResult` and is written to stderr as
`auto-reply refused: <code>: <message>`. Today only Telegram declares buttons (`url` and
`web_app`); every other adapter refuses them.

## Voice notes and spoken replies

An inbound event may carry `audio`, an `InboundAudio`: `read()`, which returns the voice note's
bytes as a `Uint8Array`, `size` (the length in bytes the platform reported, absent when it
reported none), `mediaType` (such as `audio/ogg`) and `durationSeconds`, a whole number the
platform reported (0 when it reported none). The bytes are fetched on the first `read()` and
cached, so a `pre_inbound` hook that refuses a sender causes no download. `read()` rejects when
the bytes cannot be fetched; the message never carries a credential. The field is optional and
absent on every message without a voice note. Only the Telegram adapter fills it today, and only
for updates it polls: a voice arriving through a webhook is not read. Migrating from `audio.data`:
`const data = await event.audio.read()`.

To answer with speech, attach an audio clip: `{ kind: "audio", mediaType: "audio/ogg", data }`.
`OutboundAttachment` is a union of the image and the audio member, told apart by `kind`; code
that switches on `kind` exhaustively gains a case. Every adapter but Telegram refuses an audio
attachment as it refuses an image, with `attachments_unsupported` and no platform call.

```typescript
const runner = new GatewayRunner({
  adapters: [adapter],
  handler: async (event, ctx) => {
    if (event.audio === undefined) return;
    const text = await transcribe(await event.audio.read(), event.audio.mediaType);
    const speech = await synthesize(await answer(text));
    await ctx.reply(text, { attachments: [{ kind: "audio", mediaType: "audio/ogg", data: speech }] });
  },
});
```

### Folding a transcript into the turn text

A voice note's `text` is empty, so the agent would see nothing. `withMediaUnderstanding` wraps a
handler and appends one line per item to `text`: `[Audio transcript: ...]`, or
`[Attachment of type audio/ogg could not be understood]` when the function throws, or its `read()` rejects, or the payload (`size`, or the bytes read) exceeds `maxBytes` (default 20 MiB), or `[Attachment of type audio/ogg not understood]` when no
function is configured; the audio is read only when a function is configured. The media type is sanitized to `[\w/.+-]`, the event keeps `audio`, and
the handler always runs once. `write` receives one line per failure with the type and error name
only. The gateway makes no network call; pass plugin-voice's `transcribe`:

```typescript
import { GatewayRunner, withMediaUnderstanding } from "loopzero-gateway";
import { transcribe } from "loopzero-plugin-voice";

const runner = new GatewayRunner({
  adapters: [adapter],
  handler: withMediaUnderstanding(answer, {
    transcribe: (audio) => transcribe(audio, voiceConfig),
  }),
});
```

`describeImage` is accepted for when events carry image bytes; no adapter fills them today.

## Editing a sent message

Six adapters can replace the text of a message they sent, keeping its id: Telegram, Discord,
Slack, Mattermost, Matrix and Teams. E-mail, SMS, LINE and WhatsApp cannot, because their
platforms have no edit call. A caller that wants a reply to appear as a preview and then become
the final text reads `supportsEdit` before it starts, and falls back to `sendMessage` whenever an
edit is refused. `BasePlatformAdapter`, `OutboundMessage` and `SendResult` come from
`loopzero-gateway`.

```typescript
async function sendWithPreview(
  adapter: BasePlatformAdapter,
  out: OutboundMessage,
  preview: string,
): Promise<SendResult> {
  // No edit call on this platform: send the final text once.
  if (!adapter.supportsEdit) return adapter.sendMessage(out);
  const sent = await adapter.sendMessage({ ...out, text: preview });
  if (!sent.ok || sent.messageId === undefined) return adapter.sendMessage(out);
  // The preview must fit one message; edit_too_long and every other refusal fall back to a send.
  const edited = await adapter.editMessage(sent.messageId, out);
  return edited.ok ? edited : adapter.sendMessage(out);
}
```

`supportsEdit` is set at construction and does not change with `connect()`. `editMessage` never
throws on a platform error; it answers with a `SendResult`, and these refusals make no edit
request:

| Code | When |
|---|---|
| `edit_unsupported` | the adapter cannot edit (the four above), or a Matrix client injected without `sendMessage` |
| `edit_too_long` | the text would need more than one platform message, counted after a `plain` text is escaped as a send escapes it; an edit replaces one message and is never split. Matrix has no length check |
| `invalid_message_id` | the id is empty, or on Telegram not a positive integer |
| `empty_text` | the text is empty, or on Teams only whitespace |
| `not_connected` | the adapter is not connected, where its `sendMessage` checks that too (all but Telegram and Discord) |
| `invalid_channel` | Telegram only: the channel id is not numeric, as on a send |
| `encrypted_room_unsupported` | Matrix only: the room is encrypted, as on a send |

Any other refusal comes from the platform, mapped as `sendMessage` maps it. Keep the preview
within one message, and edit only a message this adapter sent: on Matrix an edit is an
`m.replace` event, and clients apply it only to an event from the same sender. An edit whose
markup the platform refuses is not retried as plain text. When an edit is refused, the sample
sends the final text as a new message, so the preview stays above it.

`supportsEdit` says that the adapter has an edit call, not that every edit is accepted. Treat
`edit_unsupported` from an adapter that reports `true` as "stop previewing", like any other
refusal. Where an adapter checks the connection, `not_connected` is answered before
`invalid_message_id`.

The adapters do not order edits. Two edits of the same message that are in flight at once can
reach the platform in either order, and the one that lands last stays on screen; on Matrix each
edit is a separate event and clients show the newest. Await each edit before sending the next,
or keep one in flight and send only the latest text when it settles.

## Streaming a reply

A handler that receives its answer a piece at a time (a model's token stream) writes it through
`ctx.stream()`. On an adapter that declares `streamingPreview` (Telegram, Slack and Discord) the
reply shows as one message that is edited while the text grows; `finish()` edits it into the
final text. On every other adapter nothing is sent until `finish()`, which sends the whole text
once, as `ctx.reply` would.

```typescript
const runner = new GatewayRunner({
  adapters: [adapter],
  handler: async (event, ctx) => {
    const reply = ctx.stream({ format: "markdown" });
    for await (const delta of model.stream(event.text)) reply.append(delta);
    const sent = await reply.finish();
    if (!sent.ok) console.error(sent.error);
  },
});
```

- The first preview waits until the text holds 30 non-blank characters (`minInitialChars`), so a
  push notification shows more than a word. A reply shorter than that is sent once.
- Requests never overlap and are spaced by the adapter's `minUpdateIntervalMs` (1 s on Telegram
  and Discord, 1.5 s on Slack); text that arrives meanwhile is coalesced into the next edit.
- Text longer than one message (`maxCharsPerMessage`) continues in a new message, cut where
  `chunkText` would cut it: at a paragraph, line or word, with a fenced code block closed and
  reopened and a table row kept whole. An open code fence is closed in the preview.
- A preview the platform refuses in the reply's format (a half-written `**` that Telegram's
  parser rejects) is retried in the adapter's default format. `rate_limit` delays the next
  preview by its `retryAfterMs`. `edit_too_long` makes the parts smaller. Any other refusal stops
  the preview (reported once on stderr) and `finish()` sends what it did not deliver as new
  messages, so no text is lost; the stale preview stays above them.
- `finish()` resolves `ok` with the id of the last message, or with the first error. A final
  request answered `rate_limit` with a `retryAfterMs` of at most 10 s is retried once.
- `post_outbound` fires once, on `finish()`, with the whole text. Previews do not fire it.
- A stream the handler leaves unfinished is finished by the runner when the handler returns or
  throws, unless it holds no text. `append` or `finish` after `finish()` throws
  `GatewayLifecycleError` with code `stream_finished`.

`StreamingReply` is exported for code that holds an adapter directly:
`new StreamingReply(adapter, { channel, format, replyTo, minUpdateIntervalMs, minInitialChars, maxRetryAfterMs, onFinished })`.
`minUpdateIntervalMs` can only raise the adapter's interval. A non-integer or non-positive option,
or a `maxCharsPerMessage` of 32 or less, throws `GatewayConfigurationError` with code
`invalid_streaming_option`. An adapter declares the capability with
`override readonly streamingPreview: StreamingPreviewCapability = { minUpdateIntervalMs, maxCharsPerMessage(format) }`;
it is ignored unless `supportsEdit` is `true`, and `adapter.capabilities.streamingPreview` reports
it. `splitFirstChunk(text, options)` returns the first cut `chunkText` makes and the text after it,
or `undefined` when the text fits.


## Showing the steps of a long task

A handler that works for a while (reads three sources, writes a summary, posts it) shows its steps
with `ctx.checklist()`: one message, sent as a reply to the triggering message and edited in place
as each step moves from pending to running to done.

```typescript
const list = ctx.checklist({ title: "Weekly rival check", showAfterMs: 3000 });
const read = list.add("Read the pricing pages", "running");
await readPricing();
list.set(read, "done");
list.add("Write the summary", "running");
const answer = await summarize();
await list.finish("done");
await ctx.reply(answer);
```

- Each step is shown as `▫️` pending, `⏳` running, `✅` done, `❌` failed or `➖` skipped.
- Edits are paced like a streamed reply: one request in flight, spaced by the adapter's
  `minUpdateIntervalMs`, with only the latest state sent. `rate_limit` delays the next edit by its
  `retryAfterMs`; any other refusal stops the list (reported once on stderr) and the task goes on.
- `showAfterMs` keeps a task that finishes sooner from showing a list, so a quick answer comes
  alone. `buttons` (a Stop button, say) show while the task runs; `finish()` takes them off.
- When the steps do not fit in one message (`maxChars`, default the adapter's preview size), the
  oldest finished steps fold into one line such as `✅ 5 steps done`.
- `finish("done" | "failed" | "cancelled")` marks the running steps done, failed or skipped. A
  list the handler leaves unfinished is finished by the runner: `done` when the handler returned,
  `failed` when it threw. `add`, `set` or `finish` after `finish()` throws `GatewayLifecycleError`
  with code `checklist_finished`.
- On an adapter that cannot edit nothing is sent: a new message per step would flood the chat.

`ProgressChecklist` is exported for code that holds an adapter directly, as a job that answers a
webhook does: `new ProgressChecklist(adapter, { channel, title, replyTo, buttons, showAfterMs, minUpdateIntervalMs, maxChars, maxRetryAfterMs })`.
## Adapter capabilities

Every adapter has a `capabilities` getter, so an app reads what a channel can do instead of
keeping a table of platform names:

```ts
const { edit, attachments, typing, reactions, threads, maxMessageChars } = adapter.capabilities;
```

- `edit` is `supportsEdit`.
- `attachments` lists the kinds the adapter sends (`"image"`, `"audio"`, `"file"`); `[]` when
  none. An adapter that sets only `supportsAttachments = true` reports `["image"]`; one that sends
  audio sets the protected `attachmentKinds`, and one that sends files declares `fileUpload`.
- `files` is present when the adapter sends files: `maxBytes` and, when limited, `mediaTypes`.
- `buttons` is present when the adapter renders buttons under a message (see "Sending buttons").
- `typing` and `reactions` are `true` when the adapter overrides `startTyping` and `react`.
- `threads` is `false` and `maxMessageChars` is `undefined` unless an adapter overrides the
  getter, as Telegram, Slack and Discord do.
- `streamingPreview` is present when the adapter edits and declares it (see "Streaming a reply").

The type is exported as `AdapterCapabilities`.

## Send error codes

A failed `SendResult` carries `error: { code, message, retryAfterMs?, platformCode? }`. `code` is a
`SendErrorCode`, or a platform-specific string an adapter has not mapped yet.

| Code | Used when |
| --- | --- |
| `empty_text` | core: the message has no text |
| `not_connected` | core: the adapter is not connected |
| `invalid_channel` | core: the channel is not valid for the adapter |
| `attachments_unsupported` | core: attachments sent to an adapter that cannot send them, or a file to one without `fileUpload` |
| `invalid_attachment` | an attachment is malformed: no bytes, no file name, not an object |
| `buttons_unsupported` | core: buttons sent to an adapter that does not render them, or not this kind; Telegram: a `web_app` button outside a private chat |
| `invalid_buttons` | an empty row, a blank label, an unknown kind, a row over a declared limit, or a URL the platform would refuse |
| `attachment_too_large` | an attachment is over the platform's limit; nothing was sent |
| `rate_limit` | the platform throttled the send (HTTP 429); `retryAfterMs` holds the wait |
| `permission_denied` | the credential may not post here (HTTP 403) |
| `auth_failed` | the credential was rejected (HTTP 401) |
| `timeout` | the request timed out (HTTP 408) |
| `server_error` | the platform failed (HTTP 5xx) |
| `network_error` | the request got no answer |
| `platform_error` | any other platform refusal |

`sendErrorFromHttp(status, message, { retryAfter, platformCode, now })` builds the `SendResult`
for an HTTP status; `retryAfter` is a `Retry-After` value in seconds or an HTTP date. It throws
`RangeError` when `status` is not an integer in 100..599. Adapters still return their own codes
today (`rate_limited`, `no_permission`, `<platform>_http_error`); moving them onto the shared
codes is follow-up work.

## Chat commands

`commandHook` is one `pre_inbound` hook for many commands. It recognises a command behind one leading mention (`<@U123> /help`, `@bot /help`) and with Telegram's `@bot` suffix (`/help@my_bot`), matches the name exactly (`/new chat` is `/new` with arg `chat`; `/newer` passes through), and answers `/help` with `helpText(commands)`.

```ts
import { commandHook } from "loopzero-gateway";

const hook = commandHook([
  { name: "new", description: "Start a new chat", arg: "none", run: () => ({ block: true, message: "Reset." }) },
  { name: "think", description: "Set thinking", usage: "/think off|low|medium|high", run: (_e, arg) => ({ block: true, message: `think=${arg}` }) },
]);
```

A command declared `arg: "none"` given an argument (or `"required"` given none) replies with its usage line instead of running. Two commands with the same name throw `GatewayConfigurationError` with code `duplicate_command`. `parseChatCommand(text, { prefixes })` is exported for apps that parse on their own.

## Access policy and pairing

`createAccessPolicyHook` decides who may talk to the agent. Owners (`<platform>:<senderId>` keys),
allowlisted and paired senders pass, only on platforms where `isAuthenticated` is true; an owner or
allowlist key on any other platform makes the constructor throw `unauthenticated_owner`. A DM from
anyone else follows `dm`: `open` passes, `disabled` is silent, `allowlist` answers `refusalText`,
`pairing` answers a 6-digit code and tells the sender to ask the owner for `/approve <code>`. A
refused sender is answered at most once per `refusalIntervalMs` (default one hour). An
unauthenticated sender is never answered. In a group a stranger gets no reply unless `groups: "open"`.
The owner's `/approve <code>` is answered "Paired." and never reaches the agent. A failure inside
the hook is logged (redacted) and becomes a silent block.

`messages` overrides the replies the hook sends; each omitted key keeps its default:

| Key           | Type                     | Default                                                                  |
| ------------- | ------------------------ | ------------------------------------------------------------------------ |
| `pairingCode` | `(code: string) => string` | ``Your pairing code is ${code}. Ask the owner to send /approve ${code}.`` |
| `invalidCode` | `string`                 | `Unknown or expired code.`                                               |
| `failedSave`  | `string`                 | `Saving the pairing failed. Check the storage and send the code again.`  |
| `paired`      | `string`                 | `Paired.`                                                                |
| `pairingOff`  | `string`                 | `Pairing is not enabled.`                                                |

```typescript
import { createAccessPolicyHook, createFilePairingStore } from "loopzero-gateway";

const hook = createAccessPolicyHook({
  owners: new Set(["telegram:12345"]),
  dm: "pairing",
  isAuthenticated: (p) => p === "telegram",
  pairing: createFilePairingStore({ dir: "./state" }),
});
```

`createFilePairingStore` keeps paired senders in `pairing.json` (mode 0600, written through a temp
file and a rename) and pending codes in memory for one hour. A missing file is an empty store; an
unreadable or malformed one throws `pairing_store_unreadable`. `senderKey(platform, id)` builds the
key; email ids compare case-insensitively.

## Agent bindings

When one gateway serves several agents, `createAgentBindings` picks the agent per message. A rule names an `agent` and any of `platform`, `account` and `peer` (the sender id in a DM, the channel id otherwise). A rule matches when every field it sets equals the message's. The most specific match wins (peer 4, account 2, platform 1), ties go to the earlier rule, and no match gives `defaultAgent`.

```ts
import { bindingStrategy, createAgentBindings, defaultStrategy, SessionRouter } from "loopzero-gateway";

const bindings = createAgentBindings({
  defaultAgent: "personal",
  agents: ["personal", "support"],
  rules: [{ agent: "support", platform: "slack" }],
});
const router = new SessionRouter(bindingStrategy(bindings, defaultStrategy));
```

`accountOf(event)` says which bot account received the event when the app runs several. Creation throws `GatewayConfigurationError` with code `unknown_agent` for a default or rule naming an agent not in `agents`, and `empty_binding_rule` for a rule with no `platform`, `account` or `peer`. `bindingStrategy` prefixes the inner key with the escaped agent name, so two agents never share a session.

## Session scopes

`scopedStrategy` builds a `SessionRouter` strategy with a DM scope. Every segment is escaped with the shared injective `sanitize` (`_` to `__`, `-` to `_d`) and joined with `-`, so distinct inputs never share a key. `dm` is always the second key segment, so a DM key never equals a group or thread key.

| `dmScope` | DM key |
| --- | --- |
| `main` | `_m-dm` (every DM is one conversation) |
| `per-peer` | `_p-dm-<peer>` for a sender in `peerLinks` (`"<platform>:<senderId>"` to a peer name, shared across platforms); an unlinked sender gets the `per-channel-peer` key |
| `per-channel-peer` | `<platform>-dm-<sender>` |
| `per-account-channel-peer` | `<platform>-dm-<accountLabel>-<sender>` (needs `accountLabel`) |

Groups ignore `dmScope`: `<platform>-grp-<channel>`, or `<platform>-grp-<channel>-<sender>` with `groupScope: "channel-sender"`. A thread with a topic is `<platform>-tpc-<channel>-<topic>`.

```ts
import { scopedStrategy, SessionRouter } from "loopzero-gateway";

const router = new SessionRouter(
  scopedStrategy({ dmScope: "per-peer", peerLinks: new Map([["telegram:42", "ana"], ["slack:U1", "ana"]]) }),
);
```

### Adopting the strategy with stored sessions

An app that already stored sessions under its own keys can keep them with `keys`, which replaces the `main` key and the linked-peer key. `peer` gets the raw peer name. Match your existing encoding exactly, and keep the keys distinct from every other key the strategy produces, or conversations will merge. Unlinked senders, groups and threads keep the default keys.

```ts
scopedStrategy({
  dmScope: "per-peer",
  peerLinks,
  keys: { main: "main", peer: (name) => `peer-${name}` },
});
```

Creation throws `GatewayConfigurationError` with code `invalid_session_scope` for `per-account-channel-peer` without a non-empty `accountLabel`, or for an empty peer name. It never throws per event.

## Keeping a credential across restarts

`CredentialStore` is a `get(key)` / `set(key, value)` interface. `createFileCredentialStore(dir)`
keeps one file per key under `dir` (mode 0600, written to a temp file and renamed). Keys match
`[A-Za-z0-9._:-]+`, otherwise `set` and `get` throw `GatewayConfigurationError` with code
`invalid_credential_key`. `get` returns `undefined` for a missing key; any other read error throws
code `credential_store_unreadable`. `loopzero-gateway-x` uses it to keep a rotated refresh token.

## Caching an expiring access token

`createTokenCache({ fetchToken })` holds one access token. `get()` returns the cached token, or
runs `fetchToken` once and gives the same result to every concurrent caller. A token is refreshed
`marginMs` (default 60 000) before it expires; its lifetime is `expiresInS` from `fetchToken`, or
`defaultTtlS` (default 7200) when that is absent or not positive. `get({ force: true })` skips the
cache but still joins a fetch already in flight. `clear()` forgets the token, and a fetch that was
running at that moment does not store its result. A failed fetch rejects every waiting caller and
is not cached. The signal passed to `get` reaches `fetchToken` only for the caller that starts the
fetch. `now` replaces the clock in tests.

## Talking JSON-RPC to a child process

`JsonRpcLineClient` speaks line-framed JSON-RPC 2.0 over a child's stdio. `request(method, params, timeoutMs)` always resolves an `RpcOutcome` (`result`, `error` with `code`, `message` and optional `data`, `timeout`, or `disconnected`) and never rejects. Messages with a method and no id go to `onNotification`; non-JSON and non-object lines are skipped. When the child closes or errors, every pending request settles as `disconnected` and `onClosed` fires once. `close(reason)` does the same without killing the child.

```ts
const rpc = new JsonRpcLineClient(child, "my-adapter", onNotification, onClosed);
const outcome = await rpc.request("version", {}, 5_000);
```

## Architecture (5 pieces)

| Module | Responsibility |
|---|---|
| `BasePlatformAdapter` | Contract every adapter implements: `connect`, `disconnect`, `sendMessage`, `onInbound` |
| `GatewayRunner` | Orchestrator: holds adapters, dispatches inbound events to your handler |
| `SessionRouter` | Pure function: `MessageEvent → agentId` (composes `Agent.resume`, ADR D174) |
| `DeliveryRouter` | Dispatch outbound messages (composes `Cron`, ADR D175) |
| `HookExecutor` | `pre_inbound` / `post_outbound` / `on_error` hooks (own contract, ADR D176) |

## Minimal example

```typescript
import { Agent } from "loopzero-sdk";
import { GatewayRunner, SessionRouter } from "loopzero-gateway";
import { TelegramAdapter } from "loopzero-gateway-telegram";

const router = new SessionRouter();
const adapter = new TelegramAdapter({ token: process.env.TELEGRAM_BOT_TOKEN! });

const runner = new GatewayRunner({
  adapters: [adapter],
  handler: async (event, ctx) => {
    const agent = await Agent.resume(router.resolveAgentId(event), {
      apiKey: process.env.OPENROUTER_API_KEY!,
      model: { id: "openai/gpt-4o-mini" },
    });
    const run = await agent.send(event.text);
    const result = await run.wait();
    await ctx.reply(result.result ?? "no reply");
    await agent.dispose();
  },
});

await runner.start();
```

## Wiring channels from descriptors

Each platform package that has one exports a descriptor: a static object listing the channel's
config fields (`required`, `secret`), how to build its adapter (`create`), and, for a channel that
receives webhooks, how to verify and ingest a request (`webhook`). `createChannels` builds every
channel from its descriptor without connecting anything, and `connectFailure: "isolate"` keeps the
channels that connect when another one cannot.

```typescript
import { createChannels, GatewayRunner } from "loopzero-gateway";
import { lineChannel } from "loopzero-gateway-line";
import { telegramChannel } from "loopzero-gateway-telegram";

const { adapters, rejected } = createChannels([
  { descriptor: telegramChannel, config: { token: process.env.TELEGRAM_BOT_TOKEN } },
  {
    descriptor: lineChannel,
    config: {
      channelSecret: process.env.LINE_CHANNEL_SECRET,
      channelAccessToken: process.env.LINE_CHANNEL_ACCESS_TOKEN,
    },
  },
]);
for (const { platform, error } of rejected) console.error(`${platform}: ${error.message}`);
// A rejection names each missing field's environment variable when the descriptor declares `env`.
// Pass `envPrefix` (the prefix you give `configFromEnv`) on an entry for the full variable name.

const runner = new GatewayRunner({
  adapters,
  connectFailure: "isolate",
  handler: async (event, ctx) => {
    await ctx.reply(`got: ${event.text}`);
  },
});

const { connected, failed } = await runner.start();
if (connected.length === 0) throw new Error("no channel connected");
for (const { platform, reason } of failed) console.error(`${platform} did not connect: ${reason}`);
```

To build channels from environment variables, give each descriptor field an `env` name and read it
with `configFromEnv`. It trims values, treats empty or whitespace as unset, lists unset required
variables by full name in `missing`, and returns secret values in `secrets` for a log mask.
`selectVariant` picks one of a descriptor's `variants` (for example a WhatsApp backend).

```typescript
import { configFromEnv, createChannels, selectVariant } from "loopzero-gateway";

const descriptor = selectVariant(whatsappChannel, process.env.APP_WHATSAPP_BACKEND);
const { config, missing, secrets } = configFromEnv(descriptor, process.env, "APP_");
if (missing.length > 0) console.error(`skipped: set ${missing.join(", ")}`);
else {
  const { adapters } = createChannels([{ descriptor, config, envPrefix: "APP_" }]);
  // pass `secrets` to your log mask
}
```

- `createChannels` rejects an entry whose required field is absent, `null` or `""` with a
  `GatewayConfigurationError` coded `missing_required_config` that names the missing variables (`envPrefix` + the field's `env`, or the config key when the field has no `env`), and reports a
  configuration error thrown by `create` the same way. Any other error propagates. It performs no
  network call.
- `createChannels` also returns `channels`: each built adapter paired with the descriptor that built it, in the order of `adapters`.
- `reconnect: { initialDelayMs, maxDelayMs, factor, maxAttempts }` retries an adapter whose
  `connect()` threw a transient error (refused connection, DNS, 5xx) with exponential backoff and a
  stderr line per attempt. It is off unless set, and takes effect only with
  `connectFailure: "isolate"` (under `"rollback"` the start still rejects). A `connect()` that
  returns `false`, or throws a 401/403 credential error, is reported once and never retried.
  `start()` called again afterwards returns the updated `connected` and `failed`.
- `connectTimeoutMs` (under `"isolate"`) gives up on one adapter's `connect()` after that many ms:
  it is reported `timed_out` in `StartResult.failed`, never wired for inbound, and disconnected if
  its `connect()` resolves `true` later. With `reconnect` it is retried like a transient failure.
  `onAdapterState(platform, state, reason?)` fires as each adapter becomes `connected`, `failed`,
  `retrying` or `timed_out`, while `start()` may still be pending; `reason` is redacted. Both are
  ignored under `"rollback"`. `secrets: [...]` masks those exact values (longest first) with
  `[redacted]` in every reason and log line before `redactSecrets` runs (`maskSecrets` is exported).
- `runner.adapter(platform)` returns the registered adapter, connected or not, or `undefined`;
  `runner.connected()` returns the adapters started now, updated by retries and `stop()`.
- `reconnect: { retryFalse: true }` retries a `connect()` that resolves `false` like a throw, on the
  same backoff. A connect abandoned by `connectTimeoutMs` that rejects later is reported once
  through `onAdapterState` as `failed`, redacted.
- `connectFailure` defaults to `"rollback"`: one failed connect disconnects the adapters that did
  connect and rejects `start()`, as before. Under `"isolate"`, `start()` resolves even when every
  adapter failed, so check `connected` before you rely on the runner.
- `start()` resolves a `StartResult` (`{ connected, failed }`) under both values. Code that awaits
  it and ignores the value is unaffected; a type or subclass that declares
  `start(): Promise<void>` needs to change.
- A runner holds one channel per platform: it routes replies and `stop()` by platform.
  `createChannels` enforces this. The first entry built for a platform wins, and a later entry for
  it is rejected with a `GatewayConfigurationError` coded `duplicate_channel` and never built. An
  entry whose `create` returns an adapter reporting another platform than its descriptor is
  rejected with the code `platform_mismatch`, and that adapter is dropped unconnected. A
  runner you build from adapters you constructed yourself is not checked, so give it one adapter
  per platform: with two of one platform the later one sends the earlier one's replies, and the
  earlier one is connected but never disconnected.
- `start()` waits for every connect under both `connectFailure` modes, so a connect that never
  settles blocks it. Under `"rollback"` that holds after a failure too: a failing start rejects
  only once its slowest connect settles.
- `rawBodyCapture(tag, { maxBytes })` (Express webhook routes) answers 413 with
  `{ "error": "request body too large" }` to a body over `maxBytes`. The default is
  `DEFAULT_WEBHOOK_MAX_BYTES`, 1 MiB; pass `Number.POSITIVE_INFINITY` for no limit.
- A webhook channel's request reaches your HTTP route; route it by platform to the descriptor's
  `webhook.verify(adapter, { rawBody, headers })`, then parse the body and pass it to
  `webhook.ingest(adapter, payload)`, which answers `"delivered"`, `"malformed"` or
  `"no_handler"`. Answer the platform with a success status only for `"delivered"`.
  `"no_handler"` means the payload held a message and no handler was subscribed: a request that
  arrives before `start()` resolves, after `stop()`, or for a channel `start()` reported in
  `failed` under `"isolate"`. Acknowledging it loses the message, since the platform does not
  redeliver an acknowledged request.

### Mounting webhooks in a Fetch server

`createWebhookHandler` routes `/webhooks/<platform>` for every `transport: "webhook"` channel. It
answers 404 for an unknown platform, 503 while the platform has not started, 405 for a method the
route does not take, 413 (with `connection: close`) past `maxBodyBytes` (default 1 MiB), 401 when
`verify` fails, 400 for a body that is not JSON or is `"malformed"`, and 503 for `"no_handler"`. A
descriptor with `webhook.handle` answers the request itself (method, URL and query included).
A throw gives 500 with no body and calls `onError(platform, error)`. `statusForDeliver(outcomes)`
maps `deliver()` outcomes to a status, worst wins.

```ts
import { createChannels, createWebhookHandler } from "loopzero-gateway";

const { channels } = createChannels(entries);
const handler = createWebhookHandler({
  channels,
  isStarted: (platform) => runnerStarted.has(platform),
  onError: (platform, error) => log.error({ platform, error }),
});

Bun.serve({ port: 3000, fetch: handler });
```

### Is the sender id authenticated?

A descriptor can say whether `sender.id` is proven by the platform with `senderIdentity`:
`"authenticated"`, or `{ unauthenticated: "why it can be forged" }` for a channel such as email (the
From header) or SMS (the caller id), where the sender writes the id (CWE-290).
`isAuthenticatedSender(descriptor)` is true only for `"authenticated"`. A descriptor that does not
set the field is unknown, and unknown is treated as not authenticated (fail closed), so an app
that lets owners control an agent should refuse owner entries on such a channel.

```typescript
import { isAuthenticatedSender } from "loopzero-gateway";
import { telegramChannel } from "loopzero-gateway-telegram";

isAuthenticatedSender(telegramChannel); // true
```

## Receiving from a LoopZero app

Three repositories share this path. `loopzero` owns the HTTP route and the signature check —
`handleChannelWebhook` verifies the signature, parses the body, and hands your app the parsed JSON
as `payload: unknown`. These packages own the translation. `loopzero-sdk` is used here for one thing
today: redacting a throw before it reaches a log, at two call sites.

```ts
import { parseInbound } from "loopzero-gateway-telegram";

// Inside onMessage. The signature and the JSON parse already happened.
const event = parseInbound(message.payload);
if (event !== null) {
  console.log(`${event.platform} ${event.channel.id}: ${event.text}`);
}
```

`parseInbound` returns `null` rather than throwing for a body it does not recognise. Measured
against `loopzero@0.48.14`: `onMessage` is
awaited **before** the 200 is built, and nothing inside `handleChannelWebhook` catches — so a throw
on an unparseable payload means the 200 is never built. Mounted in a LoopZero route, the rejection
reaches that route's error boundary and is answered **500**: the platform sees a failed delivery
where it expected an acknowledgement.

### WhatsApp, since `loopzero@0.60.0`

Until that release this was impossible rather than undocumented: `loopzero/server/webhook`
exported no `whatsapp` validator, so the `validators` map could not carry one and the path
answered 404 by construction. Meta's subscribe handshake had no seam at all
([getloopscale/loopzero#556](https://github.com/getloopscale/loopzero/issues/556), filed from
here). Both halves exist now, and the wiring needs three things that are easy to miss:

```ts
import { handleChannelWebhook } from "loopzero/server/agent";
import { route } from "loopzero/server/define";
import { whatsapp, whatsappSubscribe } from "loopzero/server/webhook";
import { parseWebhookPayload, WhatsAppAdapter } from "loopzero-gateway-whatsapp";

// The adapter applies the sender allowlist and the group rule, and drops a message addressed to
// another phone number of the same Meta app. `normalizeInboundMessages` alone applies none of them.
const adapter = WhatsAppAdapter.fromCloud(
  {
    accessToken: process.env.WHATSAPP_ACCESS_TOKEN!,
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID!,
    appSecret: process.env.META_APP_SECRET!,
  },
  { allowedSenders: process.env.WHATSAPP_ALLOWED },
);

async function onMessage({ payload }: { payload: unknown }): Promise<void> {
  const envelope = parseWebhookPayload(payload);
  if (envelope === null) return; // not a shape we know — answer normally
  for (const event of adapter.toDeliverableEvents(envelope)) {
    console.log(`${event.from}: ${event.text}`);
  }
}

const handle = ({ request }: { request: Request }) =>
  handleChannelWebhook(request, new URL(request.url).pathname, {
    validators: { whatsapp: whatsapp({ appSecret: process.env.META_APP_SECRET! }) },
    subscribe: { whatsapp: whatsappSubscribe({ verifyToken: process.env.META_VERIFY_TOKEN! }) },
    onMessage,
  });

// BOTH verbs, and `.csrf(false)` on each.
export const GET = route().csrf(false).policy("public").handler(handle).build();
export const POST = route().csrf(false).policy("public").handler(handle).build();
```

- **`GET` as well as `POST`.** Meta calls the endpoint once with
  `?hub.mode=subscribe&hub.verify_token=…&hub.challenge=…` and expects the challenge echoed as
  `text/plain` before it delivers anything. That is what `subscribe` answers. A `GET` on a
  platform that has a validator and no `subscribe` entry is **405**, not 404 — configured, but
  it does not do handshakes.
- **`.csrf(false)` on both.** Without it the route answers `403 CSRF_INVALID: Missing
  X-LoopZero-Action header` before the signature is ever checked, and Meta will never send that
  header. `policy("public")` answers a different question — may an unauthenticated caller reach
  this — and does not lift the CSRF gate. The HMAC is strictly stronger than the header it
  replaces, and Meta carries no session for a third-party page to ride.
- **`appSecret` is the Meta *app secret*,** not the access token. It accepts an array so a
  rotation can verify against either.

This package also exports `verifyWebhookSignature` and `verifyWebhookSubscription`, which do
the same two jobs. Use loopzero's when you are on this seam; ours exist for an app that is not,
and they are what `gateway-sms` uses through its own `createWebhookServer`.

Not verified here: the `loopzero` behaviour above was measured by the session that shipped
0.60.0, driving a scaffolded app over HTTP. What this repository checked is narrower and
stated as such — that `loopzero@0.60.0` does export `whatsapp` and `whatsappSubscribe` from
`loopzero/server/webhook`, that `route` lives on `loopzero/server/define` rather than on the
`loopzero/server` umbrella that warns it is deprecated, and that `parseWebhookPayload` takes the
`unknown` payload `onMessage` hands over. A real delivery from Meta needs an approved app and a public URL, and
has not happened on either side.

`parseInbound` under that name exists on `loopzero-gateway-telegram` and `loopzero-gateway-sms`,
with different arguments: SMS takes `(options, ctx)` because the `SignatureContext` it needs carries
the raw body, the headers and the URL, and `ChannelMessage` provides none of the three — so it is wired through its
own `createWebhookServer` rather than this seam.
Every other adapter exports its translation under its own name — `gateway-line` has
`lineEventToMessageEvent`, `gateway-whatsapp` composes `parseWebhookPayload` with
`WhatsAppAdapter.toDeliverableEvents` — each with its own signature: read the one you are using rather than
assuming this one's.

Adapters whose transport is a long-lived connection rather than a webhook own that transport and do
not go through this seam.

## Verifying webhook signatures

`verifyHmac`, `verifyDigest` and `safeEqualString` do the constant-time
signature compare that webhook adapters otherwise hand-write. They return
`false` (never throw) for a missing, empty, malformed or wrong-prefix
signature; an empty `secrets` value throws `RangeError`.

```ts
import { verifyHmac } from "loopzero-gateway";

// WhatsApp-style: `X-Hub-Signature-256: sha256=<hex>`, over the raw body.
const ok = verifyHmac({
  algorithm: "sha256",
  secrets: [currentSecret, previousSecret], // accepts either during rotation
  message: rawBody,
  signature: req.headers["x-hub-signature-256"] as string | undefined,
  encoding: "hex",
  prefix: "sha256=",
  caseInsensitive: true,
});
```

Timestamp windows and field sorting (WeChat, WeCom) stay with the caller; pass
the built message to `verifyDigest` for keyless SHA-1/SHA-256 schemes.

## Verifying a JWT-signed request

Platforms that sign requests with an RS256 JWT can share one key-set cache and verifier:

```ts
import { jwksKeySet, verifyRs256Jwt } from "loopzero-gateway";

const keys = jwksKeySet({ url: "https://www.googleapis.com/oauth2/v3/certs" });
const result = await verifyRs256Jwt(bearerToken, keys);
if (!result.ok) throw new Error(result.reason);
// result.payload is signature-verified; check issuer, audience and expiry yourself.
```

The cache honours `Cache-Control: max-age`, shares one in-flight read, refetches for an unknown `kid` at most once per `unknownKidRefetchFloorMs` (default 60 s) and, by default, serves a stale key while one refresh runs (`staleWhileRevalidate`). `reason` is `malformed`, `unsupported_alg` (only `RS256` is accepted), `unknown_kid`, `keys_unavailable` or `bad_signature`. `decodeJwt` splits a token without verifying it.

## Design principles

- **Compose, don't reimplement.** The gateway never owns session persistence (SDK does), never owns scheduling (Cron does), never owns prompt resolution (SystemPromptResolver does).
- **Adapters are peer-dep packages.** Install only the transports you need.
- **Hooks live in the gateway, not the SDK.** Transport-layer concerns shouldn't pollute the SDK's Plugin contract.

See `.claude/knowledge-base/adrs/D170-D181-*.md` for the full design rationale.

## License

Apache-2.0

### `ReconnectBackoff`

Adapters that hold a long-lived socket or stream can reuse the runner's backoff:

```ts
import { ReconnectBackoff } from "loopzero-gateway";

const backoff = new ReconnectBackoff({ initialDelayMs: 1000, maxDelayMs: 30_000 });
// on open:      backoff.opened();
// on close:     const delay = backoff.nextDelayMs(); // undefined once maxAttempts is spent
```

Defaults match `ReconnectPolicy` (1 s initial, 60 s cap, factor 2). A connection open for at least
`stableAfterMs` (default 60 s) resets the delay. A negative or non-finite delay, or a `factor`
below 1, throws a `RangeError` naming the field.

### Reporting diagnostics

An adapter should report a diagnostic line through `reportDiagnostic(tag, message)` rather than writing to `process.stderr` itself. It redacts credential-shaped values in `message` and writes `[tag] message` to stderr, so the redaction and any later routing live in one place. Pass `{ failure: true }` for a failure.
