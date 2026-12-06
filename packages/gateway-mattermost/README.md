# loopzero-gateway-mattermost

Mattermost platform adapter for [`loopzero-gateway`](../gateway).

Works with self-hosted Mattermost (Docker / Kubernetes / bare metal) and Mattermost Cloud. WebSocket gateway for real-time inbound, REST v4 for outbound.


## How inbound arrives

**WebSocket.** The adapter subscribes to the server's event socket; messages reach `onInbound` once
`connect()` resolves. There is no webhook to host and nothing for an application to authenticate.

Mattermost's platform does offer outgoing webhooks and slash commands. This adapter does not use
them, so nothing here validates one.
## Install

```bash
pnpm add loopzero-sdk loopzero-gateway loopzero-gateway-mattermost
pnpm add @mattermost/client ws
```

## Quick start

```ts
import { Agent } from "loopzero-sdk";
import { GatewayRunner } from "loopzero-gateway";
import { MattermostAdapter } from "loopzero-gateway-mattermost";

const adapter = new MattermostAdapter({
  baseUrl: "https://mattermost.acme.com",
  accessToken: process.env.MM_BOT_TOKEN!,
  // Optional: ignore non-DM channels unless explicitly mentioned (default: true).
  // requireMention: true,
});

const runner = new GatewayRunner({
  adapters: [adapter],
  handler: async (event, ctx) => {
    if (event.platform !== "mattermost") return;
    await ctx.reply(`Echo: ${event.text}`);
  },
});

await runner.start();
```

## Setup

### Bot account + Personal Access Token

1. Sign in as a Mattermost admin.
2. **System Console → Integrations → Bot Accounts** — enable.
3. **Account Settings → Account Settings → Display → Show username 'bot' tag** — optional.
4. Create a bot account (Integrations → Bot Accounts → Add Bot Account).
5. Copy the generated access token (shown once — store securely in `.env`).
6. Add the bot to channels where it should listen.

### Required environment

```
MM_BASE_URL=https://mattermost.acme.com
MM_BOT_TOKEN=<paste-the-token>
```

## Behavior

| Mattermost channel type | Adapter `channel.type` | Notes |
|---|---|---|
| `D` (Direct Message) | `"dm"` | Always processes inbound. |
| `G` (Group DM) | `"group"` | Requires `@bot` mention by default. |
| `O` (Open / Public) | `"group"` | Requires `@bot` mention by default. |
| `P` (Private) | `"group"` | Requires `@bot` mention by default. |

Thread replies (`root_id` set on the Mattermost post) become `channel.type: "thread"` with `topicId` = root post id. Sending with `type: "thread"` + `topicId: <root>` posts as a thread reply.

### Images, audio and files

`sendMessage` uploads each `image`, `audio` and `file` attachment to the channel and names the files on
the post that carries the text (`file_ids`). A text long enough to take several posts gets the
files on the last one, and more than ten files continue on further posts with no text. Every
attachment is checked before the first request and every upload is done before the first post, so a
refusal or a failed upload leaves nothing in the channel. `editMessage` refuses an outbound that
carries attachments with `attachments_unsupported`.

A `file` attachment (a document with a `filename`, a `mediaType` and its bytes or a `Blob`) keeps
its own name and media type. Any media type is taken up to 100 MiB, the server's default
`MaxFileSize`, which `capabilities.files.maxBytes` reports; a larger file is refused as
`attachment_too_large` before any request. A server configured lower answers the upload with HTTP
413, which is also answered as `attachment_too_large`, with no post. A file's source is read before
the first upload, so one that fails to read uploads nothing (`invalid_attachment`). Files need
`loopzero-gateway` 0.2.0.

An inbound post's image files arrive as `event.images`, and its other files as `event.files`, with
their name, media type and size. The bytes are fetched from `/api/v4/files/<id>` with the bot's
token only when `read()` is called. A read of more than 20 MiB is rejected for an image and of more
than 100 MiB for another file; a file the server reports as larger is rejected without a request.

### Mention guard (EC-2)

The default `requireMention: true` is enforced via:

1. **`metadata.mentions` array first** — Mattermost's API returns a list of user-ids mentioned in the post. The adapter checks if the bot's user-id is in this list. No ambiguity.
2. **Text regex fallback** — when metadata is absent, the adapter matches `\b@${botUsername}\b` with word boundary. This prevents `@loopzero_dept` from matching a bot called `loopzero`.

Override with `requireMention: false` to make the bot respond to every message in every channel it's a member of (loud — use cautiously).

## What's NOT supported yet

| Feature | Status | Workaround |
|---|---|---|
| OAuth auth | Deferred (D401) | Use PAT |
| Slash command incoming webhooks | Not supported yet | — |
| Ephemeral / hidden messages | Not supported yet | — |

## Channel descriptor

`mattermostChannel` describes the channel as data for `createChannels` and `configFromEnv` from `loopzero-gateway`. Its transport is `socket`.

```ts
import { configFromEnv, createChannels } from "loopzero-gateway";
import { mattermostChannel } from "loopzero-gateway-mattermost";

const { config, missing, secrets } = configFromEnv(mattermostChannel, process.env, "APP_");
const { adapters, rejected } = createChannels([{ descriptor: mattermostChannel, config, envPrefix: "APP_" }]);
```

| Config key | Env name | Required | Secret |
| --- | --- | --- | --- |
| `baseUrl` | `MATTERMOST_BASE_URL` | yes | no |
| `accessToken` | `MATTERMOST_ACCESS_TOKEN` | yes | yes |
| `requireMention` | `MATTERMOST_REQUIRE_MENTION` | no | no |

The `APP_` prefix is the app's choice. A value of the wrong type throws `invalid_config` naming the key; a list may be an array or a comma-separated string, a boolean `true`/`false` or the same strings, a number a number or a digit string.

## ADRs

D397 – D404 in `.claude/knowledge-base/adrs/`.
