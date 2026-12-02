---
'loopzero-gateway-agent': minor
---

`createAgentHandler` treats a cancelled run as its own outcome. When the run reports `status: "cancelled"` (a `/stop` that called `run.cancel()`), the handler drops the partial answer, sends no `errorText`, throws no `AgentTurnError`, and reports `{ failed: false, cancelled: true }` to `onTurnEnd`. The new `cancelledText` option sets a reply for a stopped turn; by default it sends none, so the command that stopped the turn confirms the stop. Before, the user who stopped a turn was told it failed and the runner's `on_error` fired (getloopscale/loopzero-gateways#3).
