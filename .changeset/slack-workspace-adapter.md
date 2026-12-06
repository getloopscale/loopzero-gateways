---
"loopzero-gateway-slack": minor
---

Add `loopzero-gateway-slack/workspace` for a Slack app installed in many workspaces over HTTP. `SlackWorkspaceAdapter` sends with one workspace's bot token and no Socket Mode, and `sendAs(persona, out)` signs a message with a name and picture (`chat:write.customize`). `readSlackEvent` reads an Events API delivery into the same canonical event `SlackAdapter` emits, keeping thread replies that do not mention the bot. `slackInstallUrl` and `exchangeSlackOAuthCode` run the OAuth v2 install, and a refused exchange throws `SlackOAuthError` with Slack's code. The subpath does not load `@slack/bolt`; it needs `@slack/web-api` (an optional peer). `SlackAdapter` now posts, edits and reacts through the same calls, with no change in behaviour.
