import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));

export default defineConfig({
  root: repositoryRoot,
  test: {
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "json-summary"],
      reportsDirectory: "coverage",
      include: ["packages/science/src/**/*.ts"],
      exclude: ["**/node_modules/**", "**/*.d.ts", "**/*.test.ts", "**/*.test.tsx"],
      thresholds: { lines: 89, branches: 83 },
    },
    environment: "node",
    include: ["packages/science/test/**/*.test.ts"],
  },
});
