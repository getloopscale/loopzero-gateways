---
"loopzero-gateway-matrix": minor
---

Fill `event.audio` from an inbound `m.audio` message, which includes an Element voice message. It is read on demand from the authenticated media endpoint, decrypted and hash-checked when the room is encrypted, capped at 20 MiB or `maxFileBytes` when that is lower, and `durationSeconds` comes from `info.duration`. A failed read rejects with `MediaReadError`, never naming the access token.
