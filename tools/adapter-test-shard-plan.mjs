#!/usr/bin/env node
// Print the packages a CI `adapters-<index>/<count>` test leg owns, one name per line.
//
// Usage: node tools/adapter-test-shard-plan.mjs <index>/<count>
//
// The adapters are every workspace member except the root, the tools package and
// loopzero-gateway, which have legs of their own in .github/workflows/ci.yml. The set is read
// from pnpm, so a package added tomorrow lands in some adapters leg without anyone listing it,
// and tools/lib/parallel.mjs cuts it, balanced on test file count, so every adapter belongs to
// exactly one leg.

import { fileURLToPath } from "node:url";

import { adapterPackages, membersOfShard, testFileWeights } from "./lib/coverage-plan.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const adapters = adapterPackages(root);
const owned = membersOfShard(adapters, process.argv[2], testFileWeights(root, adapters));
if (owned.length === 0) {
  console.error(`[adapter-test-shard-plan] x shard ${process.argv[2]} owns no package`);
  process.exit(2);
}
for (const pkg of owned) console.log(pkg.name);
