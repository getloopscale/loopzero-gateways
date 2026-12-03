---
"loopzero-gateway": minor
---

`WeixinAdapterBase` gains a protected `deferVoice(fields)`, which turns a WeChat or WeCom voice message into `event.audio` read from `cgi-bin/media/get` with the adapter's access token only when read, and an optional `mediaFetch` in `WeixinAdapterConfig` (type `WeixinMediaFetch`) for the download. A JSON or text answer from the media call rejects with reason `media_error_<errcode>` instead of being read as audio, and a token that cannot be had rejects with `token_unavailable`.
