---
"loopzero-gateway": minor
---

Add video attachments. `OutboundAttachment` gains the `video` kind (a `mediaType`, the bytes and an optional `filename`), for a clip the chat plays in place rather than a file to download. `ctx.reply` and `DeliveryRouter.send` refuse a video with `attachments_unsupported` before calling an adapter whose `capabilities.attachments` does not list `"video"`, so an adapter written before the kind existed never receives one; a caller can send the same bytes again as a `file`. An adapter that switches exhaustively on `OutboundAttachment["kind"]` has a new case to handle.
