// Which workspace packages a coverage run covers, and the commands that cover them.
//
// `pnpm coverage:sonar` writes the lcov reports sonar-project.properties imports. With no
// selection it covers every workspace member, as it always has. Two parameters narrow it, both
// read by tools/coverage-sonar.mjs from the environment, because `pnpm sonar:scan` runs it as one
// step of an `&&` chain and pnpm appends command line arguments only to the LAST step:
//
//   COVERAGE_PACKAGES=<dir>,<dir>  only these workspace directories, relative to the root
//   COVERAGE_SHARD=<index>/<count> only the members that shard owns (tools/lib/parallel.mjs)
//
// CI runs the full coverage as `COVERAGE_SHARD=i/n` legs that together cover every member, and
// tools/tests/sonar-coverage.test.mjs runs the real `pnpm sonar:scan` with COVERAGE_PACKAGES set
// to the two packages whose reports it checks. The CI `adapters-<index>/<count>` test legs cut
// the same member list (adapterPackages, read by tools/adapter-test-shard-plan.mjs).
//
// @module

import { spawnSync } from "node:child_process";
import { relative } from "node:path";

import { parseShard, shardPackagesByWeight } from "./parallel.mjs";

/** The package whose suite opens sockets to real platforms. Only its offline tests are covered. */
export const INTEGRATION_PACKAGE = "loopzero-gateway-integration";

/** The integration tests that never leave the machine: the offline units and the readiness report. */
export const INTEGRATION_OFFLINE_TESTS = ["tests/unit", "tests/readiness.test.ts"];

export const COVERAGE_FLAGS = [
  "--coverage.enabled",
  "--coverage.provider=v8",
  "--coverage.reporter=lcov",
];

/** A selection the coverage run cannot honour: an unknown directory, an empty shard, both set. */
export class CoverageSelectionError extends Error {
  name = "CoverageSelectionError";
}

/**
 * Every workspace member except the root, as `{ name, dir }` with `dir` relative to `root`,
 * sorted by `dir` so a shard owns the same packages on every machine. Read from pnpm itself, so
 * a package added to pnpm-workspace.yaml is a member here with no list to update.
 *
 * @param {string} root
 * @returns {{ name: string, dir: string }[]}
 */
export function workspaceMembers(root) {
  const listed = spawnSync("pnpm", ["-r", "ls", "--depth", "-1", "--json"], {
    cwd: root,
    encoding: "utf8",
  });
  if (listed.status !== 0) {
    throw new Error(
      `workspaceMembers: \`pnpm -r ls\` exited ${listed.status} in ${root}: ${listed.stderr}`,
    );
  }
  return JSON.parse(listed.stdout)
    .map((pkg) => ({ name: pkg.name, dir: relative(root, pkg.path) }))
    .filter((pkg) => pkg.dir !== "")
    .sort((a, b) => a.dir.localeCompare(b.dir));
}

const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;

/**
 * How many test files git tracks under each member's directory, of the ones CI runs: the cost
 * a shard is balanced on. A file count is a rough proxy for run time, but it is read from the tree, so it needs no
 * timing table that goes stale.
 *
 * @param {string} root
 * @param {readonly { name: string, dir: string }[]} members
 * @returns {(pkg: { name: string, dir: string }) => number}
 */
export function testFileWeights(root, members) {
  const listed = spawnSync("git", ["ls-files", "-z", "--", ...members.map((pkg) => pkg.dir)], {
    cwd: root,
    encoding: "utf8",
  });
  if (listed.status !== 0) {
    throw new Error(
      `testFileWeights: \`git ls-files\` exited ${listed.status} in ${root}: ${listed.stderr}`,
    );
  }
  const files = listed.stdout.split("\0").filter((file) => TEST_FILE.test(file));
  // CI never runs the integration package's live suite, only its offline tests, so only those
  // count: weighed whole, it held a shard almost to itself and ran in 9s.
  const runs = (pkg, file) =>
    pkg.name === INTEGRATION_PACKAGE
      ? INTEGRATION_OFFLINE_TESTS.some(
          (path) => file === `${pkg.dir}/${path}` || file.startsWith(`${pkg.dir}/${path}/`),
        )
      : file.startsWith(`${pkg.dir}/`);
  const counts = new Map(
    members.map((pkg) => [pkg.dir, files.filter((file) => runs(pkg, file)).length]),
  );
  return (pkg) => counts.get(pkg.dir) ?? 0;
}

/**
 * The members shard `spec` owns, balanced on `weight`.
 *
 * @param {readonly { name: string, dir: string }[]} members
 * @param {string} spec `<index>/<count>`
 * @param {(pkg: { name: string, dir: string }) => number} weight
 */
export function membersOfShard(members, spec, weight) {
  return shardPackagesByWeight(members, parseShard(spec), weight);
}

/** Packages with a CI test leg of their own, so not one of the adapters legs. */
export const OWN_TEST_LEG = ["loopzero-gateway", "loopzero-gateway-tools"];

/**
 * The workspace members the CI `adapters-<index>/<count>` test legs share between them.
 *
 * @param {string} root
 * @returns {{ name: string, dir: string }[]}
 */
export function adapterPackages(root) {
  return workspaceMembers(root).filter((pkg) => !OWN_TEST_LEG.includes(pkg.name));
}

/** The members shard `spec` owns; refuses a malformed spec and a shard that owns nothing. */
function selectShard(members, spec, weight) {
  let owned;
  try {
    owned = membersOfShard(members, spec, weight);
  } catch (error) {
    throw new CoverageSelectionError(`COVERAGE_SHARD: ${error.message}`);
  }
  if (owned.length === 0) {
    throw new CoverageSelectionError(
      `COVERAGE_SHARD ${spec} owns no package of the ${members.length} workspace members`,
    );
  }
  return owned;
}

/** The members in the comma-separated directory list `list`; refuses any it does not name. */
function selectDirectories(members, list) {
  const dirs = list.split(",").map((dir) => dir.trim().replace(/\/+$/, ""));
  if (dirs.some((dir) => dir === "")) {
    throw new CoverageSelectionError(
      `COVERAGE_PACKAGES has an empty entry: "${list}"; give workspace directories, comma-separated`,
    );
  }
  const known = new Set(members.map((pkg) => pkg.dir));
  const unknown = dirs.filter((dir) => !known.has(dir));
  if (unknown.length > 0) {
    throw new CoverageSelectionError(
      `COVERAGE_PACKAGES names ${unknown.join(", ")}, not a workspace directory; known: ${[...known].join(", ")}`,
    );
  }
  const wanted = new Set(dirs);
  return members.filter((pkg) => wanted.has(pkg.dir));
}

/**
 * The members a run covers.
 *
 * @param {readonly { name: string, dir: string }[]} members
 * @param {{ packages?: string, shard?: string }} selection the raw parameter values
 * @param {(pkg: { name: string, dir: string }) => number} [weight] what a shard balances on
 * @returns {{ name: string, dir: string }[]}
 */
export function selectMembers(members, { packages, shard }, weight = () => 1) {
  if (packages !== undefined && shard !== undefined) {
    throw new CoverageSelectionError(
      `COVERAGE_PACKAGES ("${packages}") and COVERAGE_SHARD ("${shard}") are exclusive; set one`,
    );
  }
  if (shard !== undefined) return selectShard(members, shard, weight);
  if (packages !== undefined) return selectDirectories(members, packages);
  return [...members];
}

/**
 * The commands that write lcov for `selected`, in order: one `pnpm -r` over the selected
 * members (pnpm orders them topologically), then the integration package's offline tests when
 * it is selected. Never its live suite.
 *
 * @param {readonly { name: string, dir: string }[]} selected
 * @returns {{ command: string, args: string[] }[]}
 */
export function coverageCommands(selected) {
  const commands = [];
  const workspace = selected.filter((pkg) => pkg.name !== INTEGRATION_PACKAGE);
  if (workspace.length > 0) {
    commands.push({
      command: "pnpm",
      args: [
        "-r",
        ...workspace.flatMap((pkg) => ["--filter", pkg.name]),
        "exec",
        "vitest",
        "run",
        ...COVERAGE_FLAGS,
      ],
    });
  }
  if (selected.some((pkg) => pkg.name === INTEGRATION_PACKAGE)) {
    commands.push({
      command: "pnpm",
      args: [
        "--filter",
        INTEGRATION_PACKAGE,
        "exec",
        "vitest",
        "run",
        ...INTEGRATION_OFFLINE_TESTS,
        ...COVERAGE_FLAGS,
      ],
    });
  }
  return commands;
}
