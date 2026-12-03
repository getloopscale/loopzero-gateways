---
"loopzero-gateway-wecom": minor
---

Deliver an inbound voice message with empty text and `event.audio`. The bytes are read on demand from "get temporary media" (`cgi-bin/media/get` on `qyapi.weixin.qq.com`) with the application's access token, up to 20 MiB within 30 s, and the media type comes from the message's `Format` (`audio/amr` for AMR). WeCom's JSON error answer is never handed on as audio: it rejects with `InboundAudioReadError` and reason `media_error_<errcode>`, and no reason or message names the token or the URL. `WeComAdapterOptions.mediaFetch` replaces the `fetch` the bytes are read with. The `loopzero-gateway` peer floor is now 0.2.0.
