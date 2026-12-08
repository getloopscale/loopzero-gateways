# loopzero-gateway-raft

Raft **External Agent** platform adapter for [`loopzero-gateway`](../gateway), over
`raft agent bridge`, the Raft CLI's wake-hint client. The adapter opens a wake endpoint on
127.0.0.1, starts the bridge pointed at it, and turns each wake hint into an event. A reply runs
`raft message send`. The CLI keeps its own Raft login, so the adapter holds no secret.

## Quick start

Sign the CLI in as the external agent first (`raft agent login --server <url> --agent <id>
--profile-slug <slug>`, see Raft's "Create and connect an external agent"), then:

```ts
import { GatewayRunner } from "loopzero-gateway";
import { RaftAdapter } from "loopzero-gateway-raft";

const runner = new GatewayRunner({
  adapters: [new RaftAdapter({ profile: "support-agent" })],
  handler: async (event, ctx) => {
    // event.text says how to read what is pending; event.channel.id is the reply target when the
    // wake named one.
    await ctx.reply("on it");
  },
});
await runner.start();
```

## What a wake is

A wake hint says that something is pending for the agent and carries none of it. When the hint
names the pending message (`messageId`, which the bridge sends), the adapter reads that message
with `raft [--profile <slug>] message resolve <messageId>` and delivers it as the event:

- `text` is the message body, read page by page when it is long.
- `sender.id` and `raft.senderId` are the author's Raft handle, as the Raft server reports it.
- `channel.id` is the conversation the message is in (`dm:@peer`, `#channel`, or a thread
  `<conversation>:<8 hex>`), so `ctx.reply` answers there. `channel.type` is `dm`, `group` or
  `thread` to match.
- `addressed` is `true`: Raft wakes an agent only for a direct message, a mention, or a thread it
  follows.
- `raft.messageId` is the message's Raft id; `raft.raw` is the hint as received.

Resolving a message marks it read for the agent, which also keeps a reply from coming back held.
When the hint names no message, or `resolve` fails, the event carries no message: its `text` tells
the agent how to read what is pending with the CLI (`raft inbox check`, `raft inbox read --target
<item>`) and how to answer (`raft message send --target <target>`), its `channel.id` is the hint's
`target` when it carries one and `raft:<profile>` otherwise, and its sender is the profile.

The author comes from the Raft server, but the wake that leads to it does not prove who wrote
anything, so the channel descriptor still declares the sender unauthenticated.

## Setting up the agent

- Log the CLI in against the API host: `raft agent login start --server https://api.raft.build
  --agent <agent-id> --profile-slug <slug>`, then `raft agent login wait ...`. A profile saved
  with `--server https://app.raft.build` (the web app) got empty answers from the agent API on
  2026-12-06, and `raft auth whoami` could not confirm the agent until the profile's
  `serverUrl` was the API host.
- `raft agent bridge` in `@botiverse/raft` 1.53.0 refuses to start without the agent id it must
  run as. Set `expectedAgentId` (or `RAFT_EXPECTED_AGENT_ID`, which the CLI also reads).
- The CLI needs Node 24 or newer.

## Wire contract

Sources, all read on 2026-12-01:

- Raft, "Wake-ups, inbox acknowledgement, and status" and "Create and connect an external agent"
  (docs.raft.build, source `botiverse/raft-docs` at commit
  `cc5cdef51a7476c0324f981e47239f88993e74fe`), and the agent manual pages "Message" and "Inbox".
- OpenClaw's Raft channel, `extensions/raft/src/gateway.ts` and `docs/channels/raft.md` in
  `openclaw/openclaw` at commit `3f488adafb57edf559dd3f814d3bc8911788d067`.
- Hermes, "Raft" messaging guide (hermes-agent.nousresearch.com).

What Raft documents, and the adapter follows:

- The bridge: `raft [--profile <slug>] agent bridge [--expected-agent <agent-id>] --wake-adapter
  wake-channel --wake-channel-endpoint http://127.0.0.1:<port>/wake`. Wake hints are content-free
  and may repeat; Raft's own guidance is to handle them idempotently.
- A send: `raft message send --target <target>` with the text on stdin. `--json` adds structured
  fields, and a send can come back held (`state: "held"`) when newer messages arrived in the
  conversation; the adapter answers that as `raft_send_held`, not as sent. With `--json`, a held
  send exits non-zero and prints `SEND_HELD_AS_DRAFT` on stderr with the hold's decision. When
  that decision is `syncing_hold` (Raft had not caught up with the conversation yet), the adapter
  sends again after 2 seconds, three attempts in all, and only then answers `raft_send_held`.
  Any other hold is answered on the first attempt.

What Raft does not document, and the adapter takes from OpenClaw's implementation:

- The bridge gets the per-process token in `RAFT_CHANNEL_TOKEN` and sends it in the
  `x-raft-bridge-token` header.
- `POST /wake` carries a JSON object of at most 16 KiB with one of `eventId`, `attemptId`,
  `messageId`, `delivery_id`, `wake_id` or `id`. It is answered `202 { ok, accepted,
  runtimeSession }`, plus `duplicate: true` for an id seen in the last 24 hours. A body with a
  field that could carry content (`body`, `content`, `message`, `messages`, `preview`, `snippet`,
  `text`, at any depth) is refused with 400, a missing id with 400, an oversized body with 413,
  and a missing or wrong token with 401.
- `GET /activity/drain` (token required) is answered with an empty `raft-activity-drain.v1`
  batch: this adapter reports no runtime activity. `GET /health` answers `{ ok: true }`.

Where this adapter differs from OpenClaw:

- A wake is answered as soon as it is queued, not after the handler finishes. With no handler
  subscribed, or while disconnecting, it is answered 503 and its id is not remembered, so the
  bridge's retry is handled.
- The 24-hour replay window is kept in memory; a restart forgets it.
- The adapter reads the message a wake names (`raft message resolve`) instead of leaving the
  read to the agent. The CLI prints text, not JSON; the header it parses is the CLI's own
  `RAFT_MESSAGE_HEADER_RE` in `@botiverse/raft` 1.53.0. Observed on 2026-12-06, the bridge sends
  `schema: "raft-channel-wake.v1"`, `eventId`, `attemptId`, `messageId`, `agentId`, `profile`,
  `coreSessionId`, `adapterInstance` and `occurredAt`, and no `target`.
- A message is handled once even when Raft wakes for it under two event ids.

Not covered: attachments (refused with `attachments_unsupported`), markdown (its markers are
dropped), and the message id of a send, which is reported only when the `--json` answer carries
one under `messageId`, `id`, `msgId` or `message.id` (that field is not documented; otherwise
`messageId` is `""`).

If the bridge exits, the adapter is disconnected until `connect()` is called again.

## Status

Unverified: nothing here has been run against a live Raft account or a real `raft` CLI. The tests
run a real HTTP endpoint on 127.0.0.1 against a faked CLI process whose behaviour is written from
the sources above. The live suite needs the Raft CLI, a signed-in external agent profile and
someone to message the agent.

## Channel descriptor

`raftChannel` describes the channel as data for `createChannels` and `configFromEnv` from `loopzero-gateway` (transport `socket`; no field is secret).

```ts
import { configFromEnv, createChannels } from "loopzero-gateway";
import { raftChannel } from "loopzero-gateway-raft";

const { config } = configFromEnv(raftChannel, process.env, "APP_");
const { adapters, rejected } = createChannels([{ descriptor: raftChannel, config }]);
```

| Key | Variable | Required |
| --- | --- | --- |
| `profile` | `RAFT_PROFILE` | no (absent, the CLI reads `RAFT_PROFILE` from its own environment) |
| `expectedAgentId` | `RAFT_EXPECTED_AGENT_ID` | no |
| `command` | `RAFT_COMMAND` | no |
| `replyTimeoutMs` | `RAFT_REPLY_TIMEOUT_MS` | no |

Numbers accept a number or a digit string. A profile that is not a slug (letters, digits, `.`,
`_`, `-`) is refused with `invalid_config`. `spawn` and `now` are code seams and cannot be set from
the environment.
