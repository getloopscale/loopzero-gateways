---
"loopzero-gateway-teams": minor
---

Fill `event.audio` from the first audio file a user sends the bot in a personal chat (a `file.download.info` attachment whose `fileType` is an audio extension such as `m4a`, `mp3`, `wav` or `ogg`). The new `fileAccessToken` option supplies the app-only token Microsoft requires for `https://<host>/.default` in the file's tenant, acquired with a certificate, federated identity credential or managed identity; without it, or when it rejects, a URL with `tempauth` is read with no token, as Microsoft allows until March 1, 2027, and any other URL is refused with `file_token_unavailable`. The token is sent only to an HTTPS `sharepoint.com` host, anything else is `untrusted_host`. Reads stop at 20 MiB and 30 s, and a failed read rejects with `InboundAudioReadError`, never naming the token or the URL. The `loopzero-gateway` peer floor is now 0.2.0.
