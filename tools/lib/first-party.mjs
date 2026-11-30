// Which package names belong to the LoopZero framework rather than to a third party.
//
// The packages are published without an npm scope, so "ours" can no longer be read off a prefix
// like `@scope/`. The framework's own names are exactly `loopzero`, `create-loopzero`, `loopclaw`,
// and anything starting with `loopzero-`. A gate that only tested `loopzero-` would quietly treat a
// peer on the core package `loopzero` as a third-party SDK.

const EXACT_NAMES = new Set(["loopzero", "create-loopzero", "loopclaw"]);

/** Is `name` a LoopZero framework package (this repository's or a sibling's)? */
export function isFirstPartyPackage(name) {
  return EXACT_NAMES.has(name) || name.startsWith("loopzero-");
}
