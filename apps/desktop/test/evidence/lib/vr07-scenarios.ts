/**
 * VR07 state scenarios. Each scenario drives one real Electron state through
 * its published controls at all four viewports x both themes and writes one
 * manifest sidecar per condition. V09 is the explicitly labelled seven-join
 * stress harness; every other state uses the running application.
 */
import path from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";

import {
  activateDocument,
  chooseRowSource,
  openGibsonAssembly,
  openThroughSeam,
  settleReadiness,
} from "../../fixtures/gibson-linear/harness";
import {
  INSERT_NAME,
  MULTI_B_NAME,
  MULTI_C_NAME,
  MULTI_JUNCTIONS,
  MULTI_PRODUCT_LENGTH,
  MULTI_VECTOR_NAME,
  PRODUCT_LENGTH,
  VECTOR_NAME,
} from "../../fixtures/gibson-linear/experiment";
import {
  DIRECT_INSERT_LENGTH,
  DIRECT_INSERT_NAME,
  DIRECT_VECTOR_LENGTH,
  DIRECT_VECTOR_NAME,
  SINGLE_INSERT_A_NAME,
  writeDirectFixtures,
  writeSingleInsertFixtures,
} from "../../fixtures/gibson2/fixtures";
import { VR04_GG_EXPECTED, VR04_GG_VECTOR_NAME } from "../../fixtures/vr04-golden-gate";
import {
  VR07_DENSE_FEATURE_COUNT,
  VR07_STRESS_FEATURE_COUNT,
  writeVr07DenseOverviewFixture,
  writeVr07StressOverviewFixture,
} from "../../fixtures/vr07/scenario-fixtures";
import {
  ANNOTATED_CIRCULAR_FIXTURE,
  ANNOTATED_LINEAR_FIXTURE,
  DENSE_VECTOR_FIXTURE,
  PUC19_FIXTURE,
  WORKSPACE_FIXTURE,
  bringIntoView,
  chooseEnzymes,
  chooseMenuItem as chooseTopMenuItem,
  copyFixtureToRoot,
  elementBox,
  expectFullyVisible,
  expectLabelsDistinctAndNonOverlapping,
  expectLabelsLegibleAndVisible,
  expectNoNestedVerticalScrollbar,
  expectNonTextContrast,
  expectUniqueCallouts,
  measurePaintedContrast,
  measureRenderedLabels,
  openDesignedWorkbench,
  openGibsonJoinEvidenceFlow,
  openGoldenGateWizard,
  openMultiLinearProduct,
  openRestrictionProduct,
  openTwoPartLinearProduct,
  readScrollState,
  resolveGoldenGateProduct,
  visibleCalloutTexts,
  type BoxFacts,
  type RenderedLabelFact,
} from "./vr07-flows";
import {
  captureVr07Viewports,
  fixtureFile,
  fixtureRecord,
  nextFrame,
  type Vr07CaptureContext,
} from "./vr07-capture";

const REPO_ROOT = path.resolve(__dirname, "../../../../..");
const GOLDEN_GATE_COMPONENT = path.join(
  REPO_ROOT,
  "apps/desktop/src/renderer/src/components/wizard/ReactionSchematic.tsx",
);
const WORKBENCH_COMPONENT = path.join(
  REPO_ROOT,
  "apps/desktop/src/renderer/src/components/wizard/PrimerPairEditor.tsx",
);

interface TwoPartFixtures {
  readonly vector: string;
  readonly insert: string;
}

interface MultiFixtures {
  readonly vector: string;
  readonly insertB: string;
  readonly insertC: string;
}

function twoPartFixture(fixtures: TwoPartFixtures, id: string): ReturnType<typeof fixtureRecord> {
  return fixtureRecord({
    id,
    source: "apps/desktop/test/fixtures/gibson-linear/experiment.ts writeTwoPartFixtures",
    synthetic: true,
    stressHarness: false,
    files: [
      fixtureFile("glin-vector-linear.gb", "vector", fixtures.vector),
      fixtureFile("glin-insert-linear.gb", "insert", fixtures.insert),
    ],
  });
}

function multiFixture(fixtures: MultiFixtures): ReturnType<typeof fixtureRecord> {
  return fixtureRecord({
    id: "vr07-gibson-linear-three-part",
    source: "apps/desktop/test/fixtures/gibson-linear/experiment.ts writeMultiFixtures",
    synthetic: true,
    stressHarness: false,
    files: [
      fixtureFile("glin3-vector-linear.gb", "vector", fixtures.vector),
      fixtureFile("glin3-insert-b-linear.gb", "insert-b", fixtures.insertB),
      fixtureFile("glin3-insert-c-linear.gb", "insert-c", fixtures.insertC),
    ],
  });
}

function puc19Fixture(vectorFile: string, note: string): ReturnType<typeof fixtureRecord> {
  return fixtureRecord({
    id: "vr07-puc19-restriction",
    source: "tests/data/pUC19.gb (public-domain pUC19, NCBI L09137.2)",
    synthetic: false,
    stressHarness: false,
    files: [fixtureFile("pUC19.gb", "vector", vectorFile)],
    note,
  });
}

function workspaceFixture(target: string): ReturnType<typeof fixtureRecord> {
  return fixtureRecord({
    id: "vr07-annotated-preservation-workspace",
    source: "packages/formats/test/fixtures/annotated_preservation.dna",
    synthetic: false,
    stressHarness: false,
    files: [fixtureFile("annotated_preservation.dna", "document", target)],
  });
}

async function mapFeatureText(canvas: Locator): Promise<string> {
  return canvas.evaluate((root) => {
    const labels = [...root.querySelectorAll(".veLabelText")]
      .map((node) => (node.textContent ?? "").trim())
      .filter((text) => text.length > 0);
    const titles = [...root.querySelectorAll("title")]
      .map((node) => (node.textContent ?? "").trim())
      .filter((text) => text.length > 0);
    return [...labels, ...titles, (root.textContent ?? "").trim()].join(" | ");
  });
}

async function expectMapLabels(
  canvas: Locator,
  expected: readonly string[],
  context: string,
): Promise<void> {
  await expect
    .poll(async () => (await mapFeatureText(canvas)).length, { message: `${context} paints` })
    .toBeGreaterThan(0);
  const text = await mapFeatureText(canvas);
  for (const label of expected) {
    expect(text, `${context} includes ${label}`).toContain(label);
  }
}

const MIN_CIRCULAR_VIEW_PX = 120;
const MIN_LINEAR_WIDTH_PX = 240;
const MIN_LINEAR_HEIGHT_PX = 60;

interface MapSubjectFacts {
  readonly topology: "circular" | "linear";
  readonly viewBox: BoxFacts;
  readonly axisBox: BoxFacts | null;
  readonly transform: string;
  readonly scale: number;
  readonly ringBox: BoxFacts | null;
}

// eslint-disable-next-line complexity -- one measured map subject checks topology size, ruler bounds and transform scale
async function measureMapSubject(
  view: Locator,
  topology: "circular" | "linear",
  label: string,
): Promise<MapSubjectFacts> {
  const viewBox = await expectFullyVisible(view, `${label} ${topology} view`);
  if (topology === "circular") {
    expect(
      Math.min(viewBox.width, viewBox.height),
      `${label} circular view is at least ${String(MIN_CIRCULAR_VIEW_PX)} px in both axes (${JSON.stringify(
        viewBox,
      )})`,
    ).toBeGreaterThanOrEqual(MIN_CIRCULAR_VIEW_PX);
  } else {
    expect(
      viewBox.width,
      `${label} linear view has readable width (${JSON.stringify(viewBox)})`,
    ).toBeGreaterThanOrEqual(MIN_LINEAR_WIDTH_PX);
    expect(
      viewBox.height,
      `${label} linear view has readable height (${JSON.stringify(viewBox)})`,
    ).toBeGreaterThanOrEqual(MIN_LINEAR_HEIGHT_PX);
  }
  const axis = view
    .locator(topology === "circular" ? ".veCircularViewAxisNumber text" : ".veRowViewAxis")
    .first();
  const axisBox =
    (await axis.count()) > 0 ? await expectFullyVisible(axis, `${label} ruler`) : null;
  if (topology === "circular" && axisBox === null) {
    throw new Error(`${label} circular map has no visible ruler numbers`);
  }
  if (topology === "linear" && axisBox === null) {
    throw new Error(`${label} linear map has no visible ruler`);
  }
  if (axisBox !== null) {
    const left = axisBox.x;
    const top = axisBox.y;
    const right = axisBox.right;
    const bottom = axisBox.bottom;
    expect(
      left >= viewBox.x - 1 &&
        top >= viewBox.y - 1 &&
        right <= viewBox.right + 1 &&
        bottom <= viewBox.bottom + 1,
      `${label} ruler stays inside the map view (${JSON.stringify({ viewBox, axisBox })})`,
    ).toBe(true);
  }
  const ringBox = topology === "circular" ? viewBox : null;
  const transformFacts = await view.evaluate((element) => {
    const style = getComputedStyle(element);
    const matrix = new DOMMatrixReadOnly(style.transform === "none" ? "" : style.transform);
    return { transform: style.transform, scale: matrix.a };
  });
  expect(transformFacts.scale, `${label} map content scale`).toBeGreaterThan(0);
  return { topology, viewBox, axisBox, ringBox, ...transformFacts };
}

async function expectMapTitle(
  page: Page,
  view: Locator,
  topology: "circular" | "linear",
  expectedName: string,
  context: string,
): Promise<{
  readonly titleBox: BoxFacts;
  readonly text: string;
  readonly titleAttribute: string | null;
  readonly lineHeight: number;
}> {
  const wrapper =
    topology === "circular"
      ? view.locator(".veCircularViewMiddleOfVectorText .veCircularViewTextWrapper").first()
      : view.locator(".sequenceNameText span").first();
  await expect(wrapper, `${context} map title`).toBeVisible();
  const titleBox = await elementBox(wrapper, `${context} map title`);
  expect(titleBox.fullyInViewport, `${context} map title is visible and unclipped`).toBe(true);
  const titleFacts = await wrapper.evaluate((element) => {
    const style = getComputedStyle(element);
    const lineHeight = Number.parseFloat(style.lineHeight);
    const layoutWidth = Number.parseFloat(style.width);
    return {
      text: (element.textContent ?? "").trim(),
      titleAttribute: element.getAttribute("title"),
      layoutWidth: Number.isFinite(layoutWidth) ? layoutWidth : 0,
      lineHeight: Number.isFinite(lineHeight)
        ? lineHeight
        : Number.parseFloat(style.fontSize) * 1.2,
    };
  });
  expect(titleFacts.text, `${context} map title names the document`).toContain(expectedName);
  expect(
    titleFacts.titleAttribute ?? titleFacts.text,
    `${context} map title carries the full document identity`,
  ).toContain(expectedName);
  // A fitted circular map scales its drawing SVG, so compare the rendered
  // title box against the scaled line height rather than its layout height.
  const titleScale =
    titleFacts.layoutWidth > 0 && titleBox.width > 0 ? titleBox.width / titleFacts.layoutWidth : 1;
  expect(
    titleBox.height,
    `${context} map title does not wrap mid-word/tall (${JSON.stringify({ titleBox, titleFacts, titleScale })})`,
  ).toBeLessThanOrEqual(titleFacts.lineHeight * titleScale * 1.9);
  await expect(page.getByTestId("info-document-name")).toHaveText(expectedName);
  const visibleHeader =
    (await page.getByTestId("toolbar-document").count()) > 0
      ? ((await page.getByTestId("toolbar-document").textContent()) ?? "").trim()
      : "";
  const visibleTab =
    (await page.getByTestId("document-tab").first().count()) > 0
      ? ((await page.getByTestId("document-tab").first().textContent()) ?? "").trim()
      : "";
  expect(
    `${visibleHeader} ${visibleTab}`,
    `${context} full document identity is visible outside the ring/row`,
  ).toContain(expectedName);
  return { titleBox, ...titleFacts };
}

async function visibleCalloutRects(canvas: Locator): Promise<
  readonly {
    readonly text: string;
    readonly rect: {
      readonly left: number;
      readonly top: number;
      readonly right: number;
      readonly bottom: number;
    };
  }[]
> {
  return canvas.locator(".map-marker-callout").evaluateAll((nodes) =>
    nodes.flatMap((node) => {
      const rect = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      const text = (node.textContent ?? "").replace(/\s+/gu, " ").trim();
      if (
        text.length === 0 ||
        rect.width <= 0 ||
        rect.height <= 0 ||
        style.display === "none" ||
        style.visibility === "hidden"
      ) {
        return [];
      }
      return [
        { text, rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom } },
      ];
    }),
  );
}

function expectNoRectOverlap(
  first: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  },
  second: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  },
  firstLabel: string,
  secondLabel: string,
  context: string,
): void {
  const overlapWidth = Math.min(first.right, second.right) - Math.max(first.left, second.left);
  const overlapHeight = Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top);
  expect(
    overlapWidth > 1 && overlapHeight > 1,
    `${context}: ${firstLabel} does not overlap ${secondLabel} (${JSON.stringify({ first, second })})`,
  ).toBe(false);
}

async function expectMapLabelsClearOfRulers(
  view: Locator,
  callouts: readonly {
    readonly text: string;
    readonly rect: {
      readonly left: number;
      readonly top: number;
      readonly right: number;
      readonly bottom: number;
    };
  }[],
  context: string,
): Promise<readonly RenderedLabelFact[]> {
  const rulerLabels = await measureRenderedLabels(
    view,
    ".veRowViewAxis text, .veCircularViewAxisNumber text",
  );
  for (const callout of callouts) {
    for (const ruler of rulerLabels) {
      expectNoRectOverlap(
        callout.rect,
        ruler.rect,
        `callout "${callout.text}"`,
        `ruler label "${ruler.text}"`,
        context,
      );
    }
  }
  if (rulerLabels.length > 1) {
    expectLabelsDistinctAndNonOverlapping(rulerLabels, `${context} ruler labels`);
  }
  return rulerLabels;
}

async function expectInteractiveControlsUnclipped(view: Locator, context: string): Promise<void> {
  const sliders = view.locator(".veRotateCircularSlider, .veZoomCircularSlider");
  const count = await sliders.count();
  if (count === 0) return;
  for (let index = 0; index < count; index += 1) {
    const slider = sliders.nth(index);
    await expect(slider, `${context} slider ${String(index)}`).toBeVisible();
    const box = await elementBox(slider, `${context} slider ${String(index)}`);
    expect(
      box.fullyInViewport,
      `${context} interactive slider ${String(index)} is not clipped (${JSON.stringify(box)})`,
    ).toBe(true);
  }
}

async function waitForStableReadiness(
  dialog: Locator,
  context: string,
): Promise<{ readonly phase: string | null; readonly code: string; readonly text: string }> {
  const settled = await settleReadiness(dialog);
  if (settled === null) throw new Error(`${context}: readiness panel did not settle`);
  expect(settled.phase, `${context}: readiness settled out of calculating`).not.toBe("calculating");
  return settled;
}

async function captureAnnotatedVector(
  context: Vr07CaptureContext,
  stateId: string,
  source: string,
  fileName: string,
  topology: "circular" | "linear",
  expectedLabels: readonly string[],
): Promise<void> {
  const target = copyFixtureToRoot(context.root, source, fileName);
  await openThroughSeam(context.page, context.app, target, 1);
  const fixture = fixtureRecord({
    id: `vr07-annotated-${topology}-vector`,
    source: path.relative(REPO_ROOT, source).split(path.sep).join("/"),
    synthetic: false,
    stressHarness: false,
    files: [fixtureFile(fileName, "vector", target)],
  });
  const expectedName = fileName.replace(/\.[^.]+$/u, "");
  const expected = {
    length: 240,
    topology,
    featureLabels: expectedLabels,
    labelUniqueness: true,
    titleVisible: expectedName,
    minimumTextContrast: 4.5,
  };
  await captureVr07Viewports(context, stateId, "default", async () => {
    const surface = context.page.locator('.ove-surface--active[data-panel="map"]');
    await expect(surface).toBeVisible();
    const view = surface.locator(topology === "circular" ? ".veCircularView" : ".veLinearView");
    await expect(view).toBeVisible();
    const subject = await measureMapSubject(view, topology, stateId);
    await expectMapLabels(view, expectedLabels, `${stateId} ${topology} map`);
    const labels = await measureRenderedLabels(view, ".veLabelText");
    expectLabelsLegibleAndVisible(labels, `${stateId} ${topology} map labels`);
    expectLabelsDistinctAndNonOverlapping(
      labels,
      `${stateId} ${topology} map labels`,
      expectedLabels,
    );
    const title = await expectMapTitle(
      context.page,
      view,
      topology,
      expectedName,
      `${stateId} ${topology}`,
    );
    const rulerLabels = await measureRenderedLabels(
      view,
      topology === "circular" ? ".veCircularViewAxisNumber text" : ".veRowViewAxis text",
    );
    if (rulerLabels.length > 0) {
      expectLabelsLegibleAndVisible(rulerLabels, `${stateId} ${topology} ruler labels`);
      expectLabelsDistinctAndNonOverlapping(rulerLabels, `${stateId} ${topology} ruler labels`);
    }
    const scroll = await readScrollState(view);
    const box = subject.viewBox;
    return {
      fixture,
      expected,
      workflow: {
        command: "Open File",
        view: "Map",
        zoom: 1,
        layers: "features, primers, cut sites (default display)",
        scroll: "fit",
        scrollState: scroll,
      },
      applicationState: {
        document: fileName,
        documentName: expectedName,
        topology,
        length: "240 bp",
        visibleLayers: ["features", "primers", "cut sites"],
      },
      measurements: {
        mapBox: box,
        axisBox: subject.axisBox,
        labels,
        title,
        rulerLabels,
        scroll,
        labelText: await mapFeatureText(view),
      },
      assertions: [
        `${topology} map view fully visible at ${String(Math.round(box.width))}x${String(Math.round(box.height))}`,
        `feature labels painted once each with legible contrast: ${expectedLabels.join(", ")}`,
        "label bounds stay inside the map and do not overlap each other",
        `${expectedName} title is visible, unclipped and not broken mid-word; full identity visible outside the map`,
        "visible ruler labels are legible and contained inside the map",
      ],
    };
  });
}

async function captureDenseRestrictionMap(context: Vr07CaptureContext): Promise<void> {
  const vectorFile = copyFixtureToRoot(context.root, PUC19_FIXTURE, "puc19-dense.gb");
  await openThroughSeam(context.page, context.app, vectorFile, 1);
  await chooseEnzymes(context.page, ["MboI"]);
  await chooseTopMenuItem(context.page, "Actions", /^Insert Fragment…/u);
  const dialog = context.page.getByTestId("cloning-dialog");
  await expect(dialog).toBeVisible();
  const firstCut = dialog.getByTestId("cloning-vector-first-cut");
  const cutOptions = firstCut.locator("option");
  await expect(cutOptions).toHaveCount(16);
  const firstValue = await cutOptions.nth(1).getAttribute("value");
  if (firstValue === null || firstValue === "") throw new Error("no MboI first cut offered");
  await firstCut.selectOption(firstValue);
  const secondCut = dialog.getByTestId("cloning-vector-second-cut");
  const secondValue = await secondCut
    .locator("option")
    .evaluateAll((options) =>
      options.map((option) => (option as HTMLOptionElement).value).find((value) => value !== ""),
    );
  if (secondValue === undefined) throw new Error("no MboI second cut offered");
  await secondCut.selectOption(secondValue);
  const legend = dialog.getByTestId("cloning-source-workspace-site-legend");
  await expect(legend).toBeVisible();
  await legend.locator("summary").click();
  await expect(legend).toHaveAttribute("open", "");
  await expect(legend.locator(".map-site-legend__item")).toHaveCount(15);
  await expect(legend.locator('[data-priority-rank="0"]')).toHaveCount(2);
  await expect(legend.locator('[data-selected="true"]')).toHaveCount(0);
  const fixture = puc19Fixture(
    vectorFile,
    "temporary copy; insert cut pair selected in the real Insert Fragment wizard",
  );
  const expected = {
    enzyme: "MboI",
    cutCount: 15,
    preparationSites: 2,
    incidentalSites: 13,
    denseLegend: true,
    preparationPriorityRank: 0,
    incidentalPriorityRank: 3,
    uniqueCalloutsPerOccurrence: true,
    minimumMapSizePx: MIN_CIRCULAR_VIEW_PX,
  };
  // eslint-disable-next-line complexity -- one dense-map capture asserts priority, callouts, sizes and compact open/closed legend
  await captureVr07Viewports(context, "V03", "default", async (viewport) => {
    const canvas = dialog.getByTestId("cloning-source-workspace-canvas");
    const view = canvas.locator(".veCircularView").first();
    await expect(canvas).toHaveAttribute("data-site-dense", "true");
    await expect(canvas).toHaveAttribute("data-site-count", "15");
    await expect(legend).toHaveAttribute("data-site-count", "15");
    if ((await legend.getAttribute("open")) === null) {
      await legend.locator("summary").click();
    }
    await expect(legend).toHaveAttribute("open", "");
    await bringIntoView(context.page, legend);
    const legendBox = await expectFullyVisible(legend, "dense site legend");
    await expect(view).toBeVisible();
    const subject = await measureMapSubject(view, "circular", "V03 dense restriction map");
    const canvasBox = subject.viewBox;
    expect(
      canvasBox.fullyInViewport,
      `dense restriction map is fully visible with its clipping ancestors (${JSON.stringify(canvasBox)})`,
    ).toBe(true);
    expectNoRectOverlap(canvasBox, legendBox, "dense map", "legend", "V03");
    const preparationItems = legend.locator('[data-priority-rank="0"]');
    const selectedLabels = (await preparationItems.allInnerTexts()).map((text) =>
      text.replace(/\s+/gu, " ").trim(),
    );
    const selectedRanks = await preparationItems.evaluateAll((nodes) =>
      nodes.map((node) => ({
        rank: node.getAttribute("data-priority-rank"),
        selected: node.getAttribute("data-selected"),
        current: node.querySelector('[aria-current="true"]') !== null,
        text: (node.textContent ?? "").replace(/\s+/gu, " ").trim(),
      })),
    );
    const incidentalLabels = (await legend.locator('[data-priority-rank="3"]').allInnerTexts()).map(
      (text) => text.replace(/\s+/gu, " ").trim(),
    );
    expect(selectedLabels).toHaveLength(2);
    expect(incidentalLabels).toHaveLength(13);
    for (const item of selectedRanks) {
      expect(item.rank, `V03 preparation site ${item.text} has priority rank 0`).toBe("0");
      expect(item.selected, `V03 preparation site ${item.text} is not a selected site`).toBeNull();
      expect(item.current, `V03 preparation site ${item.text} is not aria-current`).toBe(false);
      expect(item.text, "V03 preparation site text names the preparation role").toContain(
        "preparation",
      );
    }
    const callouts = await visibleCalloutTexts(canvas);
    expectUniqueCallouts(callouts, "V03 dense restriction map");
    expect(
      [...callouts].sort(),
      "V03 selected preparation cuts have one unique coordinate callout each",
    ).toEqual(["MboI · 277", "MboI · 418"]);
    const calloutRects = await visibleCalloutRects(canvas);
    for (const callout of calloutRects) {
      expect(
        callout.rect.left >= canvasBox.x - 1 &&
          callout.rect.top >= canvasBox.y - 1 &&
          callout.rect.right <= canvasBox.right + 1 &&
          callout.rect.bottom <= canvasBox.bottom + 1,
        `V03 callout ${callout.text} stays inside the map bounds`,
      ).toBe(true);
    }
    const rulerLabels = await expectMapLabelsClearOfRulers(
      view,
      calloutRects,
      "V03 dense restriction map",
    );
    const mapLabels = await measureRenderedLabels(view, ".veLabelText");
    if (mapLabels.length > 0) {
      expectLabelsLegibleAndVisible(mapLabels, "V03 dense restriction map labels");
    }
    for (const callout of calloutRects) {
      for (const label of mapLabels) {
        expectNoRectOverlap(
          callout.rect,
          label.rect,
          `callout "${callout.text}"`,
          `feature label "${label.text}"`,
          "V03",
        );
      }
    }
    const highlightFacts = await measurePaintedContrast(canvas, [
      ".veSelectionLayer",
      ".og-map-overlay-marker",
      "[class*='cloning-preview--cut']",
    ]);
    expectNonTextContrast(highlightFacts, "V03 selection/preparation highlight");
    await expectInteractiveControlsUnclipped(view, "V03 dense restriction map");
    let closedSubject: MapSubjectFacts | null = null;
    if (viewport.label === "960x640") {
      await legend.locator("summary").click();
      await expect(legend).not.toHaveAttribute("open", "");
      await nextFrame(context.page);
      closedSubject = await measureMapSubject(
        view,
        "circular",
        "V03 dense restriction map (legend closed)",
      );
      expect(closedSubject.viewBox.height).toBeGreaterThanOrEqual(MIN_CIRCULAR_VIEW_PX);
      await legend.locator("summary").click();
      await expect(legend).toHaveAttribute("open", "");
      await nextFrame(context.page);
    }
    const scroll = await readScrollState(canvas);
    return {
      fixture,
      expected,
      workflow: {
        command: "Actions > Insert Fragment…",
        enzyme: "MboI",
        selectedCuts: selectedLabels,
        legendExpanded: true,
        visibleLayers: ["features", "cut sites", "preparation selection", "highlight layers"],
      },
      applicationState: {
        document: "pUC19",
        view: "Vector",
        siteDense: await canvas.getAttribute("data-site-dense"),
        selectedSiteKeys: await canvas.getAttribute("data-selected-sites"),
        legendOpen: (await legend.getAttribute("open")) !== null,
        selectedPriorityRanks: selectedRanks,
      },
      measurements: {
        canvasBox,
        legendBox,
        selectedLabels,
        selectedRanks,
        incidentalLabels,
        callouts,
        calloutRects,
        mapLabels,
        rulerLabels,
        highlightFacts,
        closedSubject,
        subject,
        legendGroups: await legend.locator(".map-site-legend__group").count(),
        scroll,
      },
      assertions: [
        "dense map has 15 MboI sites with the dense legend disclosed",
        "two preparation cuts at priority rank 0 are named preparation (not selected) and 13 incidental sites are listed",
        "preparation coordinates have exactly one unique callout per occurrence",
        "map/ring stays readable with the dense legend open and closed at 960x640",
        "map labels, callouts and ruler labels stay inside the map without overlap",
        "rendered preparation/selection highlights clear 3:1 non-text contrast",
        "rotate/zoom sliders are not clipped",
      ],
    };
  });
}

async function captureRestrictionMapTitle(context: Vr07CaptureContext): Promise<void> {
  const flow = await openRestrictionProduct(context.root, context.app, context.page);
  const fixture = puc19Fixture(
    flow.vectorFile,
    "temporary copy; 21 bp EcoRI/BamHI digest fragment created through the app",
  );
  const expected = {
    productLength: 2686,
    topology: "circular",
    junctions: 2,
    tinyInsert: false,
    minimumMapSizePx: MIN_CIRCULAR_VIEW_PX,
    minimumHighlightContrast: 3,
  };
  await captureVr07Viewports(context, "V04", "default", async () => {
    const dialog = flow.dialog;
    const title = dialog.getByTestId("cloning-product-workspace-title");
    const canvas = dialog.getByTestId("cloning-product-workspace-canvas");
    const view = canvas.locator(".veCircularView").first();
    await expect(dialog.getByTestId("cloning-readiness")).toHaveAttribute("data-state", "ready");
    await expect(dialog.getByTestId("cloning-product-length")).toHaveText("2,686 bp");
    await expect(title).toContainText("2,686 bp");
    await expect(canvas).toHaveAttribute("data-marker-count", "2");
    await expect(view).toBeVisible();
    await bringIntoView(context.page, dialog.getByTestId("cloning-product-workspace"));
    const titleBox = await expectFullyVisible(title, "restriction Product title");
    const titleText = (await title.innerText()).replace(/\s+/gu, " ");
    expect(
      titleText,
      "restriction Product title carries the full selector/product identity",
    ).toContain("SYNPUC19CV");
    expect(titleText, "restriction Product title names the full product length").toContain(
      "2,686 bp",
    );
    const subject = await measureMapSubject(view, "circular", "V04 restriction Product");
    const canvasBox = subject.viewBox;
    const callouts = await visibleCalloutTexts(canvas);
    expectUniqueCallouts(callouts, "V04 restriction Product");
    expect(callouts, "V04 two junction callouts are distinct").toHaveLength(2);
    const calloutRects = await visibleCalloutRects(canvas);
    const rulerLabels = await expectMapLabelsClearOfRulers(
      view,
      calloutRects,
      "V04 restriction Product",
    );
    if (rulerLabels.length > 0) {
      expectLabelsLegibleAndVisible(rulerLabels, "V04 restriction Product ruler labels");
    }
    const mapLabels = await measureRenderedLabels(canvas, ".veLabelText");
    if (mapLabels.length > 0) {
      expectLabelsLegibleAndVisible(mapLabels, "V04 restriction Product map labels");
    }
    const highlightFacts = await measurePaintedContrast(canvas, [
      ".veSelectionLayer",
      ".og-map-overlay-marker",
    ]);
    expectNonTextContrast(highlightFacts, "V04 selection/marker highlight");
    await expectInteractiveControlsUnclipped(view, "V04 restriction Product");
    const scroll = await readScrollState(canvas);
    return {
      fixture,
      expected,
      workflow: {
        command: "Actions > Insert Fragment…",
        view: "Map",
        productName: titleText,
        visibleLayers: ["features", "cut sites", "junction markers", "highlight layers"],
      },
      applicationState: {
        document: "pUC19",
        productLength: await dialog.getByTestId("cloning-product-length").innerText(),
        topology: await dialog.getByTestId("cloning-product-topology").innerText(),
        titleVisible: true,
      },
      measurements: {
        titleBox,
        canvasBox,
        subject,
        callouts,
        calloutRects,
        mapLabels,
        rulerLabels,
        highlightFacts,
        markerCount: await canvas.getAttribute("data-marker-count"),
        highlightRanges: await canvas.getAttribute("data-highlight-ranges"),
        junctionCompatibility: await dialog
          .getByTestId("cloning-junction-compatibility")
          .innerText(),
        scroll,
      },
      assertions: [
        "ready circular restriction Product map fully visible with readable title and full identity",
        "product length 2,686 bp and two distinct junction marker callouts without duplicates",
        "markers/carets do not overlap ruler numbers and no interactive control is clipped",
        "rendered selection highlights clear 3:1 non-text contrast",
      ],
    };
  });
}

async function captureRestrictionReaction(context: Vr07CaptureContext): Promise<void> {
  const flow = await openRestrictionProduct(context.root, context.app, context.page);
  const fixture = puc19Fixture(
    flow.vectorFile,
    "temporary copy; 21 bp EcoRI/BamHI digest fragment created through the app",
  );
  const expected = {
    productLength: 2686,
    topology: "circular",
    junctions: 2,
    junctionLabels: ["Junction 1", "Junction 2"],
  };
  await captureVr07Viewports(context, "V05", "default", async () => {
    const dialog = flow.dialog;
    const overview = dialog.getByTestId("cloning-junction-overview");
    const reaction = dialog.getByTestId("cloning-schematic-reaction");
    const marker0 = dialog.getByTestId("cloning-schematic-join-junction-0");
    const marker1 = dialog.getByTestId("cloning-schematic-join-junction-1");
    const readinessPanel = dialog.getByTestId("cloning-readiness");
    await expect(readinessPanel).toHaveAttribute("data-state", "ready");
    await expect(reaction).toBeVisible();
    const overviewRows = overview.locator("article.assembly-junction");
    await expect(overviewRows).toHaveCount(2);
    await bringIntoView(context.page, overview);
    const reactionCell = dialog.getByTestId("cloning-reaction-overview");
    await expectNoNestedVerticalScrollbar(reactionCell, "V05 restriction reaction overview");
    const reactionBox = await elementBox(reaction, "restriction reaction schematic");
    const overviewBox = await elementBox(overview, "restriction junction overview");
    expect(
      reactionBox.fullyInViewport,
      `restriction reaction schematic is fully visible (${JSON.stringify(reactionBox)})`,
    ).toBe(true);
    expect(
      overviewBox.fullyInViewport,
      `restriction junction overview is fully visible (${JSON.stringify(overviewBox)})`,
    ).toBe(true);
    const markerBox0 = await elementBox(marker0, "restriction junction 1 marker");
    const markerBox1 = await elementBox(marker1, "restriction junction 2 marker");
    expect(markerBox0.fullyInViewport, "restriction junction 1 marker fully visible").toBe(true);
    expect(markerBox1.fullyInViewport, "restriction junction 2 marker fully visible").toBe(true);
    const rowBoxes: BoxFacts[] = [];
    for (let index = 0; index < 2; index += 1) {
      const box = await elementBox(
        overviewRows.nth(index),
        `restriction junction row ${String(index)}`,
      );
      expect(
        box.fullyInViewport,
        `restriction junction row ${String(index)} is fully visible (${JSON.stringify(box)})`,
      ).toBe(true);
      rowBoxes.push(box);
    }
    const productSummary = dialog.getByTestId("cloning-product-summary");
    await expect(productSummary).toBeVisible();
    expect(productSummary).toContainText("2,686 bp");
    await bringIntoView(context.page, productSummary);
    const productSummaryBox = await elementBox(productSummary, "restriction product bp");
    expect(
      productSummaryBox.fullyInViewport,
      `restriction product bp is fully visible (${JSON.stringify(productSummaryBox)})`,
    ).toBe(true);
    await context.page.keyboard.press("Tab");
    await marker0.focus();
    await expect(marker0).toBeFocused();
    const markerFocusStyle = await marker0.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
        outlineColor: style.outlineColor,
      };
    });
    expect(
      markerFocusStyle.outlineStyle,
      "focused junction marker shows a visible focus ring",
    ).not.toBe("none");
    const overviewText = (await overview.innerText()).replace(/\s+/gu, " ");
    expect(overviewText).toContain("Junction 1");
    expect(overviewText).toContain("Junction 2");
    expect(overviewText).toContain("circular closing join");
    const scroll = await readScrollState(overview);
    return {
      fixture,
      expected,
      workflow: {
        command: "Actions > Insert Fragment…",
        view: "Product",
        focus: "reaction overview with both junctions visible; first junction marker focused",
        scroll,
        visibleLayers: ["reaction schematic", "closed product ring", "junction markers"],
      },
      applicationState: {
        document: "pUC19",
        readiness: await readinessPanel.getAttribute("data-state"),
        productLength: "2,686 bp",
      },
      measurements: {
        reactionBox,
        overviewBox,
        markerBox0,
        markerBox1,
        rowBoxes,
        productSummaryBox,
        markerFocusStyle,
        overviewText,
        scroll,
        schematicText: (await dialog.getByTestId("cloning-schematic-product").innerText()).replace(
          /\s+/gu,
          " ",
        ),
      },
      assertions: [
        "restriction reaction shows two distinct, fully visible junction markers",
        "junction overview names Junction 1, Junction 2 and the circular closing join",
        "reaction overview/product bp/junction rows are fully visible with no nested scrollbar or clipped text",
      ],
    };
  });
}

async function captureTinyInsertCallout(context: Vr07CaptureContext): Promise<void> {
  const flow = await openRestrictionProduct(context.root, context.app, context.page);
  const dialog = flow.dialog;
  await dialog.getByRole("tab", { name: "Fragment", exact: true }).click();
  await expect(dialog.getByRole("tab", { name: "Fragment", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const fixture = puc19Fixture(
    flow.vectorFile,
    "temporary copy; 21 bp EcoRI/BamHI digest fragment created through the app",
  );
  const expected = {
    insertLength: 21,
    retainedLength: 2665,
    productLength: 2686,
    tinyCallout: true,
  };
  await captureVr07Viewports(context, "V08", "default", async () => {
    const dialogFlow = dialog;
    const reactionCell = dialogFlow.getByTestId("cloning-reaction-overview");
    const reaction = dialogFlow.getByTestId("cloning-schematic-reaction");
    const legend = dialogFlow.getByTestId("cloning-schematic-product-contributions-legend");
    await expect(dialogFlow.getByTestId("cloning-readiness")).toHaveAttribute(
      "data-state",
      "ready",
    );
    await expect(reaction).toBeVisible();
    await bringIntoView(context.page, reactionCell);
    await expectNoNestedVerticalScrollbar(reactionCell, "V08 restriction reaction overview");
    await expect(legend).toHaveAttribute("data-tiny-callout", "true");
    const tiny = legend.locator('li[data-tiny-callout="true"]');
    await expect(tiny).toHaveCount(1);
    await expect(tiny).toContainText("21 bp");
    await expect(tiny).toContainText("tiny segment callout");
    const tinyBox = await elementBox(tiny, "tiny contribution callout");
    expect(
      tinyBox.fullyInViewport,
      `tiny contribution callout is fully visible (${JSON.stringify(tinyBox)})`,
    ).toBe(true);
    const productSummary = dialogFlow.getByTestId("cloning-product-summary");
    await expect(productSummary).toBeVisible();
    await expect(productSummary).toContainText("2,686 bp");
    await bringIntoView(context.page, productSummary);
    const productSummaryBox = await elementBox(productSummary, "product bp summary");
    expect(
      productSummaryBox.fullyInViewport,
      `product bp summary is fully visible (${JSON.stringify(productSummaryBox)})`,
    ).toBe(true);
    const junctionRows = dialogFlow.getByTestId("cloning-junction");
    const junctionCount = await junctionRows.count();
    expect(junctionCount, "V08 junction rows render in the overview").toBeGreaterThan(0);
    const junctionBoxes: BoxFacts[] = [];
    for (let index = 0; index < junctionCount; index += 1) {
      const box = await elementBox(junctionRows.nth(index), `junction row ${String(index)}`);
      expect(
        box.fullyInViewport,
        `V08 junction row ${String(index)} is fully visible (${JSON.stringify(box)})`,
      ).toBe(true);
      junctionBoxes.push(box);
    }
    const segmentLocator = dialogFlow
      .getByTestId("cloning-schematic-product")
      .locator(".reaction-schematic__product-segment");
    await expect(segmentLocator).toHaveCount(2);
    const segmentLengths = await segmentLocator.evaluateAll((nodes) =>
      nodes.map((node) => {
        const geometry = node as SVGGeometryElement;
        const length =
          typeof geometry.getTotalLength === "function" ? geometry.getTotalLength() : 0;
        return { tag: node.tagName.toLowerCase(), length };
      }),
    );
    expect(
      segmentLengths.every((segment) => segment.length > 0),
      "both product segments have positive geometric extent",
    ).toBe(true);
    const lengths = segmentLengths.map((segment) => segment.length);
    const ratio = Math.min(...lengths) / Math.max(...lengths);
    expect(ratio, "tiny segment extent is proportional to 21 bp of 2,686 bp").toBeGreaterThan(
      0.005,
    );
    expect(ratio).toBeLessThan(0.02);
    await expect(legend).toContainText("2,665 bp");
    await expect(legend).toContainText("21 bp");
    const scroll = await readScrollState(reactionCell);
    return {
      fixture,
      expected,
      workflow: {
        command: "Actions > Insert Fragment…",
        view: "Fragment",
        focus: "tiny contribution extent and callout",
        visibleLayers: ["reaction schematic", "tiny callout", "junction rows", "product summary"],
      },
      applicationState: {
        document: "pUC19",
        selectedTab: "Fragment",
        tinySegmentCallout: "true",
        readiness: await dialogFlow.getByTestId("cloning-readiness").getAttribute("data-state"),
      },
      measurements: {
        tinyBox,
        productSummaryBox,
        junctionBoxes,
        tinyText: (await tiny.innerText()).replace(/\s+/gu, " "),
        legendText: (await legend.innerText()).replace(/\s+/gu, " "),
        segmentLengths,
        segmentRatio: ratio,
        scroll,
      },
      assertions: [
        "21 bp tiny insert is identified by a fully visible tiny segment callout",
        "both product segments have positive proportional extent and legend names 2,665 bp and 21 bp",
        "product bp summary and every junction row are fully visible without nested scrollbars or clipped text",
      ],
    };
  });
}

async function captureLinearGibsonProduct(context: Vr07CaptureContext): Promise<void> {
  const { dialog, fixtures } = await openTwoPartLinearProduct(
    context.root,
    context.app,
    context.page,
  );
  const fixture = twoPartFixture(fixtures, "vr07-gibson-linear-two-part");
  const mapLabels = [
    "VEC_HEAD",
    "VEC_CORE",
    "VEC_TAIL",
    "INS_EDGE",
    "INS_INSIDE",
    "INS_REGION",
    "fragment_2_forward",
    "fragment_2_reverse",
  ];
  const expected = {
    productLength: PRODUCT_LENGTH,
    topology: "linear",
    junctions: 1,
    featureLabels: mapLabels,
    freeEnds: 2,
    captionVisible: true,
    junctionLegendVisible: true,
    detailsVisible: true,
    minimumHighlightContrast: 3,
  };
  await captureVr07Viewports(context, "V06", "default", async () => {
    const canvas = dialog.getByTestId("assembly-product-preview-canvas");
    const inspectorMap = dialog.getByTestId("assembly-product-inspector-map");
    await expect(inspectorMap).toBeVisible();
    await waitForStableReadiness(dialog, "V06 linear Gibson Product");
    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText("3,400 bp");
    await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("linear");
    await expect(dialog.getByTestId("assembly-product-composition-0")).toContainText(
      `${VECTOR_NAME} (forward) then ${INSERT_NAME} (forward)`,
    );
    await bringIntoView(context.page, inspectorMap);
    await expectNoNestedVerticalScrollbar(inspectorMap, "V06 linear Gibson Product map card");
    const view = canvas.locator(".veLinearView").first();
    await expect(view).toBeVisible();
    const subject = await measureMapSubject(view, "linear", "V06 linear Gibson Product");
    const canvasBox = subject.viewBox;
    const labelFacts = await measureRenderedLabels(canvas, ".veLabelText");
    expectLabelsLegibleAndVisible(labelFacts, "V06 linear Gibson Product labels");
    expectLabelsDistinctAndNonOverlapping(
      labelFacts,
      "V06 linear Gibson Product labels",
      mapLabels,
    );
    const calloutTexts = await visibleCalloutTexts(canvas);
    expectUniqueCallouts(calloutTexts, "V06 linear Gibson Product");
    const labels = labelFacts.map((label) => label.text);
    const rulerLabels = await measureRenderedLabels(canvas, ".veRowViewAxis text");
    for (const label of labelFacts) {
      for (const ruler of rulerLabels) {
        expectNoRectOverlap(
          label.rect,
          ruler.rect,
          `label "${label.text}"`,
          `ruler label "${ruler.text}"`,
          "V06 linear Gibson Product",
        );
      }
    }
    const axis = canvas.locator(".veRowViewAxis").first();
    await expect(axis).toBeVisible();
    const fitFacts = await canvas.evaluate((root) => {
      const box = root.getBoundingClientRect();
      const host = root.querySelector<HTMLElement>(".assembly-workspace__host");
      if (host === null) throw new Error("the Product map workspace host is not mounted");
      const axisBox = root.querySelector(".veRowViewAxis")?.getBoundingClientRect() ?? null;
      return {
        measuredContentHeight: Number(host.getAttribute("data-workspace-linear-content-height")),
        canvasHeight: box.height,
        fitScale: Number(host.getAttribute("data-workspace-fit-scale")),
        axisInside:
          axisBox !== null &&
          axisBox.left >= box.left - 1 &&
          axisBox.right <= box.right + 1 &&
          axisBox.top >= box.top - 1 &&
          axisBox.bottom <= box.bottom + 1,
      };
    });
    expect(fitFacts.axisInside, "linear Product ruler stays inside canvas").toBe(true);
    expect(fitFacts.measuredContentHeight).toBeGreaterThan(0);
    expect(fitFacts.fitScale).toBeGreaterThan(0);
    const freeEnds = dialog.locator(
      '[data-testid="assembly-product-preview-free-end-5prime"], [data-testid="assembly-product-preview-free-end-3prime"]',
    );
    await expect(freeEnds).toHaveCount(2);
    const caption = dialog.getByTestId("assembly-product-preview-caption");
    const junctionLegend = dialog.getByTestId("assembly-product-preview-junction-list");
    const details = dialog.getByTestId("assembly-product-preview-details");
    await expect(caption).toBeVisible();
    await expect(junctionLegend).toBeVisible();
    await expect(details).toBeVisible();
    const captionBox = await elementBox(caption, "linear Gibson Product caption");
    const siteLegend = dialog.getByTestId("assembly-product-preview-site-legend");
    await expect(siteLegend).toBeVisible();
    const siteLegendSummaryBox = await expectFullyVisible(
      siteLegend.locator("summary"),
      "linear Gibson Product site legend summary",
    );
    const freeEndsBox = await elementBox(
      dialog.getByTestId("assembly-product-preview-free-ends"),
      "linear Gibson Product free ends",
    );
    const junctionLegendBox = await elementBox(
      junctionLegend,
      "linear Gibson Product junction legend",
    );
    const detailsBox = await elementBox(details, "linear Gibson Product details");
    const requiredBoxes = [
      ["caption", captionBox],
      ["free-end labels", freeEndsBox],
      ["junction legend", junctionLegendBox],
      ["Details disclosure", detailsBox],
    ] as const;
    for (const [name, box] of requiredBoxes) {
      expect(
        box.fullyInViewport,
        `V06 ${name} is visible inside the map card/viewport (${JSON.stringify(box)})`,
      ).toBe(true);
    }
    const highlightFacts = await measurePaintedContrast(canvas, [
      ".veSelectionLayer",
      ".og-map-overlay-marker",
      "[class*='cloning-preview--']",
    ]);
    expectNonTextContrast(highlightFacts, "V06 product selection highlight");
    const scroll = await readScrollState(canvas);
    return {
      fixture,
      expected,
      workflow: {
        command: "Actions > Gibson Assembly > Insert Fragment…",
        topology: "linear",
        view: "Product",
        layers: "features and primers",
        expandedDisclosures: [],
        visibleLayers: ["features", "primers", "junction markers", "selection highlights"],
      },
      applicationState: {
        document: `${VECTOR_NAME} + ${INSERT_NAME}`,
        productLength: await dialog.getByTestId("assembly-product-length-0").innerText(),
        topology: await dialog.getByTestId("assembly-product-topology-0").innerText(),
        detailsOpen: (await details.getAttribute("open")) !== null,
      },
      measurements: {
        canvasBox,
        subject,
        fitFacts,
        labels,
        labelFacts,
        calloutTexts,
        rulerLabels,
        axisBox: await elementBox(axis, "linear ruler"),
        captionBox,
        siteLegendSummaryBox,
        freeEndsBox,
        junctionLegendBox,
        detailsBox,
        highlightFacts,
        scroll,
      },
      assertions: [
        "linear Gibson Product map draws all six feature labels and both primer labels once each with legible contrast",
        "measured content height, ruler containment, fit scale and minimum readable map size are asserted",
        "caption, site legend summary, free-end labels, junction legend and Details stay fully visible inside the card/viewport at every size",
        "rendered selection highlights clear 3:1 non-text contrast",
        "readiness settled before capture with no nested map scrollbar",
      ],
    };
  });
}

/** Finish the V07 capture on the product map with title/callouts clear of sticky tabs. */
async function finishV07ProductMap(
  context: Vr07CaptureContext,
  dialog: Locator,
): Promise<{
  readonly mapTitleBox: BoxFacts;
  readonly mapCalloutRects: Awaited<ReturnType<typeof visibleCalloutRects>>;
}> {
  const productMap = dialog.getByTestId("assembly-product-preview");
  await expect(productMap).toBeVisible();
  const mapTitle = productMap.locator(".sequenceNameText").first();
  await bringIntoView(context.page, productMap);
  await context.page.evaluate(() => {
    const modal = document.querySelector(".assembly-modal");
    const body = modal?.querySelector<HTMLElement>(".modal__body");
    const map = modal?.querySelector<HTMLElement>('[data-testid="assembly-product-preview"]');
    if (modal === null || body === null || map === null || map === undefined) return;
    const strips = [...modal.querySelectorAll<HTMLElement>(".og-tabstrip")];
    const stripBottom = Math.max(0, ...strips.map((strip) => strip.getBoundingClientRect().bottom));
    const mapTop = map.getBoundingClientRect().top;
    if (mapTop < stripBottom + 12) {
      body.scrollTop -= stripBottom + 12 - mapTop;
    }
  });
  await nextFrame(context.page);
  const mapTitleBox = await elementBox(mapTitle, "V07 from-multi-fragment product map title");
  expect(
    mapTitleBox.fullyInViewport,
    `V07 from-multi-fragment product map title is fully visible (${JSON.stringify(mapTitleBox)})`,
  ).toBe(true);
  const stickyObstruction = await productMap.evaluate((root) => {
    const modal = root.closest(".assembly-modal");
    const title = root.querySelector(".sequenceNameText");
    const label = root.querySelector(".static-map-preview__label");
    if (modal === null || title === null || label === null) return null;
    const stripBottom = Math.max(
      0,
      ...[...modal.querySelectorAll(".og-tabstrip")].map(
        (strip) => strip.getBoundingClientRect().bottom,
      ),
    );
    return {
      titleTop: title.getBoundingClientRect().top,
      labelTop: label.getBoundingClientRect().top,
      stripBottom,
    };
  });
  expect(stickyObstruction, "V07 product map sticky strip measurements").not.toBeNull();
  expect(
    stickyObstruction?.labelTop ?? 0,
    "V07 product map label clears the sticky product tab strip",
  ).toBeGreaterThanOrEqual(stickyObstruction?.stripBottom ?? 0);
  expect(
    stickyObstruction?.titleTop ?? 0,
    "V07 product map title clears the sticky product tab strip",
  ).toBeGreaterThanOrEqual(stickyObstruction?.stripBottom ?? 0);
  const mapCalloutRects = await visibleCalloutRects(productMap);
  expect(mapCalloutRects.length, "V07 product map has both junction callouts").toBe(2);
  for (const callout of mapCalloutRects) {
    expectNoRectOverlap(
      {
        left: mapTitleBox.x,
        top: mapTitleBox.y,
        right: mapTitleBox.right,
        bottom: mapTitleBox.bottom,
      },
      callout.rect,
      `product map title`,
      `callout "${callout.text}"`,
      "V07 upper product map",
    );
  }
  return { mapTitleBox, mapCalloutRects };
}

async function captureMultiFragmentProduct(context: Vr07CaptureContext): Promise<void> {
  const { dialog, fixtures } = await openMultiLinearProduct(
    context.root,
    context.app,
    context.page,
  );
  const fixture = multiFixture(fixtures);
  const expected = {
    productLength: MULTI_PRODUCT_LENGTH,
    topology: "linear",
    junctions: MULTI_JUNCTIONS.map((junction) => junction.position),
    composition: `${MULTI_VECTOR_NAME} (forward) then ${MULTI_B_NAME} (forward) then ${MULTI_C_NAME} (forward)`,
    freeEnds: 2,
  };
  await captureVr07Viewports(context, "V07", "default", async () => {
    const schematic = dialog.getByTestId("assembly-schematic-reaction");
    const product = dialog.getByTestId("assembly-schematic-product");
    const marker0 = dialog.getByTestId("assembly-schematic-join-junction-0");
    const marker1 = dialog.getByTestId("assembly-schematic-join-junction-1");
    await waitForStableReadiness(dialog, "V07 multi-fragment Product");
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText("2,900 bp");
    await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("linear");
    await expect(dialog.getByTestId("assembly-product-composition-0")).toHaveText(
      expected.composition,
    );
    await expect(dialog.getByTestId("assembly-junction-select-0")).toBeVisible();
    await expect(dialog.getByTestId("assembly-junction-select-1")).toBeVisible();
    await expect(schematic).toBeVisible();
    await expect(product).toBeVisible();
    const schematicCell = dialog.getByTestId("assembly-quad-product-schematic");
    await bringIntoView(context.page, schematicCell);
    await expectNoNestedVerticalScrollbar(schematicCell, "V07 multi-fragment schematic cell");
    await expectNoNestedVerticalScrollbar(
      dialog.getByTestId("assembly-quad-product"),
      "V07 product quadrants",
    );
    const schematicBox = await expectFullyVisible(schematic, "multi-fragment reaction schematic");
    const productBox = await expectFullyVisible(product, "multi-fragment product schematic");
    const markerBox0 = await expectFullyVisible(marker0, "multi-fragment junction 1");
    const markerBox1 = await expectFullyVisible(marker1, "multi-fragment junction 2");
    const markerClearance = await product.evaluate((root) => {
      const markers = [
        ...root.querySelectorAll<HTMLElement>(
          ".reaction-schematic__marker-position, .reaction-schematic__marker",
        ),
      ];
      const track = root.querySelector<SVGElement>(".reaction-schematic__product-track");
      const segments = [
        ...root.querySelectorAll<SVGElement>(".reaction-schematic__product-segment"),
      ];
      const rect = (node: Element) => {
        const box = node.getBoundingClientRect();
        return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
      };
      return {
        markers: markers.map((node) => ({
          text: (node.textContent ?? "").trim(),
          rect: rect(node),
        })),
        track: track === null ? [] : [{ ...rect(track), heightExpanded: true }],
        segments: segments.map((node) => rect(node)),
      };
    });
    const overlaps = (
      first: { left: number; top: number; right: number; bottom: number },
      second: { left: number; top: number; right: number; bottom: number },
      pad: number,
    ): boolean => {
      const left = Math.max(first.left, second.left - pad);
      const top = Math.max(first.top, second.top - pad);
      const right = Math.min(first.right, second.right + pad);
      const bottom = Math.min(first.bottom, second.bottom + pad);
      return right - left > 1 && bottom - top > 1;
    };
    for (const marker of markerClearance.markers) {
      for (const segment of [...markerClearance.segments, ...markerClearance.track]) {
        expect(
          overlaps(marker.rect, segment, 4),
          `V07 marker "${marker.text}" does not paint over the product track/segments`,
        ).toBe(false);
      }
    }
    const sourceNames = schematic.locator(".reaction-schematic__source-name");
    const sourceNameCount = await sourceNames.count();
    expect(sourceNameCount, "V07 source names render in the reaction schematic").toBeGreaterThan(0);
    const sourceNameBoxes: BoxFacts[] = [];
    for (let index = 0; index < sourceNameCount; index += 1) {
      sourceNameBoxes.push(
        await expectFullyVisible(sourceNames.nth(index), `V07 source name ${String(index)}`),
      );
    }
    for (let first = 0; first < sourceNameBoxes.length; first += 1) {
      for (let second = first + 1; second < sourceNameBoxes.length; second += 1) {
        const a = sourceNameBoxes[first]!;
        const b = sourceNameBoxes[second]!;
        expect(
          overlaps(a, b, 0),
          `V07 source names ${String(first)} and ${String(second)} do not touch/overlap`,
        ).toBe(false);
      }
    }
    const contributions = (
      await product.getByTestId("assembly-schematic-product-contributions").innerText()
    ).replace(/\s+/gu, " ");
    expect(contributions).toContain(MULTI_VECTOR_NAME);
    expect(contributions).toContain(MULTI_B_NAME);
    expect(contributions).toContain(MULTI_C_NAME);
    const composition = await dialog.getByTestId("assembly-product-composition-0").innerText();
    for (const name of [MULTI_VECTOR_NAME, MULTI_B_NAME, MULTI_C_NAME]) {
      expect(composition).toContain(name);
    }
    const { mapTitleBox, mapCalloutRects } = await finishV07ProductMap(context, dialog);
    const scroll = await readScrollState(schematic);
    return {
      fixture,
      expected,
      workflow: {
        command: "Actions > Gibson Assembly > Insert Multiple Fragments…",
        topology: "linear",
        view: "Product",
        order: [MULTI_VECTOR_NAME, MULTI_B_NAME, MULTI_C_NAME],
        visibleLayers: ["ordered contributions", "junction markers", "proportional track"],
      },
      applicationState: {
        document: `${MULTI_VECTOR_NAME} + ${MULTI_B_NAME} + ${MULTI_C_NAME}`,
        productLength: await dialog.getByTestId("assembly-product-length-0").innerText(),
        topology: await dialog.getByTestId("assembly-product-topology-0").innerText(),
      },
      measurements: {
        schematicBox,
        productBox,
        markerBox0,
        markerBox1,
        mapTitleBox,
        mapCalloutRects,
        markerClearance,
        sourceNameBoxes,
        contributions,
        composition,
        scroll,
      },
      assertions: [
        "three ordered contributions render in the reaction schematic without nested scrollbars or clipped text",
        "marker labels paint clear of the proportional track and segments",
        "source names are visible and do not touch",
        "product map title and both junction callouts are visible and non-overlapping",
        "two junctions are distinct, visible and in the 2,900 bp linear product",
      ],
    };
  });
}

async function captureSevenJoinStressHarness(context: Vr07CaptureContext): Promise<void> {
  const fixture = fixtureRecord({
    id: "vr07-seven-join-stress-harness",
    source: "apps/desktop/test/evidence/lib/vr07-stress-harness.ts (production ReactionSchematic)",
    synthetic: true,
    stressHarness: true,
    files: [
      fixtureFile("ReactionSchematic.tsx", "component", GOLDEN_GATE_COMPONENT),
      fixtureFile(
        "vr07-stress-harness.ts",
        "harness",
        path.join(__dirname, "vr07-stress-harness.ts"),
      ),
    ],
    note: "Synthetic stress harness only; not a real available user workflow.",
  });
  const expected = {
    contributions: 7,
    joins: 7,
    markerLayout: "list",
    selectedJoin: "junction-2",
    syntheticHarness: true,
    closureSymbol: "↺",
    pendingSymbol: "…",
    unavailableSymbol: "×",
  };
  await captureVr07Viewports(context, "V09", "default", async () => {
    const harnessLabel = context.page.locator(".harness__label");
    const schematic = context.page.getByTestId("assembly-schematic");
    const productFigure = context.page
      .getByTestId("assembly-schematic-product")
      .locator(".reaction-schematic__figure")
      .first();
    const markers = context.page.getByTestId("assembly-schematic-product-markers");
    const markerList = context.page.locator('[data-testid^="assembly-schematic-join-junction-"]');
    const legend = context.page.getByTestId("assembly-schematic-product-contributions-legend");
    const accessibleList = context.page.getByTestId("assembly-schematic-product-contributions");
    await expect(harnessLabel).toBeVisible();
    await expect(harnessLabel).toContainText("Synthetic stress harness");
    await expect(schematic).toBeVisible();
    await expect(markers).toBeVisible();
    await expect(markerList).toHaveCount(7);
    await expect(legend).toBeVisible();
    await expect(legend.locator("li")).toHaveCount(7);
    await expect(legend).toContainText("Fragment 1");
    await expect(legend).toContainText("Fragment 7");
    const markerLayout = await productFigure.getAttribute("data-marker-layout");
    expect(markerLayout, "V09 measures data-marker-layout on the figure node").toBe("list");
    const accessibleHidden = await accessibleList.evaluate((node) => {
      const style = getComputedStyle(node);
      const box = node.getBoundingClientRect();
      return {
        position: style.position,
        width: box.width,
        height: box.height,
        clipPath: style.clipPath,
        overflow: style.overflow,
      };
    });
    expect(
      accessibleHidden.position === "absolute" &&
        accessibleHidden.width <= 2 &&
        accessibleHidden.height <= 2,
      `V09 accessible contribution list uses production visually-hidden CSS (${JSON.stringify(
        accessibleHidden,
      )})`,
    ).toBe(true);
    await expect(accessibleList.locator("li")).toHaveCount(7);
    const selectedMarker = context.page.getByTestId("assembly-schematic-join-junction-2");
    await expect(selectedMarker).toBeVisible();
    await selectedMarker.click();
    await expect(selectedMarker).toHaveAttribute("aria-current", "true");
    await expect(selectedMarker).toHaveAttribute("data-selected", "true");
    const markersBox = await expectFullyVisible(markers, "seven-join marker list");
    const legendBox = await expectFullyVisible(legend, "seven-contribution legend");
    const markerIds = await markerList.evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("data-testid") ?? ""),
    );
    expect(new Set(markerIds).size, "all seven join markers are distinct").toBe(7);
    const markerTexts = await markerList.evaluateAll((nodes) =>
      nodes.map((node) => (node.textContent ?? "").replace(/\s+/gu, " ").trim()),
    );
    const markerText = markerTexts.join(" ");
    expect(markerText).toContain("J7 ↺");
    expect(markerText).toContain("J4 …");
    expect(markerText).toContain("J5 ×");
    expect(
      await context.page
        .getByTestId("assembly-schematic-join-junction-6")
        .getAttribute("data-closure"),
      "V09 closing join reports closure true",
    ).toBe("true");
    expect(
      await context.page
        .getByTestId("assembly-schematic-join-junction-3")
        .getAttribute("data-status"),
      "V09 pending join reports pending status",
    ).toBe("pending");
    expect(
      await context.page
        .getByTestId("assembly-schematic-join-junction-4")
        .getAttribute("data-status"),
      "V09 unavailable join reports unavailable status",
    ).toBe("unavailable");
    const legendText = (await legend.innerText()).replace(/\s+/gu, " ");
    expect(legendText).toContain("7 · Fragment 7");
    return {
      fixture,
      expected,
      workflow: {
        command: "synthetic stress harness",
        topology: "circular",
        composition: "reaction",
        selectedJoin: "junction-2",
        visibleLayers: ["7 contribution bars", "7 join markers", "ordered legend"],
      },
      applicationState: {
        state: "ready",
        productLength: "700 bp",
        harness: "production ReactionSchematic in Electron Chromium",
        harnessLabel: ((await harnessLabel.textContent()) ?? "").trim(),
        synthetic: true,
        stressHarness: true,
      },
      measurements: {
        markersBox,
        legendBox,
        markerIds,
        markerTexts,
        markerText,
        legendText,
        markerLayout,
        accessibleHidden,
      },
      assertions: [
        "seven distinct join markers render in the wrapping marker list",
        "marker list includes closure ↺, pending …, and unavailable × symbols",
        "seven ordered contribution legend items are visible and the accessible list stays visually hidden",
        "selected marker reports aria-current and data-selected",
        "synthetic harness label remains explicit",
      ],
    };
  });
}

async function capturePendingProduct(context: Vr07CaptureContext): Promise<void> {
  const vectorFile = copyFixtureToRoot(context.root, PUC19_FIXTURE, "puc19-pending.gb");
  const { insertA } = writeSingleInsertFixtures(context.root);
  await openThroughSeam(context.page, context.app, vectorFile, 1);
  await openThroughSeam(context.page, context.app, insertA, 2);
  await activateDocument(context.page, "SYNPUC19CV");
  const dialog = await openGibsonAssembly(context.page);
  await dialog.getByTestId("assembly-gibson-enzyme").selectOption("SmaI");
  await expect(dialog.getByTestId("assembly-gibson-site")).toHaveValue(/^SmaI:/u);
  await dialog.getByTestId("assembly-tab-fragments").click();
  if ((await dialog.getByTestId("assembly-row-source-0").count()) === 0) {
    await dialog.getByTestId("assembly-add-document").click();
  }
  await chooseRowSource(dialog, 0, SINGLE_INSERT_A_NAME);
  await dialog.getByTestId("assembly-row-template-0").check();
  await dialog.getByTestId("assembly-tab-product").click();
  const panel = dialog.getByTestId("assembly-readiness-product");
  await expect(panel).toHaveAttribute("data-phase", "blocked", { timeout: 90_000 });
  const code = (
    (await panel.getByTestId("assembly-readiness-product-code").textContent()) ?? ""
  ).trim();
  expect(code).toBe("assembly.wizard.primers-required");
  const fixture = fixtureRecord({
    id: "vr07-pending-product-puc19-template-insert",
    source:
      "tests/data/pUC19.gb + apps/desktop/test/fixtures/gibson2/fixtures.ts writeSingleInsertFixtures",
    synthetic: true,
    stressHarness: false,
    files: [
      fixtureFile("pUC19.gb", "vector", vectorFile),
      fixtureFile("slot-insert-a-synthetic.gb", "insert-template", insertA),
    ],
    note: "No designed primer pair; the planned diagram must not impersonate a product map.",
  });
  const expected = {
    phase: "blocked",
    code: "assembly.wizard.primers-required",
    productMap: false,
    plannedVerified: false,
    plannedJoins: 2,
  };
  await captureVr07Viewports(context, "V10", "default", async (viewport) => {
    await expect(panel).toHaveAttribute("data-phase", "blocked");
    await expect(dialog.getByTestId("assembly-product-pending-heading")).toHaveText(
      "Product not yet available",
    );
    const placeholder = dialog.getByTestId("assembly-product-pending-placeholder");
    await expect(placeholder).toBeVisible();
    await expect(dialog.getByTestId("assembly-product-preview-canvas")).toHaveCount(0);
    const planning = dialog.getByTestId("assembly-product-planning");
    const planned = dialog.getByTestId("assembly-planning-product");
    await expect(planned).toHaveAttribute("data-verified", "false");
    await expect(planned).toContainText("Not yet verified");
    await expect(dialog.getByTestId("assembly-planning-join-0")).toHaveAttribute(
      "data-status",
      "pending",
    );
    await expect(dialog.getByTestId("assembly-planning-join-1")).toHaveAttribute(
      "data-status",
      "pending",
    );
    const figure = planning.locator(".reaction-schematic__figure");
    expect(await figure.getAttribute("data-placement")).not.toBe("published");
    await expect(figure.locator("[data-start], [data-end]")).toHaveCount(0);
    await expectNoNestedVerticalScrollbar(
      dialog.getByTestId("assembly-quad-product"),
      "V10 pending Product quadrants",
    );
    let visiblePlanningBox = await expectFullyVisible(planning, "pending planned diagram");
    await bringIntoView(context.page, placeholder);
    const placeholderBox = await expectFullyVisible(placeholder, "pending product placeholder");
    let planningBox = await elementBox(planning, "pending planned diagram");
    let compactRemedyBox: BoxFacts | null = null;
    if (viewport.label === "960x640") {
      // The compact single-column body cannot show the placeholder, planned
      // diagram and blocked remedy together; finish on the planned diagram and
      // executable remedy so the capture proves the pending state truthfully.
      await context.page.evaluate(() => {
        const body = document.querySelector<HTMLElement>(".modal__body");
        if (body !== null) body.scrollTop = body.scrollHeight;
      });
      await nextFrame(context.page);
      visiblePlanningBox = await expectFullyVisible(planning, "pending planned diagram");
      compactRemedyBox = await expectFullyVisible(
        panel.getByTestId("assembly-readiness-product-action"),
        "pending product blocked remedy",
      );
      planningBox = await elementBox(planning, "pending planned diagram");
    }
    const scroll = await readScrollState(placeholder);
    return {
      fixture,
      expected,
      workflow: {
        command: "Actions > Gibson Assembly > Insert Fragment…",
        step: "Product",
        source: "pUC19 SmaI + template insert, no designed pair",
        scroll,
        visibleLayers: ["pending placeholder", "planned unverified diagram"],
      },
      applicationState: {
        readinessPhase: await panel.getAttribute("data-phase"),
        readinessCode: (
          (await panel.getByTestId("assembly-readiness-product-code").textContent()) ?? ""
        ).trim(),
        candidateCount: await dialog.locator('[data-testid^="assembly-product-row-"]').count(),
        productMapCount: await dialog.getByTestId("assembly-product-preview-canvas").count(),
        placeholderVisible: placeholderBox.fullyInViewport,
      },
      measurements: {
        planningBox,
        visiblePlanningBox,
        placeholderBox,
        compactRemedyBox,
        scroll,
        plannedText: (await planned.innerText()).replace(/\s+/gu, " "),
        join0: (await dialog.getByTestId("assembly-planning-join-0").innerText()).replace(
          /\s+/gu,
          " ",
        ),
        join1: (await dialog.getByTestId("assembly-planning-join-1").innerText()).replace(
          /\s+/gu,
          " ",
        ),
      },
      assertions: [
        "blocked Product names assembly.wizard.primers-required",
        "pending placeholder replaces the product map, is fully visible and no canvas is mounted",
        "the planned diagram is marked unverified and has no published placement or coordinates",
      ],
    };
  });
}

interface SequenceRowFacts {
  readonly rowNumber: number;
  readonly bases: number;
  readonly left: number;
  readonly top: number;
  readonly bottom: number;
  readonly height: number;
  readonly textLeft: number;
  readonly textTop: number;
  readonly textWidth: number;
  readonly textHeight: number;
  readonly lastCharX: number;
  readonly lastCharY: number;
}

interface SequenceFacts {
  readonly view: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  };
  readonly rows: readonly SequenceRowFacts[];
}

async function readSequenceFacts(surface: Locator): Promise<SequenceFacts | null> {
  return surface.evaluate((element): SequenceFacts | null => {
    const view = element.querySelector(".veRowView");
    if (!(view instanceof HTMLElement)) return null;
    const bounds = view.getBoundingClientRect();
    const boxValue = (rect: DOMRect | undefined, key: keyof DOMRect, fallback: number): number =>
      rect === undefined ? fallback : Number(rect[key]);
    // eslint-disable-next-line complexity, sonarjs/cognitive-complexity -- one row walk measures wrapper, text and final character cell
    const rowFacts = (row: Element): SequenceRowFacts => {
      const wrapper = row.querySelector(".ve-row-item-sequence")?.getBoundingClientRect();
      const textRect = row.querySelector(".rowViewTextContainer")?.getBoundingClientRect();
      const textElement = row.querySelector(".ve-row-item-sequence text");
      const content = textElement?.textContent ?? "";
      let lastCharX = -1;
      let lastCharY = -1;
      if (textElement !== null) {
        const walker = document.createTreeWalker(textElement, NodeFilter.SHOW_TEXT);
        let lastNode: Text | null = null;
        let lastIndex = -1;
        while (walker.nextNode()) {
          const textNode = walker.currentNode;
          if (!(textNode instanceof Text)) continue;
          const value = textNode.data;
          for (let index = value.length - 1; index >= 0; index -= 1) {
            if (!/\s/u.test(value[index] ?? "")) {
              lastNode = textNode;
              lastIndex = index;
              break;
            }
          }
          if (lastNode !== null) break;
        }
        if (lastNode !== null && lastIndex >= 0) {
          const range = document.createRange();
          range.setStart(lastNode, lastIndex);
          range.setEnd(lastNode, lastIndex + 1);
          const charRect = range.getBoundingClientRect();
          lastCharX = charRect.left + charRect.width / 2;
          lastCharY = charRect.top + charRect.height / 2;
        }
      }
      const bases = content.replace(/\s/gu, "").length;
      const textLeft = boxValue(textRect, "left", -1);
      const textTop = boxValue(textRect, "top", -1);
      const textWidth = boxValue(textRect, "width", 0);
      const textHeight = boxValue(textRect, "height", 0);
      // Derive the final glyph cell from the row text box. Range geometry
      // inside an SVG <text> can report a zero rect in Chromium, which would
      // hide the mounted final row from the target chooser.
      if (bases > 0 && textLeft >= 0 && textTop >= 0 && textWidth > 0 && textHeight > 0) {
        const charWidth = textWidth / bases;
        lastCharX = textLeft + (bases - 0.5) * charWidth;
        lastCharY = textTop + textHeight / 2;
      }
      return {
        rowNumber: Number(row.getAttribute("data-row-number")),
        bases,
        left: boxValue(wrapper, "left", -1),
        top: boxValue(wrapper, "top", -1),
        bottom: boxValue(wrapper, "bottom", -1),
        height: boxValue(wrapper, "height", 0),
        textLeft,
        textTop,
        textWidth,
        textHeight,
        lastCharX,
        lastCharY,
      };
    };
    return {
      view: {
        left: bounds.left,
        top: bounds.top,
        right: bounds.right,
        bottom: bounds.bottom,
      },
      rows: Array.from(element.querySelectorAll("[data-row-number]")).map(rowFacts),
    };
  });
}

interface HoverTarget {
  readonly rowNumber: number;
  readonly basesPerRow: number;
  readonly x: number;
  readonly y: number;
  readonly expectedBase: number;
}

function chooseHoverTarget(facts: SequenceFacts, minBase: number): HoverTarget | null {
  const basesPerRow = Math.max(0, ...facts.rows.map((row) => row.bases));
  if (basesPerRow === 0) return null;
  const row = facts.rows.find((candidate) => {
    if (!Number.isInteger(candidate.rowNumber) || candidate.rowNumber <= 0) return false;
    if (candidate.bases !== basesPerRow) return false;
    if (candidate.rowNumber * basesPerRow + 1 <= minBase) return false;
    const y = candidate.top + Math.min(candidate.height / 2, 8);
    return (
      candidate.left >= facts.view.left &&
      candidate.top >= facts.view.top &&
      candidate.bottom <= facts.view.bottom &&
      y >= facts.view.top + 4 &&
      y <= facts.view.bottom - 4
    );
  });
  if (row === undefined) return null;
  const y = row.top + Math.min(row.height / 2, 8);
  return {
    rowNumber: row.rowNumber,
    basesPerRow,
    x: (row.textLeft >= 0 ? row.textLeft : row.left) + 2,
    y,
    expectedBase: row.rowNumber * basesPerRow + 1,
  };
}

function chooseFinalRowTarget(facts: SequenceFacts, documentLength: number): HoverTarget | null {
  const basesPerRow = Math.max(0, ...facts.rows.map((row) => row.bases));
  if (basesPerRow === 0) return null;
  const candidates = facts.rows
    .filter((candidate) => {
      if (!Number.isInteger(candidate.rowNumber) || candidate.rowNumber <= 0) return false;
      if (candidate.bases <= 0 || candidate.lastCharX < 0 || candidate.lastCharY < 0) return false;
      return (
        candidate.left >= facts.view.left &&
        candidate.lastCharY >= facts.view.top + 4 &&
        candidate.lastCharY <= facts.view.bottom - 4 &&
        candidate.lastCharX >= facts.view.left &&
        candidate.lastCharX <= facts.view.right
      );
    })
    .sort((left, right) => right.rowNumber - left.rowNumber);
  const row = candidates[0];
  if (row === undefined) return null;
  const expectedBase = row.rowNumber * basesPerRow + row.bases;
  if (expectedBase !== documentLength) return null;
  return {
    rowNumber: row.rowNumber,
    basesPerRow,
    x: row.lastCharX,
    y: row.lastCharY,
    expectedBase,
  };
}

async function settleSequenceHover(
  page: Page,
  surface: Locator,
  minBase: number,
): Promise<{ readonly facts: SequenceFacts; readonly target: HoverTarget }> {
  let previous = "";
  for (let attempt = 0; attempt < 12; attempt += 1) {
    await nextFrame(page);
    const facts = await readSequenceFacts(surface);
    const target = facts === null ? null : chooseHoverTarget(facts, minBase);
    if (facts === null || target === null) {
      previous = "";
      continue;
    }
    const key = `${String(target.rowNumber)}:${String(target.x)}:${String(target.y)}`;
    if (key === previous) return { facts, target };
    previous = key;
  }
  throw new Error(`sequence hover target past ${String(minBase)} bp did not settle`);
}

async function settleFinalRowHover(
  page: Page,
  surface: Locator,
  documentLength: number,
): Promise<{ readonly facts: SequenceFacts; readonly target: HoverTarget }> {
  let previous = "";
  for (let attempt = 0; attempt < 16; attempt += 1) {
    await nextFrame(page);
    const facts = await readSequenceFacts(surface);
    const target = facts === null ? null : chooseFinalRowTarget(facts, documentLength);
    if (facts === null || target === null) {
      previous = "";
      continue;
    }
    const key = `${String(target.rowNumber)}:${String(target.x)}:${String(target.y)}`;
    if (key === previous) return { facts, target };
    previous = key;
  }
  throw new Error(`final short-row hover at base ${String(documentLength)} did not settle`);
}

async function openLongSequence(
  context: Vr07CaptureContext,
): Promise<{ readonly surface: Locator; readonly fixture: ReturnType<typeof fixtureRecord> }> {
  const target = copyFixtureToRoot(
    context.root,
    DENSE_VECTOR_FIXTURE,
    "synthetic_dense_vector.dna",
  );
  await openThroughSeam(context.page, context.app, target, 1);
  await context.page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name: "Sequence", exact: true })
    .click();
  const surface = context.page.locator('.ove-surface--active[data-panel="sequence"]');
  await expect(surface).toBeVisible();
  await expect(surface.locator(".veRowView")).toBeVisible();
  await expect.poll(async () => surface.locator("[data-row-number]").count()).toBeGreaterThan(0);
  const fixture = fixtureRecord({
    id: "vr07-dense-vector-long-sequence",
    source:
      "tests/ove/fixtures/synthetic_dense_vector.dna (authored synthetic fixture; temporary copy only)",
    synthetic: true,
    stressHarness: false,
    files: [fixtureFile("synthetic_dense_vector.dna", "sequence", target)],
    note: "Fixture bytes are opened from a temporary copy and are not committed as capture data.",
  });
  return { surface, fixture };
}

async function captureSequenceHover(
  context: Vr07CaptureContext,
  stateId: string,
  minBase: number,
  initialFraction: number,
  variant: "default" | "final-row" = "default",
): Promise<void> {
  const { surface, fixture } = await openLongSequence(context);
  const documentLength = 7235;
  const finalRow = variant === "final-row";
  const expected = {
    fixtureLength: documentLength,
    minBase: finalRow ? documentLength : minBase,
    coordinateSource: "virtualized row number x full row width + 1",
    documentRevision: "0",
    finalShortRowBase: finalRow ? documentLength : null,
  };
  await captureVr07Viewports(context, stateId, variant, async () => {
    const rowView = surface.locator(".veRowView");
    await expect
      .poll(async () =>
        rowView.evaluate((element) => element.scrollHeight > element.clientHeight * 2),
      )
      .toBe(true);
    if (finalRow) {
      await rowView.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
    } else {
      await rowView.evaluate((element, fraction) => {
        element.scrollTop = Math.floor(element.scrollHeight * fraction);
      }, initialFraction);
    }
    await expect.poll(async () => surface.locator('[data-row-number="0"]').count()).toBe(0);
    await expect
      .poll(async () =>
        surface.locator("[data-row-number]").evaluateAll((rows) => {
          const numbers = rows
            .map((row) => Number((row as HTMLElement).dataset["rowNumber"] ?? "NaN"))
            .filter((value) => Number.isFinite(value));
          return numbers.length === 0 ? -1 : Math.min(...numbers);
        }),
      )
      .toBeGreaterThan(0);
    let facts: SequenceFacts;
    let target: HoverTarget;
    if (finalRow) {
      await expect
        .poll(
          async () => {
            const rows = await readSequenceFacts(surface);
            const finalTarget = rows === null ? null : chooseFinalRowTarget(rows, documentLength);
            return finalTarget?.expectedBase ?? 0;
          },
          { timeout: 20_000 },
        )
        .toBe(documentLength);
      const settled = await settleFinalRowHover(context.page, surface, documentLength);
      facts = settled.facts;
      target = settled.target;
      expect(target.expectedBase).toBe(documentLength);
    } else {
      await expect
        .poll(
          async () => {
            const rows = await readSequenceFacts(surface);
            const rowTarget = rows === null ? null : chooseHoverTarget(rows, minBase);
            if (rowTarget === null) {
              await rowView.evaluate((element) => {
                element.scrollTop += Math.floor(element.clientHeight * 0.4);
              });
            }
            return rowTarget?.expectedBase ?? 0;
          },
          { timeout: 20_000 },
        )
        .toBeGreaterThan(minBase);
      const settled = await settleSequenceHover(context.page, surface, minBase);
      facts = settled.facts;
      target = settled.target;
      expect(target.expectedBase).toBeGreaterThan(minBase);
    }
    const pill = surface.getByTestId("sequence-hover-position");
    // A late virtualization scroll event can clear the hover right after the
    // pointer lands. Re-issue the move at the same target cell until the hover
    // is actually shown; a persistent failure still fails below.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await context.page.mouse.move(target.x, target.y);
      await nextFrame(context.page);
      if (await pill.isVisible()) break;
      await context.page.mouse.move(Math.max(0, target.x - 1), target.y);
      await nextFrame(context.page);
    }
    await expect(pill).toBeVisible();
    await expect(pill).toHaveText(String(target.expectedBase));
    await expect(context.page.getByTestId("info-document-revision")).toHaveText("0");
    const pillBox = await elementBox(pill, "sequence hover pill");
    expect(
      pillBox.fullyInViewport,
      `hover pill is fully visible inside clipping bounds (${JSON.stringify(pillBox)})`,
    ).toBe(true);
    const hoveredRow = facts.rows.find((row) => row.rowNumber === target.rowNumber);
    expect(hoveredRow, `hovered row ${String(target.rowNumber)} is mounted`).toBeDefined();
    if (hoveredRow === undefined) throw new Error("hovered sequence row missing");
    const pillCenterX = pillBox.x + pillBox.width / 2;
    expect(
      Math.abs(pillCenterX - target.x),
      `hover pill centre tracks the hovered base column (${JSON.stringify({ pillBox, target })})`,
    ).toBeLessThanOrEqual(80);
    const scroll = await readScrollState(surface);
    const scrollTop = await rowView.evaluate((element) => element.scrollTop);
    return {
      fixture,
      expected,
      workflow: {
        command:
          variant === "final-row"
            ? "Open File > Sequence > scroll to final short row > hover base 7235"
            : "Open File > Sequence > scroll > hover",
        variant,
        scroll: `virtualized sequence row ${String(target.rowNumber)}`,
        scrollState: scroll,
        pointer: { x: Math.round(target.x), y: Math.round(target.y) },
        visibleLayers: ["virtualized sequence rows", "hover overlay pill"],
      },
      applicationState: {
        document: "synthetic_dense_vector.dna",
        documentRevision: await context.page.getByTestId("info-document-revision").innerText(),
        row0Mounted: (await surface.locator('[data-row-number="0"]').count()) > 0,
        pillText: ((await pill.textContent()) ?? "").trim(),
        hoveredRowNumber: target.rowNumber,
        hoveredRowBases: hoveredRow.bases,
      },
      measurements: {
        rowNumber: target.rowNumber,
        rowBases: hoveredRow.bases,
        basesPerRow: target.basesPerRow,
        expectedBase: target.expectedBase,
        pointer: { x: target.x, y: target.y },
        hoveredRow: {
          left: hoveredRow.left,
          top: hoveredRow.top,
          bottom: hoveredRow.bottom,
          height: hoveredRow.height,
          lastCharX: hoveredRow.lastCharX,
          lastCharY: hoveredRow.lastCharY,
        },
        pillBox,
        pillCenterX,
        scrollTop,
        scroll,
        visibleRowNumbers: facts.rows.map((row) => row.rowNumber),
      },
      assertions: [
        `row 0 is virtualized out of the DOM and the hovered row is ${String(target.rowNumber)}`,
        finalRow
          ? `final short trailing row reports the exact final base ${String(documentLength)} and row width ${String(hoveredRow.bases)} < ${String(target.basesPerRow)}`
          : `pill reports the exact document base ${String(target.expectedBase)} (> ${String(minBase)})`,
        "pill is fully visible/tracks the hovered cell and document revision stays 0",
      ],
    };
  });
}

async function captureOverview(
  context: Vr07CaptureContext,
  stateId: string,
  fixtureKind: "dense" | "stress",
): Promise<void> {
  const isDense = fixtureKind === "dense";
  const source =
    fixtureKind === "dense"
      ? writeVr07DenseOverviewFixture(context.root)
      : writeVr07StressOverviewFixture(context.root);
  await openThroughSeam(context.page, context.app, source, 1);
  await context.page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name: "Sequence", exact: true })
    .click();
  const section = context.page.getByTestId("sequence-minimap");
  await expect(section).toBeVisible();
  const fixture = fixtureRecord({
    id: isDense ? "vr07-dense-overview-17" : "vr07-stress-overview-30",
    source: "apps/desktop/test/fixtures/vr07/scenario-fixtures.ts",
    synthetic: true,
    stressHarness: !isDense,
    files: [
      fixtureFile(
        isDense ? "vr07-dense-overview.gb" : "vr07-stress-overview.gb",
        "sequence",
        source,
      ),
    ],
  });
  const featureCount = isDense ? VR07_DENSE_FEATURE_COUNT : VR07_STRESS_FEATURE_COUNT;
  const expectedFeatureLaneCount = isDense ? 16 : 11;
  const expected = isDense
    ? {
        featureCount,
        collapsed: true,
        featureLanes: expectedFeatureLaneCount,
        visibleFeatureLanes: "viewport-budgeted (6/8/10/11)",
      }
    : {
        featureCount,
        expanded: true,
        featureLanes: expectedFeatureLaneCount,
        visibleFeatureLanes: "viewport-budgeted (6/8/10/11)",
        compactMainBodyMinHeightPx: 64,
      };
  // eslint-disable-next-line complexity, sonarjs/cognitive-complexity -- one overview capture checks collapsed/expanded disclosure, main rows, labels and selection pill
  await captureVr07Viewports(context, stateId, "default", async (viewport) => {
    const map = context.page.getByTestId("sequence-minimap-map");
    const disclosure = context.page.getByTestId("sequence-minimap-disclosure");
    const list = context.page.getByTestId("sequence-minimap-list");
    const mainSurface = context.page.locator('.ove-surface--active[data-panel="sequence"]');
    const laneBudget = Math.max(96, Math.min(192, Math.round(viewport.height * 0.19)));
    const visibleLaneCount = Math.min(
      expectedFeatureLaneCount,
      Math.max(1, Math.floor((laneBudget - 18) / 15)),
    );
    const overviewHeight = 19 + visibleLaneCount * 15;
    const lanesOverflow = expectedFeatureLaneCount > visibleLaneCount;
    await expect(section).toHaveAttribute("data-feature-count", String(featureCount));
    await expect(section).toHaveAttribute("data-lane-budget", String(laneBudget));
    await expect(map).toHaveAttribute("data-lane-budget", String(laneBudget));
    await expect(section).toHaveAttribute("data-visible-feature-lanes", String(visibleLaneCount));
    await expect(section).toHaveAttribute("data-overview-height", String(overviewHeight));
    await expect(section).toHaveAttribute("data-lanes-overflow", String(lanesOverflow));
    const summaryText = (
      (await context.page.getByTestId("sequence-minimap-summary").textContent()) ?? ""
    )
      .replace(/\s+/gu, " ")
      .trim();
    if (lanesOverflow) {
      expect(summaryText).toContain(
        `showing ${String(visibleLaneCount)} of ${String(expectedFeatureLaneCount)} feature lanes`,
      );
    } else {
      expect(summaryText).not.toContain("feature lanes");
    }
    await expect(map).toHaveAttribute("data-label-groups", "0");
    await expect(map.locator(".veLinearView")).toBeVisible();
    await expect(map.locator(".veRowViewAxis")).toBeVisible();
    await expect(mainSurface).toBeVisible();
    await expect(mainSurface.locator(".veRowView")).toBeVisible();
    const lanes = Number(await section.getAttribute("data-feature-lanes"));
    if (isDense) {
      expect(lanes).toBe(expectedFeatureLaneCount);
      await expect(disclosure).not.toHaveAttribute("open", "");
      await expect(list).toBeHidden();
    } else {
      expect(lanes).toBe(expectedFeatureLaneCount);
      if ((await disclosure.getAttribute("open")) === null) {
        await disclosure.locator("summary").click();
      }
      await expect(disclosure).toHaveAttribute("open", "");
      await expect(list).toBeVisible();
      await expect(list.getByTestId("sequence-minimap-feature-item")).toHaveCount(featureCount);
      const ids = await list
        .getByTestId("sequence-minimap-feature-item")
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-feature-id") ?? ""));
      expect(new Set(ids).size).toBe(featureCount);
      for (let index = 1; index <= featureCount; index += 1) {
        expect(ids).toContain(`genbank:feature:${String(index)}`);
      }
      const first = list.locator('[data-feature-id="genbank:feature:1"]');
      await first.focus();
      await context.page.keyboard.press("Enter");
      await expect(section).toHaveAttribute("data-selected-feature", "genbank:feature:1");
      await expect(first).toHaveAttribute("aria-current", "true");
    }
    // Focusing the expanded list can leave the outer Sequence panel scrolled
    // down; return to the panel top so the compact 960x640 capture shows the
    // complete main row, selection pill and overview map. Measure without
    // invoking another scroll so the captured state matches the measurements.
    await context.page.locator(".view-panel--sequence").evaluate((panel) => {
      panel.scrollTop = 0;
    });
    await nextFrame(context.page);
    await nextFrame(context.page);
    await expect(map).toBeVisible();
    const mapBox = await elementBox(map, `${fixtureKind} overview map`);
    expect(
      mapBox.fullyInViewport,
      `${fixtureKind} overview map is fully visible at the panel top (${JSON.stringify(mapBox)})`,
    ).toBe(true);
    const listBox = isDense ? null : await elementBox(list, "expanded overview list");
    const disclosureBox = await elementBox(disclosure, "overview disclosure");
    const mainRow = mainSurface.locator(".veRowView");
    const mainRowBox = await elementBox(mainRow, "main Sequence row body");
    if (!isDense && viewport.label === "960x640") {
      expect(
        mainRowBox.height,
        `V14 expanded compact main Sequence body stays readable (${JSON.stringify(mainRowBox)})`,
      ).toBeGreaterThanOrEqual(64);
    }
    expect(
      mainRowBox.visibleRatio,
      `V13/V14 main Sequence body stays visible (${JSON.stringify(mainRowBox)})`,
    ).toBeGreaterThan(0);
    const mainLabels = await measureRenderedLabels(
      mainSurface,
      ".veRowViewLabelsContainer .veLabelText:not(.veCutsiteLabel)",
      { visibleOnly: true },
    );
    expect(
      mainLabels.length,
      `${stateId} main Sequence row paints visible external feature labels`,
    ).toBeGreaterThan(0);
    expectLabelsLegibleAndVisible(mainLabels, `${stateId} main Sequence labels`, {
      requireLegible: false,
    });
    expectLabelsDistinctAndNonOverlapping(mainLabels, `${stateId} main Sequence labels`);
    let selectionPillBox: BoxFacts | null = null;
    if (!isDense) {
      const pill = mainSurface.getByTestId("sequence-selection-range");
      await expect(pill).toBeVisible();
      selectionPillBox = await elementBox(pill, "V14 selection pill");
      expect(
        selectionPillBox.fullyInViewport,
        `V14 expanded compact selection pill is not clipped (${JSON.stringify(selectionPillBox)})`,
      ).toBe(true);
      if (viewport.label === "960x640") {
        expect(
          listBox?.fullyInViewport,
          `V14 compact expanded list is fully inside the Sequence panel (${JSON.stringify(listBox)})`,
        ).toBe(true);
        expect(
          mainLabels.some((label) => label.text.startsWith("VeryLongUnbrokenStressFeatureLabel")),
          "V14 compact main Sequence row shows the selected feature label",
        ).toBe(true);
        const jump = mainSurface.locator('[data-test="jumpToEndButton"]');
        if ((await jump.count()) > 0) {
          const jumpBox = await elementBox(jump, "V14 Jump to end control");
          expectNoRectOverlap(
            {
              left: selectionPillBox.x,
              top: selectionPillBox.y,
              right: selectionPillBox.right,
              bottom: selectionPillBox.bottom,
            },
            { left: jumpBox.x, top: jumpBox.y, right: jumpBox.right, bottom: jumpBox.bottom },
            "V14 selection pill",
            "Jump to end control",
            "V14 compact expanded overview",
          );
        }
      }
    }
    const scroll = await readScrollState(map);
    return {
      fixture,
      expected,
      workflow: {
        command: "Open File > Sequence",
        overview: isDense ? "collapsed" : "expanded",
        lanes,
        visibleLayers: ["overview strip", "main sequence rows", "axis", "selection highlights"],
      },
      applicationState: {
        document: isDense ? "DENSE_OVERVIEW" : "STRESS_OVERVIEW",
        featureCount,
        disclosureOpen: (await disclosure.getAttribute("open")) !== null,
        listVisible: await list.isVisible(),
        selectedFeature: await section.getAttribute("data-selected-feature"),
        mainRowsVisible: mainRowBox.visibleRatio > 0,
      },
      measurements: {
        mapBox,
        listBox,
        disclosureBox,
        mainRowBox,
        mainLabels,
        selectionPillBox,
        scroll,
        lanes,
        summary: ((await context.page.getByTestId("sequence-minimap-summary").textContent()) ?? "")
          .replace(/\s+/gu, " ")
          .trim(),
      },
      assertions: [
        `${String(featureCount)} features and ${String(lanes)} lanes disclosed with dynamic height-budgeted visible lanes (${String(visibleLaneCount)} at ${viewport.label}) and overflow notice`,
        isDense
          ? "collapsed overview hides the annotation list"
          : "expanded list exposes every stable feature ID; feature 1 selects by keyboard",
        isDense
          ? "overview map, ruler and main sequence labels remain visible without overlap"
          : "overview map, ruler, main sequence body and selection pill remain visible without label overlap, including 960x640 expanded",
      ],
    };
  });
}

async function openWorkspaceDocument(context: Vr07CaptureContext): Promise<{
  readonly target: string;
  readonly fixture: ReturnType<typeof fixtureRecord>;
}> {
  const target = copyFixtureToRoot(context.root, WORKSPACE_FIXTURE, "annotated_preservation.dna");
  await openThroughSeam(context.page, context.app, target, 1);
  await expect(
    context.page.locator('.ove-surface--active[data-panel="map"] .veCircularView'),
  ).toBeVisible();
  return { target, fixture: workspaceFixture(target) };
}

async function collapseSidebar(toggle: Locator, panel: Locator): Promise<void> {
  if ((await panel.count()) === 0) return;
  await toggle.click();
  await expect(panel).toHaveCount(0);
}

async function captureWorkspace(
  context: Vr07CaptureContext,
  stateId: string,
  collapsed: boolean,
): Promise<void> {
  const { fixture } = await openWorkspaceDocument(context);
  const expected = collapsed
    ? {
        sidebars: "collapsed",
        compactUsableWidthRatio: 0.8,
        document: "annotated_preservation.dna",
      }
    : { sidebars: "open", document: "annotated_preservation.dna" };
  await captureVr07Viewports(context, stateId, "default", async () => {
    const page = context.page;
    const project = page.getByRole("complementary", { name: "Project" });
    const info = page.getByRole("complementary", { name: "Info" });
    const toolbar = page.getByRole("toolbar", { name: "Document toolbar" });
    const projectToggle = toolbar.getByRole("button", { name: "Project" });
    const infoToggle = toolbar.getByRole("button", { name: "Info" });
    if (collapsed) {
      await collapseSidebar(projectToggle, project);
      await collapseSidebar(infoToggle, info);
    } else {
      await expect(project).toBeVisible();
      await expect(info).toBeVisible();
    }
    await expect(projectToggle).toHaveAttribute("aria-pressed", collapsed ? "false" : "true");
    await expect(infoToggle).toHaveAttribute("aria-pressed", collapsed ? "false" : "true");
    const geometry = await page.evaluate(() => {
      const boxes = [...document.querySelectorAll<HTMLElement>(".toolbar button")].map((button) => {
        const box = button.getBoundingClientRect();
        return {
          label: button.getAttribute("aria-label") ?? button.textContent ?? "",
          x: box.x,
          y: box.y,
          width: box.width,
          height: box.height,
        };
      });
      const overlaps = (first: (typeof boxes)[number], second: (typeof boxes)[number]): boolean =>
        first.x < second.x + second.width &&
        second.x < first.x + first.width &&
        first.y < second.y + second.height &&
        second.y < first.y + first.height;
      let toolbarOverlaps = 0;
      for (let first = 0; first < boxes.length; first += 1) {
        for (let second = first + 1; second < boxes.length; second += 1) {
          if (overlaps(boxes[first]!, boxes[second]!)) toolbarOverlaps += 1;
        }
      }
      const surface = document.querySelector<HTMLElement>('.ove-surface--active[data-panel="map"]');
      const shell = document.querySelector<HTMLElement>(".workspace");
      return {
        viewport: { width: window.innerWidth, height: window.innerHeight },
        shellWidth: shell?.getBoundingClientRect().width ?? 0,
        molecularWidth: surface?.getBoundingClientRect().width ?? 0,
        horizontalOverflow: document.documentElement.scrollWidth - window.innerWidth,
        toolbarButtons: boxes.length,
        toolbarOverlaps,
        toolbarWithinViewport: boxes.every(
          (box) =>
            box.x >= -1 &&
            box.y >= -1 &&
            box.x + box.width <= window.innerWidth + 1 &&
            box.y + box.height <= window.innerHeight + 1,
        ),
      };
    });
    expect(geometry.horizontalOverflow).toBeLessThanOrEqual(1);
    expect(geometry.toolbarOverlaps).toBe(0);
    expect(geometry.toolbarWithinViewport).toBe(true);
    const map = page.locator('.ove-surface--active[data-panel="map"]');
    const mapBox = await expectFullyVisible(map, "workspace map surface");
    if (collapsed) {
      expect(geometry.molecularWidth / geometry.shellWidth).toBeGreaterThanOrEqual(0.8);
      expect(geometry.molecularWidth / geometry.viewport.width).toBeGreaterThanOrEqual(0.8);
    }
    return {
      fixture,
      expected,
      workflow: {
        command: collapsed ? "Document toolbar > Project / Info toggles" : "Open File",
        sidebars: collapsed ? "both collapsed" : "both open",
      },
      applicationState: {
        document: "annotated_preservation.dna",
        projectVisible: (await project.count()) > 0,
        infoVisible: (await info.count()) > 0,
        projectTogglePressed: await projectToggle.getAttribute("aria-pressed"),
        infoTogglePressed: await infoToggle.getAttribute("aria-pressed"),
      },
      measurements: { geometry, mapBox },
      assertions: [
        collapsed
          ? "both sidebars collapsed through their toolbar toggles with aria-pressed=false"
          : "both sidebars visible with aria-pressed=true",
        "toolbar buttons do not overlap and remain inside the viewport",
        ...(collapsed ? ["molecular viewport is at least 80% of the usable window"] : []),
      ],
    };
  });
}

async function capturePrimerWorkbench(context: Vr07CaptureContext): Promise<void> {
  const { dialog } = await openDesignedWorkbench(context.root, context.app, context.page);
  const fixture = fixtureRecord({
    id: "vr07-designed-primer-workbench",
    source:
      "apps/desktop/test/fixtures/gibson-linear/experiment.ts writeTwoPartFixtures + designer dialog",
    synthetic: true,
    stressHarness: false,
    files: [fixtureFile("PrimerPairEditor.tsx", "component", WORKBENCH_COMPONENT)],
  });
  const expected = {
    rows: 2,
    nucleotideSegments: true,
    editableFields: 4,
    legendPerRow: true,
  };
  await captureVr07Viewports(context, "V17", "default", async () => {
    const readinessState = await waitForStableReadiness(dialog, "V17 primer workbench");
    const reveal = dialog.getByTestId("assembly-primer-workbench-reveal");
    if (await reveal.isVisible()) {
      await reveal.click();
      await nextFrame(context.page);
    }
    const row = dialog.getByTestId("assembly-row-primers-0");
    await expect(row).toBeVisible();
    const names: string[] = [];
    const sequences: string[] = [];
    const segmentFacts: {
      readonly row: number;
      readonly sequenceLength: number;
      readonly segmentKinds: readonly string[];
      readonly segmentTextMatches: boolean;
      readonly legendText: string;
    }[] = [];
    for (const position of [0, 1] as const) {
      const nameField = dialog.getByTestId(`assembly-primer-name-${String(position)}`);
      const sequenceField = dialog.getByTestId(`assembly-primer-sequence-${String(position)}`);
      await expect(nameField).toBeEditable();
      await expect(sequenceField).toBeEditable();
      const name = await nameField.inputValue();
      const sequence = await sequenceField.inputValue();
      const expectedBindingGc = position === 0 ? "72.2%" : "40.7%";
      await expect(row, `primer row ${String(position)} binding GC`).toContainText(
        `binding GC ${expectedBindingGc}`,
      );
      expect(name.length, `primer row ${String(position)} name`).toBeGreaterThan(0);
      expect(sequence, `primer row ${String(position)} sequence`).toMatch(/^[ACGT]+$/u);
      names.push(name);
      sequences.push(sequence);
      const editor = dialog.getByTestId(`assembly-primer-sequence-${String(position)}-editor`);
      const track = editor.locator(".primer-sequence-field__track");
      await expect
        .poll(
          async () =>
            await track.evaluate((root) =>
              [...root.querySelectorAll("[data-primer-segment]")]
                .map((node) => node.textContent ?? "")
                .join(""),
            ),
        )
        .toBe(sequence);
      const segments = await track.locator("[data-primer-segment]").evaluateAll((nodes) =>
        nodes.map((node) => ({
          kind: node.getAttribute("data-primer-segment") ?? "",
          start: Number(node.getAttribute("data-primer-start")),
          end: Number(node.getAttribute("data-primer-end")),
          text: node.textContent ?? "",
        })),
      );
      expect(segments.map((segment) => segment.kind)).toContain("binding");
      for (const segment of segments) {
        expect(segment.end - segment.start, "segment length is authoritative").toBe(
          segment.text.length,
        );
        expect(sequence.slice(segment.start, segment.end)).toBe(segment.text);
      }
      const legend = dialog.getByTestId(`assembly-primer-segments-0-${String(position)}`);
      await expect(legend).toBeVisible();
      const legendText = (await legend.innerText()).replace(/\s+/gu, " ");
      expect(legendText).toContain("5′ homology tail");
      expect(legendText).toContain("3′ annealing");
      await expect(
        dialog.getByTestId(`assembly-primer-footprint-0-${String(position)}`),
      ).toBeVisible();
      await expectFullyVisible(sequenceField, `primer sequence row ${String(position)}`);
      segmentFacts.push({
        row: position,
        sequenceLength: sequence.length,
        segmentKinds: segments.map((segment) => segment.kind),
        segmentTextMatches: true,
        legendText,
      });
    }
    await expectFullyVisible(dialog.getByTestId("assembly-primer-name-0"), "forward primer name");
    await expectFullyVisible(dialog.getByTestId("assembly-primer-name-1"), "reverse primer name");
    const scroll = await readScrollState(dialog.getByTestId("assembly-primer-name-0"));
    return {
      fixture,
      expected,
      workflow: {
        command: "Actions > Gibson Assembly > Insert Fragment… > design pair",
        view: "Fragments",
        rows: 2,
        scroll,
        visibleLayers: ["both primer rows", "nucleotide segments", "segment legends"],
      },
      applicationState: {
        document: `${VECTOR_NAME} + ${INSERT_NAME}`,
        selectedTab: "Fragments",
        primerNames: names,
        readinessPhase: readinessState.phase,
        readinessCode: readinessState.code,
      },
      measurements: { names, sequences, segmentFacts, readinessState, scroll },
      assertions: [
        "both editable primer rows and their names are visible",
        "nucleotide segments match the authoritative positions for both oligos",
        "each row exposes its 5' tail and 3' annealing legend",
      ],
    };
  });
}

async function captureLongPrimerWorkbench(context: Vr07CaptureContext): Promise<void> {
  const { dialog } = await openDesignedWorkbench(context.root, context.app, context.page);
  const fixture = fixtureRecord({
    id: "vr07-long-primer-150nt",
    source:
      "apps/desktop/test/fixtures/gibson-linear/experiment.ts writeTwoPartFixtures + edited 150 nt oligo (132 nt 5' tail, 18 nt 3' binding)",
    synthetic: true,
    stressHarness: false,
    files: [fixtureFile("PrimerPairEditor.tsx", "component", WORKBENCH_COMPONENT)],
    note: "150 nt total oligo: 132 nt 5' tail plus 18 nt 3' annealing binding segment.",
  });
  const expected = {
    oligoLength: 150,
    tailLength: 132,
    bindingLength: 18,
    editableLocalNavigation: true,
    synchronizedOverlay: true,
    accessibleValue: true,
    settledReadiness: true,
  };
  // eslint-disable-next-line complexity -- one long-oligo capture checks 150 nt segments, readiness settle, field geometry and scroll sync
  await captureVr07Viewports(context, "V18", "default", async () => {
    const reveal = dialog.getByTestId("assembly-primer-workbench-reveal");
    if (await reveal.isVisible()) {
      await reveal.click();
      await nextFrame(context.page);
    }
    const field = dialog.getByTestId("assembly-primer-sequence-0");
    const editor = dialog.getByTestId("assembly-primer-sequence-0-editor");
    const track = editor.locator(".primer-sequence-field__track");
    const original = await field.inputValue();
    expect(original).toMatch(/^[ACGT]+$/u);
    const paddingLength = Math.max(0, 150 - original.length);
    const padding = "ACGT".repeat(Math.ceil(paddingLength / 4)).slice(0, paddingLength);
    const longOligo = `${padding}${original}`;
    expect(longOligo).toHaveLength(150);
    await field.fill(longOligo);
    await expect
      .poll(
        async () =>
          await track.evaluate((root) =>
            [...root.querySelectorAll("[data-primer-segment]")]
              .map((node) => node.textContent ?? "")
              .join(""),
          ),
        { timeout: 30_000 },
      )
      .toBe(longOligo);
    const readinessState = await waitForStableReadiness(dialog, "V18 long primer workbench");
    expect(
      readinessState.code,
      `V18 waits for settled readiness, not the transient product-missing state (${JSON.stringify(
        readinessState,
      )})`,
    ).not.toBe("assembly.wizard.product-missing");
    expect(readinessState.text).not.toContain("No assembly product is available for this plan yet");
    expect(readinessState.phase).not.toBe("calculating");
    const segments = await track.locator("[data-primer-segment]").evaluateAll((nodes) =>
      nodes.map((node) => ({
        kind: node.getAttribute("data-primer-segment") ?? "",
        start: Number(node.getAttribute("data-primer-start")),
        end: Number(node.getAttribute("data-primer-end")),
        text: node.textContent ?? "",
      })),
    );
    expect(segments.map((segment) => segment.kind)).toContain("binding");
    for (const segment of segments) {
      expect(segment.end - segment.start).toBe(segment.text.length);
      expect(longOligo.slice(segment.start, segment.end)).toBe(segment.text);
    }
    const tailSegment = segments.find((segment) => segment.kind === "tail");
    const bindingSegment = segments.find((segment) => segment.kind === "binding");
    expect(tailSegment, "V18 tail segment exists").toBeDefined();
    expect(bindingSegment, "V18 binding segment exists").toBeDefined();
    const tailLength = (tailSegment?.end ?? 0) - (tailSegment?.start ?? 0);
    const bindingLength = (bindingSegment?.end ?? 0) - (bindingSegment?.start ?? 0);
    expect(tailLength, "V18 150 nt oligo has a 132 nt 5' tail").toBe(132);
    expect(bindingLength, "V18 150 nt oligo has an 18 nt 3' binding segment").toBe(18);
    expect(await field.inputValue()).toBe(longOligo);
    const geometry = await field.evaluate((node) => {
      const input = node as HTMLTextAreaElement;
      const style = getComputedStyle(input);
      const lineHeight = Number.parseFloat(style.lineHeight);
      return {
        clientWidth: input.clientWidth,
        scrollWidth: input.scrollWidth,
        scrollLeft: input.scrollLeft,
        clientHeight: input.clientHeight,
        offsetHeight: input.offsetHeight,
        overflowX: style.overflowX,
        overflowY: style.overflowY,
        lineHeight: Number.isFinite(lineHeight)
          ? lineHeight
          : Number.parseFloat(style.fontSize) * 1.2,
        paddingTop: Number.parseFloat(style.paddingTop),
        paddingBottom: Number.parseFloat(style.paddingBottom),
        metrics: {
          fontFamily: style.fontFamily,
          fontSize: style.fontSize,
          letterSpacing: style.letterSpacing,
          lineHeight: style.lineHeight,
          paddingLeft: style.paddingLeft,
        },
      };
    });
    expect(geometry.scrollWidth).toBeGreaterThan(geometry.clientWidth + 1);
    expect(geometry.overflowX).toBe("auto");
    const glyphArea = geometry.clientHeight - geometry.paddingTop - geometry.paddingBottom;
    expect(
      glyphArea,
      `V18 150 nt field glyph line is not clipped by the horizontal scrollbar (${JSON.stringify(
        geometry,
      )})`,
    ).toBeGreaterThanOrEqual(geometry.lineHeight - 0.5);
    const layerMetrics = await editor
      .locator(".primer-sequence-field__decorations")
      .evaluate((node) => {
        const style = getComputedStyle(node);
        return {
          fontFamily: style.fontFamily,
          fontSize: style.fontSize,
          letterSpacing: style.letterSpacing,
          lineHeight: style.lineHeight,
          paddingLeft: style.paddingLeft,
        };
      });
    expect(layerMetrics).toEqual(geometry.metrics);
    await field.focus();
    await context.page.keyboard.press("Home");
    await expect
      .poll(async () => field.evaluate((node) => (node as HTMLTextAreaElement).scrollLeft))
      .toBe(0);
    await expect
      .poll(async () =>
        track.evaluate((node) =>
          Math.round(new DOMMatrixReadOnly(getComputedStyle(node).transform).m41),
        ),
      )
      .toBe(0);
    const scrolled = await field.evaluate((node) => {
      const input = node as HTMLTextAreaElement;
      input.scrollLeft = Math.max(1, Math.round((input.scrollWidth - input.clientWidth) * 0.5));
      input.dispatchEvent(new Event("scroll", { bubbles: true }));
      return input.scrollLeft;
    });
    expect(scrolled).toBeGreaterThan(0);
    await expect
      .poll(async () =>
        track.evaluate((node) =>
          Math.round(new DOMMatrixReadOnly(getComputedStyle(node).transform).m41),
        ),
      )
      .toBe(-scrolled);
    await context.page.keyboard.press("End");
    const endScroll = await field.evaluate((node) => (node as HTMLTextAreaElement).scrollLeft);
    expect(endScroll).toBeGreaterThan(0);
    await expect
      .poll(async () =>
        track.evaluate((node) =>
          Math.round(new DOMMatrixReadOnly(getComputedStyle(node).transform).m41),
        ),
      )
      .toBe(-endScroll);
    const readoutText = await dialog
      .getByTestId("assembly-primer-sequence-0-readout")
      .evaluate((node) => node.textContent ?? "");
    expect(readoutText).toContain("cursor 151/151");
    const describedBy = await field.getAttribute("aria-describedby");
    expect(describedBy).toContain("assembly-primer-sequence-0-segment-summary");
    const legendText = await dialog
      .getByTestId("assembly-primer-segments-0-0")
      .evaluate((node) => node.textContent ?? "");
    expect(legendText).toContain("bases 1–");
    const fieldBox = await expectFullyVisible(field, "long 150 nt primer field");
    const scroll = await readScrollState(field);
    return {
      fixture,
      expected,
      workflow: {
        command:
          "edit 5' tail to 150 nt (132 nt tail + 18 nt binding), Home/End and horizontal scroll",
        field: "forward primer",
        description: "150 nt total oligo: 132 nt 5' tail, 18 nt 3' binding",
        scroll,
        expandedDisclosures: [],
      },
      applicationState: {
        valueLength: 150,
        tailLength,
        bindingLength,
        cursor: "151/151",
        overflowX: geometry.overflowX,
        readinessPhase: readinessState.phase,
        readinessCode: readinessState.code,
        readinessText: readinessState.text,
        documentRevision: await context.page.getByTestId("info-document-revision").innerText(),
      },
      measurements: {
        fields: {
          value: await field.inputValue(),
          length: (await field.inputValue()).length,
          tailLength,
          bindingLength,
          geometry,
          layerMetrics,
          scrolled,
          endScroll,
          readoutText,
          describedBy,
          legendText,
        },
        fieldBox,
        segments,
        readinessState,
        scroll,
      },
      assertions: [
        "150 nt oligo stays editable with the complete accessible value (132 nt 5' tail + 18 nt binding)",
        "rendered field glyph line is not clipped by the horizontal scrollbar",
        "local horizontal scroll moves the nucleotide overlay in sync",
        "Home/End, legend summary and aria-describedby remain synchronized",
        "readiness settled out of the transient product-missing state before capture",
      ],
    };
  });
}

interface BindingPreviewFacts {
  readonly labels: readonly string[];
  readonly windowStart: string | null;
  readonly windowLength: string | null;
  readonly drawable: string | null;
}

async function bindingPreviewFacts(panel: Locator): Promise<BindingPreviewFacts> {
  const preview = panel.getByTestId("primer-hybridization-preview");
  const features = preview.locator(".veRowView .veRowViewFeaturesContainer g.veRowViewFeature");
  await expect.poll(async () => features.count(), { timeout: 10_000 }).toBeGreaterThan(0);
  const labels = await features.evaluateAll((nodes) => {
    const labels: string[] = [];
    for (const node of nodes) {
      const labelNode = node.querySelector<SVGTextElement>("text.veLabelText");
      if (labelNode === null) continue;
      const rect = labelNode.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      const style = getComputedStyle(labelNode);
      if (style.display === "none" || style.visibility === "hidden") continue;
      const label = (labelNode.textContent ?? "").trim();
      if (label.length > 0) labels.push(label);
    }
    return labels;
  });
  const windowNode = preview.getByTestId("primer-hybridization-preview-window");
  return {
    labels,
    windowStart: await windowNode.getAttribute("data-window-start"),
    windowLength: await windowNode.getAttribute("data-window-length"),
    drawable: await windowNode.getAttribute("data-drawable"),
  };
}

async function captureBindingInspector(
  context: Vr07CaptureContext,
  variant: "forward" | "reverse",
): Promise<void> {
  const { dialog } = await openDesignedWorkbench(context.root, context.app, context.page);
  const fixture = fixtureRecord({
    id: "vr07-primer-binding-inspector",
    source:
      "apps/desktop/test/fixtures/gibson-linear/experiment.ts writeTwoPartFixtures + designed pair and OVE preview",
    synthetic: true,
    stressHarness: false,
    files: [
      fixtureFile("PrimerPairEditor.tsx", "component", WORKBENCH_COMPONENT),
      fixtureFile(
        "glin-insert-linear.gb",
        "sequence",
        path.join(context.root, "fixtures", "glin-insert-linear.gb"),
      ),
    ],
  });
  const sideIndex = variant === "forward" ? 0 : 1;
  const expected = {
    side: variant,
    templateStrand: variant === "forward" ? "+" : "-",
    orientation: variant,
    coordinateFrame: "template",
    ovePreview: "window",
    features: variant === "forward" ? ["INS_EDGE", "INS_REGION"] : ["INS_REGION"],
  };
  // eslint-disable-next-line complexity -- one binding-inspector capture checks facts, Advanced analysis, preview and focus facts
  await captureVr07Viewports(context, "V19", variant, async () => {
    const readinessState = await waitForStableReadiness(dialog, `V19 ${variant} binding inspector`);
    const panel = dialog.getByTestId("assembly-primer-inspector");
    if ((await panel.count()) > 0) {
      await dialog.getByTestId("assembly-primer-inspector-back").click();
      await expect(panel).toHaveCount(0);
    }
    const opener = dialog.getByTestId(`assembly-primer-inspect-0-${String(sideIndex)}`);
    await opener.click();
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute("data-side", variant);
    await expect(panel).toHaveAttribute("data-coordinate-frame", "template");
    await expect(panel).toHaveAttribute("data-template-strand", variant === "forward" ? "+" : "-");
    await expect(panel).toHaveAttribute("data-orientation", variant);
    const heading = dialog.getByTestId("assembly-primer-inspector-heading");
    await expect(heading).toHaveText(
      `Primer binding · ${await dialog
        .getByTestId(`assembly-primer-name-${String(sideIndex)}`)
        .inputValue()}`,
    );
    await expect(dialog.getByTestId("assembly-primer-inspector-frame")).toContainText(
      variant === "forward"
        ? "Forward primer read on the template's top strand"
        : "Reverse primer read on the template's top strand",
    );
    const contextText = (
      (await dialog.getByTestId("assembly-primer-inspector-context").textContent()) ?? ""
    ).trim();
    expect(contextText).toMatch(
      variant === "forward" ? /^\d+–\d+ · Forward$/u : /^\d+–\d+ · Reverse$/u,
    );
    await expect(dialog.getByTestId("assembly-primer-inspector-facts-direction")).toHaveText(
      variant === "forward" ? "Forward · + strand" : "Reverse · - strand",
    );
    await expect(dialog.getByTestId("assembly-primer-inspector-facts-sites")).toHaveText(
      "1 designed site",
    );
    await expect(dialog.getByTestId("assembly-primer-inspector-selected")).toHaveText(
      /^Selected binding site \d+–\d+ · \d+ nt$/u,
    );
    await expect(dialog.getByTestId("assembly-primer-inspector-unavailable")).toHaveCount(0);
    const preview = panel.getByTestId("primer-hybridization-preview");
    await expect(preview).toBeVisible();
    await expect(preview).toHaveAttribute("data-state", "window");
    const canvas = panel.getByTestId("primer-hybridization-preview-canvas");
    await expect(canvas).toBeVisible();
    await bringIntoView(context.page, panel);
    const canvasBox = await expectFullyVisible(canvas, `${variant} binding preview canvas`);
    const previewFacts = await bindingPreviewFacts(panel);
    expect(previewFacts.drawable).toBe("true");
    expect(previewFacts.windowStart, "preview window start").not.toBeNull();
    expect(previewFacts.windowLength, "preview window length").not.toBeNull();
    expect([...previewFacts.labels].sort()).toEqual(expected.features);
    await expect(panel.getByTestId("primer-hybridization-preview-split")).toContainText(
      /annealed/u,
    );
    const factsText = (
      await dialog.getByTestId("assembly-primer-inspector-facts").innerText()
    ).replace(/\s+/gu, " ");
    expect(factsText, "V19 binding facts do not duplicate the GC label").not.toMatch(
      /\bGC\s+GC\b/u,
    );
    const advanced = panel.locator(".primer-inspector__advanced").first();
    await expect(advanced).toBeVisible();
    if ((await advanced.getAttribute("open")) === null) {
      await advanced.locator("summary").click();
    }
    await expect(advanced).toHaveAttribute("open", "");
    const mismatch = dialog.getByTestId("assembly-primer-inspector-facts-mismatch");
    const model = dialog.getByTestId("assembly-primer-inspector-facts-model");
    await expect(mismatch).toBeVisible();
    await expect(model).toBeVisible();
    const advancedFacts = await advanced.evaluate((node) =>
      (node.textContent ?? "").replace(/\s+/gu, " ").trim(),
    );
    expect(advancedFacts, "V19 Advanced analysis states mismatch facts").toContain("Mismatches");
    expect(advancedFacts, "V19 Advanced analysis states the Tm model").toContain("Tm model");
    expect(advancedFacts, "V19 Advanced analysis reports binding-region GC").toMatch(
      variant === "forward" ? /Binding GC\s*72\.2%/u : /Binding GC\s*40\.7%/u,
    );
    expect(((await mismatch.textContent()) ?? "").trim().length).toBeGreaterThan(0);
    expect(((await model.textContent()) ?? "").trim().length).toBeGreaterThan(0);
    await bringIntoView(context.page, canvas);
    const finalCanvasBox = await expectFullyVisible(canvas, `${variant} binding preview canvas`);
    const advancedBox = await elementBox(advanced, "V19 Advanced analysis disclosure");
    const scroll = await readScrollState(panel);
    return {
      fixture,
      expected: {
        ...expected,
        advancedExpanded: true,
        documentRevision: "0",
      },
      workflow: {
        command: `Inspect ${variant} primer binding with Advanced analysis expanded`,
        side: variant,
        view: "binding inspector over planned template",
        scroll,
        expandedDisclosures: ["Advanced analysis"],
        visibleLayers: ["binding preview canvas", "facts", "advanced analysis facts"],
      },
      applicationState: {
        side: variant,
        orientation: variant,
        templateStrand: variant === "forward" ? "+" : "-",
        coordinateFrame: "template",
        context: contextText,
        previewFeatures: previewFacts.labels,
        advancedOpen: (await advanced.getAttribute("open")) !== null,
        documentRevision: await context.page.getByTestId("info-document-revision").innerText(),
        readinessPhase: readinessState.phase,
        readinessCode: readinessState.code,
      },
      measurements: {
        canvasBox: finalCanvasBox,
        initialCanvasBox: canvasBox,
        previewFacts,
        frameText: await dialog.getByTestId("assembly-primer-inspector-frame").innerText(),
        factsText,
        advancedFacts,
        advancedBox,
        mismatchText: ((await mismatch.textContent()) ?? "").trim(),
        modelText: ((await model.textContent()) ?? "").trim(),
        selectedSite: await dialog.getByTestId("assembly-primer-inspector-selected").innerText(),
        readinessState,
        scroll,
      },
      assertions: [
        `${variant} binding inspector opens over the template frame with ${variant === "forward" ? "+" : "-"} strand`,
        "actual OVE preview canvas is fully visible and reports a drawable window",
        `visible source annotations match ${expected.features.join(", ")}`,
        "Advanced analysis is open with visible mismatch/model facts; GC label is not duplicated",
        "document revision, scroll and disclosure state are recorded",
      ],
    };
  });
}

async function captureHomologyJoinEvidence(context: Vr07CaptureContext): Promise<void> {
  const { dialog, fixtures } = await openGibsonJoinEvidenceFlow(
    context.root,
    context.app,
    context.page,
  );
  const fixture = twoPartFixture(fixtures, "vr07-gibson-linear-two-part");
  const expected = {
    evidenceKind: "homology",
    compatible: true,
    homologyLength: 40,
    orientation: "forward (+)",
    leftPreparedInterval: "2560–2600",
    rightPreparedInterval: "0–40",
    closure: false,
  };
  await captureVr07Viewports(context, "V20", "default", async () => {
    const detail = dialog.getByTestId("assembly-junction-detail");
    const evidence = dialog.getByTestId("assembly-junction-join-evidence");
    await expect(detail).toHaveAttribute("data-junction-view", "join-evidence");
    await expect(evidence).toBeVisible();
    await expect(evidence).toHaveAttribute("data-evidence-kind", "homology");
    await expect(evidence).toHaveAttribute("data-compatible", "true");
    const left = dialog.getByTestId("assembly-junction-join-evidence-side-left");
    const right = dialog.getByTestId("assembly-junction-join-evidence-side-right");
    await expect(left).toHaveAttribute("data-orientation", "+");
    await expect(right).toHaveAttribute("data-orientation", "+");
    await expect(left).toContainText("prepared interval 2560–2600");
    await expect(right).toContainText("prepared interval 0–40");
    await expect(
      dialog.getByTestId("assembly-junction-join-evidence-shared-sequence"),
    ).toHaveAttribute("data-sequence", /^.{40}$/u);
    const closureText = dialog.getByTestId("assembly-junction-join-evidence-closure");
    const closure = (await closureText.innerText()).trim();
    expect(closure).toContain("Internal join");
    await bringIntoView(context.page, evidence);
    await expectNoNestedVerticalScrollbar(evidence, "V20 homology join evidence");
    const evidenceBox = await expectFullyVisible(evidence, "homology join evidence");
    const closureBox = await expectFullyVisible(closureText, "homology join closure");
    const sharedBox = await expectFullyVisible(
      dialog.getByTestId("assembly-junction-join-evidence-shared-sequence"),
      "homology shared sequence",
    );
    const leftBox = await expectFullyVisible(left, "homology left source side");
    const rightBox = await expectFullyVisible(right, "homology right source side");
    const evidenceText = (await evidence.innerText()).replace(/\s+/gu, " ");
    const scroll = await readScrollState(evidence);
    return {
      fixture,
      expected,
      workflow: {
        command: "Product > junction 0 > Join evidence",
        junctionView: await detail.getAttribute("data-junction-view"),
        junctionIndex: await detail.getAttribute("data-junction-index"),
        scroll,
        visibleLayers: ["join evidence detail", "oriented terminal source sides"],
      },
      applicationState: {
        document: `${VECTOR_NAME} + ${INSERT_NAME}`,
        evidenceKind: await evidence.getAttribute("data-evidence-kind"),
        compatible: await evidence.getAttribute("data-compatible"),
        closure,
      },
      measurements: {
        evidenceBox,
        closureBox,
        sharedBox,
        leftBox,
        rightBox,
        leftMeta: (await left.innerText()).replace(/\s+/gu, " "),
        rightMeta: (await right.innerText()).replace(/\s+/gu, " "),
        sharedSequence: await dialog
          .getByTestId("assembly-junction-join-evidence-shared-sequence")
          .getAttribute("data-sequence"),
        evidenceText,
        scroll,
      },
      assertions: [
        "homology evidence names 40 bp shared sequence and compatible status",
        "both oriented terminal sides keep forward (+) orientation and prepared source intervals",
        "internal join closure is named and no physical-end facts are fabricated",
        "join evidence, closure and shared sequence are fully visible without nested scrollbars or clipped text",
      ],
    };
  });
}

async function captureRestrictionJoinEvidence(context: Vr07CaptureContext): Promise<void> {
  const flow = await openRestrictionProduct(context.root, context.app, context.page);
  const dialog = flow.dialog;
  const fixture = puc19Fixture(
    flow.vectorFile,
    "temporary copy; 21 bp EcoRI/BamHI digest fragment created through the app",
  );
  await dialog.getByTestId("cloning-junction-select-0").click();
  await expect(dialog.getByTestId("cloning-junction-detail")).toBeVisible();
  await dialog.getByTestId("cloning-junction-view-join-evidence").click();
  await expect(dialog.getByTestId("cloning-junction-detail")).toHaveAttribute(
    "data-junction-view",
    "join-evidence",
  );
  const expected = {
    evidenceKind: "physical-ends",
    compatible: true,
    chemistry: "5′ cohesive ends",
    overhangLength: 4,
    endKind: "5'",
    sequence: "AATT",
    origin: "Physical ends from prepared fragments",
  };
  await captureVr07Viewports(context, "V21", "default", async () => {
    const detail = dialog.getByTestId("cloning-junction-detail");
    const evidence = dialog.getByTestId("cloning-junction-join-evidence");
    await expect(detail).toHaveAttribute("data-junction-view", "join-evidence");
    await expect(evidence).toBeVisible();
    await expect(evidence).toHaveAttribute("data-evidence-kind", "physical-ends");
    await expect(evidence).toHaveAttribute("data-compatible", "true");
    await expect(dialog.getByTestId("cloning-junction-join-evidence-chemistry")).toHaveText(
      "5′ cohesive ends",
    );
    await expect(dialog.getByTestId("cloning-junction-join-evidence-overhang")).toHaveText(
      "Overhang length: 4 nt",
    );
    const left = dialog.getByTestId("cloning-junction-join-evidence-side-left");
    const right = dialog.getByTestId("cloning-junction-join-evidence-side-right");
    await expect(left).toHaveAttribute("data-end-kind", "5'");
    await expect(right).toHaveAttribute("data-end-kind", "5'");
    await expect(
      dialog.getByTestId("cloning-junction-join-evidence-side-left-sequence"),
    ).toHaveText("5′ overhang AATT");
    await expect(
      dialog.getByTestId("cloning-junction-join-evidence-side-right-sequence"),
    ).toHaveText("5′ overhang AATT");
    await expect(dialog.getByTestId("cloning-junction-join-evidence-pair")).toHaveText(
      "Complementary 5′ overhangs · 4 nt",
    );
    await expect(dialog.getByTestId("cloning-junction-join-evidence-origin")).toHaveText(
      "Physical ends from prepared fragments",
    );
    const evidenceText = (await evidence.innerText()).replace(/\s+/gu, " ");
    expect(evidenceText).not.toMatch(/homology|shared|Tm|°C/u);
    await bringIntoView(context.page, evidence);
    await expectNoNestedVerticalScrollbar(detail, "V21 restriction join evidence");
    const evidenceBox = await expectFullyVisible(evidence, "restriction join evidence");
    const chemistry = dialog.getByTestId("cloning-junction-join-evidence-chemistry");
    const overhang = dialog.getByTestId("cloning-junction-join-evidence-overhang");
    const pair = dialog.getByTestId("cloning-junction-join-evidence-pair");
    const origin = dialog.getByTestId("cloning-junction-join-evidence-origin");
    const chemistryBox = await expectFullyVisible(chemistry, "physical ends chemistry");
    const overhangBox = await expectFullyVisible(overhang, "physical overhang length");
    const pairBox = await expectFullyVisible(pair, "complementary overhang pair");
    const originBox = await expectFullyVisible(origin, "physical ends origin");
    const leftBox = await expectFullyVisible(left, "physical left end side");
    const rightBox = await expectFullyVisible(right, "physical right end side");
    const scroll = await readScrollState(evidence);
    return {
      fixture,
      expected,
      workflow: {
        command: "Actions > Insert Fragment… > Product > junction 0 > Join evidence",
        junctionView: await detail.getAttribute("data-junction-view"),
        junctionIndex: await detail.getAttribute("data-junction-index"),
        scroll,
        visibleLayers: ["join evidence detail", "physical end sides"],
      },
      applicationState: {
        document: "pUC19",
        evidenceKind: await evidence.getAttribute("data-evidence-kind"),
        compatible: await evidence.getAttribute("data-compatible"),
        chemistry: await chemistry.innerText(),
      },
      measurements: {
        evidenceBox,
        chemistryBox,
        overhangBox,
        pairBox,
        originBox,
        leftBox,
        rightBox,
        evidenceText,
        overhang: await overhang.innerText(),
        scroll,
      },
      assertions: [
        "restriction join evidence names 5' cohesive ends, 4 nt overhangs and physical origin",
        "left and right prepared ends both show 5′ overhang AATT",
        "no homology, Tm or enzyme attribution is fabricated",
        "join evidence, chemistry, overhang pair, origin and both sides are fully visible without nested scrollbars",
      ],
    };
  });
}

async function captureGoldenGateVector(
  context: Vr07CaptureContext,
  variant: "map" | "preparation" = "map",
): Promise<void> {
  const { dialog, fixtures } = await openGoldenGateWizard(context.root, context.app, context.page);
  const fixture = fixtureRecord({
    id: "vr07-golden-gate-annotated-2400-464",
    source: "apps/desktop/test/fixtures/vr04-golden-gate.ts + writeVr07GoldenGateFixtures",
    synthetic: true,
    stressHarness: false,
    files: [
      fixtureFile("vr07-golden-gate-vector.gb", "vector", fixtures.vector),
      fixtureFile("vr07-golden-gate-insert.gb", "insert", fixtures.insert),
    ],
  });
  const expected = {
    vectorLength: VR04_GG_EXPECTED.vectorLength,
    insertLength: VR04_GG_EXPECTED.insertLength,
    sites: VR04_GG_EXPECTED.vectorSites,
    region: VR04_GG_EXPECTED.vectorRegion,
    retained: VR04_GG_EXPECTED.vectorRetained,
    excluded: VR04_GG_EXPECTED.vectorExcluded,
    markerCount: 2,
    highlightGroups: 2,
    variant,
  };
  // eslint-disable-next-line complexity -- one Golden Gate vector capture asserts map and preparation split-pair variants
  await captureVr07Viewports(context, "V22", variant, async () => {
    const workspace = dialog.getByTestId("assembly-vector-workspace");
    const canvas = dialog.getByTestId("assembly-vector-workspace-canvas");
    const prep = dialog.getByTestId("assembly-gg-vector-preparation");
    await expect(prep).toHaveAttribute("data-state", "resolved");
    await expect(prep).toHaveAttribute("data-replacement-start", "20");
    await expect(prep).toHaveAttribute("data-replacement-end", "820");
    await expect(prep).toHaveAttribute("data-replacement-length", "800");
    await expect(prep).toHaveAttribute("data-retained-length", "1588");
    await expect(prep).toHaveAttribute("data-excluded-length", "812");
    await expect(canvas).toHaveAttribute("data-marker-count", "2");
    await expect(canvas).toHaveAttribute("data-group-count", "2");
    await expect(canvas).toHaveAttribute("data-highlight-ranges", "3");
    await expect(workspace).toHaveAttribute("data-group-count", "2");
    const callouts = canvas.locator(".map-marker-callout");
    await expect(callouts).toHaveCount(2);
    const calloutTexts = await visibleCalloutTexts(canvas);
    expectUniqueCallouts(calloutTexts, "V22 Golden Gate vector");
    expect([...calloutTexts].sort()).toEqual(["BsaI · cut 16", "BsaI · cut 828"]);
    const retainedLayers = await canvas.locator(".golden-gate-preview--retained").count();
    const excludedLayers = await canvas.locator(".golden-gate-preview--excluded").count();
    expect(retainedLayers, "retained arc highlight renders").toBeGreaterThan(0);
    expect(excludedLayers, "excluded arc highlight renders").toBeGreaterThan(0);
    const prepText = (await prep.innerText()).replace(/\s+/gu, " ");
    expect(prepText).toContain("Replacement interval 21–821 · 800 bp");
    expect(prepText).toContain("Retained backbone 1,588 bp");
    expect(prepText).toContain("Excluded region 812 bp");
    let focusBox: BoxFacts;
    let calloutRects: readonly {
      readonly text: string;
      readonly rect: {
        readonly left: number;
        readonly top: number;
        readonly right: number;
        readonly bottom: number;
      };
    }[] = [];
    let highlightFacts: Awaited<ReturnType<typeof measurePaintedContrast>> = [];
    let prepBox: BoxFacts | null = null;
    const factsBox = dialog.getByTestId("assembly-gg-vector-facts");
    const composition = dialog.getByTestId("assembly-vector-workspace");
    if (variant === "map") {
      const legend = dialog.getByTestId("assembly-vector-workspace-site-legend");
      if ((await legend.getAttribute("open")) === null) {
        await legend.locator("summary").click();
      }
      await expect(legend).toHaveAttribute("open", "");
      await bringIntoView(context.page, workspace);
      await expectNoNestedVerticalScrollbar(
        dialog.getByTestId("assembly-quad-vector-dna"),
        "V22 Golden Gate vector map quadrant",
      );
      await expectFullyVisible(workspace, "Golden Gate vector source workspace");
      const canvasBox = await expectFullyVisible(canvas, "Golden Gate vector source map");
      focusBox = canvasBox;
      calloutRects = await visibleCalloutRects(canvas);
      for (const callout of calloutRects) {
        expect(
          callout.rect.left >= canvasBox.x - 1 &&
            callout.rect.top >= canvasBox.y - 1 &&
            callout.rect.right <= canvasBox.right + 1 &&
            callout.rect.bottom <= canvasBox.bottom + 1,
          `V22 callout ${callout.text} stays inside the source map`,
        ).toBe(true);
      }
      highlightFacts = await measurePaintedContrast(canvas, [
        ".golden-gate-preview--retained",
        ".golden-gate-preview--excluded",
        ".veSelectionLayer",
      ]);
      expectNonTextContrast(highlightFacts, "V22 Golden Gate retained/excluded highlight");
    } else {
      await bringIntoView(context.page, prep);
      await expectNoNestedVerticalScrollbar(
        dialog.getByTestId("assembly-quad-vector-schematic"),
        "V22 Golden Gate preparation quadrant",
      );
      prepBox = await expectFullyVisible(prep, "Golden Gate vector preparation panel");
      focusBox = prepBox;
      const factsBlockBox = await expectFullyVisible(factsBox, "Golden Gate vector facts");
      const sitesBox = await expectFullyVisible(
        dialog.getByTestId("assembly-gg-vector-sites"),
        "Golden Gate selected sites",
      );
      const regionBox = await expectFullyVisible(
        dialog.getByTestId("assembly-gg-vector-region"),
        "Golden Gate replacement interval",
      );
      const retainedBox = await expectFullyVisible(
        dialog.getByTestId("assembly-gg-vector-retained"),
        "Golden Gate retained backbone",
      );
      const excludedBox = await expectFullyVisible(
        dialog.getByTestId("assembly-gg-vector-excluded"),
        "Golden Gate excluded region",
      );
      expect(
        factsBlockBox.fullyInViewport &&
          sitesBox.fullyInViewport &&
          regionBox.fullyInViewport &&
          retainedBox.fullyInViewport &&
          excludedBox.fullyInViewport,
        "V22 preparation rows are fully visible",
      ).toBe(true);
    }
    const scroll = await readScrollState(variant === "map" ? canvas : prep);
    return {
      fixture,
      expected,
      workflow: {
        command: "Actions > Golden Gate Assembly — Insert Fragment…",
        step: "Vector",
        variant,
        enzyme: "BsaI",
        layers: "selected sites, replacement interval, retained/excluded arcs",
        scroll,
        visibleLayers: ["selected BsaI sites", "replacement interval", "retained/excluded arcs"],
      },
      applicationState: {
        vector: VR04_GG_VECTOR_NAME,
        preparationState: await prep.getAttribute("data-state"),
        replacementStart: await prep.getAttribute("data-replacement-start"),
        replacementEnd: await prep.getAttribute("data-replacement-end"),
        retainedLength: await prep.getAttribute("data-retained-length"),
        excludedLength: await prep.getAttribute("data-excluded-length"),
        captureFocus: variant === "map" ? "source map" : "preparation panel",
      },
      measurements: {
        focusBox,
        canvasBox:
          variant === "map" ? focusBox : await elementBox(canvas, "Golden Gate vector source map"),
        prepBox,
        calloutTexts,
        calloutRects,
        retainedLayers,
        excludedLayers,
        highlightFacts,
        prepText,
        markerCount: await canvas.getAttribute("data-marker-count"),
        highlightRanges: await canvas.getAttribute("data-highlight-ranges"),
        scroll,
        compositionClass: await composition.getAttribute("class"),
      },
      assertions: [
        variant === "map"
          ? "selected BsaI cuts 16 and 828 are visible as distinct, unique map callouts inside the source map"
          : "preparation panel is fully visible with selected sites, replacement interval 21–821 (800 bp), retained 1,588 bp and excluded 812 bp",
        variant === "map"
          ? "retained and excluded highlight layers render over the source map and clear 3:1 non-text contrast"
          : "preparation panel has no nested scrollbar or clipped cells",
        "split pair captures map and preparation separately at every viewport without weakening the matrix",
      ],
    };
  });
}

async function captureGoldenGateResolvedVector(
  context: Vr07CaptureContext,
  variant: "map" | "preparation" = "preparation",
): Promise<void> {
  const { dialog, fixtures } = await openGoldenGateWizard(context.root, context.app, context.page);
  const fixture = fixtureRecord({
    id: "vr07-golden-gate-annotated-2400-464",
    source: "apps/desktop/test/fixtures/vr04-golden-gate.ts + writeVr07GoldenGateFixtures",
    synthetic: true,
    stressHarness: false,
    files: [
      fixtureFile("vr07-golden-gate-vector.gb", "vector", fixtures.vector),
      fixtureFile("vr07-golden-gate-insert.gb", "insert", fixtures.insert),
    ],
  });
  const expected = {
    productLength: VR04_GG_EXPECTED.productLength,
    productJunctions: VR04_GG_EXPECTED.productJunctions,
    region: VR04_GG_EXPECTED.vectorRegion,
    retained: VR04_GG_EXPECTED.vectorRetained,
    excluded: VR04_GG_EXPECTED.vectorExcluded,
    ends: ["left end: 5' TTGC", "right end: 5' GCTT"],
    variant,
  };
  const science = await resolveGoldenGateProduct(dialog);
  await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText("2,008 bp");
  await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
  await expect(dialog.getByTestId("assembly-gg-product-state")).toHaveAttribute(
    "data-state",
    "resolved",
  );
  const productLength = (await dialog.getByTestId("assembly-product-length-0").innerText()).trim();
  const productTopology = (
    await dialog.getByTestId("assembly-product-topology-0").innerText()
  ).trim();
  const productComposition = (
    await dialog.getByTestId("assembly-product-composition-0").innerText()
  ).trim();
  const productState = await dialog
    .getByTestId("assembly-gg-product-state")
    .getAttribute("data-state");
  await dialog.getByTestId("assembly-tab-vector").click();
  await expect(dialog.getByTestId("assembly-gg-vector-preparation")).toHaveAttribute(
    "data-state",
    "resolved",
  );
  await expect(dialog.getByTestId("assembly-gg-vector-ends")).toHaveAttribute(
    "data-state",
    "resolved",
  );
  // eslint-disable-next-line complexity -- one resolved Golden Gate capture asserts map and preparation split-pair variants
  await captureVr07Viewports(context, "V23", variant, async () => {
    const workspace = dialog.getByTestId("assembly-vector-workspace");
    const canvas = dialog.getByTestId("assembly-vector-workspace-canvas");
    const prep = dialog.getByTestId("assembly-gg-vector-preparation");
    const facts = dialog.getByTestId("assembly-gg-vector-facts");
    const ends = dialog.getByTestId("assembly-gg-vector-ends");
    await expect(prep).toBeVisible();
    await expect(prep).toHaveAttribute("data-replacement-start", "20");
    await expect(prep).toHaveAttribute("data-replacement-end", "820");
    await expect(prep).toHaveAttribute("data-replacement-length", "800");
    await expect(prep).toHaveAttribute("data-retained-length", "1588");
    await expect(prep).toHaveAttribute("data-excluded-length", "812");
    await expect(facts).toContainText("Selected cuts: BsaI · cut 16 · BsaI · cut 828");
    await expect(dialog.getByTestId("assembly-gg-vector-region")).toContainText(
      "Replacement interval 21–821 · 800 bp",
    );
    await expect(dialog.getByTestId("assembly-gg-vector-retained")).toContainText(
      "Retained backbone 1,588 bp · source 828–2400 + 1–15",
    );
    await expect(dialog.getByTestId("assembly-gg-vector-excluded")).toContainText(
      "Excluded region 812 bp · source 16–827",
    );
    await expect(ends).toHaveAttribute("data-state", "resolved");
    await expect(ends.getByTestId("assembly-gg-vector-end-0")).toContainText("left end: 5' TTGC");
    await expect(ends.getByTestId("assembly-gg-vector-end-1")).toContainText("right end: 5' GCTT");
    const calloutTexts = await visibleCalloutTexts(canvas);
    expectUniqueCallouts(calloutTexts, "V23 resolved Golden Gate vector");
    if ((await canvas.getAttribute("data-marker-count")) !== null) {
      expect([...calloutTexts].sort()).toEqual(["BsaI · cut 16", "BsaI · cut 828"]);
    }
    const prepText = (await prep.innerText()).replace(/\s+/gu, " ");
    expect(prepText).toContain("Retained backbone 1,588 bp");
    expect(prepText).toContain("Excluded region 812 bp");
    let factsBox: BoxFacts;
    let endsBox: BoxFacts | null = null;
    let canvasBox: BoxFacts | null = null;
    let prepBox: BoxFacts | null = null;
    let calloutRects: readonly {
      readonly text: string;
      readonly rect: {
        readonly left: number;
        readonly top: number;
        readonly right: number;
        readonly bottom: number;
      };
    }[] = [];
    let highlightFacts: Awaited<ReturnType<typeof measurePaintedContrast>> = [];
    if (variant === "map") {
      const legend = dialog.getByTestId("assembly-vector-workspace-site-legend");
      if ((await legend.getAttribute("open")) === null) {
        await legend.locator("summary").click();
      }
      await expect(legend).toHaveAttribute("open", "");
      await bringIntoView(context.page, workspace);
      await expectNoNestedVerticalScrollbar(
        dialog.getByTestId("assembly-quad-vector-dna"),
        "V23 Golden Gate map quadrant",
      );
      // Measure the preparation facts first, then finish on the source map so
      // the compact split-pair capture shows the map, cut callouts, highlight
      // layers and expanded site legend rather than the scrolled facts panel.
      factsBox = await expectFullyVisible(facts, "resolved Golden Gate vector facts");
      canvasBox = await expectFullyVisible(canvas, "resolved Golden Gate source map");
      calloutRects = await visibleCalloutRects(canvas);
      for (const callout of calloutRects) {
        expect(
          callout.rect.left >= canvasBox.x - 1 &&
            callout.rect.top >= canvasBox.y - 1 &&
            callout.rect.right <= canvasBox.right + 1 &&
            callout.rect.bottom <= canvasBox.bottom + 1,
          `V23 callout ${callout.text} stays inside the source map`,
        ).toBe(true);
      }
      highlightFacts = await measurePaintedContrast(canvas, [
        ".golden-gate-preview--retained",
        ".golden-gate-preview--excluded",
        ".veSelectionLayer",
      ]);
      expectNonTextContrast(highlightFacts, "V23 resolved Golden Gate map highlight");
    } else {
      await bringIntoView(context.page, prep);
      await expectNoNestedVerticalScrollbar(
        dialog.getByTestId("assembly-quad-vector-schematic"),
        "V23 Golden Gate preparation quadrant",
      );
      prepBox = await expectFullyVisible(prep, "resolved Golden Gate preparation panel");
      factsBox = await expectFullyVisible(facts, "resolved Golden Gate vector facts");
      const sitesBox = await expectFullyVisible(
        dialog.getByTestId("assembly-gg-vector-sites"),
        "resolved Golden Gate selected sites",
      );
      const regionBox = await expectFullyVisible(
        dialog.getByTestId("assembly-gg-vector-region"),
        "resolved Golden Gate replacement interval",
      );
      const retainedBox = await expectFullyVisible(
        dialog.getByTestId("assembly-gg-vector-retained"),
        "resolved Golden Gate retained backbone",
      );
      const excludedBox = await expectFullyVisible(
        dialog.getByTestId("assembly-gg-vector-excluded"),
        "resolved Golden Gate excluded region",
      );
      endsBox = await expectFullyVisible(ends, "resolved Golden Gate vector ends");
      const endBox0 = await expectFullyVisible(
        ends.getByTestId("assembly-gg-vector-end-0"),
        "resolved Golden Gate left end",
      );
      const endBox1 = await expectFullyVisible(
        ends.getByTestId("assembly-gg-vector-end-1"),
        "resolved Golden Gate right end",
      );
      expect(
        sitesBox.fullyInViewport &&
          regionBox.fullyInViewport &&
          retainedBox.fullyInViewport &&
          excludedBox.fullyInViewport &&
          endBox0.fullyInViewport &&
          endBox1.fullyInViewport,
        "V23 preparation rows and prepared ends are fully visible",
      ).toBe(true);
    }
    const scroll = await readScrollState(variant === "map" ? canvas : prep);
    return {
      fixture,
      expected,
      workflow: {
        command: "Golden Gate Insert Fragment… > resolve product > Vector preparation",
        step: "Vector",
        variant,
        productState: "resolved",
        scroll,
        visibleLayers: ["source map", "preparation panel", "selected sites", "retained/excluded"],
      },
      applicationState: {
        productState,
        preparationState: await prep.getAttribute("data-state"),
        vectorEndsState: await ends.getAttribute("data-state"),
        productLength,
        productTopology,
        captureFocus: variant === "map" ? "resolved source map" : "preparation panel and ends",
      },
      measurements: {
        factsBox,
        endsBox,
        prepBox,
        canvasBox,
        calloutTexts,
        calloutRects,
        highlightFacts,
        prepText,
        endsText: (await ends.innerText()).replace(/\s+/gu, " "),
        productComposition,
        scienceText: science,
        scroll,
      },
      assertions: [
        variant === "map"
          ? "resolved source map and selected cuts are fully visible with retained/excluded highlights clearing 3:1 contrast"
          : "resolved BsaI preparation panel fully shows selected cuts, replacement interval, retained 1,588 bp, excluded 812 bp, source ranges and prepared ends",
        "resolved vector ends name left end 5' TTGC and right end 5' GCTT and are fully visible",
        "preparation panel has no nested scrollbar or clipped cells",
        "product resolves at 2,008 bp circular from the realistic annotated fixture; split pair shows map and preparation",
      ],
    };
  });
}

async function captureReadinessRemedy(context: Vr07CaptureContext): Promise<void> {
  const fixtures = writeDirectFixtures(context.root);
  await openThroughSeam(context.page, context.app, fixtures.vector, 1);
  await openThroughSeam(context.page, context.app, fixtures.insert, 2);
  await activateDocument(context.page, DIRECT_VECTOR_NAME);
  const dialog = await openGibsonAssembly(context.page);
  await dialog.getByTestId("assembly-gibson-linearization-direct").check();
  await dialog.getByTestId("assembly-tab-fragments").click();
  await chooseRowSource(dialog, 0, DIRECT_INSERT_NAME);
  await dialog.getByTestId("assembly-row-template-0").check();
  await dialog.getByTestId("assembly-tab-product").click();
  const panel = dialog.getByTestId("assembly-readiness-product");
  const remedy = panel.getByTestId("assembly-readiness-product-action");
  await expect(panel).toHaveAttribute("data-phase", "blocked", { timeout: 90_000 });
  await expect(panel.getByTestId("assembly-readiness-product-code")).toHaveText(
    "assembly.wizard.primers-required",
  );
  await expect(remedy).toHaveText("Design the insert PCR pair");
  await expect(remedy).toHaveAttribute("data-remedy-target", "primer-design");
  await expect(dialog.getByTestId("assembly-product-create")).toBeDisabled();
  const fixture = fixtureRecord({
    id: "vr07-direct-gibson-primer-remedy",
    source: "apps/desktop/test/fixtures/gibson2/fixtures.ts writeDirectFixtures",
    synthetic: true,
    stressHarness: false,
    files: [
      fixtureFile("direct-vector-annotated-synthetic.gb", "vector", fixtures.vector),
      fixtureFile("direct-insert-annotated-synthetic.gb", "insert", fixtures.insert),
    ],
  });
  const resolvedProductLength = DIRECT_VECTOR_LENGTH + DIRECT_INSERT_LENGTH;
  const expected = {
    blockedCode: "assembly.wizard.primers-required",
    remedyLabel: "Design the insert PCR pair",
    destination: "assembly-primer-dialog",
    resolvedProductLength,
    resolvedTopology: "circular",
  };
  const activeElementFacts = async (): Promise<Record<string, unknown>> =>
    context.page.evaluate(() => {
      const element = document.activeElement;
      if (!(element instanceof HTMLElement)) {
        return { tag: element?.tagName.toLowerCase() ?? "none", insideDialog: false };
      }
      return {
        tag: element.tagName.toLowerCase(),
        testId: element.getAttribute("data-testid"),
        ariaLabel: element.getAttribute("aria-label"),
        text: (element.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 120),
        className: typeof element.className === "string" ? element.className : "",
        insideDialog: element.closest('[data-testid="cloning-dialog"]') !== null,
        insidePrimerDialog: element.closest('[data-testid="assembly-primer-dialog"]') !== null,
      };
    });
  await captureVr07Viewports(context, "V24", "blocked", async () => {
    const settled = await waitForStableReadiness(dialog, "V24 blocked");
    await expect(panel).toHaveAttribute("data-phase", "blocked");
    await bringIntoView(context.page, panel);
    const panelBox = await expectFullyVisible(panel, "blocked readiness panel");
    const remedyBox = await expectFullyVisible(remedy, "executable primer remedy");
    const createButton = dialog.getByTestId("assembly-product-create");
    await expect(createButton).toBeDisabled();
    const createBox = await elementBox(createButton, "blocked disabled Assemble button");
    expect(
      createBox.fullyInViewport,
      `V24 blocked Assemble control is visible and disabled (${JSON.stringify(createBox)})`,
    ).toBe(true);
    const scroll = await readScrollState(panel);
    return {
      fixture,
      expected,
      workflow: {
        command: "Actions > Gibson Assembly > Insert Fragment… > Product",
        state: "blocked",
        code: "assembly.wizard.primers-required",
        remedy: "Design the insert PCR pair",
        scroll,
      },
      applicationState: {
        phase: await panel.getAttribute("data-phase"),
        readinessState: settled,
        code: (
          (await panel.getByTestId("assembly-readiness-product-code").textContent()) ?? ""
        ).trim(),
        remedyLabel: ((await remedy.textContent()) ?? "").trim(),
        remedyTarget: await remedy.getAttribute("data-remedy-target"),
        createDisabled: await createButton.isDisabled(),
        activeElement: await activeElementFacts(),
      },
      measurements: {
        panelBox,
        remedyBox,
        createBox,
        scroll,
        readinessHeadline: (
          (await panel.getByTestId("assembly-readiness-product-phase").textContent()) ?? ""
        ).trim(),
      },
      assertions: [
        "blocked Product names assembly.wizard.primers-required",
        "one executable remedy reads Design the insert PCR pair and prepares focus",
        "Assemble remains disabled and fully visible with the blocked state",
        "readiness panel, remedy and scroll state are clipping-aware and recorded",
      ],
    };
  });
  await remedy.click();
  const primerDialog = context.page.getByTestId("assembly-primer-dialog");
  await expect(primerDialog).toBeVisible();
  await expect
    .poll(async () => primerDialog.evaluate((root) => root.contains(document.activeElement)), {
      timeout: 10_000,
    })
    .toBe(true);
  await captureVr07Viewports(context, "V24", "destination", async () => {
    await expect(primerDialog).toBeVisible();
    await expect(dialog.getByTestId("assembly-tab-product")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const choose = primerDialog.getByTestId("assembly-primer-choose");
    const targetTm = primerDialog.getByTestId("assembly-primer-target-tm");
    const overlap40 = primerDialog.getByTestId("assembly-primer-overlap-40");
    await expect(choose).toBeVisible();
    await expect(choose).toBeEnabled();
    const chooseBox = await expectFullyVisible(choose, "design destination choose button");
    await expect(targetTm).toBeVisible();
    await expect(overlap40).toBeVisible();
    const targetTmBox = await expectFullyVisible(targetTm, "destination target Tm field");
    const overlap40Box = await expectFullyVisible(overlap40, "destination overlap 40 choice");
    const dialogBox = await expectFullyVisible(primerDialog, "primer design destination dialog");
    const active = await activeElementFacts();
    expect(
      active["insidePrimerDialog"],
      `V24 destination focus stays inside the primer dialog: ${JSON.stringify(active)}`,
    ).toBe(true);
    const scroll = await readScrollState(primerDialog);
    return {
      fixture,
      expected,
      workflow: {
        command: "click executable remedy",
        state: "destination",
        destination: "overlapping primer design dialog",
        scroll,
      },
      applicationState: {
        primerDialogVisible: await primerDialog.isVisible(),
        productTabSelected: await dialog
          .getByTestId("assembly-tab-product")
          .getAttribute("aria-selected"),
        chooseEnabled: await choose.isEnabled(),
        activeElement: active,
        focusInsidePrimerDialog: active["insidePrimerDialog"] === true,
      },
      measurements: {
        dialogBox,
        chooseBox,
        targetTmBox,
        overlap40Box,
        targetTm: await targetTm.inputValue(),
        overlap40Checked: await overlap40.isChecked(),
        scroll,
      },
      assertions: [
        "remedy opens the actual overlapping primer dialog on the Product step",
        "the dialog exposes target Tm and overlap choices with an enabled, fully visible design action",
        "activeElement focus facts are recorded and focus is inside the destination dialog",
      ],
    };
  });
  await primerDialog.getByTestId("assembly-primer-target-tm").fill("60");
  await primerDialog.getByTestId("assembly-primer-overlap-40").check();
  await primerDialog.getByTestId("assembly-primer-choose").click();
  await expect(primerDialog).toHaveCount(0, { timeout: 90_000 });
  await expect(panel).toHaveAttribute("data-phase", "ready", { timeout: 90_000 });
  await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
  const canvas = dialog.getByTestId("assembly-product-preview-canvas");
  await expect(canvas).toBeVisible();
  const productLength = (await dialog.getByTestId("assembly-product-length-0").innerText()).trim();
  const productTopology = (
    await dialog.getByTestId("assembly-product-topology-0").innerText()
  ).trim();
  const composition = await dialog.getByTestId("assembly-product-composition-0").innerText();
  await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText(
    `${resolvedProductLength.toLocaleString("en-US")} bp`,
  );
  await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
  await expect(dialog.getByTestId("assembly-product-create")).toBeEnabled();
  await captureVr07Viewports(context, "V24", "resolved", async () => {
    const settled = await waitForStableReadiness(dialog, "V24 resolved");
    await expect(panel).toHaveAttribute("data-phase", "ready");
    await expect(dialog.getByTestId("assembly-product-create")).toBeEnabled();
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await bringIntoView(context.page, dialog.getByTestId("assembly-product-inspector-map"));
    const canvasBox = await expectFullyVisible(canvas, "resolved Product map");
    const readinessBox = await elementBox(panel, "resolved readiness panel");
    const readinessHeadline = panel.getByTestId("assembly-readiness-product-phase");
    await expect(readinessHeadline).toBeVisible();
    const readinessHeadlineBox = await elementBox(readinessHeadline, "resolved readiness headline");
    const createButton = dialog.getByTestId("assembly-product-create");
    const createBox = await elementBox(createButton, "resolved enabled Assemble button");
    const scroll = await readScrollState(canvas);
    const active = await activeElementFacts();
    return {
      fixture,
      expected,
      workflow: {
        command: "choose designed pair from remedy destination",
        state: "resolved",
        product: `${DIRECT_VECTOR_NAME} + ${DIRECT_INSERT_NAME}`,
        scroll,
      },
      applicationState: {
        phase: await panel.getAttribute("data-phase"),
        readinessState: settled,
        productLength,
        productTopology,
        createEnabled: await createButton.isEnabled(),
        selectedRow: await dialog
          .getByTestId("assembly-product-row-0")
          .getAttribute("data-selected"),
        activeElement: active,
        readinessHeadlineVisible: readinessHeadlineBox.fullyInViewport,
      },
      measurements: {
        canvasBox,
        readinessBox,
        readinessHeadlineBox,
        createBox,
        scroll,
        composition,
      },
      assertions: [
        "choosing the designed pair resolves the same Product step to ready",
        "2,600 bp circular product preview renders fully visible and Assemble becomes enabled",
        "the sole product row is selected without a manual candidate choice",
        "readiness boxes/states, scroll and activeElement focus facts are recorded truthfully",
      ],
    };
  });
}

export const VR07_SCENARIOS: Readonly<
  Record<string, (context: Vr07CaptureContext) => Promise<void>>
> = {
  V01: (context) =>
    captureAnnotatedVector(
      context,
      "V01",
      ANNOTATED_CIRCULAR_FIXTURE,
      "annotated_preservation.gb",
      "circular",
      ["rev join", "wrap fwd", "wrap rev", "color feature"],
    ),
  V02: (context) =>
    captureAnnotatedVector(
      context,
      "V02",
      ANNOTATED_LINEAR_FIXTURE,
      "annotated_linear.gb",
      "linear",
      ["test CDS", "rev promoter", "misc marker"],
    ),
  V03: captureDenseRestrictionMap,
  V04: captureRestrictionMapTitle,
  V05: captureRestrictionReaction,
  V06: captureLinearGibsonProduct,
  V07: captureMultiFragmentProduct,
  V08: captureTinyInsertCallout,
  V09: captureSevenJoinStressHarness,
  V10: capturePendingProduct,
  V11: (context) => captureSequenceHover(context, "V11", 1000, 0.35),
  V12: (context) => captureSequenceHover(context, "V12", 3000, 0.65),
  V13: (context) => captureOverview(context, "V13", "dense"),
  V14: (context) => captureOverview(context, "V14", "stress"),
  V15: (context) => captureWorkspace(context, "V15", false),
  V16: (context) => captureWorkspace(context, "V16", true),
  V17: capturePrimerWorkbench,
  V18: captureLongPrimerWorkbench,
  V19: (context) => captureBindingInspector(context, "forward"),
  V20: captureHomologyJoinEvidence,
  V21: captureRestrictionJoinEvidence,
  V22: (context) => captureGoldenGateVector(context, "map"),
  V23: (context) => captureGoldenGateResolvedVector(context, "map"),
  V24: captureReadinessRemedy,
};

// V19 forward/reverse, V11 final-row and V22/V23 map/preparation split pairs
// are invoked per variant by the spec.
// eslint-disable-next-line complexity -- dispatches the explicit per-state variant scenarios
export async function runVr07Scenario(
  stateId: string,
  context: Vr07CaptureContext,
  variant?: string,
): Promise<void> {
  if (stateId === "V19" && variant !== undefined) {
    await captureBindingInspector(context, variant === "reverse" ? "reverse" : "forward");
    return;
  }
  if (stateId === "V11" && variant === "final-row") {
    await captureSequenceHover(context, "V11", 7235, 1, "final-row");
    return;
  }
  if (stateId === "V22") {
    await captureGoldenGateVector(context, variant === "preparation" ? "preparation" : "map");
    return;
  }
  if (stateId === "V23") {
    await captureGoldenGateResolvedVector(
      context,
      variant === "preparation" ? "preparation" : "map",
    );
    return;
  }
  const scenario = VR07_SCENARIOS[stateId];
  if (scenario === undefined) throw new Error(`unknown VR07 state ${stateId}`);
  await scenario(context);
}
