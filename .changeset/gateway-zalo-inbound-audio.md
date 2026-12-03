---
"loopzero-gateway-zalo": minor
---

Deliver an inbound `user_send_audio` event with empty text and `event.audio`. The bytes are read on demand from the attachment's `payload.url` with no credential, only from a host under `zdn.vn`; any other host rejects with `InboundAudioReadError` reason `untrusted_host` and nothing is sent. Plain `http` is accepted on those hosts because Zalo's documented example is an `http` URL. The media type is `audio/amr`, from that example's extension, and the duration is 0 because the event reports none. Reads stop at 20 MiB and 30 s. The new `mediaFetch` option replaces the `fetch` used for the download. The `loopzero-gateway` peer floor is now 0.2.0.
