import { defineConfig } from "@playwright/test";

/**
 * More workers mean more Electron apps alive at once. In the Linux container
 * this suite runs in, two concurrent Electron apps stop firing
 * `requestAnimationFrame` even on separate Xvfb displays, so every actionability
 * wait freezes until its timeout; the count therefore stays at one by default.
 * `SLAPGENE_E2E_WORKERS` is the escape hatch for a host where that does not
 * reproduce.
 */
const requestedWorkers = Number(process.env.SLAPGENE_E2E_WORKERS ?? 1);
const workers = Number.isFinite(requestedWorkers) && requestedWorkers >= 1 ? requestedWorkers : 1;

export default defineConfig({
  testDir: "./test/e2e",
  outputDir: "./test-results",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: process.env.CI ? [["list"], ["github"]] : [["list"]],
  use: {
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
});
