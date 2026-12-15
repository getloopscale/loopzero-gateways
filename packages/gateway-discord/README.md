# loopzero-gateway-discord

Discord platform adapter for `loopzero-gateway`. Wraps [discord.js](https://discord.js.org/) in the `BasePlatformAdapter` contract.

> **Status: 0.x, pre-1.0.**


## How inbound arrives

**Gateway WebSocket.** discord.js holds the connection; events reach `onInbound` once `connect()`
resolves. There is no webhook to host and nothing for an application to authenticate.
## Install

```bash
pnpm add loopzero-gateway-discord loopzero-gateway loopzero-sdk discord.js
```

## Usage

```typescript
import { GatewayRunner } from "loopzero-gateway";
import { DiscordAdapter } from "loopzero-gateway-discord";

const adapter = new DiscordAdapter({
  token: process.env.DISCORD_BOT_TOKEN!,
  // intents defaults to [Guilds, GuildMessages, MessageContent,
  // DirectMessages, DirectMessageReactions]. Without MessageContent
  // the bot receives empty msg.content — silent failure (EC-C).
});

const runner = new GatewayRunner({
  adapters: [adapter],
  handler: async (event, ctx) => {
    await ctx.reply(`got: ${event.text}`);
  },
});

await runner.start();
```

## Group messages and mentions

`requireMention` decides which guild and thread messages reach your handler. It defaults to
`true`: a message there is delivered only when it mentions the bot, meaning the bot's user id is
in the message's `mentions.users`. A direct `<@id>` counts, and so does a reply that pings the
bot. `@everyone`, `@here` and role mentions do not. A DM is always delivered.

Until the client is ready the bot's user id is unknown, so group messages are dropped and one
stderr line says why. `deliver()` and the socket path apply the same rule, and `deliver()` answers
`"ok"` for a message it drops.

**Upgrading:** before this option the adapter delivered every group message. Pass
`requireMention: false` to keep that behaviour.

## Channel descriptor

`discordChannel` describes this channel as data, for `createChannels` and `configFromEnv` in
`loopzero-gateway`: a `socket` channel, since the bot opens its own websocket in `connect()`.

```typescript
import { configFromEnv, createChannels } from "loopzero-gateway";
import { discordChannel } from "loopzero-gateway-discord";

const { config, missing, secrets } = configFromEnv(discordChannel, process.env, "APP_");
const { adapters, rejected } = createChannels([{ descriptor: discordChannel, config }]);
```

| Field            | Variable                  | Required | Secret |
| ---------------- | ------------------------- | -------- | ------ |
| `token`          | `DISCORD_TOKEN`           | yes      | yes    |
| `intents`        | `DISCORD_INTENTS`         | no       | no     |
| `requireMention` | `DISCORD_REQUIRE_MENTION` | no       | no     |

With the prefix `"APP_"` the variable is `APP_DISCORD_TOKEN`. `create` accepts `intents` as an
array of numbers or a comma-separated string of digits, and `requireMention` as a boolean or
`"true"`/`"false"`. Any other shape throws `GatewayConfigurationError` coded `invalid_config`,
naming the key. `create` makes no network call.

## Files

`ctx.reply(text, { attachments })` sends images, audio clips and files (`kind: "file"`, with a
`filename`, a `mediaType` and its bytes or a `Blob`) as multipart attachments of a message, through
discord.js `send({ files })`. The attachments ride on the last message of the text (a text past
2000 characters is split first), or go alone when the text is empty. At most 10 attachments per
send, each up to 20 MiB (Discord's reference, "Uploading Files": "The default limit is 20 MiB for
all users"); `capabilities.files.maxBytes` reports it. Anything past those limits is refused before
any request, as `invalid_attachment` (an 11th attachment) or `attachment_too_large`. Discord's own
40005 ("Request entity too large") is answered as `attachment_too_large`. An edit carrying
attachments is still refused.

An inbound message's attachments arrive as `event.images` (`image/*`) and `event.files` (the
rest), with name, media type and size. `read()` downloads the attachment's signed CDN URL, only from
`cdn.discordapp.com` or `media.discordapp.net`, bounded at 20 MiB for an image and 100 MiB for
another file. Files need `loopzero-gateway` 0.2.0.

## Cards

`OutboundMessage.card` goes out as embeds on the last message of the text, with a table in a code block
and each link as a button. Discord always shows an embed's description, fields and image in that order, so
a card that mixes them differently takes more than one embed. `sendAs` refuses a card, since a persona's
webhook shows no link buttons. See "Sending cards" in `loopzero-gateway`.

## Several personas, threads and "Add to Discord"

An app whose bot speaks as several teammates posts each message under that teammate's name and
picture with `sendAs(persona, out)`:

```typescript
await adapter.sendAs(
  { username: "Compass", avatarUrl: "https://example.com/compass.png" },
  { channel: { id: event.channel.id, type: event.channel.type }, text: "Here is the plan." },
);
```

Discord has no "post as" option for a bot, so the message goes through a webhook the bot creates
once in the channel (named `PERSONA_WEBHOOK_NAME`) and reuses after that, which needs the Manage
Webhooks permission. In a thread it goes through the parent channel's webhook into the thread. A
direct message has no webhooks, so there it goes out under the bot's own name, as `sendMessage`
sends it. Mentions in a persona message ping nobody, a webhook message cannot reply to another, and
attachments are refused.

`startThread(channelId, messageId, name)` starts a public thread on a message, to answer it there.

To let people add the bot to their own server, send them to `discordInstallUrl({ clientId,
redirectUri, state })`. It asks for the `bot` scope with `DISCORD_PERSONA_PERMISSIONS` (read, send,
threads, reactions and Manage Webhooks) and for a code back. On the redirect, check `state` and pass
the code to `exchangeDiscordOAuthCode`, which answers the server the bot joined (`guildId`,
`guildName`) from Discord itself; a refused exchange throws `DiscordOAuthError` with Discord's code.
One bot token serves every server, so the install yields no token to keep. The redirect URI has to
be listed under OAuth2 in the Developer Portal.

## Limitations

- **Text-trigger commands only.** Proper Discord slash commands (registered via Application Commands API) are out of scope — use `event.text.startsWith("!cmd")` for now.
- **WebSocket only** (ADR D179). No webhook-based bot mode.
- **Voice channels** not exposed via `MessageEvent`. Use `event.discord?.raw` for advanced cases.

## Known issue: `@types/node@26` and type-aware lint

If you install `@types/node@26` (the current `latest`) and run **type-aware lint**, or
`tsc` with `skipLibCheck: false`, you will see an error from a package you never
installed:

```
@sapphire/shapeshift/dist/esm/index.d.mts(1,10): error TS2305:
  Module '"util"' has no exported member 'InspectOptionsStylized'.
```

It is not this adapter, and it is not `discord.js` misbehaving. `@types/node@26`
renamed `util.InspectOptionsStylized` to `InspectContext`; `@sapphire/shapeshift@4`
— which `discord.js` pulls through `@discordjs/builders` — still imports the old
name. Measured 2026-08-29:

| `@sapphire/shapeshift` | imports | works on `@types/node` |
|---|---|---|
| 4.0.0 (what `discord.js` installs) | `InspectOptionsStylized` | ≤ 22 |
| 5.0.0 | `InspectContext` | 26 |

`@discordjs/builders@1.14.1`, the current release, declares `^4.0.0` — so no
`discord.js` version reaches shapeshift 5 yet, and there is no combination that
satisfies both type lines.

**Fix — one line in your `tsconfig.json`:**

```jsonc
{ "include": ["src", "node_modules/loopzero-gateway-discord/shims/types-node-26.d.ts"] }
```

That file ships with this package and restores the renamed type. It is **opt-in and
loaded by nothing** — a library that augments Node's own types for everyone changes
the type environment of people who never asked. Measured 2026-08-29 in a scratch
consumer: `@types/node@26` fails to compile without it and passes with it, and
`@types/node@22` passes either way, since the declaration merges with the interface
that already exists there.

Two alternatives, if you would rather not add the file: pin `@types/node` to `^22`,
which is what `engines.node: >=22.19.0` here is typechecked against, or set
`skipLibCheck: true` — most scaffolds do, though TypeScript's own default is `false`,
which is why this is reachable at all.

Tracked in [#81](https://github.com/getloopscale/loopzero-gateways/issues/81). It closes
when `@discordjs/builders` moves to shapeshift 5; the shim's own header says how you
will find out without having to watch for it.

## License

Apache-2.0

## Capabilities

`adapter.capabilities.maxMessageChars` is `2000` (the splitter limit) and `threads` is `true`.
`attachments` is `["image", "audio", "file"]` and `files.maxBytes` is 20 MiB.
`streamingPreview` lets `ctx.stream()` edit a reply as it arrives, at most once a second; a
`plain` reply gets 1000 characters per message because escaping can double its length. See `loopzero-gateway` for the field meanings.
