import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import { forceExit } from "./force-exit";

/**
 * G11a desktop E2E: a reference document plus a Sanger trace run is shown in
 * OVE's own AlignmentView.
 *
 * The flow runs against the real Electron renderer, the real preload bridge and
 * the real science reader and pairwise-alignment operation. The only seam is
 * the documented main-process dialog path provider. Fixtures are the generated
 * synthetic traces under `tests/science/fixtures/traces/` and the committed
 * pUC19 GenBank document, copied into a temporary workspace so no shipped file
 * is modified.
 *
 * The trace is a view: opening, showing and closing the alignment tab must
 * leave the reference document's revision, dirty state and History untouched.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "g11a-alignment-mount-e2e";
const TRACE_DIR = path.resolve(__dirname, "../../../../tests/science/fixtures/traces");
const AB1_FIXTURE = path.join(TRACE_DIR, "synthetic-ab1.ab1");
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly referenceTarget: string;
  readonly ab1Target: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-g11a-"));
  const referenceTarget = path.join(root, "pUC19.gb");
  const ab1Target = path.join(root, "synthetic-ab1.ab1");
  copyFileSync(PUC19_FIXTURE, referenceTarget);
  writeFileSync(ab1Target, readFileSync(AB1_FIXTURE));
  return {
    root,
    userDataDir: path.join(root, "user-data"),
    referenceTarget,
    ab1Target,
  };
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

async function launchAlignmentApp(
  workspace: Workspace,
): Promise<{ readonly app: ElectronApplication; readonly page: Page }> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(workspace),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  return { app, page };
}

async function setNextOpenPath(app: ElectronApplication, next: string): Promise<void> {
  await app.evaluate((_electron, openPath) => {
    const seam = (
      globalThis as typeof globalThis & {
        __slapgeneTestSeam?: { setNextOpenPath(path: string | null): void };
      }
    ).__slapgeneTestSeam;
    if (seam === undefined) throw new Error("dialog seam is not published");
    seam.setNextOpenPath(openPath);
  }, next);
}

async function openFile(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
}

async function infoText(page: Page, testId: string): Promise<string> {
  return (await page.getByTestId(testId).textContent())?.trim() ?? "";
}

interface DocumentFacts {
  readonly tabs: number;
  readonly name: string;
  readonly revision: string;
  readonly dirty: string;
  readonly history: string;
}

/** Facts the alignment view must leave untouched; a run is not a document. */
async function documentFacts(page: Page): Promise<DocumentFacts> {
  return {
    tabs: await page.getByTestId("document-tab").count(),
    name: await infoText(page, "info-document-name"),
    revision: await infoText(page, "info-document-revision"),
    dirty: await infoText(page, "info-document-dirty"),
    history: await infoText(page, "info-document-history"),
  };
}

test("shows a trace against its reference in OVE's alignment view and leaves the document untouched", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchAlignmentApp(workspace);
  try {
    await openFile(page, app, workspace.referenceTarget);
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    const documentBefore = await documentFacts(page);
    expect(documentBefore.name).toBe("SYNPUC19CV");
    expect(documentBefore.revision).toBe("0");
    expect(documentBefore.dirty).toBe("saved");

    await page.getByRole("menuitem", { name: "Tools", exact: true }).click();
    const traceItem = page
      .getByRole("menu", { name: "Tools menu" })
      .getByRole("menuitem", { name: "Open Sanger Trace…" });
    await expect(traceItem).toHaveAttribute("data-availability", "available");
    await traceItem.click();

    const dialog = page.getByTestId("trace-dialog");
    await expect(dialog).toBeVisible();
    await setNextOpenPath(app, workspace.ab1Target);
    await dialog.getByTestId("trace-import").click();
    await expect(dialog.getByTestId("trace-summary")).toContainText("synthetic-ab1.ab1");
    await expect(dialog.getByTestId("chromatogram-plot")).toBeVisible();

    // The synthetic ABIF fixture carries only 0/1 confidence bytes, so trimming
    // would leave nothing to align; the untrimmed comparison is the run shown.
    await dialog.getByTestId("chromatogram-trim").uncheck();
    await dialog.getByTestId("chromatogram-reference").selectOption({ label: "SYNPUC19CV" });
    await expect(dialog.getByTestId("chromatogram-alignment")).toBeVisible();
    await expect(dialog.getByTestId("chromatogram-identity")).toHaveText("99.3%");
    await expect(dialog.getByTestId("chromatogram-orientation")).toHaveText("forward");

    // The shell's Map tab names the panel, so the one-panel OVE tab bar is
    // hidden until the alignment adds a second tab that needs its close button.
    const mapSurface = page.getByTestId("ove-surface-map");
    await expect(mapSurface.locator(".ve-draggable-tabs")).toBeHidden();

    // The reference is the active document, so the run can be mounted in its
    // own OVE surface.
    const showAlignment = dialog.getByTestId("chromatogram-show-alignment");
    await expect(showAlignment).toBeEnabled();
    await expect(dialog.getByTestId("chromatogram-show-alignment-hint")).toHaveCount(0);
    await showAlignment.click();
    await expect(dialog).toHaveCount(0);

    // OVE's own alignment view, not a second row table. The extra tab restores
    // the bar, because its close icon is the only way back to the map.
    await expect(mapSurface.locator(".ve-draggable-tabs")).toBeVisible();
    await expect(mapSurface.locator(".alignmentView")).toBeVisible();
    await expect(mapSurface.locator(".alignmentViewTrackContainer")).toHaveCount(2);
    const names = await mapSurface
      .locator(".alignmentTrackName")
      .evaluateAll((elements) => elements.map((element) => element.getAttribute("data-title")));
    expect(names).toEqual(["SYNPUC19CV", "synthetic-ab1.ab1"]);
    // The deliberately mismatched read draws the view's own mismatch layers.
    expect(await mapSurface.locator(".veAlignmentMismatch").count()).toBeGreaterThan(0);

    // Showing the alignment is a view change only.
    expect(await documentFacts(page)).toEqual(documentBefore);

    // The shared circular/linear control swaps only the map panel underneath:
    // the open alignment tab stays, and the document is still untouched.
    const viewerControls = page.getByTestId("plasmid-view-controls");
    await viewerControls.getByRole("radio", { name: "Linear map" }).click();
    await expect(mapSurface.locator(".alignmentView")).toBeVisible();
    await expect(mapSurface.locator(".ve-draggable-tabs > div")).toHaveCount(2);
    expect(await documentFacts(page)).toEqual(documentBefore);

    // Closing the alignment reveals the map the control switched.
    await mapSurface.locator(".veTabActive .ve-clickable").click();
    await expect(mapSurface.locator(".alignmentView")).toHaveCount(0);
    await expect(mapSurface.locator(".ve-draggable-tabs")).toBeHidden();
    await expect(mapSurface.locator(".veLinearView")).toBeVisible();
    // The same control returns it to a circle; still no document change.
    await viewerControls.getByRole("radio", { name: "Circular map" }).click();
    await expect(mapSurface.locator(".veCircularView")).toBeVisible();
    expect(await documentFacts(page)).toEqual(documentBefore);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
