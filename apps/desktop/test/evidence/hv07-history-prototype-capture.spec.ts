/**
 * HV07 graphical History prototype runtime capture (opt-in).
 *
 * Set SLAPGENE_HV07_CAPTURE_DIR to write real Electron screenshots and
 * metadata for the prototype states: single-parent, two-parent/multigeneration,
 * mixed topology, selected operation, visible keyboard focus and a deep chain
 * scrolled in the single outer pane. 1280x800 and 960x640 default-panel frames
 * keep the default Info and Project panels; supplemental 960x640 frames collapse
 * Info through its real toolbar toggle. Every image is an actual running
 * Electron window, never a mockup or component snapshot.
 */
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";

import {
  MIXED_DOCUMENT_ID,
  MIXED_PRODUCT_NAME,
  PROTOTYPE_DOCUMENT_ID,
  PROTOTYPE_PRODUCT_NAME,
  writeDeepHistoryFixture,
  writeMixedTopologyHistoryFixture,
  writeMultiParentHistoryFixture,
} from "../fixtures/history-prototype";

const OUT = process.env.SLAPGENE_HV07_CAPTURE_DIR;
test.skip(OUT === undefined, "set SLAPGENE_HV07_CAPTURE_DIR to run");
test.describe.configure({ timeout: 360_000 });

const APP_ROOT = path.resolve(__dirname, "../..");
const SINGLE_PARENT_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.dna",
);
const BUILD_ID = "hv07-history-prototype-capture";
const VIEWPORTS = [
  { label: "1280x800", width: 1280, height: 800 },
  { label: "960x640", width: 960, height: 640 },
] as const;

interface ThemeWorkspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly singleParentA: string;
  readonly singleParentB: string;
  readonly singleParentC: string;
  readonly multiParent: string;
  readonly mixed: string;
  readonly deep: string;
}

interface CaptureState {
  readonly id: string;
  readonly theme: "light" | "dark";
  readonly viewport: { readonly label: string; readonly width: number; readonly height: number };
  readonly panels: "default" | "info-collapsed";
  readonly file: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly state: string;
  readonly selectedEventId: string | null;
  readonly focusedEventId: string | null;
}

function sha256File(target: string): string {
  return createHash("sha256").update(readFileSync(target)).digest("hex");
}

function createWorkspace(theme: "light" | "dark"): ThemeWorkspace {
  const root = mkdtempSync(path.join(tmpdir(), `opengene-hv07-${theme}-`));
  const userDataDir = path.join(root, "user-data");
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
  const singleParentA = path.join(root, "single-parent-a.dna");
  const singleParentB = path.join(root, "single-parent-b.dna");
  const singleParentC = path.join(root, "single-parent-c.dna");
  const multiParent = path.join(root, "two-parent-history.opengene");
  const mixed = path.join(root, "mixed-topology-history.opengene");
  const deep = path.join(root, "deep-chain-history.opengene");
  copyFileSync(SINGLE_PARENT_FIXTURE, singleParentA);
  copyFileSync(SINGLE_PARENT_FIXTURE, singleParentB);
  copyFileSync(SINGLE_PARENT_FIXTURE, singleParentC);
  writeMultiParentHistoryFixture(multiParent);
  writeMixedTopologyHistoryFixture(mixed);
  writeDeepHistoryFixture(deep);
  return {
    root,
    userDataDir,
    singleParentA,
    singleParentB,
    singleParentC,
    multiParent,
    mixed,
    deep,
  };
}

async function launch(
  workspace: ThemeWorkspace,
  theme: string,
): Promise<{
  readonly app: ElectronApplication;
  readonly page: Page;
}> {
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

async function resize(
  app: ElectronApplication,
  page: Page,
  width: number,
  height: number,
): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      const window = BrowserWindow.getAllWindows()[0];
      window?.show();
      window?.focus();
      window?.setContentSize(size.width, size.height);
    },
    { width, height },
  );
  await page.bringToFront();
  await expect
    .poll(async () => page.evaluate(() => [window.innerWidth, window.innerHeight]))
    .toEqual([width, height]);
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

async function openFile(
  page: Page,
  app: ElectronApplication,
  target: string,
  expectedTabs: number,
): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

async function activateDocument(page: Page, name: string): Promise<void> {
  const tab = page.getByTestId("document-tab").filter({ hasText: name });
  await expect(tab).toHaveCount(1);
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

async function openView(page: Page, name: string): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name, exact: true })
    .click();
}

async function ensureGraphMode(page: Page): Promise<void> {
  const toggle = page.getByTestId("history-mode-toggle");
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-pressed")) !== "true") {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("history-graph")).toBeVisible();
}

async function deleteOneBase(page: Page): Promise<void> {
  await openView(page, "Sequence");
  const line = page
    .locator('.ove-surface--active[data-panel="sequence"] .rowViewTextContainer')
    .first();
  await expect(line).toBeVisible();
  const box = await line.boundingBox();
  if (box === null) throw new Error("sequence line has no box");
  await page.mouse.click(box.x + Math.min(40, box.width - 4), box.y + box.height / 2);
  await page.keyboard.press("Delete");
  await expect
    .poll(async () =>
      page.evaluate(
        () => document.querySelector('[data-testid="toolbar-document"]')?.textContent?.trim() ?? "",
      ),
    )
    .toContain("239 bp");
}

async function settle(page: Page): Promise<void> {
  await expect(page.locator(".bp3-toast-message")).toHaveCount(0, { timeout: 15_000 });
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(0)));
      }),
  );
}

async function capture(
  app: ElectronApplication,
  page: Page,
  theme: "light" | "dark",
  viewport: (typeof VIEWPORTS)[number],
  panels: "default" | "info-collapsed",
  id: string,
  state: string,
  scrollBottom = false,
): Promise<CaptureState> {
  await resize(app, page, viewport.width, viewport.height);
  await settle(page);
  if (scrollBottom) {
    await page
      .locator(".view-panel__body")
      .last()
      .evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
    await settle(page);
  }
  const selectedEventId = await page.evaluate(
    () =>
      document
        .querySelector('[data-testid="history-event"][aria-selected="true"]')
        ?.getAttribute("data-event-id") ?? null,
  );
  const focusedEventId = await page.evaluate(() => {
    const active = document.activeElement;
    return active?.getAttribute("data-testid") === "history-event"
      ? active.getAttribute("data-event-id")
      : null;
  });
  const panelSuffix = panels === "info-collapsed" ? "info-collapsed-" : "";
  const file = `hv07-${id}-${panelSuffix}${viewport.label}-${theme}.png`;
  const target = path.join(OUT!, file);
  await page.screenshot({ path: target });
  return {
    id,
    theme,
    viewport: { label: viewport.label, width: viewport.width, height: viewport.height },
    panels,
    file,
    bytes: readFileSync(target).byteLength,
    sha256: sha256File(target),
    state,
    selectedEventId,
    focusedEventId,
  };
}

async function selectCurrentEvent(page: Page): Promise<void> {
  const current = page.locator('[data-testid="history-event"][data-current="true"]');
  await current.getByTestId("history-label").click();
  await expect(current).toHaveAttribute("aria-selected", "true");
}

async function focusAncestorByKeyboard(page: Page): Promise<void> {
  await page.getByTestId("history-mode-toggle").focus();
  for (let attempt = 0; attempt < 90; attempt += 1) {
    await page.keyboard.press("Tab");
    const reached = await page.evaluate(() => {
      const active = document.activeElement;
      return (
        active?.getAttribute("data-testid") === "history-event" && active.matches(":focus-visible")
      );
    });
    if (!reached) continue;
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowDown");
    const focused = await page.evaluate(() => {
      const active = document.activeElement;
      return {
        id: active?.getAttribute("data-event-id") ?? null,
        focusVisible: active?.matches(":focus-visible") ?? false,
      };
    });
    expect(focused.focusVisible).toBe(true);
    expect(focused.id).not.toBeNull();
    return;
  }
  throw new Error("could not focus a History event through the keyboard");
}

for (const theme of ["light", "dark"] as const) {
  test(`${theme}: History prototype states with runtime captures`, async () => {
    const workspace = createWorkspace(theme);
    const { app, page } = await launch(workspace, theme);
    const captures: CaptureState[] = [];
    try {
      // 1280x800 with the default side panels.
      await resize(app, page, 1280, 800);
      await openFile(page, app, workspace.singleParentA, 1);
      await deleteOneBase(page);
      await openView(page, "History");
      await ensureGraphMode(page);
      await expect(page.getByTestId("history-event")).toHaveCount(2);
      const viewport1280 = VIEWPORTS[0];
      captures.push(
        await capture(
          app,
          page,
          theme,
          viewport1280,
          "default",
          "single-parent",
          "Runtime-deleted base: current product above its single recorded ancestor",
        ),
      );
      await selectCurrentEvent(page);
      captures.push(
        await capture(
          app,
          page,
          theme,
          viewport1280,
          "default",
          "selected-operation",
          "Selected current delete operation with History Colors legend on the fitted single-parent tree",
        ),
      );

      await openFile(page, app, workspace.multiParent, 2);
      await activateDocument(page, PROTOTYPE_PRODUCT_NAME);
      await openView(page, "History");
      await ensureGraphMode(page);
      await expect(page.getByTestId("history-event")).toHaveCount(4);
      captures.push(
        await capture(
          app,
          page,
          theme,
          viewport1280,
          "default",
          "two-parent",
          "Two-parent, three-generation History over annotated circular and linear maps",
        ),
      );
      await focusAncestorByKeyboard(page);
      captures.push(
        await capture(
          app,
          page,
          theme,
          viewport1280,
          "default",
          "keyboard-focus",
          "Visible keyboard focus ring on an ancestor reached with Tab, Home and ArrowDown",
        ),
      );

      await openFile(page, app, workspace.mixed, 3);
      await activateDocument(page, MIXED_PRODUCT_NAME);
      await openView(page, "History");
      await ensureGraphMode(page);
      await expect(page.getByTestId("history-event")).toHaveCount(4);
      captures.push(
        await capture(
          app,
          page,
          theme,
          viewport1280,
          "default",
          "mixed-topology",
          "Mixed-topology two-parent graph: circular ancestors and linear inputs/product",
        ),
      );

      // 960x640 with the default Info panel still open.
      const viewport960 = VIEWPORTS[1];
      await resize(app, page, 960, 640);
      await openFile(page, app, workspace.singleParentB, 4);
      await deleteOneBase(page);
      await openView(page, "History");
      await ensureGraphMode(page);
      await expect(page.getByTestId("history-event")).toHaveCount(2);
      captures.push(
        await capture(
          app,
          page,
          theme,
          viewport960,
          "default",
          "single-parent",
          "Runtime-deleted base at 960x640 with the default Info panel open",
        ),
      );
      await selectCurrentEvent(page);
      captures.push(
        await capture(
          app,
          page,
          theme,
          viewport960,
          "default",
          "selected-operation",
          "Selected current delete operation at 960x640 with the default Info panel open",
        ),
      );
      await activateDocument(page, PROTOTYPE_PRODUCT_NAME);
      await openView(page, "History");
      await ensureGraphMode(page);
      await expect(page.getByTestId("history-event")).toHaveCount(4);
      captures.push(
        await capture(
          app,
          page,
          theme,
          viewport960,
          "default",
          "two-parent",
          "Two-parent, three-generation History at 960x640 with the default Info panel open",
        ),
      );
      await focusAncestorByKeyboard(page);
      captures.push(
        await capture(
          app,
          page,
          theme,
          viewport960,
          "default",
          "keyboard-focus",
          "Visible keyboard focus ring on an ancestor at 960x640 with the default Info panel open",
        ),
      );
      await activateDocument(page, MIXED_PRODUCT_NAME);
      await openView(page, "History");
      await ensureGraphMode(page);
      await expect(page.getByTestId("history-event")).toHaveCount(4);
      captures.push(
        await capture(
          app,
          page,
          theme,
          viewport960,
          "default",
          "mixed-topology",
          "Mixed-topology two-parent graph at 960x640 with the default Info panel open",
        ),
      );

      // Supplemental 960x640 frames: collapse Info through its real toolbar
      // toggle so the compact review frame uses the full-height single-row pane.
      await page.getByRole("button", { name: "Info", exact: true }).click();
      await expect(page.getByRole("complementary", { name: "Info" })).toHaveCount(0);
      await resize(app, page, 960, 640);
      await openFile(page, app, workspace.singleParentC, 5);
      await deleteOneBase(page);
      await openView(page, "History");
      await ensureGraphMode(page);
      await expect(page.getByTestId("history-event")).toHaveCount(2);
      captures.push(
        await capture(
          app,
          page,
          theme,
          viewport960,
          "info-collapsed",
          "single-parent",
          "Runtime-deleted base at 960x640 with the Info panel collapsed through the toolbar toggle",
        ),
      );
      await selectCurrentEvent(page);
      captures.push(
        await capture(
          app,
          page,
          theme,
          viewport960,
          "info-collapsed",
          "selected-operation",
          "Selected current delete operation at 960x640 with the Info panel collapsed",
        ),
      );

      await activateDocument(page, PROTOTYPE_PRODUCT_NAME);
      await openView(page, "History");
      await ensureGraphMode(page);
      await expect(page.getByTestId("history-event")).toHaveCount(4);
      captures.push(
        await capture(
          app,
          page,
          theme,
          viewport960,
          "info-collapsed",
          "two-parent",
          "Two-parent, three-generation History at 960x640 with the Info panel collapsed",
        ),
      );
      await focusAncestorByKeyboard(page);
      captures.push(
        await capture(
          app,
          page,
          theme,
          viewport960,
          "info-collapsed",
          "keyboard-focus",
          "Visible keyboard focus ring on an ancestor at 960x640 with the Info panel collapsed",
        ),
      );

      await activateDocument(page, MIXED_PRODUCT_NAME);
      await openView(page, "History");
      await ensureGraphMode(page);
      await expect(page.getByTestId("history-event")).toHaveCount(4);
      captures.push(
        await capture(
          app,
          page,
          theme,
          viewport960,
          "info-collapsed",
          "mixed-topology",
          "Mixed-topology two-parent graph at 960x640 with the Info panel collapsed",
        ),
      );

      await openFile(page, app, workspace.deep, 6);
      await activateDocument(page, "Deep chain product");
      await openView(page, "History");
      await ensureGraphMode(page);
      await expect(page.getByTestId("history-event")).toHaveCount(8);
      captures.push(
        await capture(
          app,
          page,
          theme,
          viewport960,
          "info-collapsed",
          "deep-chain",
          "Eight-generation deep chain at 960x640 before scrolling the single outer history pane",
        ),
      );
      captures.push(
        await capture(
          app,
          page,
          theme,
          viewport960,
          "info-collapsed",
          "deep-chain-scrolled",
          "Eight-generation deep chain scrolled to older generations in the single outer history pane",
          true,
        ),
      );

      const runtime = await app.evaluate(() => ({
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        node: process.versions.node,
      }));
      const metadata = {
        slice: "HV07 graphical History prototype third correction pass",
        buildId: BUILD_ID,
        capturedAt: new Date().toISOString(),
        platform: process.platform,
        arch: process.arch,
        runtime,
        theme,
        fixtures: {
          singleParent: {
            source: "packages/formats/test/fixtures/annotated_preservation.dna",
            sha256: sha256File(SINGLE_PARENT_FIXTURE),
            note: "Temporary copies; each deleted at runtime in Electron to record a typed History event.",
          },
          multiParent: {
            source:
              "packages/core/test/fixtures/annotated-circular.document.json + annotated-linear.document.json",
            documentId: PROTOTYPE_DOCUMENT_ID,
            generatedVia: "packages/formats/src/project.ts createProjectFile/writeProjectFile",
          },
          mixedTopology: {
            source:
              "packages/core/test/fixtures/annotated-circular.document.json + annotated-linear.document.json",
            documentId: MIXED_DOCUMENT_ID,
            generatedVia: "packages/formats/src/project.ts createProjectFile/writeProjectFile",
          },
          deepChain: {
            source: "packages/core/test/fixtures/annotated-circular.document.json",
            generations: 8,
            generatedVia: "packages/formats/src/project.ts createProjectFile/writeProjectFile",
          },
        },
        captures,
      };
      mkdirSync(OUT!, { recursive: true });
      writeFileSync(
        path.join(OUT!, `hv07-capture-metadata-${theme}.json`),
        `${JSON.stringify(metadata, null, 2)}\n`,
        "utf8",
      );
    } finally {
      await app.close();
      rmSync(workspace.root, { recursive: true, force: true });
    }
  });
}
