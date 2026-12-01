---
"loopzero-gateway-mattermost": minor
---

Send `file` attachments as uploaded files on a post, under their own name and media type, up to 100 MiB (the server's default `MaxFileSize`); a server's HTTP 413 now answers `attachment_too_large`. An inbound post's files that are not images arrive as `event.files`, read on demand. `capabilities.attachments` is now `["image", "audio", "file"]`. The `loopzero-gateway` peer floor rises to 0.2.0.
