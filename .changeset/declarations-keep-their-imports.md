---
"loopzero-gateway": patch
"loopzero-gateway-discord": patch
"loopzero-gateway-email": patch
"loopzero-gateway-line": patch
"loopzero-gateway-matrix": patch
"loopzero-gateway-mattermost": patch
"loopzero-gateway-slack": patch
"loopzero-gateway-sms": patch
"loopzero-gateway-teams": patch
"loopzero-gateway-telegram": patch
"loopzero-gateway-whatsapp": patch
---

The published `.d.ts` and `.d.cts` keep every import their declarations use, straight from the build. A module header tagged `@internal` was attached by TypeScript to the `import` below it, so `stripInternal` dropped that import and five packages named types they never imported. The package descriptions no longer cite internal decision ids.
