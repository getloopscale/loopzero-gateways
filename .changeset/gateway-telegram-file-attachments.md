---
"loopzero-gateway-telegram": minor
---

Send `file` attachments through `sendDocument` (any media type, up to 50 MiB, from bytes or a `Blob`), in the same order and caption rule as photos and voice notes, and read a polled message's `document` as `event.files`, downloaded on demand through `getFile` (up to 20 MB). `capabilities.attachments` is now `["image", "audio", "file"]`.
