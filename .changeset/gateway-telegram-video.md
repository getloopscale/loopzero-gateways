---
"loopzero-gateway-telegram": minor
---

Send video attachments through `sendVideo` with `supports_streaming`, so the clip plays in the chat while it loads. `capabilities.attachments` lists `"video"`. A video must be `video/mp4`, the format Telegram clients play, and at most 50 MiB; anything else is refused with `invalid_attachment` before any call.
