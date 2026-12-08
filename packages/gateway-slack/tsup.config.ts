import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts", workspace: "src/workspace-entry.ts" },
  format: ["esm", "cjs"],
  dts: true,
  sourcemap: true,
  clean: true,
  treeshake: true,
  splitting: false,
  outDir: "dist",
  target: "node22",
  platform: "node",
  external: ["loopzero-gateway", "loopzero-sdk", "@slack/bolt", "@slack/web-api"],
});
