---
"loopzero-gateway-line": minor
---

Deliver an inbound audio message with empty text and `event.audio`. Audio a LINE user sent is read on demand from the Get content endpoint on `api-data.line.me` with the channel access token; external audio is read from its `originalContentUrl` over HTTPS with no credential. Reads stop at 20 MiB and 30 s, `durationSeconds` comes from `message.duration`, and a failed read rejects with `InboundAudioReadError`, never naming the token. The `loopzero-gateway` peer floor is now 0.2.0.
