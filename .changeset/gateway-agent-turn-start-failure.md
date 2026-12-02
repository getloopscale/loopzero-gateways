---
'loopzero-gateway-agent': minor
---

An `onTurnStart` that throws now fails the turn. The handler cancels the run the hook could not keep, replies `errorText`, and throws `AgentTurnError` with code `turn_start_failed` and the hook's error as its `cause` (an `AggregateError` with both errors when the cancel throws too). Before, the throw was dropped and the turn ran on with nothing able to stop it. `AgentTurnError` takes an optional `{ cause }`.
