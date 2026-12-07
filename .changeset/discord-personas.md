---
"loopzero-gateway-discord": minor
---

`DiscordAdapter.sendAs(persona, out)` posts under a persona's name and picture through a webhook the bot keeps in the channel (Manage Webhooks), into the thread when the channel is one, and under the bot's own name in a direct message. `startThread` starts a public thread on a message. `discordInstallUrl` and `exchangeDiscordOAuthCode` run the "Add to Discord" install and answer the server the bot joined; a refused exchange throws `DiscordOAuthError` with Discord's code. `DISCORD_PERSONA_PERMISSIONS` lists what the bot needs.
