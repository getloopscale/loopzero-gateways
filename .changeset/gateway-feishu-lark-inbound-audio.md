---
"loopzero-gateway-feishu-lark": minor
---

Deliver an inbound audio message with empty text and `event.audio`. The bytes are read on demand from "Obtain resource files in messages" (`GET /open-apis/im/v1/messages/{message_id}/resources/{file_key}?type=file`) on the app's own open platform host with a tenant access token, which the default transport fetches through the SDK and keeps until five minutes before it expires. Reads stop at 20 MiB and 30 s, `durationSeconds` comes from the content's `duration`, and a failed read rejects with `InboundAudioReadError`, never naming the token. `LarkTransport` gains an optional `downloadResource`; a transport without it skips audio as before, and `createLarkTransport` takes an optional `fetch` as its third argument. The `loopzero-gateway` peer floor is now 0.2.0.
