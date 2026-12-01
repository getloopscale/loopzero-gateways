<p align="center">
  <img src="./assets/loopzero-gateways-header.png" alt="LoopZero Gateways, your agent on every chat platform. 30 chat platforms, 32 packages, one contract." width="100%">
</p>

<h1 align="center">Your agent on every chat platform.</h1>

<p align="center">
  One contract, <code>loopzero-gateway</code>, and one adapter package per platform: Slack, Discord, Telegram, WhatsApp, Microsoft Teams and twenty-five more.<br>
  The adapters came out of <code>loopzero-sdk</code> on 2026-06-18, so the SDK stays an agent runtime and each adapter ships on its own cadence.
</p>

<p align="center">
  <a href="#packages"><strong>Packages</strong></a> ·
  <a href="#how-this-fits-with-loopzero"><strong>How it fits with LoopZero</strong></a> ·
  <a href="#develop"><strong>Develop</strong></a> ·
  <a href="#history"><strong>History</strong></a>
</p>

<p align="center">
  <a href="./LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Apache--2.0-C4E34F?style=flat-square&labelColor=111415"></a>
  <a href="https://www.npmjs.com/package/loopzero-gateway"><img alt="npm" src="https://img.shields.io/npm/v/loopzero-gateway?style=flat-square&label=loopzero-gateway&color=C4E34F&labelColor=111415"></a>
  <a href="https://github.com/getloopscale/loopzero#status"><img alt="Status" src="https://img.shields.io/badge/status-beta-C4E34F?style=flat-square&labelColor=111415"></a>
</p>

<table>
  <tr>
    <td align="center"><strong>30</strong><br>chat platforms</td>
    <td align="center"><strong>32</strong><br>packages</td>
    <td align="center"><strong>1</strong><br>contract for all of them</td>
    <td align="center"><strong>Apache-2.0</strong><br>open source</td>
  </tr>
</table>

## Packages

| Package | Platform | Exercised against the real platform |
| --- | --- | --- |
| `loopzero-gateway` | Transport-agnostic core (BasePlatformAdapter, SessionRouter, DeliveryRouter, GatewayRunner). | end to end, over Matrix |
| `loopzero-gateway-telegram` | Telegram (grammy) | **full** — send and receive |
| `loopzero-gateway-discord` | Discord (discord.js) | **full** — send and receive |
| `loopzero-gateway-slack` | Slack (@slack/bolt) | **full** — send and receive |
| `loopzero-gateway-matrix` | Matrix | **full** — send and receive |
| `loopzero-gateway-mattermost` | Mattermost | **full** — send and receive |
| `loopzero-gateway-email` | Email (nodemailer + imapflow) | **full** — send and receive |
| `loopzero-gateway-signal` | Signal (signal-cli JSON-RPC) | **none** — no signal-cli or registered number here; the live suite is written and has never run |
| `loopzero-gateway-google-chat` | Google Chat (HTTP endpoint app) | **none** — no Chat app or service account here; the live suite is written and has never run |
| `loopzero-gateway-imessage` | iMessage (imsg JSON-RPC, macOS) | **none** — no Mac signed in to Messages here; the live suite is written and has never run |
| `loopzero-gateway-irc` | IRC (line protocol over TLS) | partial — send and receive on Libera.Chat over TLS (2026-10-22); the split, refusal and empty-text paths are not asserted live |
| `loopzero-gateway-nextcloud-talk` | Nextcloud Talk (bot webhook + bot API) | **full** — send and receive, against Nextcloud 31 with Talk in Docker |
| `loopzero-gateway-feishu-lark` | Feishu / Lark (open platform long connection + IM API) | unverified — no live run yet; the live suite needs a custom app on Feishu or Lark |
| `loopzero-gateway-synology-chat` | Synology Chat (bot outgoing callback + Incoming URL) | unverified — no live run yet; the live suite needs a NAS with Synology Chat and a bot |
| `loopzero-gateway-tlon-urbit` | Tlon / Urbit (ship HTTP channel + `chat` app pokes) | unverified — no live run yet; the wire shapes are read from OpenClaw and the live suite needs a ship |
| `loopzero-gateway-twitch` | Twitch chat (EventSub WebSocket + Helix Send Chat Message) | unverified — no live run yet; the live suite needs a bot account token and a test channel |
| `loopzero-gateway-zalo-personal` | Zalo Personal (unofficial web session through `zca-js`) | unverified — no live run yet; the live suite needs a throwaway Zalo account's session and a friend to message |
| `loopzero-gateway-zalo` | Zalo Official Account (webhook + OA Open API) | unverified — no live run yet; the live suite needs an OA, its app id, secret key and access token, and a follower to message |
| `loopzero-gateway-wechat` | WeChat (Weixin) Official Account (signed XML webhook + customer-service message API) | unverified — no live run yet; the live suite needs an Official Account (or test account), its AppID, AppSecret and server token, and a follower to message |
| `loopzero-gateway-raft` | Raft External Agent (`raft agent bridge` posting content-free wake hints to a loopback endpoint; `raft message send` out) | unverified — no live run yet; the bridge's token header, routes and payloads come from OpenClaw's source rather than Raft's docs, and the live suite needs the Raft CLI, a logged-in profile and someone to wake the agent |
| `loopzero-gateway-qq` | QQ Bot (Ed25519-signed webhook + C2C message API; direct messages only) | unverified — no live run yet; the live suite needs a QQ Bot with its AppID and AppSecret, a public HTTPS callback is not exercised, and a user who has messaged the bot |
| `loopzero-gateway-x` | X (Twitter) (mentions of the bot account polled from the X API v2, public replies with images, a GIF or an MP4 video; no DMs or likes) | unverified — no live run yet; the live suite needs an X developer app (OAuth 2.0 confidential client), a bot account with its refresh token, and an allowlisted account to mention it |
| `loopzero-gateway-agent` | Agent bridge (not a channel): run an SDK agent turn to text, and send text rendered for the adapter's platform | not applicable — no platform; covered by offline tests |
| `loopzero-gateway-wecom` | WeCom (企业微信) self-built application (encrypted XML callback + application message API) | unverified — no live run yet; the live suite needs a WeCom corp, a self-built application with its CorpID, Secret, AgentId, callback Token and EncodingAESKey, and a member to message |
| `loopzero-gateway-yuanbao` | Tencent Yuanbao (元宝) bot (signed JSON webhook + bot message API) | unverified — no live run yet; the wire shapes (endpoints, signature, payload) are an assumption, and the live suite needs a Yuanbao bot with its app id, app secret and callback secret, and a user who has messaged it |
| `loopzero-gateway-clickclack` | ClickClack (bot token: REST send + realtime WebSocket) | unverified — no live run yet; the wire shapes are written from ClickClack's public docs and the live suite needs a server, a bot token and a channel |
| `loopzero-gateway-buzz` | Buzz (bot token: REST send + realtime WebSocket) | unverified — no live run yet; the wire shapes are an assumption (no Buzz spec was available) and the live suite needs a Buzz server, a bot token and a channel |
| `loopzero-gateway-nostr` | Nostr (NIP-17 and NIP-04 direct messages over relay WebSockets) | unverified — no live run yet; the live suite needs a relay and two keys |
| `loopzero-gateway-line` | LINE Messaging API | **full** — send and receive |
| `loopzero-gateway-whatsapp` | WhatsApp (Meta Cloud API + whatsapp-web.js + Baileys) | partial — the Cloud API send is accepted by Meta, delivery and inbound not asserted here; the two unofficial backends reach a pairing QR and have never been paired here |
| `loopzero-gateway-teams` | Microsoft Teams | **none** — no credentials; four tests written, never executed |
| `loopzero-gateway-sms` | SMS (Twilio / Plivo / Vonage) | **none** — no credentials; inbound not written |

### What that column means

Unit tests say the code does what we think. They cannot say the platform agrees. The
column above reports only the second question, answered by running
`integration/tests/{platform}/live.test.ts` against the real API — with real
credentials, on a real account.

**full** is the whole circle: connect with a valid credential, return `false` rather
than throw on one the platform rejects, deliver a message, split past that platform's
own size cap into parts it accepts, map a refusal into a structured error, refuse
empty text without a call, **and receive a message back** over that platform's own
inbound transport.

Measured 2026-08-29 — 52 live tests passed, 9 skipped for missing credentials, plus 9
end-to-end tests that drive the core's hooks, slash commands, drain and restart
refusal over a real Matrix connection. Reproduce with:

```bash
cp integration/.env.example integration/.env   # then fill in what you have
pnpm --filter loopzero-gateway-integration integration
```

A platform with no credentials **skips**, naming the variables it wants. It is never
reported green.

Three caveats the column is too narrow to carry, and they are the honest part:

- **WhatsApp "send" means Meta accepted it,** not that anyone received it. The test
  asserts `ok` and a returned `wamid`; delivery status (`sent` / `delivered` /
  `failed`) arrives only by webhook, and no test here reads one. Its inbound half was
  proven once by hand against a live webhook, which is evidence, but not evidence this
  suite can re-run.
- **LINE's inbound round trip needs a tunnel to run at all.** It drives LINE's own
  `setWebhookEndpoint` / `testWebhookEndpoint` and verifies the signature over the raw
  bytes, so it skips unless `INTEGRATION_PUBLIC_URL` points at a reachable HTTPS endpoint.
  First executed 2026-08-30 against a cloudflared tunnel, and it passed — LINE delivered a
  signed webhook to the capture server. It is the one row here whose status depends on
  something the runner must set up, so a plain `pnpm integration` still reports it skipped.
- **Teams needs a work tenant, not a personal account.** Personal Teams
  (`teams.live.com`) has no app catalog, so a custom bot cannot be installed and the
  two outbound tests have nothing to post into. The two authentication tests need only
  an Azure app registration.

## How this fits with LoopZero

Receiving a message spans three repositories, and each owns one part of it.

| Repository | Its half |
|---|---|
| [`loopzero`](https://github.com/getloopscale/loopzero) | The HTTP route and the signature check. `handleChannelWebhook` verifies the signature, parses the body, and hands your app the parsed JSON as `payload: unknown` |
| **`loopzero-gateways`** (here) | Translating that payload. `parseInbound` turns it into a canonical `MessageEvent`, so your app never re-declares a platform's wire format |
| [`loopzero-sdk`](https://github.com/getloopscale/loopzero-sdk) | Measured today: one redaction helper, called at two sites when logging a throw. Whether it should do more is open — see `BACKLOG.md` B-012 |

```ts
// Inside handleChannelWebhook's onMessage. The signature and the JSON parse already happened.
import { parseInbound } from "loopzero-gateway-telegram";

const event = parseInbound(message.payload);
if (event !== null) {
  console.log(`${event.channel.id}: ${event.text}`);
}
```

`parseInbound` returns `null` rather than throwing for a body it does not recognise (in
`gateway-sms` an unsupported provider in the options still throws — that is configuration, not a
body). Measured against `loopzero@0.48.14`: your `onMessage`
is awaited **before** the 200 is built, and nothing inside `handleChannelWebhook` catches — so a
throw on an unparseable payload means the 200 is never built. Mounted in a LoopZero route, the
rejection reaches that route's error boundary and is answered **500**: the platform sees a failed
delivery where it expected an acknowledgement. Mounted anywhere else, whatever answers is your
framework's. Returning `null` lets an app ignore a
message it cannot read and still answer normally.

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
import { normalizeInboundMessages, parseWebhookPayload } from "loopzero-gateway-whatsapp";

const handle = ({ request }: { request: Request }) =>
  handleChannelWebhook(request, new URL(request.url).pathname, {
    validators: { whatsapp: whatsapp({ appSecret: process.env.META_APP_SECRET! }) },
    subscribe: { whatsapp: whatsappSubscribe({ verifyToken: process.env.META_VERIFY_TOKEN! }) },
    onMessage: async ({ payload }) => {
      const envelope = parseWebhookPayload(payload);
      if (envelope === null) return; // not a shape we know — answer normally
      for (const event of normalizeInboundMessages(envelope)) {
        console.log(`${event.from}: ${event.text}`);
      }
    },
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

The example above is Telegram's. `loopzero-gateway-sms` also exports a `parseInbound`, and it takes
different arguments — `parseInbound(options, ctx)` — because its signature check needs the raw body,
the headers and the URL, and `ChannelMessage` carries none of the three. So SMS is wired through its
own `createWebhookServer` instead of this seam. Every other adapter exports its translation under its own name —
`lineEventToMessageEvent`, `normalizeTeamsActivity`, and `parseWebhookPayload` composed with
`normalizeInboundMessages` for WhatsApp Cloud — each with its own signature. Read the one you are
using rather than assuming this one's. Adapters whose transport is a long-lived connection (Discord, Slack, Mattermost, Matrix,
e-mail, and WhatsApp's `web` and `baileys` backends) do not go through this seam at all; they own
their transport, and running one alongside a LoopZero server needs a process lifecycle that does not
exist yet.

## Relationship to `loopzero-sdk`

`loopzero-gateway` (the core) declares a peer on `loopzero-sdk` at `>=4.62.0 <6`, and `loopzero-gateway-agent` at `>=5.3.0 <6`, the
floor every `loopzero-presenter` it admits requires. The core uses it
for one thing: redacting a throw before it reaches a log, at two call sites. The ten adapters name it
only as a `devDependency` and mark it external at build time; none of them imports it, which is what
B-007 measured before removing the peer each had inherited. So installing an adapter does not pull
the SDK. `loopzero-gateway` is an in-repo workspace dependency of the adapters.

## Develop

```bash
nvm use
corepack enable && corepack prepare pnpm@9.15.0 --activate
pnpm install
pnpm build
pnpm test
```

## History

Extracted with full git history via `git filter-repo` from `getloopscale/loopzero-sdk`.
