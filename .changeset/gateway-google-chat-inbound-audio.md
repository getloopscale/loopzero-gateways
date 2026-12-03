---
"loopzero-gateway-google-chat": minor
---

Fill `event.audio` from a message's first uploaded `audio/*` attachment, and deliver the message even when it has no text. The bytes are read on demand from `media.download` (`GET https://chat.googleapis.com/v1/media/{resourceName}?alt=media`) with the service account's `chat.bot` access token, the same one sends use. A Drive file is skipped, since `media.download` does not serve it. Reads stop at 20 MiB and 30 s, and a failed read rejects with `InboundAudioReadError` naming a reason code such as `download_status_403` or `access_token_failed`, never the token. The `loopzero-gateway` peer floor is now 0.2.0.
