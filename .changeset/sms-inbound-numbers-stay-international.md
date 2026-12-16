---
"loopzero-gateway-sms": patch
---

Plivo and Vonage inbound numbers sent without a leading `+` are read as international, which is how both providers send them. With `defaultCountry` set, a US sender was given that country's code (`+4914155550101` with `DE`), so the reply went to another number, and a number that was not valid in that country answered 400. `defaultCountry` now applies only to outbound recipients for these two backends ([#33](https://github.com/getloopscale/loopzero-gateways/issues/33)).
