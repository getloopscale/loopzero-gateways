---
"loopzero-gateway-sms": patch
---

An inbound SMS from the Vonage Messages API keeps its `message_uuid` as the event `id` and `sms.messageId`. Both were empty, so a retried webhook could not be told apart from a new message ([#34](https://github.com/getloopscale/loopzero-gateways/issues/34)).
