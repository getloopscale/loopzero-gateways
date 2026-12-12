import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

import {
  adapterPackages,
  CoverageSelectionError,
  coverageCommands,
  INTEGRATION_PACKAGE,
  selectMembers,
  testFileWeights,
  workspaceMembers,
} from "../lib/coverage-plan.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const ciText = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");

const members = [
  { name: INTEGRATION_PACKAGE, dir: "integration" },
  { name: "loopzero-gateway", dir: "packages/gateway" },
  { name: "loopzero-gateway-slack", dir: "packages/gateway-slack" },
  { name: "loopzero-gateway-tools", dir: "tools" },
];
const names = (pkgs) => pkgs.map((pkg) => pkg.name);

/** The values of `shard:` in the matrix of the job `job` of ci.yml, read as text. */
function matrixShards(job) {
  const lines = ciText.split("\n");
  const start = lines.findIndex((line) => line === `  ${job}:`);
  const end = lines.findIndex((line, i) => i > start && /^ {2}[a-z][\w-]*:$/.test(line));
  const body = lines.slice(start, end === -1 ? undefined : end).join("\n");
  const match = body.match(/^\s+shard: \[(.+)\]$/m);
  if (start === -1 || match === null) throw new Error(`ci.yml: no matrix.shard in job ${job}`);
  return match[1].split(",").map((value) => value.trim().replace(/^"|"$/g, ""));
}

/** `i/n` shards, checked to be exactly 1/n .. n/n. */
function completeShardSet(specs) {
  const count = Number(specs[0].split("/")[1]);
  expect(specs.toSorted()).toEqual(Array.from({ length: count }, (_, i) => `${i + 1}/${count}`));
  return specs;
}

describe("selectMembers", () => {
  test("selects every member when no parameter is set", () => {
    expect(selectMembers(members, {})).toEqual(members);
  });

  test("selects only the directories COVERAGE_PACKAGES names", () => {
    const selected = selectMembers(members, { packages: "packages/gateway-slack,tools/" });
    expect(names(selected)).toEqual(["loopzero-gateway-slack", "loopzero-gateway-tools"]);
  });

  test("refuses a COVERAGE_PACKAGES directory that is not a workspace member", () => {
    expect(() => selectMembers(members, { packages: "packages/gateway-slak" })).toThrow(
      new CoverageSelectionError(
        "COVERAGE_PACKAGES names packages/gateway-slak, not a workspace directory; known: integration, packages/gateway, packages/gateway-slack, tools",
      ),
    );
  });

  test("refuses an empty entry in COVERAGE_PACKAGES", () => {
    expect(() => selectMembers(members, { packages: "tools,," })).toThrow(CoverageSelectionError);
  });

  test("refuses COVERAGE_PACKAGES and COVERAGE_SHARD together", () => {
    expect(() => selectMembers(members, { packages: "tools", shard: "1/2" })).toThrow(
      /are exclusive; set one/,
    );
  });

  test("refuses a malformed COVERAGE_SHARD", () => {
    expect(() => selectMembers(members, { shard: "3/2" })).toThrow(
      /COVERAGE_SHARD: shard must be <index>\/<count>/,
    );
  });

  test("refuses a COVERAGE_SHARD that owns no member", () => {
    expect(() => selectMembers(members, { shard: "5/5" })).toThrow(
      "COVERAGE_SHARD 5/5 owns no package of the 4 workspace members",
    );
  });

  test("gives every member to exactly one of the shards 1/n .. n/n", () => {
    for (const count of [1, 2, 3, 4]) {
      const owned = Array.from({ length: count }, (_, i) =>
        names(selectMembers(members, { shard: `${i + 1}/${count}` })),
      ).flat();
      expect(owned.toSorted()).toEqual(names(members).toSorted());
    }
  });
});

describe("testFileWeights", () => {
  test("counts the test files git tracks under each member", () => {
    const real = workspaceMembers(root);
    const weight = testFileWeights(root, real);
    const gateway = real.find((pkg) => pkg.name === "loopzero-gateway");
    expect(weight(gateway)).toBeGreaterThan(0);
    expect(weight({ name: "none", dir: "packages/no-such-package" })).toBe(0);
  });

  test("counts only the integration tests CI runs, never its live suite", () => {
    const real = workspaceMembers(root);
    const integration = real.find((pkg) => pkg.name === INTEGRATION_PACKAGE);
    const listed = (...paths) =>
      spawnSync("git", ["ls-files", "--", ...paths], { cwd: root, encoding: "utf8" })
        .stdout.split("\n")
        .filter((file) => /\.test\.[cm]?[jt]sx?$/.test(file));
    const offline = listed("integration/tests/unit/", "integration/tests/readiness.test.ts");
    expect(listed("integration/").length).toBeGreaterThan(offline.length);
    expect(testFileWeights(root, real)(integration)).toBe(offline.length);
  });

  test("does not count a sibling whose directory shares the prefix", () => {
    const real = workspaceMembers(root);
    const zalo = real.find((pkg) => pkg.dir === "packages/gateway-zalo");
    const own = spawnSync("git", ["ls-files", "--", "packages/gateway-zalo/"], {
      cwd: root,
      encoding: "utf8",
    });
    const expected = own.stdout.split("\n").filter((file) => /\.test\.[cm]?[jt]sx?$/.test(file));
    expect(expected.some((file) => file.startsWith("packages/gateway-zalo-personal/"))).toBe(false);
    expect(testFileWeights(root, real)(zalo)).toBe(expected.length);
  });
});

describe("coverageCommands", () => {
  test("skips the integration command when integration is not selected", () => {
    const commands = coverageCommands(members.slice(1, 3));
    expect(commands).toHaveLength(1);
    expect(commands[0].args).toEqual([
      "-r",
      "--filter",
      "loopzero-gateway",
      "--filter",
      "loopzero-gateway-slack",
      "exec",
      "vitest",
      "run",
      "--coverage.enabled",
      "--coverage.provider=v8",
      "--coverage.reporter=lcov",
    ]);
  });

  test("runs only the integration offline tests when integration alone is selected", () => {
    expect(coverageCommands(members.slice(0, 1))).toEqual([
      {
        command: "pnpm",
        args: [
          "--filter",
          INTEGRATION_PACKAGE,
          "exec",
          "vitest",
          "run",
          "tests/unit",
          "tests/readiness.test.ts",
          "--coverage.enabled",
          "--coverage.provider=v8",
          "--coverage.reporter=lcov",
        ],
      },
    ]);
  });
});

// The CI coverage job runs `pnpm coverage:sonar` once per `matrix.shard`. A matrix that skips an
// index (or a member that no shard owns) would drop that package's coverage with every leg green.
describe("CI coverage job", () => {
  test("its shards together cover every workspace member", () => {
    const real = workspaceMembers(root);
    const weight = testFileWeights(root, real);
    const covered = completeShardSet(matrixShards("coverage")).flatMap((shard) =>
      names(selectMembers(real, { shard }, weight)),
    );
    expect(covered.toSorted()).toEqual(names(real).toSorted());
  });

  test("runs the coverage script with the leg's shard", () => {
    expect(ciText).toMatch(
      /COVERAGE_SHARD: \$\{\{ matrix\.shard \}\}\n\s+run: pnpm coverage:sonar/,
    );
  });
});

describe("CI adapters test legs", () => {
  test("together run the tests of every member that has no leg of its own", () => {
    const legs = matrixShards("test")
      .filter((shard) => shard.startsWith("adapters-"))
      .map((shard) => shard.slice("adapters-".length));
    const owned = completeShardSet(legs).flatMap((shard) => {
      const plan = spawnSync("node", ["tools/adapter-test-shard-plan.mjs", shard], {
        cwd: root,
        encoding: "utf8",
      });
      expect(plan.status, plan.stderr).toBe(0);
      return plan.stdout.trim().split("\n");
    });
    expect(owned.toSorted()).toEqual(names(adapterPackages(root)).toSorted());
    expect(owned).not.toContain("loopzero-gateway");
    expect(owned).not.toContain("loopzero-gateway-tools");
  });
});

describe("coverage-sonar script", () => {
  test("exits 2 and names the directory when COVERAGE_PACKAGES is not a member", () => {
    const run = spawnSync("node", ["tools/coverage-sonar.mjs"], {
      cwd: root,
      encoding: "utf8",
      // COVERAGE_SHARD is cleared because the CI coverage job sets it for this very suite.
      env: { ...process.env, COVERAGE_SHARD: "", COVERAGE_PACKAGES: "packages/no-such-package" },
    });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("COVERAGE_PACKAGES names packages/no-such-package");
  });
});
