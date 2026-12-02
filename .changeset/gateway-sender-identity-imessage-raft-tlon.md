---
'loopzero-gateway-imessage': patch
'loopzero-gateway-raft': patch
'loopzero-gateway-tlon-urbit': patch
---

The iMessage, Raft and Tlon channel descriptors declare `senderIdentity`. Tlon declares `authenticated`: events come only from 1:1 DMs, the sender is the DM partner ship that Ames authenticates, and the adapter now drops an essay whose author is not that ship. iMessage declares it unauthenticated, because the Messages database also holds SMS forwarded from an iPhone and `imsg` rows do not say which service a message came by. Raft declares it unauthenticated, because a wake names no author and `sender.id` is the agent's own profile.
