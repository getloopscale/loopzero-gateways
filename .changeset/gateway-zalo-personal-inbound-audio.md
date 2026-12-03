---
"loopzero-gateway-zalo-personal": minor
---

Deliver an inbound voice message (zca-js `msgType` `chat.voice`) with empty text and `event.audio`, typed `audio/mp4`. The recording is read on demand from the `href` zca-js reports, over HTTPS only and with no credential, up to 20 MiB within 30 s, and a failed read rejects with `InboundAudioReadError` naming a reason code, never the URL. Zalo reports no duration, so `durationSeconds` is 0. The `loopzero-gateway` peer floor is now 0.2.0.
