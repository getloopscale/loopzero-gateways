---
"loopzero-gateway-telegram": minor
---

Read a polled message's audio file (`message.audio`, a recording or music file sent as audio rather than as a voice note) as `event.audio`, the same field a voice note fills. It is downloaded only when `audio.read()` is called, through `getFile`, up to 20 MB and under the 30 s deadline voice notes use. A file with no media type is labelled `audio/mpeg`. A failed read rejects with an error naming the reason, never the download URL, which holds the bot token, and writes `[telegram] audio not read: <reason>` to stderr.
