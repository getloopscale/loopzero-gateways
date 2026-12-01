---
"loopzero-gateway-agent": minor
---

`createAgentHandler` takes `renderings`, the reply rendering for a platform `loopzero-gateway` does not know, such as one registered through `PlatformEventRegistry`. Before, the agent could not answer on such a platform at all. `deliverText` takes the rendering as an optional last argument.
