---
"loopzero-gateway-slack": minor
---

Receive slash commands over Socket Mode with the new `slashCommands` option (OC-3): each command is acknowledged and reaches `onInbound` as a `MessageEvent` with `slack.command` set, and `respondToCommand` answers through the command's `response_url`. Also declare `streamingPreview` (one edit every 1.5 seconds, 4000 characters a message) for `ctx.stream()` (OC-49). The `loopzero-gateway` peer floor rises to 0.2.0.
