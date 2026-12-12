// A push to `main` stages a release only after `commit-verified` (shared-workflows) finds a passing
// run of every workflow named in release.yml's `required-workflows` on this exact commit on
// `develop`. A name that points at no file, or at a workflow that does not run on a push to
// `develop`, has no such run, so every release is refused. This reads both sides so a rename or a
// trigger change fails here instead of at the next release.
//
// The workflows are read as text: the tools package has no YAML library.

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const workflowsDir = fileURLToPath(new URL("../../.github/workflows/", import.meta.url));
const releaseText = readFileSync(`${workflowsDir}release.yml`, "utf8");

function withoutComments(text) {
  return text
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .map((line) => line.replace(/\s+#.*$/, ""))
    .join("\n");
}

/** The workflow file names release.yml passes as `required-workflows`. */
function requiredWorkflows(text) {
  const match = withoutComments(text).match(/^\s*required-workflows:\s*(.+)$/m);
  return match === null ? [] : match[1].trim().split(/\s+/);
}

/** The lines nested under the first line matching `header`, up to the next line at `indent` or less. */
function blockUnder(lines, header, indent) {
  const at = lines.findIndex((line) => header.test(line));
  if (at === -1) return [];
  const rest = lines.slice(at + 1);
  const end = rest.findIndex((line) => new RegExp(`^ {0,${indent}}\\S`).test(line));
  return end === -1 ? rest : rest.slice(0, end);
}

/** The branches listed under `on: push: branches:`, in flow (`[a, b]`) or block form. */
function pushBranches(text) {
  const onBlock = blockUnder(withoutComments(text).split("\n"), /^on:\s*$/, 0);
  const pushBlock = blockUnder(onBlock, /^ {2}push:\s*$/, 2);
  const branchesLine = pushBlock.find((line) => /^ {4}branches:/.test(line));
  if (branchesLine === undefined) return [];
  const flow = branchesLine.match(/branches:\s*\[([^\]]*)\]/);
  if (flow !== null) {
    return flow[1]
      .split(",")
      .map((name) => name.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean);
  }
  return blockUnder(pushBlock, /^ {4}branches:/, 4)
    .map((line) => line.match(/^ {6}- ["']?([^"'\s]+)["']?\s*$/)?.[1])
    .filter(Boolean);
}

describe("the release workflow", () => {
  it("calls the shared stage-release workflow on a push to main", () => {
    expect(pushBranches(releaseText)).toEqual(["main"]);
    expect(withoutComments(releaseText)).toMatch(
      /^\s*uses:\s*getloopscale\/shared-workflows\/\.github\/workflows\/stage-release\.yml@/m,
    );
  });

  it("names required workflows that exist and run on a push to develop", () => {
    const names = requiredWorkflows(releaseText);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      const path = `${workflowsDir}${name}`;
      expect(existsSync(path), `${name} must exist in .github/workflows`).toBe(true);
      expect(
        pushBranches(readFileSync(path, "utf8")),
        `${name} must run on a push to develop`,
      ).toContain("develop");
    }
  });
});

describe("pushBranches", () => {
  it("reads the flow form and the block form, and ignores pull_request branches", () => {
    const flow =
      "on:\n  push:\n    branches: [develop, 'main']\n  pull_request:\n    branches: [x]\n";
    const block = 'on:\n  push:\n    branches:\n      - develop\n      - "main"\njobs: {}\n';
    expect(pushBranches(flow)).toEqual(["develop", "main"]);
    expect(pushBranches(block)).toEqual(["develop", "main"]);
  });

  it("finds no branch when the workflow has no push trigger", () => {
    expect(pushBranches("on:\n  pull_request:\n    branches: [develop]\n")).toEqual([]);
  });
});

describe("requiredWorkflows", () => {
  it("splits the list and ignores a commented-out line", () => {
    const text =
      "    with:\n      # required-workflows: old.yml\n      required-workflows: a.yml  b.yml\n";
    expect(requiredWorkflows(text)).toEqual(["a.yml", "b.yml"]);
  });
});
