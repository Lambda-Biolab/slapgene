import { defineConfig } from "vitest/config";

// Reason: the unit suite runs in Node and cannot load the pinned OVE browser
// bundle. The browser harness, the test-only store registry, and the React
// surfaces that import the fork are exercised by the Playwright browser suite
// (`npm run test:e2e`), not Vitest. Keeping them in the unit coverage scope
// reports 0% for code the unit suite never loads and makes the workspace
// threshold fail regardless of real logic coverage.
const FORK_BOUND_UNIT_COVERAGE_EXCLUDES = [
  "src/browser/**",
  "src/testing.ts",
  "src/ove-store.ts",
  "src/surface.tsx",
  "src/read-only-surface.tsx",
  "src/read-only-circular-view.tsx",
];

export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "json-summary"],
      reportsDirectory: "coverage",
      include: ["src/**/*.ts", "src/**/*.tsx"],
      exclude: [
        "**/node_modules/**",
        "**/*.d.ts",
        "**/*.test.ts",
        "**/*.test.tsx",
        ...FORK_BOUND_UNIT_COVERAGE_EXCLUDES,
      ],
      thresholds: { lines: 80, branches: 70 },
    },
    environment: "node",
    include: ["test/**/*.test.ts"],
  },
});
