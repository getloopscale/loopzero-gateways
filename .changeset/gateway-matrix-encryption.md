---
"loopzero-gateway-matrix": minor
---

Talk in end-to-end encrypted rooms with the new `encryption` option (OC-8). The adapter starts matrix-js-sdk's Rust crypto and keeps its store on disk in `encryption.storeDir`, through the new optional peer `indexeddbshim`, so the device keeps its keys across restarts; `storageKey` or `storagePassword` encrypts the store. Without the option, encrypted rooms are refused as before.
