/**
 * Evidence-suite launch helper.
 *
 * The environment contract is duplicated in one place here because
 * `test/e2e/fixtures.ts` (the source of truth, and intentionally not edited by
 * this lane) does not export it. Keep this in step with that file:
 * `SLAPGENE_E2E_DIALOG_SEAM=1` and `SLAPGENE_E2E_USER_DATA_DIR=<temp>` are read
 * by the main process before `app.whenReady()`, and the temp directory
 * assertion below proves the override actually took effect.
 */
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, type ElectronApplication } from "@playwright/test";

export const APP_ROOT = path.resolve(__dirname, "../../..");
export const REPO_ROOT = path.resolve(APP_ROOT, "../..");

export interface EvidenceApp {
  readonly app: ElectronApplication;
  readonly userDataDir: string;
}

export function createEvidenceUserDataDir(): string {
  return mkdtempSync(path.join(tmpdir(), "opengene-evidence-"));
}

export function removeEvidenceUserDataDir(userDataDir: string): void {
  try {
    rmSync(userDataDir, { recursive: true, force: true });
  } catch {
    // A leftover directory under the OS temp root is inert.
  }
}

export function evidenceLaunchEnvironment(
  userDataDir: string,
  buildId: string,
): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = buildId;
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  environment.SLAPGENE_E2E_USER_DATA_DIR = userDataDir;
  return environment;
}

export async function assertIsolatedUserData(
  app: ElectronApplication,
  expectedUserDataDir: string,
): Promise<void> {
  const actual = await app.evaluate(({ app: electronApp }) => electronApp.getPath("userData"));
  if (realpathSync(actual) !== realpathSync(expectedUserDataDir)) {
    throw new Error(
      `Electron user data is ${actual}, expected the temporary ${expectedUserDataDir}`,
    );
  }
  if (existsSync(path.join(expectedUserDataDir, "recent-files.json"))) {
    throw new Error(`temporary user data ${expectedUserDataDir} already has a recent list`);
  }
}

export async function launchEvidenceApp(buildId: string): Promise<EvidenceApp> {
  const userDataDir = createEvidenceUserDataDir();
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: evidenceLaunchEnvironment(userDataDir, buildId),
    // The shell under test must stay the real OS-sandboxed process.
    chromiumSandbox: true,
  });
  try {
    await assertIsolatedUserData(app, userDataDir);
  } catch (error) {
    await app.close().catch(() => undefined);
    removeEvidenceUserDataDir(userDataDir);
    throw error;
  }
  return { app, userDataDir };
}
