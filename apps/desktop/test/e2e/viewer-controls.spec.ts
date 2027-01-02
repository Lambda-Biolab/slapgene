import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
import { moleculeDocumentFromDraft } from "@slapgene/core";
// The barrel also vendors the GenBank codec's `export * as`, which Playwright's
// CJS test transform rejects; import the same shipped project writer directly.
import { createProjectFile, writeProjectFile } from "../../../../packages/formats/src/project";
import { forceExit } from "./force-exit";

/**
 * G15b shared circular/linear and Display controls.
 *
 * The control is asserted through the render it changes: the map's own OVE
 * panel (`.veCircularView` versus `.veLinearView`), the cut-site labels a check
 * hides, and the core selection that must survive an orientation switch. The
 * same control is driven on the map tab, in a split pane, in a multifile tile
 * and in the PCR and cloning dialog previews.
 *
 * Every step is a view change: the document keeps its revision, History and
 * saved bytes. The fixture is the committed circular annotation corpus, so one
 * document has features and restriction sites at the same time.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "g15b-viewer-controls-e2e";
const CIRCULAR_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.gb",
);
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");
/** Circular annotated source with both features and a published primer pair. */
const ANNOTATED_DNA_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.dna",
);
/** A 240 bp synthetic linear fixture with no enzyme selection. */
const LINEAR_FIXTURE = path.resolve(
  __dirname,
  "../../../../tests/ove/fixtures/annotated_linear.gb",
);
/** The authored 7,235 bp synthetic dense vector fixture with many long outer labels. */
const DENSE_VECTOR_FIXTURE = path.resolve(
  __dirname,
  "../../../../tests/ove/fixtures/synthetic_dense_vector.dna",
);
/** The fixture's four feature labels. */
const FEATURE_LABELS = ["rev join", "color feature", "wrap fwd", "wrap rev"] as const;
/** The default enzyme set cuts the fixture twice. */
const CUTSITE_LABELS = ["KpnI", "NdeI"] as const;
const MAP_LABELS_ON = [...FEATURE_LABELS, ...CUTSITE_LABELS].sort();

/** The documented pUC19 M13 pair the PCR spec amplifies to 103 bp. */
const PUC19_M13_FORWARD = "GTAAAACGACGGCCAGT";
const PUC19_M13_REVERSE = "CAGGAAACAGCTATGAC";

/** Match the shared fixture's documented window sizes. */
const WINDOW_SIZE_OVERRIDE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? { width: 960, height: 640 }
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? { width: 1600, height: 1000 }
      : null;

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly circular: string;
  readonly puc19: string;
  readonly annotated: string;
  readonly linear: string;
  readonly denseVector: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-g15b-"));
  const circular = path.join(root, "annotated_preservation.gb");
  copyFileSync(CIRCULAR_FIXTURE, circular);
  const puc19 = path.join(root, "pUC19.gb");
  copyFileSync(PUC19_FIXTURE, puc19);
  const annotated = path.join(root, "annotated_preservation.dna");
  copyFileSync(ANNOTATED_DNA_FIXTURE, annotated);
  const linear = path.join(root, "annotated_linear.gb");
  copyFileSync(LINEAR_FIXTURE, linear);
  const denseVector = path.join(root, "synthetic_dense_vector.dna");
  copyFileSync(DENSE_VECTOR_FIXTURE, denseVector);
  return {
    root,
    userDataDir: path.join(root, "user-data"),
    circular,
    puc19,
    annotated,
    linear,
    denseVector,
  };
}

/**
 * Write a synthetic `.sdna` document with one real core translation.
 *
 * The residues are a hand-built repeat whose first codon is ATG; nothing is
 * copied from a private plasmid. The file goes through the shipped project
 * writer so the app opens it through the normal production load path.
 */
function writeTranslationFixture(target: string): void {
  const clock = { now: () => "2026-12-19T00:00:00.000Z" as const };
  const document = moleculeDocumentFromDraft({
    documentId: "doc-vf06a-translation",
    name: "vf06a_translation",
    molecule: "dna",
    topology: "circular",
    residues: `ATG${"GCT".repeat(29)}`,
    features: [],
    primers: [],
    translations: [
      {
        id: "trans-vf06a",
        residues: `M${"A".repeat(29)}`,
        source: { kind: "range", start: 0, end: 90 },
        frame: 1,
        codonTable: 1,
        sourceStrand: "forward",
        notes: "synthetic VF06A translation fixture",
        metadata: {},
      },
    ],
    metadata: {},
    provenance: [],
  });
  const created = createProjectFile(
    { projectId: "project-vf06a-translation", documents: [{ document }] },
    clock,
  );
  if (!created.ok) {
    throw new Error(created.diagnostics.map((entry) => entry.message).join("; "));
  }
  const written = writeProjectFile(created.value, clock);
  if (!written.ok) {
    throw new Error(written.diagnostics.map((entry) => entry.message).join("; "));
  }
  writeFileSync(target, written.value);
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

async function launch(workspace: Workspace): Promise<{
  readonly app: ElectronApplication;
  readonly page: Page;
}> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(workspace),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  if (WINDOW_SIZE_OVERRIDE !== null) {
    await app.evaluate(({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
    }, WINDOW_SIZE_OVERRIDE);
    await expect
      .poll(async () => page.evaluate(() => window.innerWidth))
      .toBeLessThanOrEqual(WINDOW_SIZE_OVERRIDE.width);
  }
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  return { app, page };
}

async function openFile(
  page: Page,
  app: ElectronApplication,
  target: string,
  expectedTabs = 1,
): Promise<void> {
  await app.evaluate((_electron, openPath) => {
    const seam = (
      globalThis as typeof globalThis & {
        __slapgeneTestSeam?: { setNextOpenPath(path: string | null): void };
      }
    ).__slapgeneTestSeam;
    if (seam === undefined) throw new Error("dialog seam is not published");
    seam.setNextOpenPath(openPath);
  }, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

async function chooseMenuItem(page: Page, menu: string, item: string | RegExp): Promise<void> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  const entry =
    typeof item === "string"
      ? page.getByRole("menuitem", { name: item, exact: true })
      : page.getByRole("menuitem", { name: item });
  await expect(entry).toBeVisible();
  await entry.click();
}

/** The option value in a document select whose visible name starts with a prefix. */
async function optionValueFor(
  dialog: Locator,
  testId: string,
  namePrefix: string,
): Promise<string> {
  const value = await dialog.getByTestId(testId).evaluate((element, prefix) => {
    const select = element as HTMLSelectElement;
    const option = [...select.options].find((candidate) =>
      (candidate.textContent ?? "").trim().startsWith(prefix),
    );
    return option?.value ?? "";
  }, namePrefix);
  expect(value, `${testId}: no option starting with ${namePrefix}`).not.toBe("");
  return value;
}

function pane(page: Page, id: "primary" | "secondary"): Locator {
  return page.locator(`[data-testid="workspace-pane"][data-pane-id="${id}"]`);
}

function activeMap(page: Page | Locator, scope: Locator | Page = page): Locator {
  return scope.locator('.ove-surface--active[data-panel="map"]');
}

function mapControls(scope: Page | Locator): Locator {
  return scope.getByTestId("plasmid-view-controls");
}

function circularRadio(scope: Locator): Locator {
  return scope.getByRole("radio", { name: "Circular map" });
}

function linearRadio(scope: Locator): Locator {
  return scope.getByRole("radio", { name: "Linear map" });
}

async function mapLabelTexts(scope: Locator): Promise<readonly string[]> {
  const texts = (await scope.locator("text.veCircularViewLabelText").allTextContents())
    .map((text) => text.trim())
    .filter(Boolean);
  return [...texts].sort();
}

interface WorkspaceMapGeometry {
  readonly fit: number;
  readonly svgWidth: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly viewBox: string;
  readonly hidden: boolean;
  readonly labelDisplay: string;
  readonly rotation: string;
}

/** The workspace circular map's published fit, drawing box and ring centre. */
async function workspaceMapGeometry(canvas: Locator): Promise<WorkspaceMapGeometry> {
  // eslint-disable-next-line complexity -- one evaluate callback reads the published fit, box and label facts together
  return canvas.evaluate((root) => {
    const host = root.querySelector<HTMLElement>(".assembly-workspace__host");
    const svg = root.querySelector<SVGSVGElement>(".circularViewSvg");
    const labels = root.querySelector<SVGElement>(".veLabels");
    const box = svg?.getBoundingClientRect();
    return {
      fit: Number(host?.getAttribute("data-workspace-fit-scale")),
      svgWidth: box?.width ?? 0,
      centerX: box === undefined ? 0 : box.left + box.width / 2,
      centerY: box === undefined ? 0 : box.top + box.height / 2,
      viewBox: svg?.getAttribute("viewBox") ?? "",
      hidden: svg?.classList.contains("veHideLabels") ?? false,
      labelDisplay: labels === null ? "" : getComputedStyle(labels).display,
      rotation: svg?.querySelector("g")?.getAttribute("style") ?? "",
    };
  });
}

/** Wait until the workspace fit and labels have settled before sampling. */
async function stableWorkspaceMapGeometry(canvas: Locator): Promise<WorkspaceMapGeometry> {
  let previousFit = Number.NaN;
  let stableSamples = 0;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await canvas.page().waitForTimeout(100);
    const current = await workspaceMapGeometry(canvas);
    if (current.fit > 0 && current.fit === previousFit && current.labelDisplay !== "none") {
      stableSamples += 1;
      if (stableSamples >= 2) return current;
    } else {
      stableSamples = 0;
      previousFit = current.fit;
    }
  }
  return workspaceMapGeometry(canvas);
}

function expectWorkspaceGeometryStable(
  actual: WorkspaceMapGeometry,
  expected: WorkspaceMapGeometry,
  context: string,
): void {
  expect(actual.fit, `${context}: fit scale stays fixed`).toBeCloseTo(expected.fit, 4);
  expect(
    Math.abs(actual.svgWidth - expected.svgWidth),
    `${context}: drawing box width stays stable`,
  ).toBeLessThan(1);
  expect(
    Math.abs(actual.centerX - expected.centerX),
    `${context}: ring centre x stays stable`,
  ).toBeLessThan(1);
  expect(
    Math.abs(actual.centerY - expected.centerY),
    `${context}: ring centre y stays stable`,
  ).toBeLessThan(1);
  expect(actual.viewBox, `${context}: map viewBox does not resize the ring`).toBe(expected.viewBox);
}

async function selectJoinedFeature(page: Page): Promise<void> {
  await page.keyboard.press("Control+f");
  await expect(page.getByTestId("find-bar")).toBeVisible();
  await page.getByTestId("find-input").fill("rev join");
  await expect(page.getByTestId("info-selection-spans")).toHaveText("2");
  await page.getByTestId("find-close").click();
  await expect(page.getByTestId("find-bar")).toHaveCount(0);
}

test("the map tab switches circle and linear, keeps the selection, and the Display checks hide layers", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.circular);
    const controls = mapControls(page);
    await expect(controls).toBeVisible();
    await expect(circularRadio(controls)).toHaveAttribute("aria-checked", "true");
    await expect(activeMap(page).locator(".veCircularView")).toBeVisible();
    await expect.poll(async () => mapLabelTexts(activeMap(page))).toEqual(MAP_LABELS_ON);

    // A joined selection has two spans; the circular map draws both arcs.
    await selectJoinedFeature(page);
    const selectionLayers = (): Locator => activeMap(page).locator(".veSelectionLayer");
    await expect.poll(async () => selectionLayers().count()).toBe(2);

    // Circular → linear: the same molecule, drawn by the fork's LinearView.
    await linearRadio(controls).click();
    await expect(activeMap(page).locator(".veLinearView")).toBeVisible();
    await expect(activeMap(page).locator(".veCircularView")).toHaveCount(0);
    await expect(activeMap(page)).toHaveAttribute("data-map-orientation", "linear");
    // The orientation is a view change: the joined selection stays and no
    // selection layer is dropped by the panel switch.
    await expect(page.getByTestId("info-selection-spans")).toHaveText("2");
    await expect.poll(async () => selectionLayers().count()).toBeGreaterThan(0);

    // Linear → circular: back to the circle with the selection intact.
    await circularRadio(controls).click();
    await expect(activeMap(page).locator(".veCircularView")).toBeVisible();
    await expect(activeMap(page)).toHaveAttribute("data-map-orientation", "circular");
    await expect(page.getByTestId("info-selection-spans")).toHaveText("2");
    await expect.poll(async () => selectionLayers().count()).toBe(2);

    // The Display menu is keyboard operable and Escape returns focus.
    const trigger = controls.getByTestId("display-menu-button");
    await trigger.focus();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByTestId("display-menu")).toBeVisible();
    await expect(page.getByTestId("display-item-enzymes")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByTestId("display-item-features")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("display-menu")).toHaveCount(0);
    await expect(trigger).toBeFocused();

    // Locations is a live check on the map's axis numbers.
    await trigger.click();
    const locations = page.getByTestId("display-item-locations");
    await expect(locations).toBeVisible();
    await expect(locations).toBeEnabled();
    await expect(locations).toHaveAttribute("data-checked", "true");
    await expect(activeMap(page).locator(".veCircularViewAxisNumber text").first()).toBeVisible();

    // Show Enzymes off: the cut-site labels go, the feature labels stay.
    await page.getByTestId("display-item-enzymes").click();
    await expect(page.getByTestId("display-menu")).toHaveCount(0);
    await expect
      .poll(async () => mapLabelTexts(activeMap(page)))
      .toEqual([...FEATURE_LABELS].sort());
    await expect(page.getByTestId("display-item-enzymes")).toHaveCount(0);

    // Show Features off too: no map labels remain.
    await trigger.click();
    await page.getByTestId("display-item-features").click();
    await expect.poll(async () => mapLabelTexts(activeMap(page))).toEqual([]);

    // Back on: both groups return, and the document itself never changed.
    await trigger.click();
    await page.getByTestId("display-item-enzymes").click();
    await trigger.click();
    await page.getByTestId("display-item-features").click();
    await expect.poll(async () => mapLabelTexts(activeMap(page))).toEqual(MAP_LABELS_ON);
    await expect(page.getByTestId("info-document-revision")).toHaveText("0");
    await expect(page.getByTestId("info-document-history")).toHaveText("");
    await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("rotating the circular map keeps the fitted scale instead of zooming while labels hide", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.denseVector);
    const map = activeMap(page);
    await expect(map.locator(".veCircularView")).toBeVisible();
    const geometry = async (): Promise<{
      readonly fit: number;
      readonly svgWidth: number;
      readonly hidden: boolean;
      readonly labelDisplay: string;
      readonly rotation: string;
    }> =>
      map.evaluate((surface) => {
        const svg = surface.querySelector<SVGSVGElement>(".circularViewSvg");
        const labels = surface.querySelector<SVGElement>(".veLabels");
        return {
          fit: Number(surface.getAttribute("data-map-fit-scale")),
          svgWidth: svg?.getBoundingClientRect().width ?? 0,
          hidden: svg?.classList.contains("veHideLabels") ?? false,
          labelDisplay: labels === null ? "" : getComputedStyle(labels).display,
          rotation: svg?.querySelector("g")?.getAttribute("style") ?? "",
        };
      });
    let previousFit = Number.NaN;
    let stableSamples = 0;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await page.waitForTimeout(100);
      const current = await geometry();
      if (current.fit > 0 && current.fit === previousFit && current.labelDisplay !== "none") {
        stableSamples += 1;
        if (stableSamples >= 2) break;
      } else {
        stableSamples = 0;
        previousFit = current.fit;
      }
    }
    const initial = await geometry();
    expect(initial.fit).toBeGreaterThan(0);
    expect(initial.labelDisplay).not.toBe("none");
    const slider = map.locator(".veRotateCircularSlider .bp3-slider");
    const box = await slider.boundingBox();
    expect(box).not.toBeNull();
    if (box === null) throw new Error("rotate slider has no box");
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width / 2, y);
    await page.mouse.down();
    for (const offset of [6, 12, 18, 24]) {
      await page.mouse.move(box.x + box.width / 2 + offset, y);
      await page.waitForTimeout(25);
    }
    await expect(map.locator(".circularViewSvg")).toHaveClass(/veHideLabels/);
    const during = await geometry();
    expect(during.hidden, "rotation hides labels through OVE's class").toBe(true);
    expect(during.labelDisplay, "labels are hidden while rotating").toBe("none");
    expect(during.rotation, "drag rotated the map").not.toBe(initial.rotation);
    expect(during.fit, "fit scale stays fixed while rotating").toBeCloseTo(initial.fit, 4);
    expect(
      Math.abs(during.svgWidth - initial.svgWidth),
      "map drawing box does not zoom during drag",
    ).toBeLessThan(1);
    await page.mouse.up();
    await expect(map.locator(".circularViewSvg")).not.toHaveClass(/veHideLabels/);
    await expect.poll(async () => (await geometry()).labelDisplay).not.toBe("none");
    const after = await geometry();
    expect(after.fit, "fit scale stays fixed after labels return").toBeCloseTo(initial.fit, 4);
    expect(
      Math.abs(after.svgWidth - initial.svgWidth),
      "map drawing box restores at the same scale",
    ).toBeLessThan(1);
    expect(after.rotation, "rotation remains applied").not.toBe(initial.rotation);
    // The wheel is the other rotate gesture; it keeps the same fitted scale.
    const svgBox = await map.locator(".circularViewSvg").boundingBox();
    if (svgBox === null) throw new Error("circular map has no box");
    await page.mouse.move(svgBox.x + svgBox.width / 2, svgBox.y + svgBox.height / 2);
    await page.mouse.wheel(60, 0);
    await expect.poll(async () => (await geometry()).rotation).not.toBe(after.rotation);
    await page.waitForTimeout(400);
    const afterWheel = await geometry();
    expect(afterWheel.fit, "fit scale stays fixed after wheel rotation").toBeCloseTo(
      initial.fit,
      4,
    );
    expect(await page.getByTestId("info-document-revision").textContent()).toBe("0");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("each split pane owns its own orientation", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.circular);
    await pane(page, "primary").getByTestId("pane-split-side-by-side").click();
    await expect(page.getByTestId("workspace-pane")).toHaveCount(2);

    const primaryControls = mapControls(pane(page, "primary"));
    const secondaryControls = mapControls(pane(page, "secondary"));
    await expect(primaryControls).toBeVisible();
    await expect(activeMap(pane(page, "primary")).locator(".veCircularView")).toBeVisible();
    await expect(activeMap(pane(page, "secondary")).locator(".veCircularView")).toBeVisible();

    // The second pane goes linear; the first pane keeps its circle.
    await linearRadio(secondaryControls).click();
    await expect(activeMap(pane(page, "secondary")).locator(".veLinearView")).toBeVisible();
    await expect(activeMap(pane(page, "primary")).locator(".veCircularView")).toBeVisible();
    await expect(linearRadio(primaryControls)).toHaveAttribute("aria-checked", "false");
    await expect(linearRadio(secondaryControls)).toHaveAttribute("aria-checked", "true");

    // And back: the panes stay independent in both directions.
    await circularRadio(secondaryControls).click();
    await expect(activeMap(pane(page, "secondary")).locator(".veCircularView")).toBeVisible();
    await expect(page.getByTestId("info-document-revision")).toHaveText("0");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("each multifile tile owns its own orientation", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.circular);
    await openFile(page, app, workspace.puc19, 2);
    await chooseMenuItem(page, "View", "Multifile Map");
    const tiles = page.getByTestId("multifile-tile");
    await expect(tiles).toHaveCount(2);
    await expect(tiles.nth(0).locator(".veCircularView")).toBeVisible();
    await expect(tiles.nth(1).locator(".veCircularView")).toBeVisible();

    await linearRadio(mapControls(tiles.nth(0))).click();
    await expect(tiles.nth(0).locator(".veLinearView")).toBeVisible();
    await expect(tiles.nth(0).locator(".veCircularView")).toHaveCount(0);
    await expect(tiles.nth(1).locator(".veCircularView")).toBeVisible();
    await expect(circularRadio(mapControls(tiles.nth(1)))).toHaveAttribute("aria-checked", "true");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("the PCR and cloning previews carry the same control", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.puc19);

    // PCR: run the documented M13 pair and drive the product preview's map.
    await chooseMenuItem(page, "Actions", "PCR…");
    const pcr = page.getByTestId("pcr-dialog");
    await expect(pcr).toBeVisible();
    await pcr.getByTestId("pcr-forward-primer").fill(PUC19_M13_FORWARD);
    await pcr.getByTestId("pcr-reverse-primer").fill(PUC19_M13_REVERSE);
    await pcr.getByTestId("pcr-run").click();
    await expect(pcr.getByTestId("pcr-product-length")).toHaveText("103 bp");
    const pcrMap = pcr.getByTestId("pcr-product-preview-canvas");
    await expect(pcrMap).toBeVisible();
    await expect(pcrMap.locator(".veLinearView")).toBeVisible();
    const pcrControls = pcr.getByTestId("pcr-product-map");
    await circularRadio(pcrControls).click();
    await expect(pcrMap.locator(".veCircularView")).toBeVisible();
    await linearRadio(pcrControls).click();
    await expect(pcrMap.locator(".veLinearView")).toBeVisible();
    // The preview has no enzyme selection, so that item is named, not faked.
    await pcrControls.getByTestId("display-menu-button").click();
    await expect(pcr.getByTestId("display-item-enzymes")).toBeDisabled();
    await expect(pcr.getByTestId("display-item-enzymes")).toContainText("no enzyme selection");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(pcr).toHaveCount(0);

    // Cloning: Gibson's circular vector opens on the restriction path, whose
    // plan is already linearized; the shared control still switches views.
    await chooseMenuItem(page, "Actions", "Gibson Assembly®");
    await page
      .getByRole("menu", { name: "Gibson Assembly®" })
      .getByRole("menuitem", { name: "Insert Fragment…", exact: true })
      .click();
    const assembly = page.getByTestId("assembly-dialog");
    await expect(assembly).toBeVisible();
    // Vector contract: inspect the prepared map explicitly.
    await assembly.getByTestId("assembly-vector-prepared-details-summary").click();
    const vectorMap = assembly.getByTestId("assembly-vector-preview-canvas");
    await expect(vectorMap).toBeVisible();
    await expect(vectorMap.locator(".veLinearView")).toBeVisible();
    await circularRadio(assembly.getByTestId("plasmid-view-controls").first()).click();
    await expect(
      assembly.getByTestId("assembly-vector-preview-canvas").locator(".veCircularView"),
    ).toBeVisible();
    await linearRadio(assembly.getByTestId("plasmid-view-controls").first()).click();
    await expect(
      assembly.getByTestId("assembly-vector-preview-canvas").locator(".veLinearView"),
    ).toBeVisible();
    // The assembly preview hides its ruler numbers for contrast, so its shared
    // Locations check is disabled with that named reason instead of drawing
    // nothing.
    const assemblyControls = assembly.getByTestId("plasmid-view-controls").first();
    await assemblyControls.getByTestId("display-menu-button").click();
    const assemblyLocations = assembly.getByTestId("display-item-locations");
    await expect(assemblyLocations).toBeDisabled();
    await expect(assemblyLocations).toContainText("ruler numbers");
    await page.keyboard.press("Escape");
    await expect(assembly.getByTestId("display-menu")).toHaveCount(0);
    await expect
      .poll(async () => {
        const revision = await page.evaluate(
          () =>
            document.querySelector('[data-testid="info-document-revision"]')?.textContent?.trim() ??
            "",
        );
        return revision;
      })
      .toBe("0");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("the workspace shares Display controls, toggles features and primers independently, and keeps view settings across steps", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.puc19, 1);
    await openFile(page, app, workspace.annotated, 2);
    await chooseMenuItem(page, "Actions", "Gibson Assembly®");
    await page
      .getByRole("menu", { name: "Gibson Assembly®" })
      .getByRole("menuitem", { name: "Insert Fragment…", exact: true })
      .click();
    const dialog = page.getByTestId("assembly-dialog");
    await expect(dialog).toBeVisible();
    const workspacePanel = dialog.getByTestId("assembly-vector-workspace");
    const canvas = dialog.getByTestId("assembly-vector-workspace-canvas");
    await expect(canvas.locator("svg").first()).toBeVisible();
    const labels = async (): Promise<readonly string[]> => {
      const texts = (await canvas.locator(".veLabelText").allTextContents())
        .map((text) => text.trim())
        .filter(Boolean);
      return [...texts].sort();
    };
    const hasLabel = async (prefix: string): Promise<boolean> =>
      (await labels()).some((label) => label.startsWith(prefix));
    await expect.poll(async () => hasLabel("rev join")).toBe(true);
    await expect.poll(async () => hasLabel("fwd p")).toBe(true);
    await expect.poll(async () => hasLabel("rev p")).toBe(true);
    await expect(workspacePanel).toHaveAttribute("data-display-style", "circular");
    await expect(workspacePanel).toHaveAttribute("data-display-features", "true");
    await expect(workspacePanel).toHaveAttribute("data-display-primers", "true");
    await expect(workspacePanel).toHaveAttribute("data-display-enzymes", "true");
    await expect(workspacePanel).toHaveAttribute("data-display-colors", "false");
    await expect(workspacePanel).toHaveAttribute("data-display-locations", "true");
    await expect(workspacePanel).toHaveAttribute("data-display-layer", "features-primers");
    const circular = workspacePanel.getByTestId("assembly-vector-workspace-display-circular");
    const horizontal = workspacePanel.getByTestId("assembly-vector-workspace-display-horizontal");
    await expect(circular).toHaveAttribute("aria-pressed", "true");

    // The vector's chosen enzyme (NdeI, one cut on the fixture) supplies the
    // workspace enzyme layer: OVE draws the real cut-site shape and label, and
    // this is only a supplied site layer, not a preparation edit.
    await expect(dialog.getByTestId("assembly-gibson-enzyme")).toHaveValue("NdeI");
    await expect.poll(async () => canvas.locator(".veCutsite").count()).toBeGreaterThan(0);
    await expect(canvas.locator("text.veCutsite")).toHaveCount(1);
    await expect(canvas.locator("text.veCutsite")).toContainText("NdeI");
    await expect.poll(async () => hasLabel("NdeI")).toBe(true);

    // The interactive surface carries OVE's real rotate and zoom controls;
    // changing them is view state, and Fit remounts back to the fitted view.
    const circularSvg = (): Locator => canvas.locator(".veCircularView .circularViewSvg").first();
    const initialViewBox = await circularSvg().getAttribute("viewBox");
    const initialRotate = await circularSvg().locator("g").first().getAttribute("style");
    expect(initialViewBox).not.toBeNull();
    expect(initialRotate).not.toBeNull();
    await expect(canvas.locator(".veRotateCircularSlider")).toHaveCount(1);
    await expect(canvas.locator(".veZoomCircularSlider")).toHaveCount(1);
    await canvas.locator('.veZoomCircularSlider span[class*="bp3-icon-plus"]').click();
    await expect.poll(async () => circularSvg().getAttribute("viewBox")).not.toBe(initialViewBox);
    const workspaceHost = canvas.locator(".assembly-workspace__host");
    const scaleBeforeRotate = await workspaceHost.getAttribute("data-workspace-fit-scale");
    expect(scaleBeforeRotate).not.toBeNull();
    const beforeArrow = await workspaceMapGeometry(canvas);
    expect(beforeArrow.labelDisplay, "zoomed map labels stay visible").not.toBe("none");
    await canvas.locator('.veRotateCircularSlider span[class*="bp3-icon-arrow-right"]').click();
    await expect
      .poll(async () => circularSvg().locator("g").first().getAttribute("style"))
      .not.toBe(initialRotate);
    await expect
      .poll(async () => workspaceHost.getAttribute("data-workspace-fit-scale"))
      .toBe(scaleBeforeRotate);
    await page.waitForTimeout(450);
    const afterArrow = await workspaceMapGeometry(canvas);
    expectWorkspaceGeometryStable(afterArrow, beforeArrow, "zoomed arrow-click workspace rotation");
    expect(afterArrow.labelDisplay, "zoomed arrow click keeps labels visible").not.toBe("none");
    await workspacePanel.getByTestId("assembly-vector-workspace-fit").click();
    await expect.poll(async () => circularSvg().getAttribute("viewBox")).toBe(initialViewBox);
    await expect
      .poll(async () => circularSvg().locator("g").first().getAttribute("style"))
      .toBe(initialRotate);

    // The prepared preview is passive: its map carries the shared typography
    // but no interactive rotate/zoom sliders.
    await dialog.getByTestId("assembly-vector-prepared-details-summary").click();
    const passivePreview = dialog.getByTestId("assembly-vector-preview-canvas");
    await expect(passivePreview).toBeVisible();
    await expect(passivePreview.locator(".veRotateCircularSlider")).toHaveCount(0);
    await expect(passivePreview.locator(".veZoomCircularSlider")).toHaveCount(0);
    await dialog.getByTestId("assembly-vector-prepared-details-summary").click();

    // A selected marker/annotation stays selected while the display controls
    // change; the toolbar must not replace the dialog's selection.
    await canvas.locator(".veLabelText", { hasText: "rev join" }).first().click();
    await expect(workspacePanel).toHaveAttribute("data-selected-kind", "range");
    // The label's whole text box is a click target, including the gap in its
    // word space; a click there selects the feature instead of falling through
    // to the map background. Click through the locator so Playwright's hit
    // target check also proves the label text itself receives the pointer,
    // not an ancestor or surrounding map chrome.
    const revJoinLabel = canvas.locator(".veLabelText", { hasText: "rev join" }).first();
    const labelGap = await revJoinLabel.evaluate((element) => {
      const text = element as SVGTextElement;
      const matrix = text.getScreenCTM();
      if (matrix === null) return null;
      const box = text.getBBox();
      const rect = text.getBoundingClientRect();
      const toPosition = (point: { readonly x: number; readonly y: number }) => ({
        x: point.x - rect.left,
        y: point.y - rect.top,
      });
      const pointAt = (tx: number, ty: number): { x: number; y: number } => {
        const point = new DOMPoint(box.x + box.width * tx, box.y + box.height * ty).matrixTransform(
          matrix,
        );
        return { x: point.x, y: point.y };
      };
      const isLabelTarget = (hit: Element): boolean => hit === text || text.contains(hit);
      for (let ix = 1; ix < 10; ix += 1) {
        for (let iy = 1; iy < 4; iy += 1) {
          const point = pointAt(ix / 10, iy / 4);
          const hit = document.elementFromPoint(point.x, point.y);
          if (hit === null) continue;
          if (!isLabelTarget(hit)) return toPosition(point);
        }
      }
      const spaceStart = text.getStartPositionOfChar(3);
      const spaceEnd = text.getEndPositionOfChar(3);
      const point = new DOMPoint(
        (spaceStart.x + spaceEnd.x) / 2,
        box.y + box.height / 2,
      ).matrixTransform(matrix);
      return toPosition(point);
    });
    expect(labelGap).not.toBeNull();
    if (labelGap !== null) await revJoinLabel.click({ position: labelGap });
    await expect(workspacePanel).toHaveAttribute("data-selected-kind", "range");
    const selectedBefore = await workspacePanel.getAttribute("data-selected-text");

    // Display is the shared keyboard menu: the first enabled item is now the
    // supplied enzyme layer, and ArrowDown/End/Home rove past the disabled
    // map translation lane. Escape closes it and returns focus to the trigger.
    const trigger = workspacePanel.getByTestId("assembly-vector-workspace-display-layers");
    await expect(trigger).toContainText("Display");
    const menu = dialog.getByTestId("assembly-vector-workspace-display-menu");
    const item = (key: string): Locator =>
      dialog.getByTestId(`assembly-vector-workspace-display-item-${key}`);
    const toggle = async (key: string): Promise<void> => {
      await trigger.click();
      await item(key).click();
    };
    const enzymesItem = item("enzymes");
    const featuresItem = item("features");
    const primersItem = item("primers");
    const translationsItem = item("translationsAndOrfs");
    const colorsItem = item("colors");
    const locationsItem = item("locations");
    await trigger.focus();
    await page.keyboard.press("ArrowDown");
    await expect(menu).toBeVisible();
    await expect(enzymesItem).toBeFocused();
    await expect(enzymesItem).toHaveAttribute("aria-checked", "true");
    await expect(translationsItem).toBeDisabled();
    await expect(translationsItem).toContainText("Sequence view");
    await page.keyboard.press("ArrowDown");
    await expect(featuresItem).toBeFocused();
    await expect(featuresItem).toHaveAttribute("aria-checked", "true");
    await expect(primersItem).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("End");
    await expect(locationsItem).toBeFocused();
    await page.keyboard.press("Home");
    await expect(enzymesItem).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(featuresItem).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(dialog).toBeVisible();

    // Show Enzymes off via the keyboard (the shared menu's Enter activation):
    // the real OVE cut-site shape and label go, while the feature layer
    // remains. Turning it back on restores the supplied NdeI site.
    await trigger.focus();
    await page.keyboard.press("ArrowDown");
    await expect(enzymesItem).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(workspacePanel).toHaveAttribute("data-display-enzymes", "false");
    await expect.poll(async () => canvas.locator(".veCutsite").count()).toBe(0);
    await expect(canvas.locator("text.veCutsite")).toHaveCount(0);
    await expect.poll(async () => hasLabel("NdeI")).toBe(false);
    await expect.poll(async () => hasLabel("rev join")).toBe(true);
    await toggle("enzymes");
    await expect(workspacePanel).toHaveAttribute("data-display-enzymes", "true");
    await expect.poll(async () => canvas.locator(".veCutsite").count()).toBeGreaterThan(0);
    await expect(canvas.locator("text.veCutsite")).toContainText("NdeI");
    await expect.poll(async () => hasLabel("NdeI")).toBe(true);

    // Show Features off: feature labels go, primer labels stay.
    await toggle("features");
    await expect(workspacePanel).toHaveAttribute("data-display-features", "false");
    await expect(workspacePanel).toHaveAttribute("data-display-primers", "true");
    await expect(workspacePanel).toHaveAttribute("data-display-layer", "primers");
    await expect.poll(async () => hasLabel("rev join")).toBe(false);
    await expect.poll(async () => hasLabel("fwd p")).toBe(true);

    // Show Primers off too: no feature or primer labels remain.
    await toggle("primers");
    await expect(workspacePanel).toHaveAttribute("data-display-features", "false");
    await expect(workspacePanel).toHaveAttribute("data-display-primers", "false");
    await expect(workspacePanel).toHaveAttribute("data-display-layer", "none");
    await expect.poll(async () => hasLabel("fwd p")).toBe(false);

    // Show Features back on: primers stay hidden (no silent reset).
    await toggle("features");
    await expect(workspacePanel).toHaveAttribute("data-display-features", "true");
    await expect(workspacePanel).toHaveAttribute("data-display-primers", "false");
    await expect(workspacePanel).toHaveAttribute("data-display-layer", "features");
    await expect.poll(async () => hasLabel("rev join")).toBe(true);
    await expect.poll(async () => hasLabel("fwd p")).toBe(false);

    await toggle("primers");
    await expect(workspacePanel).toHaveAttribute("data-display-layer", "features-primers");
    await expect.poll(async () => hasLabel("fwd p")).toBe(true);

    // Orientation changes are view-only and leave the marker selection intact.
    await horizontal.click();
    await expect(workspacePanel).toHaveAttribute("data-display-style", "horizontal");
    await expect(canvas.locator(".veLinearView")).toBeVisible();
    await expect(circular).toHaveAttribute("aria-pressed", "false");
    await expect(horizontal).toHaveAttribute("aria-pressed", "true");
    await expect(workspacePanel).toHaveAttribute("data-selected-kind", "range");
    expect(await workspacePanel.getAttribute("data-selected-text")).toBe(selectedBefore);

    // Sequence now exposes the same shared layers: enzymes draw their real
    // labels in the row, colors draw the fork's base-color paths, locations
    // toggle the axis numbers, and the translation check stays available.
    await workspacePanel.getByTestId("assembly-vector-workspace-sequence").click();
    await expect(workspacePanel).toHaveAttribute("data-view", "sequence");
    await trigger.click();
    await expect(translationsItem).toBeVisible();
    await expect(translationsItem).toBeEnabled();
    await expect(translationsItem).toHaveAttribute("aria-checked", "false");
    await expect(enzymesItem).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect.poll(async () => canvas.locator(".veCutsiteLabel").count()).toBeGreaterThan(0);
    await toggle("translationsAndOrfs");
    await expect(workspacePanel).toHaveAttribute("data-display-translations", "true");
    await expect(workspacePanel).toHaveAttribute("data-display-features", "true");
    await expect(workspacePanel).toHaveAttribute("data-display-primers", "true");
    await toggle("colors");
    await expect(workspacePanel).toHaveAttribute("data-display-colors", "true");
    await expect
      .poll(async () => canvas.locator(".rowViewTextContainer path").count())
      .toBeGreaterThan(0);
    await toggle("locations");
    await expect(workspacePanel).toHaveAttribute("data-display-locations", "false");
    await expect.poll(async () => canvas.locator("[data-tick-mark]").count()).toBe(0);
    await toggle("enzymes");
    await expect(workspacePanel).toHaveAttribute("data-display-enzymes", "false");
    await expect.poll(async () => canvas.locator(".veCutsiteLabel").count()).toBe(0);
    await toggle("enzymes");
    await expect(workspacePanel).toHaveAttribute("data-display-enzymes", "true");
    await expect.poll(async () => canvas.locator(".veCutsiteLabel").count()).toBeGreaterThan(0);
    await toggle("primers");
    await expect(workspacePanel).toHaveAttribute("data-display-primers", "false");
    await expect(workspacePanel).toHaveAttribute("data-display-translations", "true");
    await expect(workspacePanel).toHaveAttribute("data-display-colors", "true");
    await expect(workspacePanel).toHaveAttribute("data-display-locations", "false");

    // Step navigation remounts the workspace for the same source; its view,
    // orientation and layer checks survive.
    await dialog.getByTestId("assembly-tab-fragments").click();
    await expect(dialog.getByTestId("assembly-fragment-workspace")).toBeVisible();
    await dialog.getByTestId("assembly-tab-vector").click();
    const returned = dialog.getByTestId("assembly-vector-workspace");
    await expect(returned).toBeVisible();
    await expect(returned).toHaveAttribute("data-view", "sequence");
    await expect(returned).toHaveAttribute("data-display-style", "horizontal");
    await expect(returned).toHaveAttribute("data-display-features", "true");
    await expect(returned).toHaveAttribute("data-display-primers", "false");
    await expect(returned).toHaveAttribute("data-display-translations", "true");
    await expect(returned).toHaveAttribute("data-display-enzymes", "true");
    await expect(returned).toHaveAttribute("data-display-colors", "true");
    await expect(returned).toHaveAttribute("data-display-locations", "false");
    await returned.getByTestId("assembly-vector-workspace-display-layers").click();
    await expect(primersItem).toHaveAttribute("aria-checked", "false");
    await expect(translationsItem).toHaveAttribute("aria-checked", "true");
    await expect(colorsItem).toHaveAttribute("aria-checked", "true");
    await expect(locationsItem).toHaveAttribute("aria-checked", "false");
    await page.keyboard.press("Escape");

    // Switching the dialog's vector source gives the other document its own
    // defaults, and switching back restores the first source's view controls.
    const sourceSelect = dialog.getByTestId("assembly-vector-source");
    const puc19Value = await optionValueFor(dialog, "assembly-vector-source", "SYNPUC19CV");
    const annotatedValue = await optionValueFor(
      dialog,
      "assembly-vector-source",
      "annotated_preservation",
    );
    await sourceSelect.selectOption(puc19Value);
    await expect(dialog.getByTestId("assembly-vector-workspace")).toHaveAttribute(
      "data-view",
      "map",
    );
    await expect(dialog.getByTestId("assembly-vector-workspace")).toHaveAttribute(
      "data-display-style",
      "circular",
    );
    await expect(dialog.getByTestId("assembly-vector-workspace")).toHaveAttribute(
      "data-display-features",
      "true",
    );
    await expect(dialog.getByTestId("assembly-vector-workspace")).toHaveAttribute(
      "data-display-primers",
      "true",
    );
    await expect(dialog.getByTestId("assembly-vector-workspace")).toHaveAttribute(
      "data-display-translations",
      "false",
    );
    await expect(dialog.getByTestId("assembly-vector-workspace")).toHaveAttribute(
      "data-display-enzymes",
      "true",
    );
    await expect(dialog.getByTestId("assembly-vector-workspace")).toHaveAttribute(
      "data-display-colors",
      "false",
    );
    await expect(dialog.getByTestId("assembly-vector-workspace")).toHaveAttribute(
      "data-display-locations",
      "true",
    );
    await expect(dialog.getByTestId("assembly-vector-workspace")).toHaveAttribute(
      "data-display-layer",
      "features-primers",
    );
    await sourceSelect.selectOption(annotatedValue);
    await expect(dialog.getByTestId("assembly-vector-workspace")).toHaveAttribute(
      "data-view",
      "sequence",
    );
    await expect(dialog.getByTestId("assembly-vector-workspace")).toHaveAttribute(
      "data-display-style",
      "horizontal",
    );
    await expect(dialog.getByTestId("assembly-vector-workspace")).toHaveAttribute(
      "data-display-features",
      "true",
    );
    await expect(dialog.getByTestId("assembly-vector-workspace")).toHaveAttribute(
      "data-display-primers",
      "false",
    );
    await expect(dialog.getByTestId("assembly-vector-workspace")).toHaveAttribute(
      "data-display-translations",
      "true",
    );
    await expect(dialog.getByTestId("assembly-vector-workspace")).toHaveAttribute(
      "data-display-colors",
      "true",
    );
    await expect(dialog.getByTestId("assembly-vector-workspace")).toHaveAttribute(
      "data-display-locations",
      "false",
    );

    // Another document starts from its own defaults; no cross-document leak.
    await dialog.getByTestId("assembly-cancel").click();
    await expect(dialog).toHaveCount(0);
    // The view controls never edited the source document or created a product.
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await expect(page.getByTestId("info-document-revision")).toHaveText("0");
    await expect(page.getByTestId("info-document-history")).toHaveText("");
    await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
    await page.getByTestId("document-tab").filter({ hasText: "SYNPUC19CV" }).click();
    await chooseMenuItem(page, "Actions", "Gibson Assembly®");
    await page
      .getByRole("menu", { name: "Gibson Assembly®" })
      .getByRole("menuitem", { name: "Insert Fragment…", exact: true })
      .click();
    const otherDialog = page.getByTestId("assembly-dialog");
    const otherWorkspace = otherDialog.getByTestId("assembly-vector-workspace");
    await expect(otherWorkspace).toBeVisible();
    await expect(otherWorkspace).toHaveAttribute("data-view", "map");
    await expect(otherWorkspace).toHaveAttribute("data-display-style", "circular");
    await expect(otherWorkspace).toHaveAttribute("data-display-features", "true");
    await expect(otherWorkspace).toHaveAttribute("data-display-primers", "true");
    await expect(otherWorkspace).toHaveAttribute("data-display-translations", "false");
    await expect(otherWorkspace).toHaveAttribute("data-display-enzymes", "true");
    await expect(otherWorkspace).toHaveAttribute("data-display-colors", "false");
    await expect(otherWorkspace).toHaveAttribute("data-display-locations", "true");
    await expect(otherWorkspace).toHaveAttribute("data-display-layer", "features-primers");
    await expect(
      otherDialog.getByTestId("assembly-vector-workspace-display-circular"),
    ).toHaveAttribute("aria-pressed", "true");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("In-Fusion workspace circular rotation drag and wheel keep fit, drawing box and ring centre stable at default zoom", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.denseVector, 1);
    await chooseMenuItem(page, "Actions", "In-Fusion Cloning");
    await page
      .getByRole("menu", { name: "In-Fusion Cloning" })
      .getByRole("menuitem", { name: "Insert Fragment…", exact: true })
      .click();
    const dialog = page.getByTestId("assembly-dialog");
    await expect(dialog).toBeVisible();
    const canvas = dialog.getByTestId("assembly-vector-workspace-canvas");
    await expect(canvas.locator(".veCircularView")).toBeVisible();
    const initial = await stableWorkspaceMapGeometry(canvas);
    expect(initial.fit, "the workspace publishes its fitted scale").toBeGreaterThan(0);
    expect(initial.labelDisplay, "the default zoom shows map labels").not.toBe("none");

    const slider = canvas.locator(".veRotateCircularSlider .bp3-slider");
    const box = await slider.boundingBox();
    expect(box, "the workspace rotate slider has a box").not.toBeNull();
    if (box === null) throw new Error("workspace rotate slider has no box");
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width / 2, y);
    await page.mouse.down();
    for (const offset of [6, 12, 18, 24]) {
      await page.mouse.move(box.x + box.width / 2 + offset, y);
      await page.waitForTimeout(25);
    }
    await expect(canvas.locator(".circularViewSvg")).toHaveClass(/veHideLabels/);
    const during = await workspaceMapGeometry(canvas);
    expect(during.hidden, "rotation hides labels through OVE's class").toBe(true);
    expect(during.rotation, "drag rotated the workspace map").not.toBe(initial.rotation);
    expectWorkspaceGeometryStable(during, initial, "workspace drag rotation");
    await page.mouse.up();
    await expect(canvas.locator(".circularViewSvg")).not.toHaveClass(/veHideLabels/);
    await expect
      .poll(async () => (await workspaceMapGeometry(canvas)).labelDisplay)
      .not.toBe("none");
    await page.waitForTimeout(450);
    const settled = await workspaceMapGeometry(canvas);
    expectWorkspaceGeometryStable(settled, initial, "workspace drag rotation settled");
    expect(settled.rotation, "rotation remains applied after drag").not.toBe(initial.rotation);

    const svgBox = await canvas.locator(".circularViewSvg").boundingBox();
    expect(svgBox, "the workspace circular map has a box").not.toBeNull();
    if (svgBox === null) throw new Error("workspace circular map has no box");
    await page.mouse.move(svgBox.x + svgBox.width / 2, svgBox.y + svgBox.height / 2);
    await page.mouse.wheel(60, 0);
    await expect
      .poll(async () => (await workspaceMapGeometry(canvas)).rotation)
      .not.toBe(settled.rotation);
    await page.waitForTimeout(450);
    const afterWheel = await workspaceMapGeometry(canvas);
    expectWorkspaceGeometryStable(afterWheel, initial, "workspace wheel rotation");
    expect(await page.getByTestId("info-document-revision").textContent()).toBe("0");

    // A window resize during rotation is deferred until the quiet window ends,
    // then refits the now-smaller map instead of preserving a stale scale.
    const beforeResizeFit = afterWheel.fit;
    const beforeResizeBox = await canvas.boundingBox();
    expect(beforeResizeBox, "the workspace canvas has a box before resizing").not.toBeNull();
    const rotateBox = await slider.boundingBox();
    expect(rotateBox, "the workspace rotate slider has a box after resizing").not.toBeNull();
    if (rotateBox === null) throw new Error("workspace rotate slider has no box");
    const rotateY = rotateBox.y + rotateBox.height / 2;
    await page.mouse.move(rotateBox.x + rotateBox.width / 2, rotateY);
    await page.mouse.down();
    for (const offset of [8, 16]) {
      await page.mouse.move(rotateBox.x + rotateBox.width / 2 + offset, rotateY);
      await page.waitForTimeout(25);
    }
    await expect(canvas.locator(".circularViewSvg")).toHaveClass(/veHideLabels/);
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(1100, 720);
    });
    await expect.poll(async () => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(1100);
    const afterResizeBox = await canvas.boundingBox();
    expect(afterResizeBox, "the workspace canvas has a box after resizing").not.toBeNull();
    if (beforeResizeBox !== null && afterResizeBox !== null) {
      expect(afterResizeBox.width).toBeLessThan(beforeResizeBox.width);
    }
    await page.mouse.up();
    await expect(canvas.locator(".circularViewSvg")).not.toHaveClass(/veHideLabels/);
    await expect
      .poll(async () => (await workspaceMapGeometry(canvas)).labelDisplay)
      .not.toBe("none");
    await expect
      .poll(async () => (await workspaceMapGeometry(canvas)).fit, {
        message: "the deferred resize refits the workspace map after rotation settles",
      })
      .not.toBeCloseTo(beforeResizeFit, 4);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("an empty workspace enzyme selection names its reason and draws no sites", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.linear, 1);
    await chooseMenuItem(page, "Actions", "Gibson Assembly®");
    await page
      .getByRole("menu", { name: "Gibson Assembly®" })
      .getByRole("menuitem", { name: "Insert Fragment…", exact: true })
      .click();
    const dialog = page.getByTestId("assembly-dialog");
    const workspacePanel = dialog.getByTestId("assembly-vector-workspace");
    const canvas = dialog.getByTestId("assembly-vector-workspace-canvas");
    await expect(canvas.locator(".veLinearView")).toBeVisible();
    await expect(workspacePanel).toHaveAttribute("data-display-style", "horizontal");
    await expect(workspacePanel).toHaveAttribute("data-display-enzymes", "true");
    // The linear vector selects no enzyme, so no cut-site layer exists.
    await expect(canvas.locator(".veCutsite")).toHaveCount(0);
    await expect(canvas.locator("text.veCutsite")).toHaveCount(0);
    const trigger = workspacePanel.getByTestId("assembly-vector-workspace-display-layers");
    await trigger.click();
    const enzymesItem = dialog.getByTestId("assembly-vector-workspace-display-item-enzymes");
    await expect(enzymesItem).toBeDisabled();
    await expect(enzymesItem).toContainText(
      "choose the enzyme that linearises the vector to list its cut sites",
    );
    await expect(dialog.getByTestId("assembly-vector-workspace-display-item-colors")).toBeEnabled();
    await page.keyboard.press("Escape");
    // Keyboard navigation skips the disabled enzyme item and lands on features.
    await trigger.focus();
    await page.keyboard.press("ArrowDown");
    await expect(
      dialog.getByTestId("assembly-vector-workspace-display-item-features"),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("info-document-revision")).toHaveText("0");
    await expect(page.getByTestId("info-document-history")).toHaveText("");
    await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("the workspace sequence toggles its real colors, locations and translation layers", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    const translationFixture = path.join(workspace.root, "vf06a_translation.sdna");
    writeTranslationFixture(translationFixture);
    await openFile(page, app, translationFixture, 1);
    await chooseMenuItem(page, "Actions", "Gibson Assembly®");
    await page
      .getByRole("menu", { name: "Gibson Assembly®" })
      .getByRole("menuitem", { name: "Insert Fragment…", exact: true })
      .click();
    const dialog = page.getByTestId("assembly-dialog");
    const workspacePanel = dialog.getByTestId("assembly-vector-workspace");
    const canvas = dialog.getByTestId("assembly-vector-workspace-canvas");
    await expect(canvas.locator("svg").first()).toBeVisible();
    await workspacePanel.getByTestId("assembly-vector-workspace-sequence").click();
    await expect(workspacePanel).toHaveAttribute("data-view", "sequence");
    await expect(workspacePanel).toHaveAttribute("data-display-translations", "false");
    await expect(workspacePanel).toHaveAttribute("data-display-colors", "false");
    await expect(workspacePanel).toHaveAttribute("data-display-locations", "true");
    await expect(canvas.locator(".translationLayer")).toHaveCount(0);
    await expect(canvas.locator(".rowViewTextContainer path")).toHaveCount(0);
    await expect.poll(async () => canvas.locator("[data-tick-mark]").count()).toBeGreaterThan(0);

    const trigger = workspacePanel.getByTestId("assembly-vector-workspace-display-layers");
    const item = (key: string): Locator =>
      dialog.getByTestId(`assembly-vector-workspace-display-item-${key}`);
    const toggle = async (key: string): Promise<void> => {
      await trigger.click();
      await item(key).click();
    };

    await toggle("translationsAndOrfs");
    await expect(workspacePanel).toHaveAttribute("data-display-translations", "true");
    await expect.poll(async () => canvas.locator(".translationLayer").count()).toBeGreaterThan(0);
    await expect(workspacePanel).toHaveAttribute("data-display-colors", "false");
    await expect(workspacePanel).toHaveAttribute("data-display-locations", "true");

    await toggle("colors");
    await expect(workspacePanel).toHaveAttribute("data-display-colors", "true");
    await expect
      .poll(async () => canvas.locator(".rowViewTextContainer path").count())
      .toBeGreaterThan(0);
    await expect.poll(async () => canvas.locator(".translationLayer").count()).toBeGreaterThan(0);

    await toggle("locations");
    await expect(workspacePanel).toHaveAttribute("data-display-locations", "false");
    await expect.poll(async () => canvas.locator("[data-tick-mark]").count()).toBe(0);
    await expect(workspacePanel).toHaveAttribute("data-display-translations", "true");
    await expect(workspacePanel).toHaveAttribute("data-display-colors", "true");

    await toggle("translationsAndOrfs");
    await expect(workspacePanel).toHaveAttribute("data-display-translations", "false");
    await expect.poll(async () => canvas.locator(".translationLayer").count()).toBe(0);
    await expect(workspacePanel).toHaveAttribute("data-display-colors", "true");
    await expect
      .poll(async () => canvas.locator(".rowViewTextContainer path").count())
      .toBeGreaterThan(0);

    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await expect(page.getByTestId("info-document-revision")).toHaveText("0");
    await expect(page.getByTestId("info-document-history")).toHaveText("");
    await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
