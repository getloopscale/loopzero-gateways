# loopzero-gateway-telegram

Telegram platform adapter for `loopzero-gateway`. Wraps [grammy](https://grammy.dev/) in the `BasePlatformAdapter` contract.

> **Status: 0.x, pre-1.0.**


## How inbound arrives

**Long polling by default.** grammY pulls updates and they reach `onInbound` once `connect()`
resolves.

**Webhook.** Telegram also supports a webhook, and `loopzero/server/webhook` exports `telegram()` for
the secret token it sends in `X-Telegram-Bot-Api-Secret-Token`. Set `inbound: "webhook"` so
`connect()` checks the token but does not start long polling (a bot with a webhook set cannot call
`getUpdates`), and `disconnect()` does not stop a poller. Parsed updates go to `adapter.deliver(event)`.

```typescript
const adapter = new TelegramAdapter({ token: process.env.TELEGRAM_BOT_TOKEN!, inbound: "webhook" });
// In your webhook route, after verifying the secret token:
await adapter.deliver(event);
```

## Install

```bash
pnpm add loopzero-gateway-telegram loopzero-gateway loopzero-sdk grammy
```

`grammy` is a peer dep — install the version your bot needs.

## Usage

```typescript
import { GatewayRunner } from "loopzero-gateway";
import { TelegramAdapter } from "loopzero-gateway-telegram";

const adapter = new TelegramAdapter({
  token: process.env.TELEGRAM_BOT_TOKEN!,
  allowedUsers: ["7528967933"], // optional
  // apiBase: "http://localhost:8081", // optional, see below
});

const runner = new GatewayRunner({
  adapters: [adapter],
  handler: async (event, ctx) => {
    await ctx.reply(`got: ${event.text}`);
  },
});

await runner.start();
```

## Bot API root: `apiBase`

`apiBase` sets the Bot API root, for a self-hosted Bot API server or a fake one in tests. It
defaults to `https://api.telegram.org`. Every Bot API call, and the voice-note file download
(`<apiBase>/file/bot<token>/<path>`), goes to that root. A trailing slash is ignored. The 20 MB
voice-read limit is unchanged.

## Sending an image

`ctx.reply(text, { attachments })` sends each image through `sendPhoto`, one request per image, in
order, and the adapter reports `supportsAttachments` as `true`. The text becomes the first photo's
caption when it is 1 to 1024 UTF-16 units long, Telegram's caption limit. A longer text gets no
caption and is sent after the last photo, split as any text send is, in the same topic and without
the reply target, so none of it is cut. An empty text sends the photos alone.

Every attachment is checked before the first request: an `attachments` value that is not a list,
more than 10 images, or an image with no bytes or over 10 MiB (Telegram's photo limit) is refused
as `invalid_attachment`, and a `kind` other than `image` as `attachments_unsupported`, with no
request. On success the returned `messageId` is the last message sent. A photo Telegram refuses
ends the send with the mapped error and no `messageId`, and the photos before it stay delivered,
so retrying the whole send after a `rate_limited` or `network_error` sends those photos again.
An edit carrying attachments is refused as `attachments_unsupported`.

## Voice notes

**Reading.** A voice note that arrives by polling reaches hooks and the handler with `event.audio`
set, and nothing is downloaded yet: `audio.size` is the declared `file_size`, `mediaType` the
voice's `mime_type` (`audio/ogg` when it has none) and `durationSeconds` its `duration` (0 when it
is not a number). The first `audio.read()` calls `getFile` for the path and downloads it from
Telegram's file server with the bot token; later calls return the same bytes. A `pre_inbound` hook
that blocks the message, a blocked sender, or a handler that never reads, makes no request. The
download is bounded at 20 MiB (Telegram's `getFile` limit; a voice whose declared `file_size` is
larger is not fetched at all) and the whole read, `getFile` and download with its body, at 30
seconds. A read that fails (`getFile` fails, the download answers an error status, times out or
passes 20 MiB) rejects with a `voice not read: <reason>` error and writes one stderr line
`[telegram] voice not read: <reason>`; neither carries the download URL, which holds the token. A
voice without a `file_id` is delivered without `audio`. A voice delivered through a webhook
(`parseInbound`) is not read.

**Sending.** An attachment with `kind: "audio"` goes out through `sendVoice`, in the same path and
order as images: the text is the caption of the first attachment whatever its kind, under the
same 1024-unit rule, and an audio-only reply with empty text sends the clip alone. Audio must have
bytes, be at most 50 MiB (the Bot API upload limit) and declare an `audio/*` media type (any case,
parameters allowed), or the send is refused as `invalid_attachment` before any request. Telegram
shows OGG/Opus, MP3 and M4A as a voice bubble; other audio is delivered as a file.

Attachments need `loopzero-gateway` 0.13.0 or later: an older core's `ctx.reply` does not carry
them to the adapter, so install both together.

## Files

**Sending.** An attachment with `kind: "file"` (a document with a `filename`, a `mediaType` and its
bytes or a `Blob`, such as `fs.openAsBlob(path)`) goes out through `sendDocument`, in the same path
and order as images and voice notes, with the same caption rule. Any media type is taken, up to
50 MiB (Bot API "Sending files": 50 MB for files other than photos); a larger file is refused as
`attachment_too_large`, and a file with no name or no bytes as `invalid_attachment`, before any
request. Every file is read before the first request, so a source that fails to read sends
nothing. `capabilities.files` is `{ maxBytes: 52428800 }`. Files need `loopzero-gateway` 0.2.0.

**Reading.** A polled message with a `document` (a file sent as a file, including a photo sent
uncompressed) reaches hooks and the handler with `event.files`: one entry with the document's
`filename`, `mediaType` (`application/octet-stream` when Telegram reports none) and `size`, and
`read()`, which fetches the bytes on its first call through `getFile` and the file server. The
read is bounded at 20 MB (`getFile`'s limit); a failure rejects with `document not read: <reason>`
and never carries the download URL. A document delivered through a webhook carries no `files`,
for the same reason as a voice note: only the polled path holds the token.

## Cards

Telegram has no cards, so `OutboundMessage.card` goes out as an HTML message after the text: labels in
bold, a table as monospaced text, and each link as a button of its own row above the message's buttons.
A card with an image is a photo with a caption of up to 1024 characters. See "Sending cards" in
`loopzero-gateway`.

## Buttons and Mini Apps

`OutboundMessage.buttons` goes out as `reply_markup.inline_keyboard`, one keyboard row per row, on
the last message when a long text is split. Three action kinds are sent:

- `url`: a URL button. The URL must be absolute.
- `web_app`: a button that opens a Telegram Mini App, which receives the signed `initData` the app
  verifies. Telegram allows it only in a private chat, so in a group it is refused as
  `buttons_unsupported`; its URL must be HTTPS, or it is refused as `invalid_buttons`.
- `callback`: a button whose `data` (1 to 64 bytes, Telegram's limit) comes back to the app when
  someone presses it, in any chat. Data over 64 bytes is refused as `invalid_buttons`.

```ts
await ctx.reply("Open the panel.", {
  buttons: [[{ label: "Open panel", action: { kind: "web_app", url: "https://panel.example/app" } }]],
});
```

Buttons together with attachments are refused as `buttons_unsupported`. An edit keeps its buttons through `editMessageText`'s `reply_markup`.
Every refusal is made before any request. Buttons need `loopzero-gateway` 0.2.0.

## Button presses

A press of a `callback` button reaches the handler registered with `onButtonPress`, as a
`TelegramButtonPress`: the callback query `id`, the button's `data`, who pressed it (`from`), and
the `channel` (chat, `dm` or `group`, and forum `topicId`) and `messageId` of the message the button
is on, when Telegram sent that message. Answer every press with `answerButtonPress`, which stops
the spinner on the person's button; it can also show a short notice, or an alert with
`alert: true`. It returns a `SendResult` and never throws on a platform refusal (a press too old to
answer, say).

```ts
adapter.onButtonPress(async (press) => {
  if (press.data.startsWith("stop:")) await stopTask(press.data.slice(5), press.from.id);
  await adapter.answerButtonPress(press.id, { text: "Stopped" });
});
```

In polling mode presses arrive by themselves. In webhook mode, read them from the update and hand
them over, as you do with messages:

```ts
const press = parseButtonPress(update);
if (press !== null) await adapter.deliverButtonPress(press);
```

A press from someone outside `allowedUsers` is dropped without calling the handler.
`parseButtonPress` answers `null` for any other update and never throws.

## Group messages: `requireMention`

With `requireMention: true`, a group or supergroup message reaches the handler only if it mentions
the bot (`@username`, any case), replies to one of the bot's messages, or starts with `/`. Private
chats always pass. The gate applies to polled updates and to events given to `deliver()` (webhook).
It uses the identity grammy holds after `connect()`; a group message that arrives before it is
known is dropped with one stderr line. The default is `false` here, so existing bots keep
answering every message (the other adapters default to `true`). In `telegramChannel` config,
`requireMention` must be a boolean.

## Channel descriptor

`telegramChannel` describes this channel as data, for `createChannels` in `loopzero-gateway`:
a `socket` channel (long polling, no webhook route) whose config has a required, secret `token`
and an optional `allowedUsers`.

```typescript
import { createChannels } from "loopzero-gateway";
import { telegramChannel } from "loopzero-gateway-telegram";

const { adapters, rejected } = createChannels([
  { descriptor: telegramChannel, config: { token: process.env.TELEGRAM_BOT_TOKEN } },
]);
```

Through `createChannels`, an absent or empty token is caught before `create` runs, as a core
`GatewayConfigurationError` coded `missing_required_config`. `telegramChannel.create` itself
refuses a token that is not a string or is empty, and an `allowedUsers` that is not an array of
strings, with this package's `ConfigurationError` (also a `GatewayConfigurationError`), so
`createChannels` lists that channel in `rejected` too.

### Environment variables

| Field          | Variable                 | Required | Secret |
| -------------- | ------------------------ | -------- | ------ |
| `token`        | `TELEGRAM_TOKEN`         | yes      | yes    |
| `allowedUsers` | `TELEGRAM_ALLOWED_USERS` | no       | no     |
| `apiBase`      | `TELEGRAM_API_BASE`      | no       | no     |

`configFromEnv(telegramChannel, process.env, "APP_")` reads `APP_TELEGRAM_TOKEN` and the rest into
`config`, lists unset required variables in `missing`, and puts the secret values in `secrets`.
`create` accepts `allowedUsers` as an array or a comma-separated string, and `requireMention` as a
boolean or `"true"`/`"false"`.

## Capabilities

`adapter.capabilities` reports `edit`, `typing` and `reactions` as `true` and
`attachments: ["image", "audio", "file"]`, with `files: { maxBytes: 52428800 }` and
`buttons: { actionKinds: ["url", "web_app"] }`. It also reports `maxMessageChars: 4096` (the splitter limit)
and `threads: true`. `streamingPreview` lets `ctx.stream()` edit a reply as it arrives, at most
once a second. See `loopzero-gateway` for the field meanings.

## Helpers

- `shouldRespondInChat(ctx, policy)` — group-chat policy (DM = always reply, group = only on `@mention` or reply-to-bot or slash command). Register as a `pre_inbound` hook.
- `splitForTelegram(text)` — auto-splits text >4096 chars across multiple `sendMessage` calls.

## Platform escape hatch

For Telegram features not portable across platforms (voice transcription, photo OCR, sticker handling), use `event.telegram?.raw` to access the underlying grammy `Context`:

```typescript
runner.onInbound(async (event) => {
  if (event.platform !== "telegram") return;
  const ctx = event.telegram.raw as import("grammy").Context;
  if (ctx.message?.voice) { /* ... */ }
});
```

## License

Apache-2.0
