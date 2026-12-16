---
"loopzero-gateway-telegram": patch
---

Messages that arrive by webhook go through `allowedUsers` and the filter that ignores other bots, as polled ones do. `deliver()` skipped both, so anyone could reach the handler ([#27](https://github.com/getloopscale/loopzero-gateways/issues/27)).
