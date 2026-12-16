---
"loopzero-gateway-email": patch
---

A message whose `X-Auto-Response-Suppress` header asks for no automatic reply (`AutoReply`, alone or in a list) is dropped, as one with `All` already was ([#19](https://github.com/getloopscale/loopzero-gateways/issues/19)).
