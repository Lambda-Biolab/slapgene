import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

/**
 * R8j licence inventory retry.
 *
 * The inventory load is deliberately slowed in the main process so the dialog
 * can be closed while the request is still pending. A reopen must issue a new
 * request and surface the reply; a permanently "Reading…" panel would leave the
 * licence surface unusable for the rest of the session.
 */

interface RetryProbe {
  __r8jLicenceCalls?: number;
}

async function openLicences(window: Page): Promise<void> {
  await window
    .getByRole("menubar", { name: "Application menu" })
    .getByRole("menuitem", { name: "Help", exact: true })
    .click();
  await expect(window.getByRole("menu", { name: "Help menu" })).toBeVisible();
  await window.getByRole("menuitem", { name: "Third-Party Licences…", exact: true }).click();
}

test("retries the licence inventory after closing before the reply", async ({
  appWindow,
  electronApp,
}) => {
  await electronApp.evaluate(({ ipcMain }) => {
    const state = globalThis as unknown as RetryProbe;
    state.__r8jLicenceCalls = 0;
    ipcMain.removeHandler("slapgene:licence-data");
    ipcMain.handle("slapgene:licence-data", async () => {
      state.__r8jLicenceCalls = (state.__r8jLicenceCalls ?? 0) + 1;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      return {
        ok: false,
        code: "licence-unreadable",
        message: "delayed refusal",
        diagnostics: [],
      };
    });
  });

  await openLicences(appWindow);
  const dialog = appWindow.getByTestId("about-dialog");
  await expect(dialog).toBeVisible();
  await appWindow.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await appWindow.waitForTimeout(1_200);
  const callsAfterClose = await electronApp.evaluate(
    () => (globalThis as unknown as RetryProbe).__r8jLicenceCalls ?? 0,
  );
  expect(callsAfterClose).toBe(1);

  await openLicences(appWindow);
  await expect(appWindow.getByTestId("licence-inventory-error")).toContainText("refused");
  const callsAfterReopen = await electronApp.evaluate(
    () => (globalThis as unknown as RetryProbe).__r8jLicenceCalls ?? 0,
  );
  expect(callsAfterReopen).toBe(2);
  await appWindow.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});
