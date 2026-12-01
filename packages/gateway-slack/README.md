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
3. Under **OAuth & Permissions** → add Bot Token Scopes: `chat:write`, `app_mentions:read`, `channels:history`, `groups:history`, `im:history`, `mpim:history`, `users:read`.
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
- **No file uploads** (D280), **no Block Kit** (D281), **no reactions/modals** (D282) — escape hatch via `adapter.getApp()` for advanced use.
- **Tool-aware send** — text only, max 4000 chars per chunk (D272). Multi-chunk responses preserve thread.

## License

Apache-2.0

## Capabilities

`adapter.capabilities.maxMessageChars` is `4000` (the splitter limit), `threads` is `true`, and
`streamingPreview` edits at most once every 1500 ms. See `loopzero-gateway` for the field meanings.
