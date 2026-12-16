---
"loopzero-gateway-email": patch
---

A reply to a message that has one `In-Reply-To` id and no `References` header lists that id before the message's own in `References`, as RFC 5322 section 3.6.4 asks. It was dropped, and mail clients that group by `References` lost the start of the conversation ([#32](https://github.com/getloopscale/loopzero-gateways/issues/32)).
