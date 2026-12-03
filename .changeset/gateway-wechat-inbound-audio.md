---
"loopzero-gateway-wechat": minor
---

Deliver an inbound voice message with empty text and `event.audio`. The bytes are read on demand from "Get Temporary Media" (`cgi-bin/media/get`) with the adapter's access token, up to 20 MiB within 30 s, and the media type comes from the message's `Format` (`audio/amr` for AMR). WeChat's JSON error answer is never handed on as audio: it rejects with `InboundAudioReadError` and reason `media_error_<errcode>`, and no reason or message names the token or the URL. `WeChatAdapterOptions.mediaFetch` replaces the `fetch` the bytes are read with. The `loopzero-gateway` peer floor is now 0.2.0.
