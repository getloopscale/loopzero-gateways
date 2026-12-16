---
"loopzero-gateway-line": patch
---

Mentions are read from `message.mention.mentionees`, where LINE sends them. With `botUserId` set, a group message that mentioned the bot was dropped. In `LineWebhookEvent`, `message.mentionees` is replaced by `message.mention` ([#21](https://github.com/getloopscale/loopzero-gateways/issues/21)).
