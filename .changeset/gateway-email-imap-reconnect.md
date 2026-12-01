---
'loopzero-gateway-email': patch
---

A lost IMAP connection is reopened with growing delays (1 s doubling to 60 s) until it succeeds or `disconnect()` is called, and the mail that arrived meanwhile is dispatched from the kept cursor. Before, a reset or timeout ended inbound mail for the life of the process while `connect()` had answered true, and an `error` event on an open connection had no listener.
