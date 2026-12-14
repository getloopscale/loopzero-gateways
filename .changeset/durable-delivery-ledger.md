---
"loopzero-gateway": minor
"loopzero-gateway-agent": minor
"loopzero-gateway-raft": minor
---

Add `DeliveryLedger`, a record of which inbound deliveries were already handled, with an in-memory default from `createMemoryDeliveryLedger`. `createTrigger` takes it as `deliveries` (with `deliveryTtlMs`) and `RaftAdapter` as `wakes`, so a durable ledger shared across restarts makes a sender's retry run once (#14). `loopzero-gateway-agent` and `loopzero-gateway-raft` now need `loopzero-gateway` 0.6.0 or later.
