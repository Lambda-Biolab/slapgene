import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import electronPath from "electron";
import { forceExit } from "./force-exit";

const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "os-open-e2e";
const DNA_FIXTURE = path.resolve(
  __dirname,
  "../../../../tests/ove/fixtures/annotated_circular.dna",
);
const GENBANK_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");
const LEGACY_PROJECT_FIXTURE = path.resolve(
  __dirname,
  "../../../../tests/ove/fixtures/annotated_primers.sdna",
);

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "slapgene-os-open-"));
  return { root, userDataDir: path.join(root, "user-data") };
}

function removeWorkspace(workspace: Workspace): void {
  rmSync(workspace.root, { recursive: true, force: true });
}

function launchEnvironment(workspace: Workspace): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = BUILD_ID;
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  environment.SLAPGENE_E2E_USER_DATA_DIR = workspace.userDataDir;
  return environment;
}

async function launch(
  workspace: Workspace,
  fileArgs: readonly string[] = [],
): Promise<{ readonly app: ElectronApplication; readonly page: Page }> {
  const app = await electron.launch({
    args: [APP_ROOT, ...fileArgs],
    cwd: APP_ROOT,
    env: launchEnvironment(workspace),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  return { app, page };
}

interface OpenResponse {
  readonly ok: boolean;
  readonly documentId?: string;
  readonly document?: unknown;
  readonly history?: unknown;
  readonly message?: string;
}

/** Create a real current-format .sdna fixture through the app's own save path. */
async function createProjectFile(workspace: Workspace, targetPath: string): Promise<void> {
  const seed = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(workspace),
    chromiumSandbox: true,
  });
  try {
    const page = await seed.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
    await seed.evaluate((_electron, openPath) => {
      const seam = (
        globalThis as typeof globalThis & {
          __slapgeneTestSeam?: { setNextOpenPath(path: string | null): void };
        }
      ).__slapgeneTestSeam;
      if (seam === undefined) throw new Error("dialog seam is not published");
      seam.setNextOpenPath(openPath);
    }, DNA_FIXTURE);
    const opened = (await page.evaluate(() =>
      (
        window as unknown as {
          slapgene: { openDocument(): Promise<OpenResponse> };
        }
      ).slapgene.openDocument(),
    )) as OpenResponse;
    if (!opened.ok || opened.documentId === undefined) {
      throw new Error(`could not open the DNA fixture: ${opened.message ?? "unknown refusal"}`);
    }
    await seed.evaluate((_electron, savePath) => {
      const seam = (
        globalThis as typeof globalThis & {
          __slapgeneTestSeam?: { setNextSavePath(path: string | null): void };
        }
      ).__slapgeneTestSeam;
      if (seam === undefined) throw new Error("dialog seam is not published");
      seam.setNextSavePath(savePath);
    }, targetPath);
    const exported = (await page.evaluate(
      (payload) =>
        (
          window as unknown as {
            slapgene: {
              exportDocument(value: unknown): Promise<{ ok: boolean; message?: string }>;
            };
          }
        ).slapgene.exportDocument(payload),
      {
        documentId: opened.documentId,
        document: opened.document,
        history: opened.history ?? null,
        formatId: "opengene-project",
      },
    )) as { readonly ok: boolean; readonly message?: string };
    if (!exported.ok || !existsSync(targetPath)) {
      throw new Error(`could not create the project fixture: ${exported.message ?? "no file"}`);
    }
  } finally {
    await forceExit(seed);
  }
}

function launchSecondInstance(workspace: Workspace, filePath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(electronPath as unknown as string, [APP_ROOT, filePath], {
      cwd: APP_ROOT,
      env: launchEnvironment(workspace),
      stdio: "ignore",
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("the second instance did not exit within 15 s"));
    }, 15_000);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      if (code === 0 || signal === "SIGTERM") {
        resolve();
        return;
      }
      reject(
        new Error(`the second instance exited with code ${String(code)} signal ${String(signal)}`),
      );
    });
  });
}

test("opens a first-launch .sdna argument once and ignores legacy or unrelated arguments", async () => {
  const workspace = createWorkspace();
  const projectPath = path.join(workspace.root, "first-launch.sdna");
  const legacyPath = path.join(workspace.root, "legacy.opengene");
  await createProjectFile(workspace, projectPath);
  copyFileSync(projectPath, legacyPath);
  const originalBytes = readFileSync(projectPath);
  const { app, page } = await launch(workspace, [
    projectPath,
    projectPath,
    legacyPath,
    "--unrelated-flag",
    "not-a-document.xyz",
  ]);
  try {
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await expect(page.getByTestId("info-document-name")).not.toHaveText("");
    expect(readFileSync(projectPath)).toEqual(originalBytes);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("delivers a second-instance .sdna path to the primary window and restores it", async () => {
  const workspace = createWorkspace();
  const projectPath = path.join(workspace.root, "second-instance.sdna");
  await createProjectFile(workspace, projectPath);
  const { app, page } = await launch(workspace);
  try {
    // Wait for the startup theme gate to reveal the window before hiding it,
    // so the hide is a deliberate post-reveal hide and the duplicate
    // acknowledgement cannot be the first reveal.
    await expect
      .poll(() =>
        app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible() ?? false),
      )
      .toBe(true);

    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.hide();
    });
    await expect
      .poll(() =>
        app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible() ?? true),
      )
      .toBe(false);

    // A duplicate startup theme acknowledgement must not reveal a window the
    // test just hid; only the second instance may restore it.
    await page.evaluate(async () => {
      const bridge = (
        window as unknown as {
          slapgene: {
            initialTheme: "light" | "dark";
            reportThemeApplied(theme: "light" | "dark"): Promise<unknown>;
          };
        }
      ).slapgene;
      await bridge.reportThemeApplied(bridge.initialTheme);
    });
    await expect
      .poll(() =>
        app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible() ?? true),
      )
      .toBe(false);

    await launchSecondInstance(workspace, projectPath);

    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await expect
      .poll(() =>
        app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible() ?? false),
      )
      .toBe(true);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("opens multiple supported standalone files with Unicode and spaces through existing workflows", async () => {
  const workspace = createWorkspace();
  const genbankPath = path.join(workspace.root, "pUC19 β sample.gb");
  const dnaPath = path.join(workspace.root, "plasmid λ sample.dna");
  copyFileSync(GENBANK_FIXTURE, genbankPath);
  copyFileSync(DNA_FIXTURE, dnaPath);
  const genbankBytes = readFileSync(genbankPath);
  const { app, page } = await launch(workspace, [genbankPath, dnaPath]);
  try {
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await expect(page.getByTestId("info-document-name")).not.toHaveText("");
    expect(readFileSync(genbankPath)).toEqual(genbankBytes);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("reports a refusal for invalid renamed content without writing or opening a tab", async () => {
  const workspace = createWorkspace();
  const invalidPath = path.join(workspace.root, "renamed-legacy.sdna");
  copyFileSync(LEGACY_PROJECT_FIXTURE, invalidPath);
  const originalBytes = readFileSync(invalidPath);
  const { app, page } = await launch(workspace, [invalidPath]);
  try {
    await expect(page.getByTestId("document-tab")).toHaveCount(0);
    await expect(page.getByTestId("status-message")).toContainText(
      "The project container is invalid",
    );
    expect(readFileSync(invalidPath)).toEqual(originalBytes);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});
