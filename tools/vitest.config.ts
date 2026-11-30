import { cpus } from "node:os";
import { defineConfig } from "vitest/config";

const SONAR_SCAN_TEST = "tests/sonar-coverage.test.mjs";

export default defineConfig({
  test: {
    // Default is os.availableParallelism(): one fork per core, each booting a full
    // test environment. Capping leaves headroom for the host, and costs no wall-clock
    // because the gain above this point was already noise when measured.
    maxWorkers: Math.max(2, cpus().length - 4),
    // Several of these tests drive the TypeScript compiler in-process (`ts.createProgram`),
    // which pays a one-time lib-loading cost. Alone that fits inside the 5s default; run under
    // `pnpm -r test`, with twelve package suites competing for the same cores, it does not, and
    // the suite failed on load rather than on behaviour. Stating the cost is the fix; shortening
    // the work would mean testing less of it.
    // The worst case is this suite run a second time, under v8 coverage, by the sonar:scan test
    // (tests/sonar-coverage.test.mjs) while `pnpm -r test` is still running everything else.
    // Measured on a 12-thread host for the first `ts.createProgram` test of a file
    // (platform-branches "keeps its platform list equal to PlatformName", value-exports
    // "counts a class, a function and a const as values"): 1.2s to 2.5s alone, 4.3s to 5.5s
    // alone under coverage, 16.1s to 16.4s in the full suite under coverage, and 33.1s to 35.2s
    // in that nested run, which broke the old 30s limit. 60s leaves room over the worst figure.
    testTimeout: 60_000,
    environment: "node",
    // Two groups, run one after the other. tests/sonar-coverage.test.mjs runs the real
    // `pnpm sonar:scan`, whose first step rebuilds packages/gateway with tsup `clean: true`:
    // `dist` is deleted and written again. Run beside the other files, that left a window in
    // which a test importing `loopzero-gateway` found no entry, and under `pnpm -r test` the
    // key-set reads test fell into it on every run. The scan now starts only after every
    // other file has finished.
    projects: [
      {
        extends: true,
        test: {
          name: "tools",
          include: ["tests/**/*.test.mjs"],
          exclude: [SONAR_SCAN_TEST],
          sequence: { groupOrder: 0 },
        },
      },
      {
        extends: true,
        test: {
          name: "sonar-scan",
          include: [SONAR_SCAN_TEST],
          sequence: { groupOrder: 1 },
        },
      },
    ],
  },
});
