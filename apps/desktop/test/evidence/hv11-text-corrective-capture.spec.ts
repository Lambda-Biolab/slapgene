/**
 * HV11 corrective History text runtime capture (opt-in).
 *
 * Set SLAPGENE_HV11_CAPTURE_DIR to write real Electron screenshots, a real
 * Chromium PDF and metadata for the shared-ancestry hidden text state. The
 * fixture is synthetic and generated through the project writer; this is
 * OpenGene runtime evidence only, not SnapGene native evidence or a pixel
 * comparison against an official reference.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from "@playwright/test";

import { writeMultiParentHistoryFixture } from "../fixtures/history-prototype";

const OUT = process.env.SLAPGENE_HV11_CAPTURE_DIR;
test.skip(OUT === undefined, "set SLAPGENE_HV11_CAPTURE_DIR to run");
test.describe.configure({ timeout: 360_000 });

const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "hv11-text-corrective-capture";
const SOURCE_BASE_COMMIT =
  process.env.SLAPGENE_HV11_SOURCE_BASE_COMMIT ?? "unspecified-source-base";
const IMPLEMENTATION_COMMIT =
  process.env.SLAPGENE_HV11_IMPLEMENTATION_COMMIT ?? "uncommitted-working-tree";
const VIEWPORT = { label: "1280x800", width: 1280, height: 800 } as const;

/** Independent expected text for the hidden-left pane of the two-parent fixture. */
const EXPECTED_HIDDEN_LEFT_TEXT = [
  "1 Initial construct 240 bp",
  "  source: annotated_circular fixture",
  "  primer: Fwd primer (20 nt)",
  "  primer.sequence: ACAGGAAACGCTTCGCTCGC",
  "  primer: Rev primer (20 nt)",
  "  primer.sequence: CCCAGAAAGGTTGCGTCTTA",
  "  1.1 Change methylation 240 bp",
  "    snapgene.manipulation.action: change methylation",
  "    1.1.1 Insert fragments 240 bp",
  "      snapgene.manipulation.action: insert fragments",
  "      snapgene.manipulation.fragment_names: Backbone vector, Amplified insert, Second input",
  "      snapgene.manipulation.overlap: 20",
  "      parent: hv07-left (hidden)",
].join("\n");

/** Independent expected text for the hidden-right pane of the two-parent fixture. */
const EXPECTED_HIDDEN_RIGHT_TEXT = [
  "1 Initial construct 240 bp",
  "  source: annotated_circular fixture",
  "  primer: Fwd primer (20 nt)",
  "  primer.sequence: ACAGGAAACGCTTCGCTCGC",
  "  primer: Rev primer (20 nt)",
  "  primer.sequence: CCCAGAAAGGTTGCGTCTTA",
  "  1.1 Amplify insert 240 bp",
  "    operation.at.end: 120",
  "    operation.at.kind: caret",
  "    operation.at.start: 120",
  "    operation.kind: insert",
  "    operation.residues: ACGT",
  "    1.1.1 Insert fragments 240 bp",
  "      snapgene.manipulation.action: insert fragments",
  "      snapgene.manipulation.fragment_names: Backbone vector, Amplified insert, Second input",
  "      snapgene.manipulation.overlap: 20",
  "      parent: hv07-right (hidden)",
].join("\n");

interface CaptureRecord {
  readonly id: string;
  readonly theme: "light" | "dark";
  readonly viewport: { readonly label: string; readonly width: number; readonly height: number };
  readonly state: string;
  readonly file: string;
  readonly bytes: number;
  readonly sha256: string;
}

interface PdfRecord {
  readonly id: string;
  readonly theme: "light" | "dark";
  readonly state: string;
  readonly file: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly textVerification: {
    readonly verifier: "pdftotext";
    readonly command: string;
    readonly available: boolean;
    readonly matchedExpectedText: boolean | null;
    readonly excludedHiddenEvent: boolean | null;
  };
}

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly multiParent: string;
  readonly multiParentSha256: string;
}

function sha256File(target: string): string {
  return createHash("sha256").update(readFileSync(target)).digest("hex");
}

function writeThemeSettings(userDataDir: string, theme: "light" | "dark"): void {
  mkdirSync(userDataDir, { recursive: true });
  writeFileSync(
    path.join(userDataDir, "settings.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        settings: {
          general: { openFilesFullScreen: false },
          display: {
            showInfoPanel: true,
            showFeatureLabels: true,
            showCutsiteLabels: true,
            showReverseStrand: true,
            appearance: theme,
          },
          enzymeSets: { userSets: [] },
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

function createWorkspace(theme: "light" | "dark"): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), `opengene-hv11-${theme}-`));
  const userDataDir = path.join(root, "user-data");
  writeThemeSettings(userDataDir, theme);
  const multiParent = path.join(root, "two-parent-history.opengene");
  writeMultiParentHistoryFixture(multiParent);
  return {
    root,
    userDataDir,
    multiParent,
    multiParentSha256: sha256File(multiParent),
  };
}

async function launch(
  workspace: Workspace,
  theme: "light" | "dark",
): Promise<{ readonly app: ElectronApplication; readonly page: Page }> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = `${BUILD_ID}-${theme}`;
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  environment.SLAPGENE_E2E_USER_DATA_DIR = workspace.userDataDir;
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: environment,
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  return { app, page };
}

async function resize(app: ElectronApplication, page: Page): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      const window = BrowserWindow.getAllWindows()[0];
      window?.show();
      window?.focus();
      window?.setContentSize(size.width, size.height);
    },
    { width: VIEWPORT.width, height: VIEWPORT.height },
  );
  await page.bringToFront();
  await expect
    .poll(async () => page.evaluate(() => [window.innerWidth, window.innerHeight]))
    .toEqual([VIEWPORT.width, VIEWPORT.height]);
}

async function setSeamPath(
  app: ElectronApplication,
  key: "setNextOpenPath" | "setNextSavePath",
  next: string,
): Promise<void> {
  await app.evaluate(
    (_electron, payload) => {
      const seam = (
        globalThis as typeof globalThis & {
          __slapgeneTestSeam?: {
            setNextOpenPath(path: string | null): void;
            setNextSavePath(path: string | null): void;
          };
        }
      ).__slapgeneTestSeam;
      if (seam === undefined) throw new Error("dialog seam is not published");
      seam[payload.key](payload.path);
    },
    { key, path: next },
  );
}

async function openFile(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setSeamPath(app, "setNextOpenPath", target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(1);
}

async function openView(page: Page, name: string): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name, exact: true })
    .click();
}

function pane(page: Page, id: "primary" | "secondary"): Locator {
  return page.locator(`[data-testid="workspace-pane"][data-pane-id="${id}"]`);
}

async function ensureGraph(target: Page | Locator): Promise<void> {
  const toggle = target.getByTestId("history-mode-toggle");
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(target.getByTestId("history-graph")).toBeVisible();
}

async function hideEvent(target: Page | Locator, eventId: string): Promise<void> {
  const event = target.locator(`[data-testid="history-event"][data-event-id="${eventId}"]`);
  await expect(event).toBeVisible();
  await event.getByTestId("history-label").click();
  await expect(event).toHaveAttribute("aria-selected", "true");
  await target.getByRole("button", { name: /History Actions/i }).click();
  await target
    .getByTestId("history-actions")
    .getByRole("menuitem", { name: "Hide Selected Operation Plus Ancestors", exact: true })
    .click();
  await expect(event).toHaveCount(0);
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => resolve());
      });
    });
  });
}

function verifyPdfText(pdfPath: string): PdfRecord["textVerification"] {
  const command = `pdftotext ${pdfPath} -`;
  try {
    const extracted = execFileSync("pdftotext", [pdfPath, "-"], {
      encoding: "utf8",
      timeout: 15_000,
    });
    const collapse = (value: string): string => value.replace(/\s+/gu, " ").trim();
    return {
      verifier: "pdftotext",
      command,
      available: true,
      matchedExpectedText: collapse(extracted) === collapse(EXPECTED_HIDDEN_LEFT_TEXT),
      excludedHiddenEvent: !extracted.includes("Amplify insert"),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {
        verifier: "pdftotext",
        command,
        available: false,
        matchedExpectedText: null,
        excludedHiddenEvent: null,
      };
    }
    throw error;
  }
}

test("HV11 hidden shared-ancestry text captures with Chromium PDF provenance", async () => {
  const captures: CaptureRecord[] = [];
  const pdfs: PdfRecord[] = [];
  let runtime: {
    readonly electron: string;
    readonly chrome: string;
    readonly node: string;
  } | null = null;
  let fixtureSha256: string | null = null;
  for (const theme of ["light", "dark"] as const) {
    const workspace = createWorkspace(theme);
    fixtureSha256 ??= workspace.multiParentSha256;
    const { app, page } = await launch(workspace, theme);
    try {
      runtime ??= await app.evaluate(() => ({
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        node: process.versions.node,
      }));
      await resize(app, page);
      await openFile(page, app, workspace.multiParent);
      await openView(page, "History");
      await ensureGraph(page);
      await hideEvent(page, "hv07-left");
      await page.getByTestId("pane-split-side-by-side").click();
      await expect(page.getByTestId("workspace-pane")).toHaveCount(2);
      const primary = pane(page, "primary");
      const secondary = pane(page, "secondary");
      await expect(primary.getByTestId("history-graph")).toBeVisible();
      await ensureGraph(secondary);
      await hideEvent(secondary, "hv07-right");
      await primary.getByTestId("history-text-mode-toggle").click();
      await secondary.getByTestId("history-text-mode-toggle").click();
      await expect(primary.getByTestId("history-text-view-content")).toHaveText(
        EXPECTED_HIDDEN_LEFT_TEXT,
      );
      await expect(secondary.getByTestId("history-text-view-content")).toHaveText(
        EXPECTED_HIDDEN_RIGHT_TEXT,
      );
      await settle(page);

      mkdirSync(OUT!, { recursive: true });
      const file = `hv11-hidden-shared-ancestry-text-${VIEWPORT.label}-${theme}.png`;
      const target = path.join(OUT!, file);
      await page.screenshot({ path: target });
      captures.push({
        id: "hidden-shared-ancestry-text-split-panes",
        theme,
        viewport: { ...VIEWPORT },
        state:
          "Same two-parent document in two panes with independent hidden sets: left pane hidden hv07-left, right pane hidden hv07-right; both text views show explicit hidden parent edges",
        file,
        bytes: readFileSync(target).byteLength,
        sha256: sha256File(target),
      });

      if (theme === "light") {
        const pdfFile = "hv11-hidden-shared-ancestry-text-1280x800-light.pdf";
        const pdfPath = path.join(OUT!, pdfFile);
        await setSeamPath(app, "setNextSavePath", pdfPath);
        await primary.getByTestId("history-text-print").click();
        await expect(primary.getByTestId("history-print-view")).toBeVisible();
        await primary.getByTestId("history-print-pdf").click();
        await expect
          .poll(() => (existsSync(pdfPath) ? readFileSync(pdfPath).byteLength : 0))
          .toBeGreaterThan(100);
        await expect(primary.getByTestId("history-print-status")).toContainText(
          "Exported History PDF",
        );
        const bytes = readFileSync(pdfPath);
        expect(bytes.subarray(0, 5).toString("ascii")).toBe("%PDF-");
        pdfs.push({
          id: "hidden-shared-ancestry-text-pdf",
          theme,
          state:
            "Chromium PDF exported from the hidden-left text/print projection of the two-parent fixture",
          file: pdfFile,
          bytes: bytes.byteLength,
          sha256: sha256File(pdfPath),
          textVerification: verifyPdfText(pdfPath),
        });
        await primary.getByTestId("history-print-cancel").click();
        await expect(primary.getByTestId("history-text-view-content")).toHaveText(
          EXPECTED_HIDDEN_LEFT_TEXT,
        );
      }
    } finally {
      await app.close();
      rmSync(workspace.root, { recursive: true, force: true });
    }
  }

  writeFileSync(
    path.join(OUT!, "hv11-capture-metadata.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        slice: "HV11 corrective History text host integration",
        capturedAt: new Date().toISOString(),
        sourceBaseCommit: SOURCE_BASE_COMMIT,
        implementationCommit: IMPLEMENTATION_COMMIT,
        buildId: BUILD_ID,
        platform: process.platform,
        arch: process.arch,
        runtime,
        theme: "light+dark",
        fixture: {
          kind: "synthetic OpenGene .opengene project",
          generator:
            "apps/desktop/test/fixtures/history-prototype.ts writeMultiParentHistoryFixture",
          source:
            "packages/core/test/fixtures/annotated-circular.document.json + annotated-linear.document.json",
          sha256: fixtureSha256,
          note: "Temporary validated .opengene fixture generated through packages/formats/src/project.ts; no native SnapGene file is used.",
        },
        referenceBoundary:
          "Synthetic OpenGene Electron runtime capture and Chromium PDF only. The official SnapGene text guide supports the text-view/export/print/copy commands but does not define hidden-parent or multi-parent text behavior; no official-reference pixel match, native interoperability or parity is claimed.",
        captures,
        pdfs,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
});
