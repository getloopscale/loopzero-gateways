---
"loopzero-gateway-slack": minor
---

Fill `event.audio` from the first `audio/*` file of a `file_share` message, with `durationSeconds` from the file's `duration_ms`. It is read on demand from `url_private_download` with the bot token, which is sent only to files.slack.com, up to 20 MiB and within 30 s. A failed read rejects with `InboundAudioReadError`, never naming the token. That file no longer appears in `event.files`.
