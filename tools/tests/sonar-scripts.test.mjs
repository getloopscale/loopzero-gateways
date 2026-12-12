import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  COVERAGE_FLAGS,
  coverageCommands,
  INTEGRATION_PACKAGE,
  selectMembers,
  workspaceMembers,
} from "../lib/coverage-plan.mjs";

const rootDir = fileURLToPath(new URL("../../", import.meta.url));
const root = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
const scripts = root.scripts;

describe("coverage:sonar", () => {
  const members = workspaceMembers(rootDir);
  const [workspaces, integration, ...rest] = coverageCommands(selectMembers(members, {}));
  const filtered = (cmd) =>
    cmd.args.flatMap((arg, i) => (cmd.args[i - 1] === "--filter" ? [arg] : []));

  it("is the coverage script, which reads its selection from the environment", () => {
    expect(scripts["coverage:sonar"]).toBe("node tools/coverage-sonar.mjs");
  });

  it("runs as exactly two commands, workspaces then integration", () => {
    expect(rest).toEqual([]);
    expect(integration).toBeDefined();
  });

  it("covers every workspace package except the live integration one", () => {
    expect(workspaces.args.slice(0, 1)).toEqual(["-r"]);
    expect(workspaces.args).toContain("exec");
    expect(workspaces.args.join(" ")).toContain("exec vitest run");
    expect(new Set(filtered(workspaces))).toEqual(
      new Set(members.map((pkg) => pkg.name).filter((name) => name !== INTEGRATION_PACKAGE)),
    );
  });

  it("restricts integration to its offline tests, never the live suite", () => {
    expect(filtered(integration)).toEqual([INTEGRATION_PACKAGE]);
    expect(integration.args.join(" ")).toContain(
      "exec vitest run tests/unit tests/readiness.test.ts",
    );
    expect(scripts["integration"]).toBeDefined();
    expect(integration.args.join(" ")).not.toMatch(/pnpm integration|gateway-e2e/);
  });

  it("writes LCOV with the v8 provider in both commands", () => {
    for (const cmd of [workspaces, integration]) {
      expect(cmd.args).toContain("--coverage.enabled");
      expect(cmd.args).toContain("--coverage.provider=v8");
      expect(cmd.args).toContain("--coverage.reporter=lcov");
    }
    expect(COVERAGE_FLAGS).toContain("--coverage.reporter=lcov");
  });

  it("declares the v8 provider so it resolves from every package", () => {
    expect(root.devDependencies["@vitest/coverage-v8"]).toBeDefined();
  });

  it("produces the reports sonar-project.properties imports", () => {
    const props = readFileSync(new URL("../../sonar-project.properties", import.meta.url), "utf8");
    expect(props).toContain("integration/coverage/lcov.info");
    expect(props).toContain("tools/coverage/lcov.info");
  });
});

describe("sonar:scan", () => {
  it("invokes a pinned scanner", () => {
    expect(scripts["sonar:scan"]).toMatch(/pnpm dlx @sonar\/scan@\d+\.\d+\.\d+$/);
  });
});
