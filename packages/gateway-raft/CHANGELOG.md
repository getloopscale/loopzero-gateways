# loopzero-gateway-raft

## 0.5.0

### Minor Changes

- 83cf114: The oldest supported Node is 22.19. It was 22.12.

## 0.4.0

### Minor Changes

- 0b49e01: Add `DeliveryLedger`, a record of which inbound deliveries were already handled, with an in-memory default from `createMemoryDeliveryLedger`. `createTrigger` takes it as `deliveries` (with `deliveryTtlMs`) and `RaftAdapter` as `wakes`, so a durable ledger shared across restarts makes a sender's retry run once (#14). `loopzero-gateway-agent` and `loopzero-gateway-raft` now need `loopzero-gateway` 0.6.0 or later.

## 0.3.0

### Minor Changes

- eeecce8: A wake that names a message (`messageId`) is resolved with `raft message resolve`, so the handler gets the message text, its author as the sender and the conversation it was sent in, a direct message, a channel or a thread, instead of a placeholder text. The same message delivered under two wake ids reaches the handler once. A wake without a message id, or one the CLI cannot resolve, still arrives as before. A reply Raft holds with `syncing_hold` is sent again, up to three attempts, and a failed send is logged with Raft's error code.

## 0.2.0

### Minor Changes

- 31c4c2d: Speak Raft's documented agent bridge (OC-159). `connect()` now opens a wake endpoint on 127.0.0.1 and starts `raft agent bridge --wake-adapter wake-channel --wake-channel-endpoint <endpoint>` with a per-process token; each authenticated, content-free wake hint becomes one event, once per wake id in 24 hours, and a reply runs `raft message send --target <target> --json` with the text on stdin. A held send answers `raft_send_held`. New options `profile` (`RAFT_PROFILE`) and `expectedAgentId` (`RAFT_EXPECTED_AGENT_ID`). Breaking: the options `wakeArgs` and `replyArgs`, the variable `RAFT_WAKE_ARGS` and the export `parseRaftWake` are removed, because the `raft wake --json` / `raft reply --to` contract they described does not exist; `RaftSpawn` now receives the child's environment as a third argument; a channel id must be a Raft send target (`#channel`, `dm:@peer`, or their thread forms).

### Patch Changes

- 414ebff: The iMessage, Raft and Tlon channel descriptors declare `senderIdentity`. Tlon declares `authenticated`: events come only from 1:1 DMs, the sender is the DM partner ship that Ames authenticates, and the adapter now drops an essay whose author is not that ship. iMessage declares it unauthenticated, because the Messages database also holds SMS forwarded from an iPhone and `imsg` rows do not say which service a message came by. Raft declares it unauthenticated, because a wake names no author and `sender.id` is the agent's own profile.

## 0.2.2

### Patch Changes

- c95cbc3: Raft channel tests assert configuration errors directly instead of through a helper copied from the iMessage tests.
- 998ad73: SMS declares `senderIdentity` as unauthenticated ("the caller id of a text message"). iMessage, Raft and Tlon still declare none, so apps treat them as not authenticated until a maintainer confirms each; their tests now assert that.

## 0.2.1

### Patch Changes

- 1758ec9: Replace the hand-written bounded dedup sets with `SeenIds` from `loopzero-gateway`; behavior is unchanged.

## 0.2.0

### Minor Changes

- d6fe699: Export `signalChannel`, `imessageChannel` and `raftChannel`: channel descriptors with an environment variable bound to each option, for `createChannels` and `configFromEnv`.

  The three packages now require `loopzero-gateway >=0.22.0` and read channel config with its shared `channelConfigReaders`.

## 0.1.1

### Patch Changes

- bca7cfd: Raise the `loopzero-gateway` peer floor to the core version that ships the APIs this adapter imports, so npm no longer installs it next to a core it cannot load.

## 0.1.0

### Minor Changes

- db894a4: Add `loopzero-gateway-raft`, a Raft External Agent adapter over the Raft CLI wake bridge.

  `RaftAdapter` runs `raft wake --json`, turns each wake line into a message and replies through
  `raft reply`. Requires `loopzero-gateway` 0.12.0 or later. The CLI wire contract is an assumption
  and the adapter is not yet run against a live Raft account.
