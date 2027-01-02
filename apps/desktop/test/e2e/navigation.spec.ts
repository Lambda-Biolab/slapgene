import { expect, test } from "@playwright/test";
import { launchShell } from "./fixtures";
import { forceExit } from "./force-exit";

test("denies new windows and external navigation", async () => {
  const application = await launchShell();
  const window = await application.firstWindow();
  await window.waitForLoadState("domcontentloaded");
  await expect(window.getByRole("heading", { name: "Map view" })).toBeVisible();
  const originalUrl = window.url();

  try {
    const opened = await window.evaluate(() => globalThis.open("https://example.com", "_blank"));
    expect(opened).toBeNull();

    await window.evaluate(() => {
      globalThis.location.href = "https://example.com/blocked-navigation";
    });
    await window.waitForTimeout(500);
    expect(window.url()).toBe(originalUrl);

    const targetBlank = await window.evaluate(() => {
      const link = document.createElement("a");
      link.href = "https://example.com/blocked-link";
      link.target = "_blank";
      link.textContent = "blocked";
      document.body.append(link);
      link.click();
      link.remove();
      return globalThis.open("app://bundle/index.html");
    });
    expect(targetBlank).toBeNull();
    await window.waitForTimeout(300);
    expect(window.url()).toBe(originalUrl);

    const windows = await application.evaluate(({ BrowserWindow }) => {
      return BrowserWindow.getAllWindows().length;
    });
    expect(windows).toBe(1);
  } finally {
    await forceExit(application);
  }
});
