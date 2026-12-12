#!/usr/bin/env node
// Print the packages a CI build shard owns, one name per line.
//
// Usage: node tools/build-shard-plan.mjs <index>/<count>
//
// The build job in .github/workflows/ci.yml runs on several runners. Each one builds only the
// packages its shard owns plus their workspace dependencies (pnpm's `--filter <name>...`), then
// repairs the same set with `tools/repair-dts-imports.mjs --shard`. Both read the shard from
// tools/lib/parallel.mjs, so what is built and what is repaired cannot drift apart.

import { parseShard, shardPackages } from "./lib/parallel.mjs";
import { publishedPackages } from "./lib/published-entries.mjs";

const owned = shardPackages(publishedPackages(), parseShard(process.argv[2]));
if (owned.length === 0) {
  console.error(`[build-shard-plan] x shard ${process.argv[2]} owns no package`);
  process.exit(2);
}
for (const pkg of owned) console.log(pkg.name);
