---
"loopzero-gateway-x": minor
---

Reply on X with media (OC-117): up to four JPEG, PNG or WebP images, one GIF, or one MP4 video sent as an attachment of kind `file` with media type `video/mp4` (up to 100 MiB, from bytes or a `Blob`). Media goes through X's chunked upload, waits for processing, and rides on the first post of the reply chain; a refused or failed upload posts nothing. `capabilities.attachments` is now `["image", "file"]` and `capabilities.files` declares the MP4 limit. Uploading needs the `media.write` scope on the refresh token: a 403 on upload answers `permission_denied` naming it. Audio is still refused with `attachments_unsupported`. The `loopzero-gateway` peer floor rises to 0.2.0.
