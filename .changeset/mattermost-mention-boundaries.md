---
"loopzero-gateway-mattermost": patch
---

A mention that ends a sentence (`@bot.`) counts, and `@bot-ops` no longer counts as `@bot`. The list of mentioned users that the server sends with a post is read into `metadata.mentions` ([#24](https://github.com/getloopscale/loopzero-gateways/issues/24)).
