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

Raft wake hints are content-free: a hint says that a conversation has something pending, never
what. An event from this adapter therefore carries no message. Its `text` tells the agent how to
read what is pending with the CLI (`raft inbox check`, `raft inbox read --target <item>`, or
`raft message read --target <target> --unread` on a server without inbox items) and how to answer
(`raft message send --target <target>`). An agent that can run shell commands reads and answers
with those commands.

- `channel.id` is the hint's `target` when it carries one in a form `message send` takes
  (`#channel`, `#channel:<thread>`, `dm:@peer`, `dm:@peer:<thread>`), so `ctx.reply` answers in that
  conversation. Otherwise it is `raft:<profile>`, which `sendMessage` refuses as `invalid_channel`.
- `id` and `raft.messageId` are the wake's id; `sender.id` and `raft.senderId` are the profile
  (`raft` when none is set); `raft.raw` is the hint as received.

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
  conversation; the adapter answers that as `raft_send_held`, not as sent.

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
- A hint's `target` is used as the event's channel when present. Raft documents `target` on wake
  hints; whether the bridge forwards it to the wake channel is not documented, so without it the
  event points the agent at `raft inbox check`.
- `raft message check` is not run by the adapter. Raft documents it as removed on servers with
  inbox items, and the CLI's read output is text, not a documented machine format, so the adapter
  leaves reading to the agent instead of parsing it.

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
