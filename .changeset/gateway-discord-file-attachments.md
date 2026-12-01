---
"loopzero-gateway-discord": minor
---

Send images, audio and `file` attachments as multipart attachments of a message (at most 10, each up to Discord's default 20 MiB), on the last message of the text or alone when the text is empty; Discord's 40005 answers `attachment_too_large`. An inbound message's attachments arrive as `event.images` and `event.files`, read on demand from Discord's CDN. New `fetch` option for tests.
