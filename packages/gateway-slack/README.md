# loopzero-gateway-slack

Slack platform adapter for `loopzero-gateway`. Adoption Roadmap #7; ADRs D267-D285.


## How inbound arrives

**Socket Mode.** Bolt holds the connection; events reach `onInbound` once `connect()` resolves.
There is no webhook to host and nothing for an application to authenticate.

Slack's platform also supports HTTP events with a signing secret, and `loopzero/server/webhook`
exports `slack()` for that — but this adapter uses Socket Mode, so it is not the path in play here.
## Install

```bash
pnpm add loopzero-gateway-slack loopzero-gateway loopzero-sdk @slack/bolt @slack/web-api
```

## Setup

1. Create a Slack app at <https://api.slack.com/apps> → **From scratch**.
2. Enable **Socket Mode** (Settings → Socket Mode → toggle on).
3. Under **OAuth & Permissions** → add Bot Token Scopes: `chat:write`, `app_mentions:read`, `channels:history`, `groups:history`, `im:history`, `mpim:history`, `users:read`. To send files add `files:write`; to read files people send, `files:read`.
4. Generate an **App-Level Token** with scope `connections:write` (Settings → Basic Information → App-Level Tokens).
5. Install the app to a workspace; copy the **Bot User OAuth Token** (`xoxb-...`).

## Usage

```typescript
import { SlackAdapter } from "loopzero-gateway-slack";
import type { MessageEvent } from "loopzero-gateway";

const adapter = new SlackAdapter({
  botToken: process.env.SLACK_BOT_TOKEN!,    // xoxb-...
  appToken: process.env.SLACK_APP_TOKEN!,    // xapp-...
  // requireMention: true (default) — bot in public channels only responds when mentioned.
  // Set to false for FAQ bots that should hear every message.
});

await adapter.connect();

adapter.onInbound(async (event: MessageEvent) => {
  if (event.platform !== "slack") return;
  await adapter.sendMessage({
    channel: event.channel,
    text: `Echo: ${event.text}`,
    format: "plain",
  });
});

// On shutdown:
await adapter.disconnect();
```

## Slash commands

With `slashCommands: true`, the adapter registers one listener for every slash command the app
declares and receives them over the same Socket Mode connection. Each command is acknowledged at
once, so Slack does not show a timeout, and then reaches `onInbound` as a `MessageEvent`:

- `text` is the command and its argument, `"/deploy staging"`;
- `slack.command` holds `name`, `text`, `responseUrl` and `triggerId`;
- the mention gate does not apply: a command is always addressed to the bot.

Answer with `respondToCommand`, which posts to the command's `response_url` and works in channels
the bot has not joined. It is ephemeral (only the caller sees it) unless `responseType` is
`"in_channel"`:

```typescript
const adapter = new SlackAdapter({ botToken, appToken, slashCommands: true });

adapter.onInbound(async (event) => {
  if (event.platform !== "slack" || event.slack.command === undefined) return;
  await adapter.respondToCommand(event, `Deploying ${event.slack.command.text}`);
});
```

`sendMessage` to the command's channel also works, through `chat.postMessage`, but only where the
bot is a member. Each command has to be declared in the Slack app's manifest.

## Streaming a reply

`ctx.stream()` from `loopzero-gateway` shows a reply as it arrives: the first message is posted
and then edited, at most once every 1.5 seconds, and a reply past 4000 characters continues in a
new message. See `loopzero-gateway` for the API.

## Files

`ctx.reply(text, { attachments })` shares images, audio clips and files (`kind: "file"`, with a
`filename`, a `mediaType` and its bytes or a `Blob`) through Slack's external upload flow:
`files.getUploadURLExternal` for each file, a `POST` of its bytes to the returned URL, then one
`files.completeUploadExternal` that shares them all in the channel, in the thread when the channel
has a topic. Text that fits one message becomes the share's `initial_comment`; a send then answers
no `messageId`, because the share returns no message `ts`. Longer text is posted first, as any text
send, and the files follow. Needs the `files:write` scope.

Any media type is taken up to 1 GB (Slack Help Center, "Add files to Slack"), counted as
1,000,000,000 bytes; `capabilities.files.maxBytes` reports it. Every attachment is checked and every
file read before the first request, and nothing is shared unless every upload succeeded. A larger
file is refused as `attachment_too_large`, as is a workspace's `file_upload_size_restricted`; a
blocked file type or disabled uploads answer `attachments_unsupported` with Slack's code in
`platformCode`. An edit carrying attachments is still refused.

An inbound message that carries files (Slack's `file_share` subtype, which this adapter now
delivers) exposes its images as `event.images` and its other files as `event.files`, with their
name, media type and size. `read()` downloads `url_private_download` with the bot token, which
needs `files:read`, and only from `files.slack.com`; a read is bounded at 20 MiB for an image and
100 MiB for another file. A Slack Connect file that arrives as `file_access: "check_file_info"`,
with no URL, is left out. Files need `loopzero-gateway` 0.2.0.

## Cards

`OutboundMessage.card` goes out as Block Kit blocks after the text: `header`, `section`, `table`, `image`
and `actions`. Buttons go under the card, and the two together may take 50 blocks. A card over a Slack
limit is refused as `invalid_card` before any request. See "Sending cards" in `loopzero-gateway`.

## Buttons

`OutboundMessage.buttons` shows under the message as Block Kit `actions`, one block per row, with
the text in a `section` block above them. URL buttons open their address; a `callback` button
carries its `data` as the button's `value`, at most 2000 characters. A long text is split in parts
of 3000 characters, the most a `section` holds, and the buttons go under the last one. Buttons and
attachments in one send are refused, since a file share carries no blocks.

A press reaches the app's interactivity URL (set under "Interactivity & Shortcuts" in the app's
settings) as a form whose `payload` is JSON. `readSlackButtonPress(formBody)` reads a `callback`
press from it: the data, who pressed it, the channel, the message and its thread. Verify the
request with the signing secret before reading it, as for the Events API.

## An app installed in many workspaces

`SlackAdapter` holds one Socket Mode connection with one bot token, which fits an app that lives
in one workspace. An app people add to their own workspaces with "Add to Slack" has a bot token
per workspace and receives events over HTTP. `loopzero-gateway-slack/workspace` covers that case
and does not load `@slack/bolt`. Install `@slack/web-api` beside it.

```typescript
import { handleChannelWebhook } from "loopzero/server/agent";
import { slack, slackChallenge } from "loopzero/server/webhook";
import {
  exchangeSlackOAuthCode,
  readSlackEvent,
  SlackWorkspaceAdapter,
  slackInstallUrl,
} from "loopzero-gateway-slack/workspace";

// 1. Send people to Slack's consent screen. Check `state` when they come back.
const url = slackInstallUrl({ clientId, scopes, redirectUri, state });

// 2. On the redirect, trade the code for the workspace's bot token and store it as a secret.
const installation = await exchangeSlackOAuthCode({ clientId, clientSecret, code, redirectUri });

// 3. Events arrive on your route. The signature is checked, url_verification is answered.
await handleChannelWebhook(request, { agent: "team", platform: "slack" }, {
  validators: { slack: slack({ signingSecret }) },
  challenge: { slack: slackChallenge() },
  onMessage: async ({ payload }) => {
    const event = readSlackEvent(payload, installation.botUserId);
    if (event === undefined) return;
    const adapter = new SlackWorkspaceAdapter({
      botToken: installation.botToken,
      botUserId: installation.botUserId,
    });
    await adapter.sendAs(
      { username: "Quill", iconUrl: "https://example.com/quill.png" },
      { channel: { id: event.channel.id, type: "thread", topicId: event.slack.threadTs ?? event.slack.ts }, text: "On it." },
    );
  },
});
```

`readSlackEvent` keeps a thread reply that does not mention the bot, so a conversation can go on
in its thread; in a channel it keeps only messages that mention the bot. Subscribe the app to the
`message.channels`, `message.groups` and `message.im` bot events. `sendAs` needs the
`chat:write.customize` scope to show the persona; without it Slack shows the app's own name.

## Channel descriptor

`slackChannel` describes this channel as data, for `createChannels` and `configFromEnv` in
`loopzero-gateway`: a `socket` channel (Socket Mode, opened in `connect()`).

```ts
import { configFromEnv, createChannels } from "loopzero-gateway";
import { slackChannel } from "loopzero-gateway-slack";

const { config, missing, secrets } = configFromEnv(slackChannel, process.env, "APP_");
const { adapters, rejected } = createChannels([{ descriptor: slackChannel, config }]);
```

| Field            | Variable                | Required | Secret |
| ---------------- | ----------------------- | -------- | ------ |
| `botToken`       | `SLACK_BOT_TOKEN`       | yes      | yes    |
| `appToken`       | `SLACK_APP_TOKEN`       | yes      | yes    |
| `transport`      | `SLACK_TRANSPORT`       | no       | no     |
| `requireMention` | `SLACK_REQUIRE_MENTION` | no       | no     |
| `logLevel`       | `SLACK_LOG_LEVEL`       | no       | no     |

With the prefix `"APP_"` the variable is `APP_SLACK_BOT_TOKEN`. `create` accepts `requireMention`
as a boolean or `"true"`/`"false"`. Any other shape throws `GatewayConfigurationError` coded
`invalid_config`, naming the key. `create` makes no network call.

## v1 limitations (documented)

- **Socket Mode only** (D268) — HTTP webhook deferred to v1.x (D269).
- **`requireMention: true` default for channels** (D285) — prevents cost explosion. Opt out with `requireMention: false`.
- **Block Kit for cards and buttons only** (D281), **no modals** (D282); the escape hatch is via `adapter.getApp()` for advanced use.
- **Tool-aware send** — text only, max 4000 chars per chunk (D272). Multi-chunk responses preserve thread.

## License

Apache-2.0

## Capabilities

`adapter.capabilities.maxMessageChars` is `4000` (the splitter limit), `threads` is `true`, and
`streamingPreview` edits at most once every 1500 ms, and `buttons` lists `url` and `callback`. See `loopzero-gateway` for the field meanings.
