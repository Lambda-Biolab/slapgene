import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 90_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    browserName: "chromium",
    viewport: { width: 1400, height: 900 },
    deviceScaleFactor: 1,
    launchOptions: {
      // Deterministic text metrics for the committed capture (visual-reference §4).
      args: ["--force-device-scale-factor=1", "--font-render-hinting=none"],
    },
  },
});
