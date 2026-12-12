#!/usr/bin/env node
// Write the lcov reports sonar-project.properties imports, for every workspace member or for
// the ones COVERAGE_PACKAGES or COVERAGE_SHARD select. Run as `pnpm coverage:sonar`; the
// parameters and why they are environment variables are in tools/lib/coverage-plan.mjs.
//
// Every child runs with SONAR_SCAN_REGRESSION=1. The tools suite is one of the members, and its
// tests/sonar-coverage.test.mjs runs `pnpm sonar:scan`, which runs this script again: without the
// marker a coverage run would start a second one inside itself, and that nested scan rebuilds
// packages/gateway (tsup `clean: true`) while the outer run's suites import it.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  CoverageSelectionError,
  coverageCommands,
  selectMembers,
  testFileWeights,
  workspaceMembers,
} from "./lib/coverage-plan.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

let selected;
try {
  const members = workspaceMembers(root);
  selected = selectMembers(
    members,
    {
      packages: process.env.COVERAGE_PACKAGES || undefined,
      shard: process.env.COVERAGE_SHARD || undefined,
    },
    testFileWeights(root, members),
  );
} catch (error) {
  if (!(error instanceof CoverageSelectionError)) throw error;
  console.error(`[coverage-sonar] x ${error.message}`);
  process.exit(2);
}

console.log(`[coverage-sonar] covering ${selected.map((pkg) => pkg.dir).join(", ")}`);
for (const { command, args } of coverageCommands(selected)) {
  const run = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, SONAR_SCAN_REGRESSION: "1" },
  });
  if (run.status !== 0) {
    console.error(
      `[coverage-sonar] x \`${command} ${args.join(" ")}\` ${run.error ? `did not run: ${run.error.message}` : `exited ${run.status ?? `on ${run.signal}`}`}`,
    );
    process.exit(run.status || 1);
  }
}
