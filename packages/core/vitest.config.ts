import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "json-summary"],
      reportsDirectory: "coverage",
      include: ["src/**/*.ts"],
      exclude: ["**/node_modules/**", "**/*.d.ts", "**/*.test.ts", "**/*.test.tsx"],
      thresholds: { lines: 84, branches: 75 },
    },
    environment: "node",
    include: ["test/**/*.test.ts"],
  },
});
