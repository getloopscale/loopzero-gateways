---
"loopzero-gateway-sms": patch
---

Callbacks signed by Plivo and Vonage are accepted. The Plivo check left out the form fields, and the Vonage one called a function its SDK does not export, so every inbound message answered 401. A Vonage token that names the hash of its payload is accepted only with that body ([#30](https://github.com/getloopscale/loopzero-gateways/issues/30)).
