import { expect, test } from "@playwright/test";
import { launchShell } from "./fixtures";

test("closes the window and Electron process cleanly", async () => {
  const application = await launchShell();
  const window = await application.firstWindow();
  await window.waitForLoadState("domcontentloaded");
  await expect(window.getByRole("heading", { name: "Map view" })).toBeVisible();

  const process = application.process();
  await application.close();

  await expect
    .poll(() => process.exitCode !== null || process.signalCode !== null, { timeout: 15_000 })
    .toBe(true);
});
