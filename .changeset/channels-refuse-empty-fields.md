---
"loopzero-gateway-zalo": patch
"loopzero-gateway-qq": patch
"loopzero-gateway-yuanbao": patch
---

An empty required option throws `ConfigurationError` with the code `invalid_config` and the field in `detail`. It was a plain `Error`, which `createChannels` callers could not tell from a crash ([#20](https://github.com/getloopscale/loopzero-gateways/issues/20)).
