#!/usr/bin/env node
// Print the packages a CI `adapters-<index>/<count>` test leg owns, one name per line.
//
// Usage: node tools/adapter-test-shard-plan.mjs <index>/<count>
//
// The adapters are every workspace member except the root, the tools package and
// loopzero-gateway, which have legs of their own in .github/workflows/ci.yml. The set is read
// from pnpm, so a package added tomorrow lands in some adapters leg without anyone listing it,
// and tools/lib/parallel.mjs cuts it so every adapter belongs to exactly one leg.

import { fileURLToPath } from "node:url";

import { adapterPackages } from "./lib/coverage-plan.mjs";
import { parseShard, shardPackages } from "./lib/parallel.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const owned = shardPackages(adapterPackages(root), parseShard(process.argv[2]));
if (owned.length === 0) {
  console.error(`[adapter-test-shard-plan] x shard ${process.argv[2]} owns no package`);
  process.exit(2);
}
for (const pkg of owned) console.log(pkg.name);
