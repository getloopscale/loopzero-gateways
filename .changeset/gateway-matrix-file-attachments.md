---
"loopzero-gateway-matrix": minor
---

Send and read files and images. `sendMessage` uploads `file` and `image` attachments to the content repository and sends each as an `m.file` or `m.image` event after the text; in an encrypted room with `encryption` set, the bytes are encrypted before upload as the spec's encrypted attachments describe, and without it the send is refused with `encrypted_room_unsupported` and nothing is uploaded. The new `maxFileBytes` option (`MATRIX_MAX_FILE_BYTES`, default 50 MiB) bounds uploads and reads and is reported as `capabilities.files.maxBytes`; `M_TOO_LARGE` answers `attachment_too_large`. Inbound `m.file` and `m.image` events carry `files` and `images`, read on demand from the authenticated media endpoint and decrypted when encrypted. Such an event's `text` is now its caption, empty when `body` only repeats the file name. The `loopzero-gateway` peer floor rises to 0.2.0.
