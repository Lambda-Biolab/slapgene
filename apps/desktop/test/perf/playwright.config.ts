import { defineConfig } from "@playwright/test";

/**
 * Configuration for the R8h application performance benchmark.
 *
 * It lives under `test/perf` rather than `test/e2e` so the routine Electron
 * suite (`npm run desktop:e2e`, testDir `./test/e2e`) never runs the benchmark.
 * The benchmark launches the same unpackaged build and the same documented
 * dialog seam as the E2E suite.
 */
export default defineConfig({
  testDir: ".",
  testMatch: "*.bench.ts",
  outputDir: "../../test-results-perf",
  timeout: 600_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
});
