---
"loopzero-gateway-qq": minor
---

Deliver a C2C voice message with `event.audio`, even when it has no text. The first `voice` attachment (or else the first `audio/*` one) is read on demand from its `voice_wav_url`, the WAV QQ converts from SILK, or from its `url` when QQ sends no WAV, over HTTPS only and with no credential. Reads stop at 20 MiB and 30 s, and a failed read rejects with `InboundAudioReadError` naming a reason code, never the URL. `QQAdapterOptions.mediaFetch` replaces the `fetch` the bytes are read with, and `QQAttachment` and `QQMediaFetch` are exported. The `loopzero-gateway` peer floor is now 0.2.0.
