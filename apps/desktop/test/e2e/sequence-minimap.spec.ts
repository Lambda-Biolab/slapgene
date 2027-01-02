import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
 * C1 sequence overview strip.
 *
 * The linear overview under the Sequence view is a read-only OVE map with the
 * document's features and primers. Its two blocks are the residue range the
 * sequence row box shows and the core selection; the numbers come from the
 * adapter's visible-range seam, so the test scrolls the real row view and
 * asserts the drawn range moved rather than trusting a pixel guess.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "c1-sequence-minimap-e2e";
const CIRCULAR_FIXTURE = path.resolve(
  __dirname,
  "../../../../tests/ove/fixtures/synthetic_dense_vector.dna",
);
const FEATURE_NAME = "mEGFP";

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly source: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-c1-"));
  const source = path.join(root, "circular.dna");
  copyFileSync(CIRCULAR_FIXTURE, source);
  return { root, userDataDir: path.join(root, "user-data"), source };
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

async function openFile(page: Page, app: ElectronApplication, target: string): Promise<void> {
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
  await expect(page.getByTestId("document-tab")).toHaveCount(1);
}

interface MiniMapFacts {
  readonly viewportStart: number;
  readonly viewportEnd: number;
  readonly viewportBases: number;
  readonly selectionSpans: number;
}

async function miniMapFacts(page: Page): Promise<MiniMapFacts> {
  const wrapper = page.getByTestId("sequence-minimap-map");
  return {
    viewportStart: Number(await wrapper.getAttribute("data-viewport-start")),
    viewportEnd: Number(await wrapper.getAttribute("data-viewport-end")),
    viewportBases: Number(await wrapper.getAttribute("data-viewport-bases")),
    selectionSpans: Number(await wrapper.getAttribute("data-selection-spans")),
  };
}

test("the sequence overview follows the row scroll and the core selection", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.source);
    await page
      .getByRole("tablist", { name: "Document views" })
      .getByRole("tab", { name: "Sequence", exact: true })
      .click();
    await expect(page.getByTestId("sequence-minimap")).toBeVisible();
    // The strip is the linear map, not a circle, and it paints the document's
    // features as context beside the viewport.
    await expect(page.getByTestId("sequence-minimap-map-canvas")).toHaveAttribute(
      "data-preview-orientation",
      "linear",
    );
    await expect(page.getByTestId("sequence-minimap-map").locator(".veLinearView")).toBeVisible();
    await expect(page.getByTestId("sequence-minimap-map")).toContainText("SEC13");

    // The row box shows part of the molecule, not all of it, and the viewport
    // pass is a real layer on the ring.
    await expect.poll(async () => (await miniMapFacts(page)).viewportBases).toBeGreaterThan(0);
    const initial = await miniMapFacts(page);
    expect(initial.viewportStart).toBe(0);
    expect(initial.viewportEnd).toBeGreaterThan(0);
    expect(initial.viewportEnd).toBeLessThan(7235);
    expect(initial.selectionSpans).toBe(0);
    await expect
      .poll(async () =>
        page.locator('[data-testid="sequence-minimap-map"] .sequence-minimap__viewport').count(),
      )
      .toBeGreaterThan(0);

    // Leaving the Sequence view hides the overview but keeps its read-only
    // surface mounted, so returning does not rebuild OVE from the snapshot.
    await page
      .getByTestId("sequence-minimap-map")
      .locator(".veLinearView")
      .evaluate((element) => {
        (window as unknown as { __minimapLinearView?: Element }).__minimapLinearView = element;
      });
    await page
      .getByRole("tablist", { name: "Document views" })
      .getByRole("tab", { name: "Map", exact: true })
      .click();
    await expect(page.locator('.ove-surface--active[data-panel="map"]')).toBeVisible();
    await expect(page.getByTestId("sequence-minimap")).toHaveCount(1);
    await expect(page.getByTestId("sequence-minimap")).toBeHidden();
    await page
      .getByRole("tablist", { name: "Document views" })
      .getByRole("tab", { name: "Sequence", exact: true })
      .click();
    await expect(page.getByTestId("sequence-minimap")).toBeVisible();
    const preserved = await page.evaluate(() => {
      const retained = (window as unknown as { __minimapLinearView?: Element }).__minimapLinearView;
      return (
        retained !== undefined &&
        retained === document.querySelector('[data-testid="sequence-minimap-map"] .veLinearView')
      );
    });
    expect(preserved, "the overview's read-only OVE view survives Map <-> Sequence").toBe(true);

    // Scrolling the real row view moves the viewport block on the ring.
    await page
      .locator('.ove-surface--active[data-panel="sequence"] .veRowView')
      .evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
    await expect
      .poll(async () => (await miniMapFacts(page)).viewportStart)
      .toBeGreaterThan(initial.viewportStart);
    const scrolled = await miniMapFacts(page);
    expect(scrolled.viewportEnd).toBeGreaterThan(initial.viewportEnd);
    expect(scrolled.viewportBases).toBeGreaterThan(0);

    // Clicking a feature in the overview selects its segments and scrolls the
    // sequence row back to it; the plasmid map carries the same selection.
    // The overview suppresses OVE's external label rows and draws readable
    // labels in an overlay over each bar; the bar itself carries the stable id.
    const sec13Id = await page
      .getByTestId("sequence-minimap-feature-item")
      .filter({ hasText: "SEC13" })
      .first()
      .getAttribute("data-feature-id");
    if (sec13Id === null) throw new Error("the SEC13 feature is not disclosed");
    // Multi-location features render a thin connector annotation plus one
    // annotation per location, all carrying the same stable id. Click the
    // painted location bar with the largest visible box, not the connector.
    const featureBars = page.getByTestId("sequence-minimap-map").locator(`[data-id="${sec13Id}"]`);
    const barIndex = await featureBars.evaluateAll((nodes) => {
      let best = 0;
      let bestArea = -1;
      nodes.forEach((node, index) => {
        const box = node.getBoundingClientRect();
        const area = box.width * box.height;
        if (area > bestArea) {
          bestArea = area;
          best = index;
        }
      });
      return best;
    });
    await featureBars.nth(barIndex).click();
    await expect
      .poll(async () => (await miniMapFacts(page)).viewportStart)
      .toBeLessThan(scrolled.viewportStart);
    await expect(page.getByTestId("info-selection-spans")).not.toHaveText("0");
    await expect.poll(async () => (await miniMapFacts(page)).selectionSpans).toBeGreaterThan(0);
    // The same selection reaches the plasmid map, which is mounted beside the
    // sequence even while the Sequence view is active.
    await expect
      .poll(async () => page.locator('[data-testid="ove-surface-map"] .veSelectionLayer').count())
      .toBeGreaterThan(0);

    // A click in a gap is a region seek: one base is selected and the row moves
    // near the start of the molecule.
    const canvasBox = await page.getByTestId("sequence-minimap-map-canvas").boundingBox();
    if (canvasBox === null) throw new Error("the overview canvas has no box");
    await page.mouse.click(
      canvasBox.x + canvasBox.width * 0.02,
      canvasBox.y + canvasBox.height - 8,
    );
    await expect.poll(async () => (await miniMapFacts(page)).viewportStart).toBeLessThan(300);
    await expect(page.getByTestId("info-selection-spans")).toHaveText("1");

    // The active match is the core selection, so the accent block appears too.
    await page.keyboard.press("Control+f");
    await expect(page.getByTestId("find-bar")).toBeVisible();
    await page.getByTestId("find-input").fill(FEATURE_NAME);
    await expect(page.getByTestId("find-count")).not.toHaveText("No matches");
    await expect.poll(async () => (await miniMapFacts(page)).selectionSpans).toBeGreaterThan(0);
    await expect
      .poll(async () =>
        page.locator('[data-testid="sequence-minimap-map"] .sequence-minimap__selection').count(),
      )
      .toBeGreaterThan(0);
    await page.getByTestId("find-close").click();
    await expect(page.getByTestId("find-bar")).toHaveCount(0);

    // Closing the bar clears the match layers but not the core selection, so
    // the accent block stays and the document is unchanged.
    expect((await miniMapFacts(page)).selectionSpans).toBeGreaterThan(0);
    expect(await page.getByTestId("info-document-revision").textContent()).toBe("0");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

/** A synthetic dense linear-overview document: long, clustered, overlapping features. */
function denseGenbank(): string {
  const residues = "ACGT".repeat(900);
  const features = [
    { type: "misc_feature", start: 1, end: 260, label: "UnbrokenDenseFeatureLabelWithoutSpaces" },
    { type: "misc_feature", start: 1, end: 180, label: "tsPurple-DET-F" },
    { type: "misc_feature", start: 6, end: 220, label: "M13-F" },
    { type: "misc_feature", start: 12, end: 240, label: "pIDM-PROM-DET-F" },
    { type: "misc_feature", start: 18, end: 260, label: "DensePromoterVariantOne" },
    { type: "misc_feature", start: 24, end: 280, label: "DensePromoterVariantTwo" },
    { type: "misc_feature", start: 30, end: 290, label: "DenseTerminatorVariantOne" },
    { type: "misc_feature", start: 36, end: 300, label: "DenseTerminatorVariantTwo" },
    { type: "misc_feature", start: 42, end: 290, label: "DenseMarkerVariantOne" },
    { type: "misc_feature", start: 48, end: 280, label: "DenseMarkerVariantTwo" },
    { type: "misc_feature", start: 54, end: 270, label: "DenseReporterVariantOne" },
    { type: "misc_feature", start: 60, end: 260, label: "DenseReporterVariantTwo" },
    { type: "misc_feature", start: 66, end: 250, label: "DenseEnzymeVariantOne" },
    { type: "misc_feature", start: 72, end: 240, label: "DenseEnzymeVariantTwo" },
    { type: "misc_feature", start: 78, end: 230, label: "DenseTagVariantOne" },
    { type: "misc_feature", start: 84, end: 220, label: "DenseTagVariantTwo" },
    { type: "misc_feature", start: 1500, end: 2400, label: "DENSE_TARGET_FEATURE" },
  ];
  const featureLines = features.flatMap((feature) => [
    `     ${feature.type.padEnd(16)}${String(feature.start)}..${String(feature.end)}`,
    `                     /label="${feature.label}"`,
  ]);
  const origin: string[] = [];
  for (let index = 0; index < residues.length; index += 60) {
    origin.push(
      `${String(index + 1).padStart(9)} ${residues.slice(index, index + 60).toLowerCase()}`,
    );
  }
  return [
    `LOCUS       DENSE_OVERVIEW        ${String(residues.length).padStart(11)} bp    DNA     circular SYN 19-DEC-2026`,
    "DEFINITION  Synthetic dense sequence overview fixture.",
    "FEATURES             Location/Qualifiers",
    ...featureLines,
    "ORIGIN",
    ...origin,
    "//",
    "",
  ].join("\n");
}

function createDenseWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-c1-dense-"));
  const source = path.join(root, "dense.gb");
  writeFileSync(source, denseGenbank(), "utf8");
  return { root, userDataDir: path.join(root, "user-data"), source };
}

const STRESS_FEATURES: readonly { readonly location: string; readonly label: string }[] = [
  { location: "1..400", label: "VeryLongUnbrokenStressFeatureLabelThatCannotBreakAcrossTheRow" },
  { location: "1..400", label: "DuplicateStressName" },
  { location: "1..400", label: "DuplicateStressName" },
  { location: "51..350", label: "Nested Forward" },
  { location: "complement(101..300)", label: "Nested Reverse" },
  { location: "121..280", label: "Nested C" },
  { location: "complement(141..260)", label: "Nested D" },
  { location: "161..240", label: "Nested E" },
  { location: "181..220", label: "Nested F" },
  { location: "201..210", label: "Tiny Nested G" },
  { location: "1..400", label: "DuplicateStressName" },
  { location: "402..700", label: "Disjoint One" },
  { location: "402..700", label: "Disjoint Coincident" },
  { location: "751..1000", label: "Disjoint Two" },
  { location: "1051..1300", label: "Disjoint Three" },
  { location: "complement(1501..1800)", label: "Reverse Tail" },
  { location: "1501..1800", label: "DuplicateForwardName" },
  { location: "1551..1750", label: "DuplicateForwardName" },
  { location: "1901..2200", label: "Nested Cluster A" },
  { location: "1951..2250", label: "Nested Cluster B" },
  { location: "complement(2001..2300)", label: "Nested Cluster C" },
  { location: "2051..2350", label: "Nested Cluster D" },
  { location: "2101..2400", label: "Nested Cluster E" },
  { location: "2151..2450", label: "Nested Cluster F" },
  { location: "2201..2500", label: "Nested Cluster G" },
  { location: "join(3551..3600,1..50)", label: "Origin Wrap Stress Feature" },
  { location: "join(2651..2700,2901..2950)", label: "Joined Stress Feature" },
  { location: "3201..3400", label: "Terminal A" },
  { location: "complement(3251..3450)", label: "Terminal B" },
  { location: "3351..3550", label: "AnotherVeryLongUnbrokenStressFeatureLabelWithoutBreaks" },
];

/** 30 features: nested, coincident, duplicate-name, reverse, joined and wrap intervals. */
function stressGenbank(): string {
  const residues = "ACGT".repeat(900);
  const featureLines = STRESS_FEATURES.flatMap((entry) => [
    `     misc_feature    ${entry.location}`,
    `                     /label="${entry.label}"`,
  ]);
  const origin: string[] = [];
  for (let index = 0; index < residues.length; index += 60) {
    origin.push(
      `${String(index + 1).padStart(9)} ${residues.slice(index, index + 60).toLowerCase()}`,
    );
  }
  return [
    `LOCUS       STRESS_OVERVIEW        ${String(residues.length).padStart(11)} bp    DNA     circular SYN 19-DEC-2026`,
    "DEFINITION  Synthetic 30-feature stress overview fixture.",
    "FEATURES             Location/Qualifiers",
    ...featureLines,
    "ORIGIN",
    ...origin,
    "//",
    "",
  ].join("\n");
}

function createStressWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-c1-stress-"));
  const source = path.join(root, "stress.gb");
  writeFileSync(source, stressGenbank(), "utf8");
  return { root, userDataDir: path.join(root, "user-data"), source };
}

interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface OverviewGeometry {
  readonly canvas: Rect;
  readonly linear: Rect;
  readonly axis: Rect;
  readonly externalLabelRows: number;
  readonly visibleFeatureBars: number;
  readonly visibleFeatureLanes: readonly number[];
  readonly labels: readonly {
    readonly text: string;
    readonly fontSize: number;
    readonly rect: Rect;
  }[];
}

async function readOverviewGeometry(page: Page): Promise<OverviewGeometry> {
  return page.getByTestId("sequence-minimap").evaluate((root) => {
    const rectOf = (element: Element): Rect => {
      const rect = element.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    };
    const intersect = (left: Rect, right: Rect): Rect => {
      const x = Math.max(left.x, right.x);
      const y = Math.max(left.y, right.y);
      const maxX = Math.min(left.x + left.width, right.x + right.width);
      const maxY = Math.min(left.y + left.height, right.y + right.height);
      return { x, y, width: Math.max(0, maxX - x), height: Math.max(0, maxY - y) };
    };
    const visibleRect = (element: Element): Rect => {
      let visible = rectOf(element);
      let ancestor = element.parentElement;
      while (ancestor !== null) {
        const style = getComputedStyle(ancestor);
        if (style.overflowX !== "visible" || style.overflowY !== "visible") {
          visible = intersect(visible, rectOf(ancestor));
        }
        ancestor = ancestor.parentElement;
      }
      return visible;
    };

    const canvas = root.querySelector(".static-map-preview__canvas");
    const linear = root.querySelector(".veLinearView");
    const axis = root.querySelector(".veRowViewAxis");
    if (canvas === null || linear === null || axis === null) {
      throw new Error("the overview linear map or axis is missing");
    }
    const labels = [...root.querySelectorAll(".sequence-minimap__bar-label")].flatMap((element) => {
      const text = (element.textContent ?? "").trim();
      if (text.length === 0) return [];
      const visible = visibleRect(element);
      if (visible.width <= 1 || visible.height <= 1) return [];
      return [
        {
          text,
          fontSize: Number.parseFloat(getComputedStyle(element).fontSize),
          rect: visible,
        },
      ];
    });
    const visibleBars = [
      ...root.querySelectorAll(".veRowViewFeaturesContainer .veRowViewAnnotationPosition"),
    ].filter((element) => {
      const visible = visibleRect(element);
      return visible.width > 1 && visible.height > 1;
    });
    const visibleFeatureLanes = [
      ...new Set(
        visibleBars.map((element) => Number(element.getAttribute("data-y-offset") ?? "0")),
      ),
    ].sort((left, right) => left - right);
    return {
      canvas: rectOf(canvas),
      linear: rectOf(linear),
      axis: rectOf(axis),
      externalLabelRows: root.querySelectorAll(".veRowViewLabelsContainer").length,
      visibleFeatureBars: visibleBars.length,
      visibleFeatureLanes,
      labels,
    };
  });
}

/**
 * Read the rendered overview geometry after the surface height and the
 * rAF-measured label overlay have settled. A resize can leave the previous
 * frame's label geometry visible for one animation frame; wait for two
 * consecutive identical measurements before asserting so a persistent defect
 * is still reported against the final layout.
 */
async function overviewGeometry(page: Page): Promise<OverviewGeometry> {
  await expect
    .poll(async () =>
      Number(await page.getByTestId("sequence-minimap-map").getAttribute("data-bar-labels")),
    )
    .toBeGreaterThan(0);
  let previous = await readOverviewGeometry(page);
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => {
            resolve();
          });
        }),
    );
    const next = await readOverviewGeometry(page);
    if (JSON.stringify(next) === JSON.stringify(previous)) return next;
    previous = next;
  }
  return previous;
}

function expectOverviewReadable(
  geometry: OverviewGeometry,
  label: string,
  maxCanvasHeight = 192,
): void {
  expect(geometry.externalLabelRows, `${label}: external label rows`).toBe(0);
  expect(geometry.visibleFeatureBars, `${label}: visible feature bars`).toBeGreaterThanOrEqual(4);
  expect(
    geometry.visibleFeatureLanes.length,
    `${label}: visible feature lanes`,
  ).toBeGreaterThanOrEqual(4);
  expect(geometry.labels.length, `${label}: visible labels`).toBeGreaterThan(0);
  expect(geometry.visibleFeatureLanes, `${label}: lane offsets`).toEqual(
    Array.from({ length: geometry.visibleFeatureLanes.length }, (_, index) => index),
  );
  expect(geometry.axis.width, `${label}: axis width`).toBeGreaterThan(100);
  expect(geometry.axis.height, `${label}: axis height`).toBeGreaterThanOrEqual(10);
  expect(geometry.axis.y, `${label}: axis top`).toBeGreaterThanOrEqual(geometry.linear.y - 1);
  expect(geometry.axis.y + geometry.axis.height, `${label}: axis bottom`).toBeLessThanOrEqual(
    geometry.linear.y + geometry.linear.height + 1,
  );
  expect(geometry.linear.y + geometry.linear.height, `${label}: linear bottom`).toBeLessThanOrEqual(
    geometry.canvas.y + geometry.canvas.height + 1,
  );
  expect(geometry.canvas.height, `${label}: overview footprint`).toBeLessThanOrEqual(
    maxCanvasHeight,
  );

  for (const entry of geometry.labels) {
    const box = entry.rect;
    expect(entry.fontSize, `${label}: ${entry.text} readable size`).toBeGreaterThanOrEqual(10);
    expect(box.x, `${label}: ${entry.text} left`).toBeGreaterThanOrEqual(geometry.canvas.x - 1);
    expect(box.x + box.width, `${label}: ${entry.text} right`).toBeLessThanOrEqual(
      geometry.canvas.x + geometry.canvas.width + 1,
    );
    expect(box.y, `${label}: ${entry.text} top`).toBeGreaterThanOrEqual(geometry.linear.y - 1);
    expect(box.y + box.height, `${label}: ${entry.text} bottom`).toBeLessThanOrEqual(
      geometry.axis.y + 1,
    );
  }
  for (let leftIndex = 0; leftIndex < geometry.labels.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < geometry.labels.length; rightIndex += 1) {
      const left = geometry.labels[leftIndex];
      const right = geometry.labels[rightIndex];
      if (left === undefined || right === undefined) continue;
      const overlapX =
        Math.min(left.rect.x + left.rect.width, right.rect.x + right.rect.width) -
        Math.max(left.rect.x, right.rect.x);
      const overlapY =
        Math.min(left.rect.y + left.rect.height, right.rect.y + right.rect.height) -
        Math.max(left.rect.y, right.rect.y);
      expect(
        overlapX > 1 && overlapY > 1,
        `${label}: labels ${left.text} and ${right.text} overlap`,
      ).toBe(false);
    }
  }
}

async function resizeWindow(
  app: ElectronApplication,
  page: Page,
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  await app.evaluate(({ BrowserWindow }, next) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(next.width, next.height);
  }, size);
  await expect.poll(async () => page.evaluate(() => window.innerWidth)).toBe(size.width);
  await expect.poll(async () => page.evaluate(() => window.innerHeight)).toBe(size.height);
}

async function expectListFitsWidth(page: Page, label: string): Promise<void> {
  const facts = await page.getByTestId("sequence-minimap").evaluate((root) => {
    const list = root.querySelector<HTMLElement>(".sequence-minimap__list");
    const section = root as HTMLElement;
    return {
      sectionOverflow: section.scrollWidth - section.clientWidth,
      listOverflow:
        list === null || list.clientWidth === 0 ? 0 : list.scrollWidth - list.clientWidth,
    };
  });
  expect(facts.sectionOverflow, `${label}: overview horizontal overflow`).toBeLessThanOrEqual(1);
  expect(facts.listOverflow, `${label}: annotation list horizontal overflow`).toBeLessThanOrEqual(
    1,
  );
}

async function expectListedFeature(page: Page, featureId: string, label: string): Promise<void> {
  const section = page.getByTestId("sequence-minimap");
  const item = page.locator(
    `[data-testid="sequence-minimap-feature-item"][data-feature-id="${featureId}"]`,
  );
  await expect(item, `${label}: ${featureId} is listed once`).toHaveCount(1);
  await item.scrollIntoViewIfNeeded();
  await item.focus();
  await page.keyboard.press("Enter");
  await expect(section).toHaveAttribute("data-selected-feature", featureId);
  await expect(item).toHaveAttribute("aria-current", "true");
  await expect(page.getByTestId("sequence-minimap-selected")).toHaveAttribute(
    "data-feature-id",
    featureId,
  );
}

/** Main Sequence row labels stay inside their row and carry full identity. */
async function expectSequenceLabelsContained(
  page: Page,
  label: string,
  expectedLongName: string,
): Promise<void> {
  const surface = page.locator('.ove-surface--active[data-panel="sequence"]');
  const labels = surface.locator(".veRowViewLabelsContainer .veLabelText:not(.veCutsiteLabel)");
  // The virtualized row view reveals a newly selected feature on a later
  // animation frame; wait until the expected row (and therefore its label
  // container) is mounted before measuring the visible label boxes.
  await expect
    .poll(
      async () =>
        labels.evaluateAll(
          (nodes, expected) =>
            nodes.some((node) => (node.getAttribute("title") ?? "").includes(expected)),
          expectedLongName,
        ),
      { timeout: 10_000 },
    )
    .toBe(true);
  await expect
    .poll(async () => labels.first().getAttribute("tabindex"), { timeout: 10_000 })
    .toBe("0");
  const facts = await labels.evaluateAll((nodes) =>
    nodes.map((node) => {
      const rect = node.getBoundingClientRect();
      const row = node.closest(".veRowItem")?.getBoundingClientRect() ?? null;
      const style = getComputedStyle(node);
      return {
        text: (node.textContent ?? "").trim(),
        title: node.getAttribute("title") ?? "",
        ariaLabel: node.getAttribute("aria-label") ?? "",
        tabIndex: node.getAttribute("tabindex"),
        className: node.getAttribute("class") ?? "",
        whiteSpace: style.whiteSpace,
        textOverflow: style.textOverflow,
        fontSize: Number.parseFloat(style.fontSize),
        rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
        row:
          row === null
            ? null
            : {
                left: row.left,
                right: row.right,
                top: row.top,
                bottom: row.bottom,
              },
      };
    }),
  );
  expect(facts.length, `${label}: visible sequence row labels`).toBeGreaterThan(0);
  for (const fact of facts) {
    expect(fact.text.length, `${label}: label text`).toBeGreaterThan(0);
    expect(
      fact.className.split(/\s+/u),
      `${label}: ${fact.text} has no literal undefined class`,
    ).not.toContain("undefined");
    expect(fact.tabIndex, `${label}: ${fact.text} is focusable`).toBe("0");
    expect(fact.ariaLabel, `${label}: ${fact.text} has accessible name`).toBe(fact.title.trim());
    expect(fact.ariaLabel.length, `${label}: ${fact.text} full title`).toBeGreaterThan(0);
    expect(fact.textOverflow, `${label}: ${fact.text} ellipsis`).toBe("ellipsis");
    expect(fact.fontSize, `${label}: ${fact.text} readable size`).toBeGreaterThanOrEqual(10);
    if (fact.row !== null) {
      expect(fact.rect.left, `${label}: ${fact.text} left`).toBeGreaterThanOrEqual(
        fact.row.left - 1,
      );
      expect(fact.rect.right, `${label}: ${fact.text} right`).toBeLessThanOrEqual(
        fact.row.right + 1,
      );
      expect(fact.rect.top, `${label}: ${fact.text} top`).toBeGreaterThanOrEqual(fact.row.top - 1);
      expect(fact.rect.bottom, `${label}: ${fact.text} bottom`).toBeLessThanOrEqual(
        fact.row.bottom + 1,
      );
    }
  }
  for (let leftIndex = 0; leftIndex < facts.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < facts.length; rightIndex += 1) {
      const left = facts[leftIndex];
      const right = facts[rightIndex];
      if (left === undefined || right === undefined) continue;
      const overlapX =
        Math.min(left.rect.right, right.rect.right) - Math.max(left.rect.left, right.rect.left);
      const overlapY =
        Math.min(left.rect.bottom, right.rect.bottom) - Math.max(left.rect.top, right.rect.top);
      expect(
        overlapX > 1 && overlapY > 1,
        `${label}: sequence labels ${left.text} and ${right.text} collide`,
      ).toBe(false);
    }
  }
  const longIndex = facts.findIndex((fact) => fact.title.includes(expectedLongName));
  expect(longIndex, `${label}: long unbroken feature label present`).toBeGreaterThanOrEqual(0);
  const longLabel = labels.nth(longIndex);
  // Establish keyboard focus modality so :focus-visible matches the ring rule;
  // a purely programmatic focus after pointer-only interaction is exempt from
  // the shell's pointer-focus ring suppression.
  await page.keyboard.press("Tab");
  await longLabel.focus({ preventScroll: true });
  await expect(longLabel).toBeFocused();
  const focused = await longLabel.evaluate((node) => {
    const style = getComputedStyle(node);
    return {
      whiteSpace: style.whiteSpace,
      overflowWrap: style.overflowWrap,
      outlineStyle: style.outlineStyle,
    };
  });
  expect(focused.whiteSpace, `${label}: focused label wraps its full name`).toBe("normal");
  expect(focused.overflowWrap, `${label}: focused unbroken label wraps`).toBe("anywhere");
  expect(focused.outlineStyle, `${label}: focused label outline`).not.toBe("none");

  const visibleInternal = await surface
    .locator(".veRowViewFeaturesContainer text.veLabelText")
    .evaluateAll((nodes) =>
      nodes.filter((node) => {
        const style = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        return (
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          rect.width > 0 &&
          rect.height > 0
        );
      }),
    );
  expect(
    visibleInternal.length,
    `${label}: no duplicate internal feature labels beside the external row labels`,
  ).toBe(0);
}

test("a dense feature overview keeps the linear map and axis visible and seekable", async () => {
  const workspace = createDenseWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.source);
    await page
      .getByRole("tablist", { name: "Document views" })
      .getByRole("tab", { name: "Sequence", exact: true })
      .click();
    const section = page.getByTestId("sequence-minimap");
    await expect(section).toBeVisible();
    await expect(page.getByTestId("sequence-minimap-map")).toHaveAttribute(
      "data-label-groups",
      "0",
    );
    await expect(section).toHaveAttribute("data-feature-count", "17");
    await expect(section).toHaveAttribute("data-feature-lanes", "16");
    await expect(section).toHaveAttribute("data-lanes-overflow", "true");
    await expect(page.getByTestId("sequence-minimap-summary")).toContainText("17 features");
    const initialVisibleLanes = Number(await section.getAttribute("data-visible-feature-lanes"));
    expect(initialVisibleLanes).toBeGreaterThanOrEqual(4);
    expect(initialVisibleLanes).toBeLessThanOrEqual(11);
    await expect(section).toContainText(
      `showing ${String(initialVisibleLanes)} of 16 feature lanes`,
    );
    const disclosure = page.getByTestId("sequence-minimap-disclosure");
    const list = page.getByTestId("sequence-minimap-list");
    await expect(disclosure.locator("summary")).toContainText("All annotations (17 features)");
    await expect(list).toBeHidden();
    await disclosure.locator("summary").focus();
    await page.keyboard.press("Enter");
    await expect(list).toBeVisible();
    await expect(list.getByTestId("sequence-minimap-feature-item")).toHaveCount(17);
    for (let index = 1; index <= 17; index += 1) {
      await expect(
        list.locator(`[data-feature-id="genbank:feature:${String(index)}"]`),
      ).toHaveCount(1);
    }
    await expect.poll(async () => (await miniMapFacts(page)).viewportBases).toBeGreaterThan(0);
    await expect
      .poll(async () =>
        page.locator('[data-testid="sequence-minimap-map"] .sequence-minimap__viewport').count(),
      )
      .toBeGreaterThan(0);

    await resizeWindow(app, page, { width: 1280, height: 800 });
    const initial = await miniMapFacts(page);
    await expect
      .poll(async () => Number(await section.getAttribute("data-visible-feature-lanes")))
      .toBe(8);
    const lanes1280 = Number(await section.getAttribute("data-visible-feature-lanes"));
    expect(lanes1280).toBeGreaterThanOrEqual(6);
    expect(lanes1280).toBeLessThan(11);
    expectOverviewReadable(await overviewGeometry(page), "1280x800 dense overview");
    await expectListFitsWidth(page, "1280x800 expanded dense overview");
    await expectSequenceLabelsContained(
      page,
      "1280x800 dense sequence labels",
      "UnbrokenDenseFeatureLabelWithoutSpaces",
    );

    await resizeWindow(app, page, { width: 1600, height: 1000 });
    await expect.poll(async () => Number(await section.getAttribute("data-lane-budget"))).toBe(190);
    await expect(section).toHaveAttribute("data-visible-feature-lanes", "11");
    await expect
      .poll(async () => (await overviewGeometry(page)).visibleFeatureLanes.length)
      .toBe(11);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              resolve();
            });
          });
        }),
    );
    const tallGeometry = await overviewGeometry(page);
    expect(tallGeometry.visibleFeatureLanes).toHaveLength(11);
    expectOverviewReadable(tallGeometry, "1600x1000 dense overview");
    await expectSequenceLabelsContained(
      page,
      "1600x1000 dense sequence labels",
      "UnbrokenDenseFeatureLabelWithoutSpaces",
    );
    await resizeWindow(app, page, { width: 1280, height: 800 });

    // Clicking an overlapping lane bar selects that exact feature ID, not the
    // first feature in document order; the list marks the same stable ID.
    await page.getByTestId("sequence-minimap-map").locator('[data-id="genbank:feature:4"]').click();
    await expect(section).toHaveAttribute("data-selected-feature", "genbank:feature:4");
    await expect(page.getByTestId("sequence-minimap-selected")).toHaveAttribute(
      "data-feature-id",
      "genbank:feature:4",
    );
    await expect(list.locator('[data-feature-id="genbank:feature:4"]')).toHaveAttribute(
      "aria-current",
      "true",
    );

    // Selecting the long target from the list reveals its span in the row view
    // and the overview selection highlight follows; revision stays read-only.
    await expectListedFeature(page, "genbank:feature:17", "dense overview");
    await expect(page.getByTestId("info-selection-spans")).not.toHaveText("0");
    await expect.poll(async () => (await miniMapFacts(page)).selectionSpans).toBeGreaterThan(0);
    await expect
      .poll(async () => (await miniMapFacts(page)).viewportStart)
      .toBeGreaterThan(initial.viewportStart);
    await expect
      .poll(async () =>
        page.locator('[data-testid="sequence-minimap-map"] .sequence-minimap__selection').count(),
      )
      .toBeGreaterThan(0);

    // The compact footprint keeps the same map, axis and label bounds; the
    // expanded list stays inside the pane width and can be collapsed again.
    await resizeWindow(app, page, { width: 960, height: 640 });
    await expect
      .poll(async () => Number(await section.getAttribute("data-visible-feature-lanes")))
      .toBe(6);
    const lanes960 = Number(await section.getAttribute("data-visible-feature-lanes"));
    expect(lanes960).toBeGreaterThanOrEqual(4);
    expect(lanes960).toBeLessThan(lanes1280);
    expect(Number(await section.getAttribute("data-overview-height"))).toBeLessThanOrEqual(128);
    expectOverviewReadable(await overviewGeometry(page), "960x640 dense overview", 128);
    await expectListFitsWidth(page, "960x640 expanded dense overview");
    // Re-reveal the long first feature through the expanded list so the compact
    // row viewport actually contains its label before checking containment.
    await expectListedFeature(page, "genbank:feature:1", "dense overview compact");
    await expectSequenceLabelsContained(
      page,
      "960x640 dense sequence labels",
      "UnbrokenDenseFeatureLabelWithoutSpaces",
    );
    await disclosure.locator("summary").click();
    await expect(list).toBeHidden();
    await expectListFitsWidth(page, "960x640 collapsed dense overview");
    await resizeWindow(app, page, { width: 1280, height: 800 });
    expectOverviewReadable(await overviewGeometry(page), "1280x800 collapsed dense overview");
    const canvasBox = await page.getByTestId("sequence-minimap-map-canvas").boundingBox();
    if (canvasBox === null) throw new Error("the overview canvas has no box");
    await page.mouse.click(
      canvasBox.x + canvasBox.width * 0.95,
      canvasBox.y + canvasBox.height * 0.5,
    );
    await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
    await expect.poll(async () => (await miniMapFacts(page)).selectionSpans).toBeGreaterThan(0);
    expect(await page.getByTestId("info-document-revision").textContent()).toBe("0");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("a 30-feature stress overview discloses every identity and keeps labels contained", async () => {
  const workspace = createStressWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.source);
    await page
      .getByRole("tablist", { name: "Document views" })
      .getByRole("tab", { name: "Sequence", exact: true })
      .click();
    await resizeWindow(app, page, { width: 1280, height: 800 });
    const section = page.getByTestId("sequence-minimap");
    await expect(section).toBeVisible();
    await expect(section).toHaveAttribute("data-feature-count", "30");
    const laneCount = Number(await section.getAttribute("data-feature-lanes"));
    expect(laneCount).toBe(11);
    await expect(page.getByTestId("sequence-minimap-summary")).toContainText("30 features");
    await resizeWindow(app, page, { width: 1280, height: 800 });
    await expect
      .poll(async () => Number(await section.getAttribute("data-visible-feature-lanes")))
      .toBe(8);
    const stressLanes1280 = Number(await section.getAttribute("data-visible-feature-lanes"));
    expect(stressLanes1280).toBeGreaterThanOrEqual(6);
    expect(stressLanes1280).toBeLessThan(11);
    await expect(section).toHaveAttribute("data-lanes-overflow", "true");
    await expect(section).toContainText(`showing ${String(stressLanes1280)} of 11 feature lanes`);
    expectOverviewReadable(await overviewGeometry(page), "1280x800 stress overview");
    await resizeWindow(app, page, { width: 1600, height: 1000 });
    await expect.poll(async () => Number(await section.getAttribute("data-lane-budget"))).toBe(190);
    await expect(section).toHaveAttribute("data-visible-feature-lanes", "11");
    await expect(section).toHaveAttribute("data-lanes-overflow", "false");
    await expect
      .poll(async () => (await overviewGeometry(page)).visibleFeatureLanes.length)
      .toBe(11);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              resolve();
            });
          });
        }),
    );
    expectOverviewReadable(await overviewGeometry(page), "1600x1000 stress overview");
    await expectSequenceLabelsContained(
      page,
      "1600x1000 stress sequence labels",
      "VeryLongUnbrokenStressFeatureLabelThatCannotBreakAcrossTheRow",
    );
    await resizeWindow(app, page, { width: 1280, height: 800 });
    await expect.poll(async () => (await miniMapFacts(page)).viewportBases).toBeGreaterThan(0);
    await expect
      .poll(async () =>
        page.locator('[data-testid="sequence-minimap-map"] .sequence-minimap__viewport').count(),
      )
      .toBeGreaterThan(0);
    expectOverviewReadable(await overviewGeometry(page), "1280x800 stress overview");

    const disclosure = page.getByTestId("sequence-minimap-disclosure");
    const list = page.getByTestId("sequence-minimap-list");
    await expect(disclosure.locator("summary")).toContainText("All annotations (30 features)");
    await disclosure.locator("summary").focus();
    await page.keyboard.press("Enter");
    await expect(list).toBeVisible();
    const items = list.getByTestId("sequence-minimap-feature-item");
    await expect(items).toHaveCount(30);
    for (let index = 1; index <= 30; index += 1) {
      await expect(
        list.locator(`[data-feature-id="genbank:feature:${String(index)}"]`),
      ).toHaveCount(1);
    }
    await expectListFitsWidth(page, "1280x800 stress expanded overview");
    await expectSequenceLabelsContained(
      page,
      "1280x800 stress sequence labels",
      "VeryLongUnbrokenStressFeatureLabelThatCannotBreakAcrossTheRow",
    );

    // Duplicate names stay distinct by occurrence/range and coincident ranges
    // get separate lanes; reverse and wrapped ranges preserve their identity.
    const duplicateNames = await items
      .locator(".sequence-minimap__item-name")
      .evaluateAll((nodes) => nodes.map((node) => (node.textContent ?? "").trim()));
    expect(duplicateNames.filter((name) => name === "DuplicateStressName (#1)")).toHaveLength(1);
    expect(duplicateNames.filter((name) => name === "DuplicateStressName (#2)")).toHaveLength(1);
    expect(duplicateNames.filter((name) => name === "DuplicateStressName (#3)")).toHaveLength(1);
    expect(duplicateNames.filter((name) => name === "DuplicateForwardName (#1)")).toHaveLength(1);
    expect(duplicateNames.filter((name) => name === "DuplicateForwardName (#2)")).toHaveLength(1);
    await expect(list.locator('[data-feature-id="genbank:feature:1"]')).toHaveAttribute(
      "data-feature-lane",
      "0",
    );
    await expect(list.locator('[data-feature-id="genbank:feature:2"]')).toHaveAttribute(
      "data-feature-lane",
      "1",
    );
    await expect(list.locator('[data-feature-id="genbank:feature:3"]')).toHaveAttribute(
      "data-feature-lane",
      "2",
    );
    await expect(list.locator('[data-feature-id="genbank:feature:27"]')).toHaveAttribute(
      "data-feature-range",
      "2651..2700 + 2901..2950",
    );
    await expect(list.locator('[data-feature-id="genbank:feature:26"]')).toHaveAttribute(
      "data-feature-range",
      "3551..3600 + 1..50",
    );
    await expect(list.locator('[data-feature-id="genbank:feature:5"]')).toContainText("reverse");

    // Clicking an overlapping lane bar selects that exact stable ID rather
    // than the first coincident feature.
    await page.getByTestId("sequence-minimap-map").locator('[data-id="genbank:feature:3"]').click();
    await expect(section).toHaveAttribute("data-selected-feature", "genbank:feature:3");
    await expect(page.getByTestId("sequence-minimap-selected")).toContainText(
      "DuplicateStressName (#2)",
    );

    // Every stable feature ID is individually selectable from the keyboard-
    // reachable list, and selection stays read-only.
    for (let index = 1; index <= 30; index += 1) {
      await expectListedFeature(page, `genbank:feature:${String(index)}`, "stress overview");
    }
    await expect.poll(async () => (await miniMapFacts(page)).selectionSpans).toBeGreaterThan(0);
    expect(await page.getByTestId("info-document-revision").textContent()).toBe("0");

    // A far terminal selection reveals the matching viewport range.
    await expectListedFeature(page, "genbank:feature:30", "stress terminal");
    await expect.poll(async () => (await miniMapFacts(page)).viewportStart).toBeGreaterThan(2000);
    await expect
      .poll(async () =>
        page.locator('[data-testid="sequence-minimap-map"] .sequence-minimap__selection').count(),
      )
      .toBeGreaterThan(0);

    await resizeWindow(app, page, { width: 960, height: 640 });
    await expect
      .poll(async () => Number(await section.getAttribute("data-visible-feature-lanes")))
      .toBe(6);
    const stressLanes960 = Number(await section.getAttribute("data-visible-feature-lanes"));
    expect(stressLanes960).toBeGreaterThanOrEqual(4);
    expect(stressLanes960).toBeLessThan(stressLanes1280);
    expectOverviewReadable(await overviewGeometry(page), "960x640 stress overview", 128);
    await expectListFitsWidth(page, "960x640 stress expanded overview");
    // Re-reveal the long first feature through the expanded list so the compact
    // row viewport actually contains its label before checking containment.
    await expectListedFeature(page, "genbank:feature:1", "960x640 expanded overview");
    await expectSequenceLabelsContained(
      page,
      "960x640 stress sequence labels",
      "VeryLongUnbrokenStressFeatureLabelThatCannotBreakAcrossTheRow",
    );
    // Opening the disclosure at 960 keeps a usable Sequence body: the row
    // surface and selection pill are not collapsed into a thin clipped strip.
    // Scrolling the list item into view can leave the outer Sequence panel
    // scrolled down; return to the panel top to measure the whole compact view.
    await page.locator(".view-panel--sequence").evaluate((panel) => {
      panel.scrollTop = 0;
    });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => {
            resolve();
          });
        }),
    );
    // The selection pill is placed by a requestAnimationFrame after the row
    // layout settles; wait for it to be visible before measuring its box.
    await expect(
      page
        .locator('.ove-surface--active[data-panel="sequence"]')
        .getByTestId("sequence-selection-range"),
      "compact expanded selection pill becomes visible",
    ).toBeVisible();
    const compactFacts = await page.locator(".view-panel--sequence").evaluate((panel) => {
      const body = panel.querySelector(".view-panel__body");
      const surface = panel.querySelector('.ove-surface--active[data-panel="sequence"]');
      const rows = [...(surface?.querySelectorAll("[data-row-number]") ?? [])];
      const pill = surface?.querySelector('[data-testid="sequence-selection-range"]');
      const rect = (element: Element | null | undefined): Rect | null => {
        if (element === null || element === undefined) return null;
        const box = element.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height };
      };
      return {
        panel: rect(panel),
        body: rect(body),
        surface: rect(surface),
        pill: rect(pill),
        pillHidden: pill instanceof HTMLElement ? pill.hidden : true,
        rowCount: rows.length,
        rowHeight: rows[0]?.getBoundingClientRect().height ?? 0,
      };
    });
    expect(compactFacts.body, "compact expanded sequence body").not.toBeNull();
    expect(
      compactFacts.body?.height ?? 0,
      "compact expanded sequence body height",
    ).toBeGreaterThanOrEqual(140);
    expect(
      compactFacts.surface?.height ?? 0,
      "compact expanded surface height",
    ).toBeGreaterThanOrEqual(120);
    expect(compactFacts.rowCount, "compact expanded visible sequence rows").toBeGreaterThan(0);
    expect(compactFacts.rowHeight, "compact expanded row height").toBeGreaterThan(10);
    if (compactFacts.panel === null || compactFacts.body === null || compactFacts.pill === null) {
      throw new Error("the compact sequence pill, body or panel is missing");
    }
    expect(compactFacts.pillHidden, "compact expanded selection pill hidden").toBe(false);
    expect(compactFacts.pill.x, "compact expanded pill left").toBeGreaterThanOrEqual(
      compactFacts.body.x - 1,
    );
    expect(
      compactFacts.pill.x + compactFacts.pill.width,
      "compact expanded pill right",
    ).toBeLessThanOrEqual(compactFacts.body.x + compactFacts.body.width + 1);
    expect(compactFacts.pill.y, "compact expanded pill top").toBeGreaterThanOrEqual(
      Math.max(compactFacts.body.y, compactFacts.panel.y) - 1,
    );
    expect(
      compactFacts.pill.y + compactFacts.pill.height,
      "compact expanded pill bottom",
    ).toBeLessThanOrEqual(
      Math.min(
        compactFacts.body.y + compactFacts.body.height,
        compactFacts.panel.y + compactFacts.panel.height,
      ) + 1,
    );
    // Re-reveal the long first feature through the expanded list so the compact
    // row viewport actually contains its label before checking containment.
    await expectListedFeature(page, "genbank:feature:1", "960x640 expanded overview");
    await expectSequenceLabelsContained(
      page,
      "960x640 stress sequence labels",
      "VeryLongUnbrokenStressFeatureLabelThatCannotBreakAcrossTheRow",
    );
    await disclosure.locator("summary").click();
    await expect(list).toBeHidden();
    await expectListFitsWidth(page, "960x640 stress collapsed overview");
    await resizeWindow(app, page, { width: 1280, height: 800 });
    expectOverviewReadable(await overviewGeometry(page), "1280x800 stress collapsed overview");
    expect(await page.getByTestId("info-document-revision").textContent()).toBe("0");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
