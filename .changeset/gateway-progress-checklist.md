---
"loopzero-gateway": minor
---

Add `ProgressChecklist` and `ctx.checklist()`: the steps of a long task shown as one message edited in place (pending, running, done, failed, skipped). Edits are paced by the adapter's `streamingPreview.minUpdateIntervalMs`, coalesced to the latest state, and delayed by `retryAfterMs` after a `rate_limit`; `finish("done" | "failed" | "cancelled")` marks the running steps and takes the buttons off. `showAfterMs` keeps a quick task from showing a list, and the oldest finished steps fold into one line when the list would not fit. On an adapter that cannot edit nothing is sent. `GatewayRunner` sends the list as a reply to the triggering message and finishes a list the handler left open, `done` when it returned and `failed` when it threw. Also exports `renderChecklist` and `inboundMessageId`, the platform's id of an inbound message.
