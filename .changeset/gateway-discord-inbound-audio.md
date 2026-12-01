---
"loopzero-gateway-discord": minor
---

Fill `event.audio` from an inbound message's audio: the attachment of a voice message (the `IS_VOICE_MESSAGE` flag), labelled `audio/ogg` when Discord gives no content type, or else the first `audio/*` attachment. `durationSeconds` comes from the attachment's `duration_secs`. It is read on demand from Discord's CDN only, up to 20 MiB and within 30 s, and a failed read rejects with `InboundAudioReadError`. That attachment no longer appears in `event.files`.
