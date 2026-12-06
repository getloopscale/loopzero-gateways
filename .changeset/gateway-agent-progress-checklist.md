---
"loopzero-gateway-agent": minor
---

`createAgentHandler` takes `progressChecklist`: the turn's progress lines become the steps of one list edited in place (`ctx.checklist`), instead of a message per line. Each step marks the one before it done, and the list ends done, failed or cancelled with the turn, before the answer is sent as its own message. Without a `progress` function each tool call is a step named after the tool. The peer floor on `loopzero-gateway` is now 0.3.0, the first version with `ProgressChecklist`.
