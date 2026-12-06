---
"loopzero-gateway-agent": minor
---

`createAgentHandler` takes `streamReply`. With it, on an adapter that declares `streamingPreview` (Telegram, Slack, Discord), the answer is shown while the model writes it: the first paragraphs are sent as one message, which is edited as more arrive and ends as the reply, `decorateReply` included. Only whole paragraphs are shown, so a rendering's `translate` never sees half a marker. When the final text does not continue the preview, the preview stays as it is and the reply is sent whole after it. Default off, so nothing changes for an app that does not ask for it.
