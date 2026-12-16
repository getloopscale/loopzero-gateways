---
"loopzero-gateway-telegram": patch
---

Commands, callback queries and other handlers registered through `getBot()` run, before `onInbound` and `onButtonPress`. One that does not call `next()` keeps the update to itself ([#28](https://github.com/getloopscale/loopzero-gateways/issues/28)).
