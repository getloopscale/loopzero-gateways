---
"loopzero-gateway-raft": minor
---

Speak Raft's documented agent bridge (OC-159). `connect()` now opens a wake endpoint on 127.0.0.1 and starts `raft agent bridge --wake-adapter wake-channel --wake-channel-endpoint <endpoint>` with a per-process token; each authenticated, content-free wake hint becomes one event, once per wake id in 24 hours, and a reply runs `raft message send --target <target> --json` with the text on stdin. A held send answers `raft_send_held`. New options `profile` (`RAFT_PROFILE`) and `expectedAgentId` (`RAFT_EXPECTED_AGENT_ID`). Breaking: the options `wakeArgs` and `replyArgs`, the variable `RAFT_WAKE_ARGS` and the export `parseRaftWake` are removed, because the `raft wake --json` / `raft reply --to` contract they described does not exist; `RaftSpawn` now receives the child's environment as a third argument; a channel id must be a Raft send target (`#channel`, `dm:@peer`, or their thread forms).
