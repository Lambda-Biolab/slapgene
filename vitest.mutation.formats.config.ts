import { resolve } from "node:path";

import { defineConfig } from "vitest/config";

// Mutation-run config for one lane. `root: process.cwd()` is the Stryker sandbox
// during a run and the repository root when invoked by hand; the package's own
// config computes its root from `import.meta.url`, which points outside the
// sandbox. One file per lane so lanes can run concurrently with independent
// sandboxes and incremental caches.
export default defineConfig({
  root: process.cwd(),
  resolve: {
    alias: {
      "lodash-es": resolve(process.cwd(), "node_modules/lodash-es"),
      "@teselagen/sequence-utils": resolve(
        process.cwd(),
        "packages/formats/src/vendor/sequence-utils.ts",
      ),
      "@teselagen/range-utils": resolve(process.cwd(), "web/ove/packages/range-utils/src/index.js"),
    },
  },
  test: {
    environment: "node",
    testTimeout: 30000,
    include: ["packages/formats/test/**/*.test.ts"],
    exclude: ["**/node_modules/**"],
  },
});
