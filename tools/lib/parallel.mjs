// Run per-package compiler work side by side, in an order the packages can tolerate.
//
// The declaration gates spawn one `tsc` per package, and they used to do it one package after the
// other: measured on CI run 48854786470, the repair took 140s and the typecheck gate 79s, each
// with three of the runner's four cores idle. Each `tsc` is single-threaded and reads only, so
// running several at once changes when an answer arrives and not what it says. The one exception
// is a step that WRITES declarations (the repair): a package must not be compiled while a package
// it imports is being rewritten, so those steps run level by level over the workspace graph.
//
// @module

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";

/**
 * How many compilers to run at once. Capped at 4, the core count of a hosted GitHub runner: past
 * it the gain on CI is nothing, and on a developer machine every extra `tsc` is memory taken from
 * whatever else is running there.
 */
export const COMPILER_PARALLELISM = Math.max(1, Math.min(4, availableParallelism()));

/**
 * Map `items` through async `work`, at most `limit` at a time. Results keep the order of `items`,
 * so output printed from them reads the same as a sequential run's.
 *
 * @template T, R
 * @param {readonly T[]} items
 * @param {number} limit
 * @param {(item: T) => Promise<R>} work
 * @returns {Promise<R[]>}
 */
export async function mapWithLimit(items, limit, work) {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError(`mapWithLimit: limit must be a positive integer, got ${limit}`);
  }
  const results = new Array(items.length);
  let next = 0;
  async function lane() {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await work(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return results;
}

/** Every package name `manifest` depends on, in any dependency field. */
function dependencyNames(manifest) {
  return new Set(
    [
      manifest.dependencies,
      manifest.devDependencies,
      manifest.peerDependencies,
      manifest.optionalDependencies,
    ].flatMap((field) => Object.keys(field ?? {})),
  );
}

/**
 * Group packages into levels: every package's workspace dependencies sit in an earlier level, so a
 * level can run in parallel once the levels before it are done. Order inside a level follows the
 * input order.
 *
 * @param {readonly { name: string, dir: string }[]} packages
 * @param {(pkg: { name: string, dir: string }) => object} [readManifest] injected by tests
 * @returns {{ name: string, dir: string }[][]}
 */
export function dependencyLevels(
  packages,
  readManifest = (pkg) => JSON.parse(readFileSync(join(pkg.dir, "package.json"), "utf8")),
) {
  const names = new Set(packages.map((pkg) => pkg.name));
  const pending = new Map(
    packages.map((pkg) => [
      pkg.name,
      [...dependencyNames(readManifest(pkg))].filter((dep) => dep !== pkg.name && names.has(dep)),
    ]),
  );
  const done = new Set();
  const levels = [];
  let remaining = [...packages];
  while (remaining.length > 0) {
    const level = remaining.filter((pkg) => pending.get(pkg.name).every((dep) => done.has(dep)));
    if (level.length === 0) {
      throw new Error(
        `dependencyLevels: workspace dependency cycle among ${remaining.map((pkg) => pkg.name).join(", ")}`,
      );
    }
    for (const pkg of level) done.add(pkg.name);
    remaining = remaining.filter((pkg) => !done.has(pkg.name));
    levels.push(level);
  }
  return levels;
}

/**
 * Run a command to completion and collect what it printed.
 *
 * `status` is null when the process never ran or was killed, and `spawnError` then says why. A
 * caller must not read a null status as a clean exit: a compiler that never started has compiled
 * nothing.
 *
 * @param {string} command
 * @param {readonly string[]} args
 * @param {{ cwd: string }} options
 * @returns {Promise<{ status: number | null, stdout: string, stderr: string, spawnError?: Error }>}
 */
export function runCollected(command, args, { cwd }) {
  return new Promise((resolvePromise) => {
    let stdout = "";
    let stderr = "";
    let spawnError;
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      spawnError = error;
    });
    // On a spawn failure Node still emits `close`, with a NEGATIVE errno as the code (-2 for
    // ENOENT). Passed through, that reads as an ordinary failing exit, and a caller that treats a
    // failing compile as "diagnostics found" would parse an empty output as zero diagnostics.
    child.on("close", (code) =>
      resolvePromise({ status: spawnError ? null : code, stdout, stderr, spawnError }),
    );
  });
}

/**
 * Parse a shard spec, `<index>/<count>` with 1 <= index <= count.
 *
 * @param {string | undefined} spec
 * @returns {{ index: number, count: number }}
 */
export function parseShard(spec) {
  const match = /^(\d+)\/(\d+)$/.exec(spec ?? "");
  const index = match === null ? Number.NaN : Number(match[1]);
  const count = match === null ? Number.NaN : Number(match[2]);
  if (!(count >= 1 && index >= 1 && index <= count)) {
    throw new RangeError(`shard must be <index>/<count> with 1 <= index <= count, got "${spec}"`);
  }
  return { index, count };
}

/**
 * The packages shard `index` of `count` owns: every `count`-th one, starting at `index - 1`. Every
 * package belongs to exactly one shard, so the shards together cover the input with no overlap.
 *
 * @template P
 * @param {readonly P[]} packages
 * @param {{ index: number, count: number }} shard
 * @returns {P[]}
 */
export function shardPackages(packages, { index, count }) {
  return packages.filter((_, position) => position % count === index - 1);
}

/**
 * The packages shard `index` of `count` owns when packages differ in cost: the heaviest goes
 * first to the lightest shard, and so on down (longest processing time first). Ties keep the
 * input order, so every machine cuts the same shards. Like shardPackages, every package belongs
 * to exactly one shard.
 *
 * Round robin put the two heaviest test suites, packages/gateway and gateway-teams, in the same
 * coverage leg, which then took 103s while another took 39s (run 48916105662).
 *
 * @template P
 * @param {readonly P[]} packages
 * @param {{ index: number, count: number }} shard
 * @param {(pkg: P) => number} weight
 * @returns {P[]}
 */
export function shardPackagesByWeight(packages, { index, count }, weight) {
  const loads = new Array(count).fill(0);
  const owner = new Map();
  const heaviestFirst = packages
    .map((pkg, position) => ({ pkg, position, cost: weight(pkg) }))
    .sort((a, b) => b.cost - a.cost || a.position - b.position);
  for (const { pkg, cost } of heaviestFirst) {
    const lightest = loads.indexOf(Math.min(...loads));
    loads[lightest] += cost;
    owner.set(pkg, lightest);
  }
  return packages.filter((pkg) => owner.get(pkg) === index - 1);
}

/**
 * `owned` plus every workspace package it depends on, directly or not, in the order of `packages`.
 *
 * @param {readonly { name: string, dir: string }[]} packages
 * @param {readonly { name: string, dir: string }[]} owned
 * @param {(pkg: { name: string, dir: string }) => object} [readManifest] injected by tests
 * @returns {{ name: string, dir: string }[]}
 */
export function withWorkspaceDependencies(
  packages,
  owned,
  readManifest = (pkg) => JSON.parse(readFileSync(join(pkg.dir, "package.json"), "utf8")),
) {
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]));
  const wanted = new Set();
  const visit = (pkg) => {
    if (wanted.has(pkg.name)) return;
    wanted.add(pkg.name);
    for (const dep of dependencyNames(readManifest(pkg))) {
      const target = byName.get(dep);
      if (target !== undefined) visit(target);
    }
  };
  for (const pkg of owned) visit(pkg);
  return packages.filter((pkg) => wanted.has(pkg.name));
}
