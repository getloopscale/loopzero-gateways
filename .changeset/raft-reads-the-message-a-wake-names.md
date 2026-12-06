---
"loopzero-gateway-raft": minor
---

A wake that names a message (`messageId`) is resolved with `raft message resolve`, so the handler gets the message text, its author as the sender and the conversation it was sent in, a direct message, a channel or a thread, instead of a placeholder text. The same message delivered under two wake ids reaches the handler once. A wake without a message id, or one the CLI cannot resolve, still arrives as before. A reply Raft holds with `syncing_hold` is sent again, up to three attempts, and a failed send is logged with Raft's error code.
