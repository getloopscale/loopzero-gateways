---
"loopzero-gateway-signal": minor
---

Fill `event.audio` from an inbound voice note, or else the first `audio/*` attachment, and deliver it even when the message has no text. The bytes are read on demand with signal-cli's `getAttachment`, up to 20 MiB, and a failed read rejects with `InboundAudioReadError` whose reason is a code such as `too_large`, `timeout`, `disconnected` or `signal_cli_error_<code>`, never signal-cli's message, which can name a path on disk. The `loopzero-gateway` peer floor is now 0.2.0.
