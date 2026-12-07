---
"loopzero-gateway-matrix": minor
---

`matrixChannel` takes end-to-end encryption: `MATRIX_ENCRYPTION_STORE_DIR` (`encryptionStoreDir`) turns it on with that directory as the crypto store, `MATRIX_ENCRYPTION_PASSWORD` (`encryptionPassword`, a secret) derives the store key from a password, and a programmatic `encryption` object takes a 32-byte `storageKey`. Until now the descriptor dropped these, so an app built through `createChannels` could not talk in an encrypted room (#5).
