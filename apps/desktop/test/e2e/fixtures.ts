import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron as electron,
  test as base,
  expect,
  type ElectronApplication,
  type Page,
} from "@playwright/test";

import { forceExit } from "./force-exit";

export const APP_ROOT = path.resolve(__dirname, "../..");
export const ARTIFACT_DIR =
  process.env.SLAPGENE_ARTIFACTS_DIR ??
  path.resolve(APP_ROOT, "../../.opencode/work/rewrite-r4b/r4b-artifacts");
export const TEST_BUILD_ID = process.env.SLAPGENE_BUILD_ID ?? "r4b-e2e-local";

/**
 * Optional whole-suite window size. `minimum` runs the shared fixture at the
 * documented 960x640 floor; `large` runs it at 1600x1000. Specs that set their
 * own window geometry still do so explicitly.
 */
const WINDOW_SIZE_OVERRIDE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? { width: 960, height: 640 }
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? { width: 1600, height: 1000 }
      : null;

function launchEnvironment(userDataDir: string): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = TEST_BUILD_ID;
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
  // Both are documented main-process seams. The dialog seam must exist for the
  // user-data override to be applied, and the override is read before
  // `app.whenReady()`, so no spec can read or write the real
  // `~/.config/@slapgene/desktop` directory (recent files, collections,
  // primer library, settings or recovery index).
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  environment.SLAPGENE_E2E_USER_DATA_DIR = userDataDir;
  return environment;
}

/**
 * Creates the unique user-data directory for one test worker. A worker keeps
 * its directory for the whole run, so specs in different workers cannot see
 * each other's recent files, collections or settings.
 */
function createUserDataDir(): string {
  return mkdtempSync(path.join(tmpdir(), "slapgene-e2e-"));
}

/** Best-effort removal; the real config directory is never touched. */
function removeUserDataDir(userDataDir: string): void {
  try {
    rmSync(userDataDir, { recursive: true, force: true });
  } catch {
    // A leftover directory under the OS temp root is inert.
  }
}

/**
 * Regression guard for the override: the app must report the temporary
 * directory, and it must start with no recent list. A missing seam variable
 * silently falls back to the real user-data directory and would otherwise only
 * surface later as an order-dependent focus failure.
 */
async function assertIsolatedUserData(
  application: ElectronApplication,
  expectedUserDataDir: string,
): Promise<void> {
  const actualUserDataDir = await application.evaluate(({ app }) => app.getPath("userData"));
  if (realpathSync(actualUserDataDir) !== realpathSync(expectedUserDataDir)) {
    throw new Error(
      `Electron user data is ${actualUserDataDir}, expected the temporary ${expectedUserDataDir}`,
    );
  }
  if (existsSync(path.join(expectedUserDataDir, "recent-files.json"))) {
    throw new Error(`temporary user data ${expectedUserDataDir} already has a recent list`);
  }
}

export async function launchShell(
  userDataDir: string = createUserDataDir(),
): Promise<ElectronApplication> {
  const application = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(userDataDir),
    // Playwright otherwise injects `--no-sandbox`. The shell under test must be
    // the real OS-sandboxed Electron process, so opt back into Chromium's sandbox.
    chromiumSandbox: true,
  });
  // Covers the callers that close the app themselves (`close.spec.ts`,
  // `navigation.spec.ts`); the worker fixture removes its directory too.
  application.once("close", () => removeUserDataDir(userDataDir));
  return application;
}

interface WorkerFixtures {
  readonly userDataDir: string;
  readonly electronApp: ElectronApplication;
  readonly appWindow: Page;
}

interface TestFixtures {
  readonly artifactsDir: string;
}

export const test = base.extend<TestFixtures, WorkerFixtures>({
  // eslint-disable-next-line no-empty-pattern -- Playwright accepts only an object destructuring pattern here: a plain identifier fails with "First argument must use the object destructuring pattern" and a rest property fails with "Rest property is not supported", so `{}` is the only form.
  artifactsDir: async ({}, use) => {
    mkdirSync(ARTIFACT_DIR, { recursive: true });
    await use(ARTIFACT_DIR);
  },
  userDataDir: [
    // eslint-disable-next-line no-empty-pattern -- Playwright accepts only an object destructuring pattern here: a plain identifier fails with "First argument must use the object destructuring pattern" and a rest property fails with "Rest property is not supported", so `{}` is the only form.
    async ({}, use) => {
      const userDataDir = createUserDataDir();
      await use(userDataDir);
      removeUserDataDir(userDataDir);
    },
    { scope: "worker" },
  ],
  electronApp: [
    async ({ userDataDir }, use) => {
      const application = await launchShell(userDataDir);
      try {
        await assertIsolatedUserData(application, userDataDir);
      } catch (error) {
        await forceExit(application).catch(() => undefined);
        throw error;
      }
      await use(application);
      await forceExit(application);
    },
    { scope: "worker" },
  ],
  appWindow: [
    async ({ electronApp }, use) => {
      const window = await electronApp.firstWindow();
      await window.waitForLoadState("domcontentloaded");
      if (WINDOW_SIZE_OVERRIDE !== null) {
        await electronApp.evaluate(({ BrowserWindow }, size) => {
          BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
        }, WINDOW_SIZE_OVERRIDE);
        await expect
          .poll(async () => window.evaluate(() => globalThis.innerWidth))
          .toBeLessThanOrEqual(WINDOW_SIZE_OVERRIDE.width);
      }
      await use(window);
    },
    { scope: "worker" },
  ],
});

export { expect };

/**
 * A document tab's close control is overlaid on the tab's reserved trailing
 * padding (it sits outside the tablist so the tablist keeps only `tab`
 * children). When that reserve and the measured placement drift apart the glyph
 * is drawn over the active tab's border and rounded corner, which is how the
 * defect was reported. Assert the measured boxes instead of the intent: the
 * control stays inside the tab, clear of the top-right corner radius, and clear
 * of the dirty marker.
 */
export async function assertTabCloseGeometry(page: Page, tabTestId: string): Promise<void> {
  const tabs = page.getByTestId(tabTestId);
  const closes = page.getByTestId(`${tabTestId}-close`);
  const count = await tabs.count();
  expect(count).toBeGreaterThan(0);
  await expect(closes).toHaveCount(count);
  for (let index = 0; index < count; index += 1) {
    const tab = tabs.nth(index);
    const tabBox = await tab.boundingBox();
    const closeBox = await closes.nth(index).boundingBox();
    if (tabBox === null || closeBox === null) {
      throw new Error(`tab ${String(index)} has no measured box`);
    }
    const corner = await tab.evaluate(
      (element) => Number.parseFloat(getComputedStyle(element).borderTopRightRadius) || 0,
    );
    expect(closeBox.x).toBeGreaterThanOrEqual(tabBox.x + 1);
    expect(closeBox.x + closeBox.width).toBeLessThanOrEqual(tabBox.x + tabBox.width - corner - 1);
    expect(closeBox.y).toBeGreaterThanOrEqual(tabBox.y + 1);
    expect(closeBox.y + closeBox.height).toBeLessThanOrEqual(tabBox.y + tabBox.height - 1);
    const dirty = tab.getByTestId(`${tabTestId}-dirty`);
    if ((await dirty.count()) > 0) {
      const dirtyBox = await dirty.boundingBox();
      if (dirtyBox !== null) {
        expect(dirtyBox.x + dirtyBox.width).toBeLessThanOrEqual(closeBox.x - 2);
      }
    }
  }
}
