import { defineConfig } from "vitest/config";

// Mutation-run config for one lane. `root: process.cwd()` is the Stryker sandbox
// during a run and the repository root when invoked by hand; the package's own
// config computes its root from `import.meta.url`, which points outside the
// sandbox. One file per lane so lanes can run concurrently with independent
// sandboxes and incremental caches.
export default defineConfig({
  root: process.cwd(),
  test: {
    environment: "node",
    testTimeout: 30000,
    include: ["packages/core/test/**/*.test.ts"],
    exclude: ["**/node_modules/**"],
  },
});
