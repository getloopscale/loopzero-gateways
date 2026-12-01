---
"loopzero-gateway": minor
---

Add `deferInboundAudio`, the read behind `event.audio` for adapters that receive audio as an attachment. It sends nothing until `audio.read()` is called, stops at 20 MiB (checked against the reported size before any request and counted while the body streams) and at a 30 s deadline over headers and body, and returns the same bytes on later calls. A failed read rejects with `InboundAudioReadError`, whose `reason` is a code such as `too_large`, `timeout` or `download_status_403` and whose message never carries the URL or the `fetch` error. `isAudioMediaType` tells an `audio/*` media type apart.
