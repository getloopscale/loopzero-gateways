---
"loopzero-gateway": minor
---

Send rows of buttons with a message. `OutboundMessage.buttons`, `ctx.reply(text, { buttons })`, `DeliveryRequest.buttons` and `HookDecision.buttons` carry `OutboundButtonRows`, whose actions are `url`, `callback` or `web_app`. An adapter declares what it renders as `capabilities.buttons` (`ButtonCapability`: the action kinds and any documented limits); `GatewayRunner` and `DeliveryRouter` refuse anything else before `sendMessage`, as `buttons_unsupported` or `invalid_buttons`, so a button is never dropped in silence. `refuseUnsupportedButtons(adapter, out)` runs the same check for a direct caller. A blocking hook's auto reply that the adapter refuses is now also written to stderr as `auto-reply refused: <code>: <message>` (#4).
