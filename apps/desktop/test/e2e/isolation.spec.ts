import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "./fixtures";

/**
 * Regression guard for the shared fixture's user-data override. The real
 * `~/.config/@slapgene/desktop/recent-files.json` accumulated entries that
 * added focusable buttons to the project rail and broke the shell focus-order
 * test, so the suite must never launch against it.
 */
test("launches the shell against the per-worker temporary user data", async ({
  appWindow,
  electronApp,
  userDataDir,
}) => {
  const launchedUserDataDir = await electronApp.evaluate(({ app }) => app.getPath("userData"));

  // The app is using exactly the directory the fixture created under the OS
  // temp root, not the real config directory.
  expect(path.resolve(launchedUserDataDir)).toBe(path.resolve(userDataDir));
  expect(path.dirname(userDataDir)).toBe(path.resolve(tmpdir()));
  expect(path.basename(userDataDir)).toMatch(/^slapgene-e2e-/);

  // The launched app starts with no recent list, and the rail shows its empty
  // state instead of recent-file buttons.
  expect(existsSync(path.join(userDataDir, "recent-files.json"))).toBe(false);
  const rail = appWindow.getByRole("complementary", { name: "Project" });
  await expect(rail.getByText("No recent files.")).toBeVisible();
  await expect(rail.getByTestId("recent-entry")).toHaveCount(0);
});
