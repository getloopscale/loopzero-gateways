import { describe, expect, test } from "vitest";
import {
  dependencyLevels,
  mapWithLimit,
  parseShard,
  runCollected,
  shardPackages,
  shardPackagesByWeight,
  withWorkspaceDependencies,
} from "../lib/parallel.mjs";

const manifests = {
  gateway: { name: "gateway", devDependencies: { "loopzero-sdk": "^0.1.0" } },
  "bot-realtime": { name: "bot-realtime", dependencies: { gateway: "workspace:*" } },
  buzz: { name: "buzz", dependencies: { "bot-realtime": "workspace:*" } },
  slack: { name: "slack", peerDependencies: { gateway: "workspace:*" } },
};
const pkg = (name) => ({ name, dir: `/repo/packages/${name}` });
const read = (p) => manifests[p.name];

describe("dependencyLevels", () => {
  test("puts every package after the workspace packages it depends on", () => {
    const levels = dependencyLevels(["bot-realtime", "buzz", "gateway", "slack"].map(pkg), read);
    expect(levels.map((level) => level.map((p) => p.name))).toEqual([
      ["gateway"],
      ["bot-realtime", "slack"],
      ["buzz"],
    ]);
  });

  test("ignores dependencies outside the given packages", () => {
    expect(dependencyLevels([pkg("gateway")], read)).toEqual([[pkg("gateway")]]);
  });

  test("refuses a dependency cycle instead of dropping the packages in it", () => {
    const cyclic = {
      a: { name: "a", dependencies: { b: "workspace:*" } },
      b: { name: "b", dependencies: { a: "workspace:*" } },
    };
    expect(() => dependencyLevels([pkg("a"), pkg("b")], (p) => cyclic[p.name])).toThrow(
      /workspace dependency cycle among a, b/,
    );
  });
});

describe("mapWithLimit", () => {
  test("keeps input order and never runs more than the limit at once", async () => {
    let running = 0;
    let peak = 0;
    const results = await mapWithLimit([30, 5, 20, 1, 10], 2, async (ms) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, ms));
      running -= 1;
      return ms * 2;
    });
    expect(results).toEqual([60, 10, 40, 2, 20]);
    expect(peak).toBe(2);
  });

  test("rejects a limit that would run nothing", async () => {
    await expect(mapWithLimit([1], 0, async (x) => x)).rejects.toThrow(
      "mapWithLimit: limit must be a positive integer, got 0",
    );
  });
});

describe("runCollected", () => {
  test("returns the exit status and both streams of a process that ran", async () => {
    const run = await runCollected(
      process.execPath,
      ["-e", "console.log('out'); console.error('err'); process.exit(3)"],
      { cwd: process.cwd() },
    );
    expect(run).toMatchObject({ status: 3, stdout: "out\n", stderr: "err\n" });
  });

  test("reports a null status and the reason when the command cannot start", async () => {
    const run = await runCollected("definitely-not-a-command-on-this-path", [], {
      cwd: process.cwd(),
    });
    expect(run.status).toBeNull();
    expect(run.spawnError?.message).toMatch(/ENOENT/);
  });
});

describe("shards", () => {
  test("every package belongs to exactly one shard", () => {
    const packages = Array.from({ length: 33 }, (_, n) => `p${n}`);
    const shards = [1, 2, 3, 4].map((index) => shardPackages(packages, { index, count: 4 }));
    expect(shards.flat().sort()).toEqual([...packages].sort());
    expect(shards.map((shard) => shard.length)).toEqual([9, 8, 8, 8]);
  });

  test("by weight, every package belongs to exactly one shard", () => {
    const packages = Array.from({ length: 33 }, (_, n) => `p${n}`);
    const weight = (pkg) => Number(pkg.slice(1)) % 7;
    const shards = [1, 2, 3].map((index) =>
      shardPackagesByWeight(packages, { index, count: 3 }, weight),
    );
    expect(shards.flat().sort()).toEqual([...packages].sort());
  });

  test("by weight, the two heaviest packages land in different shards", () => {
    const weights = { gateway: 86, teams: 72, integration: 60, slack: 17, x: 5 };
    const packages = ["gateway", "integration", "slack", "teams", "x"];
    const shards = [1, 2, 3].map((index) =>
      shardPackagesByWeight(packages, { index, count: 3 }, (pkg) => weights[pkg]),
    );
    expect(shards).toEqual([["gateway"], ["teams", "x"], ["integration", "slack"]]);
  });

  test("by weight, equal weights keep the input order", () => {
    const shards = [1, 2].map((index) =>
      shardPackagesByWeight(["a", "b", "c", "d"], { index, count: 2 }, () => 1),
    );
    expect(shards).toEqual([
      ["a", "c"],
      ["b", "d"],
    ]);
  });

  test("parses index/count", () => {
    expect(parseShard("2/4")).toEqual({ index: 2, count: 4 });
  });

  test.each(["0/4", "5/4", "4", "a/b", undefined])("refuses the shard spec %s", (spec) => {
    expect(() => parseShard(spec)).toThrow(/shard must be <index>\/<count>/);
  });

  test("a shard repairs what it owns plus every workspace package those import", () => {
    const packages = ["bot-realtime", "buzz", "gateway", "slack"].map(pkg);
    expect(withWorkspaceDependencies(packages, [pkg("buzz")], read).map((p) => p.name)).toEqual([
      "bot-realtime",
      "buzz",
      "gateway",
    ]);
  });
});
