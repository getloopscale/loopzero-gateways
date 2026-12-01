---
"loopzero-gateway": minor
---

Add `ctx.stream()` and `StreamingReply` for streaming previews (OC-49). On an adapter that declares the new `streamingPreview` capability, a reply that is still arriving shows as a message edited in place, paced to the adapter's minimum interval and split at its length limit; the preview ends as the final message. Adapters without the capability send the reply once at `finish()`, as `ctx.reply` does. Also adds `splitFirstChunk`, the `StreamingPreviewCapability` type, and the optional `slack.command` field on `SlackMessageEvent` for slash commands (OC-3). `GatewayContext` gains a required `stream` member: a context built by hand, as in a test, has to supply it.
