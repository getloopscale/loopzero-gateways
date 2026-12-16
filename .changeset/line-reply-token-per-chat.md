---
"loopzero-gateway-line": patch
---

A LINE reply uses the reply token of the chat it answers. Tokens were kept by sender, so after a person wrote in a group, a pending answer to their direct message went to the group, and the group's own answer spent push quota ([#22](https://github.com/getloopscale/loopzero-gateways/issues/22)).
