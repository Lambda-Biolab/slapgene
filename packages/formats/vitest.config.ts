import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

/**
 * The pinned MIT `@teselagen/bio-parsers` source is vendored under `web/ove`
 * and is consumed as source rather than a built package. The vendored workspace
 * packages are mapped to their source entry points so the tests exercise the
 * vendored tree, not a registry copy.
 */
export default defineConfig({
  resolve: {
    alias: {
      // Reason: tests drive the vendored `web/ove` source, whose installed
      // `web/ove/node_modules/lodash-es` would otherwise shadow the declared
      // npm dependency.
      "lodash-es": fileURLToPath(new URL("../../node_modules/lodash-es", import.meta.url)),
      "@teselagen/sequence-utils": fileURLToPath(
        new URL("./src/vendor/sequence-utils.ts", import.meta.url),
      ),
      "@teselagen/range-utils": fileURLToPath(
        new URL("../../web/ove/packages/range-utils/src/index.js", import.meta.url),
      ),
    },
  },
  test: {
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "json-summary"],
      reportsDirectory: "coverage",
      include: ["src/**/*.ts"],
      exclude: ["**/node_modules/**", "**/*.d.ts", "**/*.test.ts", "**/*.test.tsx"],
      thresholds: { lines: 85, branches: 76 },
    },
    environment: "node",
    include: ["test/**/*.test.ts", "../../tests/rewrite/malformed/malformed.test.ts"],
  },
});
