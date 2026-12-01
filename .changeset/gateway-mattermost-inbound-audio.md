---
"loopzero-gateway-mattermost": minor
---

Fill `event.audio` from the first `audio/*` file of an inbound post. It is read on demand from `GET /api/v4/files/<id>` with the bot token, up to 20 MiB and within 30 s, and a failed read rejects with `InboundAudioReadError`, never naming the token. That file no longer appears in `event.files`; a second audio file in the same post still does.
