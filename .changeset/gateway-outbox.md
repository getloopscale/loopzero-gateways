---
"loopzero-gateway": minor
---

`Outbox` and `deliverQueued` send a reply through a job queue. `outbox.send(request, { key })` writes the message as a job under that key, kept for 7 days, with one channel's messages queued behind each other; the job calls `deliverQueued(router, input)`. A failure a retry may fix throws `DeliveryRetryLaterError`, carrying a 429's `retryAfterMs` as `retryAfterSeconds`, and any other refusal throws `DeliveryRefusedError`, marked `nonRetryable`. `minIntervalMs` keeps the channel busy after a send, so messages to it are paced. The queue is anything shaped like loopzero's `JobBackend.enqueue`; this package does not depend on loopzero.
