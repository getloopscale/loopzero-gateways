---
"loopzero-gateway": minor
"loopzero-gateway-slack": minor
"loopzero-gateway-teams": minor
"loopzero-gateway-discord": minor
"loopzero-gateway-telegram": minor
"loopzero-gateway-agent": minor
---

Send cards. `OutboundMessage.card` takes a title and sections of text, fields, metric, table, image or link, and each platform draws it in its own layout: Block Kit on Slack, an Adaptive Card on Teams, embeds on Discord and HTML on Telegram. A platform without cards refuses one with `cards_unsupported`, and a card over a platform's limits is refused with `invalid_card` and the list of problems, before anything is sent. `renderCardTool` in `loopzero-gateway-agent` gives the model a tool to send one ([#18](https://github.com/getloopscale/loopzero-gateways/issues/18)). The four adapters and `loopzero-gateway-agent` now need `loopzero-gateway` 0.7.0 or later.
