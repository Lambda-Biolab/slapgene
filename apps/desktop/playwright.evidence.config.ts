import { defineConfig } from "@playwright/test";

/**
 * Evidence capture configuration (Wave A / G18).
 *
 * Deliberately separate from `playwright.config.ts`: `testDir` is the isolated
 * `test/evidence` suite, so these specs never run under `npm run test:e2e`.
 * One worker, no retries, no traces and no failure screenshots: a failed run
 * must not leave a second "good-looking" image behind.
 */
export default defineConfig({
  testDir: "./test/evidence",
  outputDir: "../../evidence/rewrite/playwright-output",
  timeout: 240_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: [["list"]],
  use: {
    trace: "off",
    screenshot: "off",
    video: "off",
  },
});
