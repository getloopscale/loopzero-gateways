---
"loopzero-gateway-whatsapp": minor
---

Fill `event.audio` from an inbound voice note or audio file on the Cloud and Baileys backends. On Cloud, `audio.read()` looks up the media URL with `GET /<version>/<media id>` (or uses the webhook's `audio.url` when Meta sends one) and downloads it with the access token, which is sent only to Meta's hosts over HTTPS. On Baileys, it streams the decrypted media through the module's `downloadMediaMessage`. Both read on demand, up to 20 MiB and within 30 s, and a failed read rejects with `InboundAudioReadError` naming a reason code, never the token or the URL. `normalizeInboundMessages` takes an optional media source, and `WhatsAppBackend` gains an optional `mediaSource`; without them audio messages are skipped as before. The WhatsApp Web backend still skips audio. The `loopzero-gateway` peer floor is now 0.2.0.
