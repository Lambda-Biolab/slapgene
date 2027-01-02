/**
 * Shared VR07 Electron workflows and geometry helpers.
 *
 * These reuse the existing published test ids and user gestures: open a
 * committed fixture through the documented dialog seam, drive the real Gibson,
 * restriction or Golden Gate wizard, and measure the rendered result. No
 * production import is used to compute an expected product or refusal.
 */
import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { expect, type ElectronApplication, type Locator, type Page } from "@playwright/test";

import {
  activateDocument,
  choosePrimers,
  chooseRowSource,
  chooseTopology,
  openGibsonAssembly,
  openThroughSeam,
  optionValueFor,
  selectRowFeature,
  showRow,
  waitForScience,
} from "../../fixtures/gibson-linear/harness";
import {
  INSERT_NAME,
  INSERT_SPAN,
  MULTI_B_NAME,
  MULTI_B_WINDOW_FEATURE,
  MULTI_C_NAME,
  MULTI_C_WINDOW_FEATURE,
  MULTI_VECTOR_NAME,
  VECTOR_NAME,
  WINDOW_FEATURE,
  writeMultiFixtures,
  writeTwoPartFixtures,
} from "../../fixtures/gibson-linear/experiment";
import { VR04_GG_INSERT_NAME, VR04_GG_VECTOR_NAME } from "../../fixtures/vr04-golden-gate";
import { writeVr07GoldenGateFixtures } from "../../fixtures/vr07/scenario-fixtures";
import { nextFrame, REPO_ROOT } from "./vr07-capture";
import {
  cssContrastRatio,
  parseCssColor,
  rectsOverlap,
  rectWidth,
  rectHeight,
  visibilityOf,
  type ClippingAncestor,
  type Rect,
  type VisibilityResult,
} from "./vr07-geometry";

export const PUC19_FIXTURE = path.join(REPO_ROOT, "tests/data/pUC19.gb");
export const ANNOTATED_CIRCULAR_FIXTURE = path.join(
  REPO_ROOT,
  "packages/formats/test/fixtures/annotated_preservation.gb",
);
export const ANNOTATED_LINEAR_FIXTURE = path.join(
  REPO_ROOT,
  "tests/ove/fixtures/annotated_linear.gb",
);
export const WORKSPACE_FIXTURE = path.join(
  REPO_ROOT,
  "packages/formats/test/fixtures/annotated_preservation.dna",
);
export const DENSE_VECTOR_FIXTURE = path.join(
  REPO_ROOT,
  "tests/ove/fixtures/synthetic_dense_vector.dna",
);

const GOLDEN_GATE_MENU = "Golden Gate Assembly — Insert Fragment…";

export function copyFixtureToRoot(root: string, source: string, name: string): string {
  const directory = path.join(root, "fixtures");
  mkdirSync(directory, { recursive: true });
  const target = path.join(directory, name);
  copyFileSync(source, target);
  return target;
}

export async function chooseMenuItem(
  page: Page,
  menu: string,
  item: RegExp | string,
): Promise<void> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  const entry = page
    .getByRole("menu", { name: `${menu} menu` })
    .getByRole("menuitem", { name: item });
  await expect(entry).toHaveAttribute("data-availability", "available");
  await entry.click();
}

export async function chooseEnzymes(page: Page, names: readonly string[]): Promise<void> {
  await page.keyboard.press("Control+e");
  const picker = page.getByTestId("enzyme-picker-dialog");
  await expect(picker).toBeVisible();
  await picker.getByTestId("enzyme-picker-select-none").click();
  for (const name of names) {
    await picker.getByTestId("enzyme-picker-search").fill(name);
    await picker.getByRole("checkbox", { name: new RegExp(`^${name} \\(`, "u") }).check();
  }
  await picker.getByTestId("enzyme-picker-search").fill("");
  await picker.getByTestId("enzyme-picker-done").click();
  await expect(picker).toHaveCount(0);
}

async function optionValueByPrefix(select: Locator, name: string): Promise<string> {
  const value = await select.evaluate((element, wanted) => {
    const options = [...(element as HTMLSelectElement).options];
    return (
      options.find((option) => (option.textContent ?? "").trim().startsWith(`${wanted} (`))
        ?.value ?? ""
    );
  }, name);
  expect(value, `document ${name} must be offered`).not.toBe("");
  return value;
}

export async function openRestrictionProduct(
  root: string,
  app: ElectronApplication,
  page: Page,
): Promise<{
  readonly dialog: Locator;
  readonly fragmentName: string;
  readonly vectorFile: string;
}> {
  const vectorFile = copyFixtureToRoot(root, PUC19_FIXTURE, "pUC19.gb");
  await openThroughSeam(page, app, vectorFile, 1);
  await chooseEnzymes(page, ["EcoRI", "BamHI"]);
  await chooseMenuItem(page, "Actions", /^Digest into Fragments/u);
  const digest = page.getByTestId("digest-dialog");
  await expect(digest).toBeVisible();
  const rows = digest.getByTestId("digest-fragment-table").getByTestId("digest-fragment-table-row");
  const lengths = (await rows.getByTestId("digest-fragment-length").allInnerTexts()).map((text) =>
    text.trim(),
  );
  const rowIndex = lengths.indexOf("21");
  expect(
    rowIndex,
    `the digest publishes a 21 bp fragment: ${lengths.join(", ")}`,
  ).toBeGreaterThanOrEqual(0);
  await rows.nth(rowIndex).click();
  await expect(digest.getByTestId("digest-create-hint")).toContainText("21 bp");
  await digest.getByTestId("digest-create").click();
  await expect(digest).toHaveCount(0);
  await expect(page.getByTestId("document-tab")).toHaveCount(2);
  const fragmentName = (await page.getByTestId("document-tab").nth(1).innerText()).trim();
  await page.getByTestId("document-tab").nth(0).click();
  await expect(page.getByTestId("document-tab").nth(0)).toHaveAttribute("aria-selected", "true");

  await chooseMenuItem(page, "Actions", /^Insert Fragment…/u);
  const dialog = page.getByTestId("cloning-dialog");
  await expect(dialog).toBeVisible();
  const firstCut = dialog.getByTestId("cloning-vector-first-cut");
  const secondCut = dialog.getByTestId("cloning-vector-second-cut");
  const firstValue = await firstCut.locator("option").nth(1).getAttribute("value");
  if (firstValue === null) throw new Error("the vector has no first cut option");
  await firstCut.selectOption(firstValue);
  const secondValue = await secondCut.locator("option").nth(1).getAttribute("value");
  if (secondValue === null) throw new Error("the vector has no second cut option");
  await secondCut.selectOption(secondValue);
  await dialog.getByRole("tab", { name: "Fragment", exact: true }).click();
  await dialog.getByTestId("cloning-insert-add").click();
  const insertSelect = dialog.getByTestId("cloning-insert-document");
  await insertSelect.selectOption(await optionValueByPrefix(insertSelect, fragmentName));
  await expect(dialog.getByTestId("cloning-fragment-workspace-canvas")).toBeVisible();
  await dialog.getByRole("tab", { name: "Product", exact: true }).click();
  await expect(dialog.getByTestId("cloning-readiness")).toHaveAttribute("data-state", "ready");
  return { dialog, fragmentName, vectorFile };
}

export async function openDesignedWorkbench(
  root: string,
  app: ElectronApplication,
  page: Page,
): Promise<{
  readonly dialog: Locator;
  readonly fixtures: { readonly vector: string; readonly insert: string };
}> {
  const fixtures = writeTwoPartFixtures(root);
  await openThroughSeam(page, app, fixtures.vector, 1);
  await openThroughSeam(page, app, fixtures.insert, 2);
  await activateDocument(page, VECTOR_NAME);
  const dialog = await openGibsonAssembly(page);
  await dialog.getByTestId("assembly-tab-fragments").click();
  await chooseRowSource(dialog, 0, INSERT_NAME);
  await selectRowFeature(
    dialog,
    0,
    WINDOW_FEATURE,
    `residues ${String(INSERT_SPAN.start + 1)}\u2013${String(INSERT_SPAN.end)}`,
  );
  const designed = await choosePrimers(page, dialog);
  expect(designed.ok, designed.ok ? "" : `${designed.code}: ${designed.text}`).toBe(true);
  await dialog.getByTestId("assembly-tab-fragments").click();
  await expect(dialog.getByTestId("assembly-primer-name-0")).toBeVisible();
  await expect(dialog.getByTestId("assembly-primer-name-1")).toBeVisible();
  return { dialog, fixtures };
}

export async function openTwoPartLinearProduct(
  root: string,
  app: ElectronApplication,
  page: Page,
): Promise<{
  readonly dialog: Locator;
  readonly fixtures: { readonly vector: string; readonly insert: string };
}> {
  const fixtures = writeTwoPartFixtures(root);
  await openThroughSeam(page, app, fixtures.vector, 1);
  await openThroughSeam(page, app, fixtures.insert, 2);
  await activateDocument(page, VECTOR_NAME);
  const dialog = await openGibsonAssembly(page);
  await chooseTopology(dialog, "linear");
  await dialog.getByTestId("assembly-tab-fragments").click();
  await chooseRowSource(dialog, 0, INSERT_NAME);
  await selectRowFeature(
    dialog,
    0,
    WINDOW_FEATURE,
    `residues ${String(INSERT_SPAN.start + 1)}\u2013${String(INSERT_SPAN.end)}`,
  );
  const designed = await choosePrimers(page, dialog);
  expect(designed.ok, designed.ok ? "" : `${designed.code}: ${designed.text}`).toBe(true);
  const science = await waitForScience(dialog);
  expect(science.outcome, science.text).toBe("product");
  return { dialog, fixtures };
}

export async function openMultiLinearProduct(
  root: string,
  app: ElectronApplication,
  page: Page,
): Promise<{
  readonly dialog: Locator;
  readonly fixtures: {
    readonly vector: string;
    readonly insertB: string;
    readonly insertC: string;
  };
}> {
  const fixtures = writeMultiFixtures(root);
  await openThroughSeam(page, app, fixtures.vector, 1);
  await openThroughSeam(page, app, fixtures.insertB, 2);
  await openThroughSeam(page, app, fixtures.insertC, 3);
  await activateDocument(page, MULTI_VECTOR_NAME);
  const dialog = await openGibsonAssembly(page, "Insert Multiple Fragments…");
  await chooseTopology(dialog, "linear");
  await dialog.getByTestId("assembly-tab-fragments").click();
  await showRow(dialog, 0);
  await chooseRowSource(dialog, 0, MULTI_B_NAME);
  await selectRowFeature(dialog, 0, MULTI_B_WINDOW_FEATURE, "residues 201\u2013700");
  await showRow(dialog, 1);
  await chooseRowSource(dialog, 1, MULTI_C_NAME);
  await selectRowFeature(dialog, 1, MULTI_C_WINDOW_FEATURE, "residues 301\u2013900");
  const designed = await choosePrimers(page, dialog);
  expect(designed.ok, designed.ok ? "" : `${designed.code}: ${designed.text}`).toBe(true);
  const science = await waitForScience(dialog);
  expect(science.outcome, science.text).toBe("product");
  return { dialog, fixtures };
}

export async function openGibsonJoinEvidenceFlow(
  root: string,
  app: ElectronApplication,
  page: Page,
): Promise<{
  readonly dialog: Locator;
  readonly fixtures: { readonly vector: string; readonly insert: string };
}> {
  const fixtures = writeTwoPartFixtures(root);
  await openThroughSeam(page, app, fixtures.vector, 1);
  await openThroughSeam(page, app, fixtures.insert, 2);
  await activateDocument(page, VECTOR_NAME);
  const dialog = await openGibsonAssembly(page);
  await dialog.getByTestId("assembly-tab-fragments").click();
  await chooseRowSource(dialog, 0, INSERT_NAME);
  await selectRowFeature(
    dialog,
    0,
    WINDOW_FEATURE,
    `residues ${String(INSERT_SPAN.start + 1)}\u2013${String(INSERT_SPAN.end)}`,
  );
  const designed = await choosePrimers(page, dialog);
  expect(designed.ok, designed.ok ? "" : `${designed.code}: ${designed.text}`).toBe(true);
  await dialog.getByTestId("assembly-tab-product").click();
  const science = await waitForScience(dialog);
  expect(science.outcome, science.text).toBe("product");
  await dialog.getByTestId("assembly-junction-select-0").click();
  await expect(dialog.getByTestId("assembly-junction-detail")).toBeVisible();
  await dialog.getByTestId("assembly-junction-view-join-evidence").click();
  await expect(dialog.getByTestId("assembly-junction-detail")).toHaveAttribute(
    "data-junction-view",
    "join-evidence",
  );
  return { dialog, fixtures };
}

export async function openGoldenGateWizard(
  root: string,
  app: ElectronApplication,
  page: Page,
): Promise<{
  readonly dialog: Locator;
  readonly fixtures: { readonly vector: string; readonly insert: string };
}> {
  const fixtures = writeVr07GoldenGateFixtures(root);
  await openThroughSeam(page, app, fixtures.vector, 1);
  await openThroughSeam(page, app, fixtures.insert, 2);
  await activateDocument(page, VR04_GG_VECTOR_NAME);
  await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
  const entry = page
    .getByRole("menu", { name: "Actions menu" })
    .getByRole("menuitem", { name: GOLDEN_GATE_MENU, exact: true });
  await expect(entry).toHaveAttribute("data-availability", "available");
  await entry.click();
  const dialog = page.getByTestId("assembly-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("assembly-gg-enzyme-select")).toHaveValue("BsaI");
  const vectorValue = await optionValueFor(dialog, "assembly-vector-source", VR04_GG_VECTOR_NAME);
  await dialog.getByTestId("assembly-vector-source").selectOption(vectorValue);
  await expect(dialog.getByTestId("assembly-gg-vector-preparation")).toHaveAttribute(
    "data-state",
    "resolved",
  );
  return { dialog, fixtures };
}

export async function resolveGoldenGateProduct(dialog: Locator): Promise<string> {
  await dialog.getByTestId("assembly-tab-fragments").click();
  if ((await dialog.getByTestId("assembly-row-source-0").count()) === 0) {
    await dialog.getByTestId("assembly-add-document").click();
  }
  const insertValue = await optionValueFor(dialog, "assembly-row-source-0", VR04_GG_INSERT_NAME);
  await dialog.getByTestId("assembly-row-source-0").selectOption(insertValue);
  await expect(dialog.getByTestId("assembly-row-gg-preparation-0")).toHaveAttribute(
    "data-state",
    "resolved",
  );
  await dialog.getByTestId("assembly-tab-product").click();
  await expect(dialog.getByTestId("assembly-overlap")).toHaveCount(0);
  await dialog.getByTestId("assembly-tab-product").click();
  const science = await waitForScience(dialog);
  expect(science.outcome, science.text).toBe("product");
  await expect(dialog.getByTestId("assembly-gg-product-state")).toHaveAttribute(
    "data-state",
    "resolved",
  );
  return science.text;
}

export interface BoxFacts {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly right: number;
  readonly bottom: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  /** Effective visible bounds: viewport intersected with every clipping ancestor. */
  readonly clip: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  };
  readonly withinViewport: boolean;
  readonly visibleRatio: number;
  readonly clippedBy: readonly {
    readonly tag: string;
    readonly id: string;
    readonly className: string;
    readonly overflowX: string;
    readonly overflowY: string;
  }[];
  readonly fullyInViewport: boolean;
}

interface RawElementGeometry {
  readonly rect: Rect;
  readonly viewport: Rect;
  readonly ancestors: readonly ClippingAncestor[];
}

function roundBox(value: number): number {
  return Math.round(value * 10) / 10;
}

function boxFactsFrom(raw: RawElementGeometry, label: string): BoxFacts {
  const result: VisibilityResult = visibilityOf(raw.rect, raw.viewport, raw.ancestors);
  const width = rectWidth(raw.rect);
  const height = rectHeight(raw.rect);
  if (width <= 0 || height <= 0) throw new Error(`${label} has no layout box`);
  const clippedBy = result.clippedBy.map((ancestor) => ({
    tag: ancestor.tag,
    id: ancestor.id,
    className: ancestor.className,
    overflowX: ancestor.overflowX,
    overflowY: ancestor.overflowY,
  }));
  return {
    x: roundBox(raw.rect.left),
    y: roundBox(raw.rect.top),
    width: roundBox(width),
    height: roundBox(height),
    right: roundBox(raw.rect.right),
    bottom: roundBox(raw.rect.bottom),
    viewportWidth: raw.viewport.right,
    viewportHeight: raw.viewport.bottom,
    clip: {
      left: roundBox(result.clip.left),
      top: roundBox(result.clip.top),
      right: roundBox(result.clip.right),
      bottom: roundBox(result.clip.bottom),
    },
    withinViewport: result.withinViewport,
    visibleRatio: result.visibleRatio,
    clippedBy,
    fullyInViewport: result.fullyInViewport,
  };
}

/**
 * Scroll every scrollable ancestor that clips the element (nearest first),
 * then fall back to scrollIntoView when no inner scroller exists. A cell with
 * its own scrollbar is scrolled rather than silently ignored; if an ancestor
 * only clips with hidden overflow the caller's visibility assertion still
 * fails with the clipping ancestor named.
 */
export async function bringIntoView(page: Page, locator: Locator): Promise<void> {
  await expect(locator).toBeVisible();
  await locator.evaluate((element, gap) => {
    const scrollers: HTMLElement[] = [];
    let node: Element | null = element.parentElement;
    while (node !== null && node !== document.documentElement) {
      if (node instanceof HTMLElement) {
        const style = getComputedStyle(node);
        const scrollableY =
          /(auto|scroll|overlay)/u.test(style.overflowY) &&
          node.scrollHeight > node.clientHeight + 1;
        const scrollableX =
          /(auto|scroll|overlay)/u.test(style.overflowX) && node.scrollWidth > node.clientWidth + 1;
        if (scrollableY || scrollableX) scrollers.push(node);
      }
      node = node.parentElement;
    }
    // eslint-disable-next-line complexity, project/cognitive-complexity -- one scroller clamp handles sticky modal tabs/footer and both axes
    const scrollWithin = (scroller: HTMLElement): void => {
      const rect = element.getBoundingClientRect();
      const scrollerRect = scroller.getBoundingClientRect();
      const left = scrollerRect.left + scroller.clientLeft + gap;
      const top = scrollerRect.top + scroller.clientTop + gap;
      const right = scrollerRect.left + scroller.clientLeft + scroller.clientWidth - gap;
      const bottom = scrollerRect.top + scroller.clientTop + scroller.clientHeight - gap;
      let topBound = top;
      let bottomBound = bottom;
      if (scroller.classList.contains("modal__body")) {
        const dialog = scroller.closest<HTMLElement>(".modal");
        const tabs =
          dialog?.querySelector<HTMLElement>(".assembly-wizard__tabs") ??
          dialog?.querySelector<HTMLElement>(".wizard-shell__tabs");
        const footer = dialog?.querySelector<HTMLElement>(".modal__footer");
        if (tabs !== null && tabs !== undefined) {
          topBound = Math.max(topBound, tabs.getBoundingClientRect().bottom + gap);
        }
        if (footer !== null && footer !== undefined) {
          bottomBound = Math.min(bottomBound, footer.getBoundingClientRect().top - gap);
        }
      }
      const style = getComputedStyle(scroller);
      if (
        /(auto|scroll|overlay)/u.test(style.overflowY) &&
        scroller.scrollHeight > scroller.clientHeight + 1
      ) {
        if (rect.top < topBound) scroller.scrollTop += rect.top - topBound;
        else if (rect.bottom > bottomBound) scroller.scrollTop += rect.bottom - bottomBound;
      }
      if (
        /(auto|scroll|overlay)/u.test(style.overflowX) &&
        scroller.scrollWidth > scroller.clientWidth + 1
      ) {
        if (rect.left < left) scroller.scrollLeft += rect.left - left;
        else if (rect.right > right) scroller.scrollLeft += rect.right - right;
      }
    };
    for (const scroller of scrollers) scrollWithin(scroller);
    if (scrollers.length === 0) element.scrollIntoView({ block: "center", inline: "nearest" });
  }, 12);
  await nextFrame(page);
}

async function rawElementGeometry(locator: Locator, label: string): Promise<RawElementGeometry> {
  await expect(locator, label).toBeVisible();
  // eslint-disable-next-line complexity, project/cognitive-complexity -- one measured ancestor walk mirrors the clipping rules
  const raw = await locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const viewport = {
      left: 0,
      top: 0,
      right: window.innerWidth,
      bottom: window.innerHeight,
    };
    const ancestors: ClippingAncestor[] = [];
    let node: Element | null = element.parentElement;
    while (node !== null && node !== document.documentElement) {
      const style = getComputedStyle(node);
      const clipsX = style.overflowX !== "visible";
      const clipsY = style.overflowY !== "visible";
      if (clipsX || clipsY) {
        const box = node.getBoundingClientRect();
        const isHtml = node instanceof HTMLElement;
        const clientLeft = isHtml ? node.clientLeft : 0;
        const clientTop = isHtml ? node.clientTop : 0;
        const clientWidth = isHtml ? node.clientWidth : box.width;
        const clientHeight = isHtml ? node.clientHeight : box.height;
        ancestors.push({
          tag: node.tagName.toLowerCase(),
          id: node.id,
          className: typeof node.className === "string" ? node.className : "",
          overflowX: style.overflowX,
          overflowY: style.overflowY,
          clipLeft: clipsX ? box.left + clientLeft : null,
          clipRight: clipsX ? box.left + clientLeft + clientWidth : null,
          clipTop: clipsY ? box.top + clientTop : null,
          clipBottom: clipsY ? box.top + clientTop + clientHeight : null,
        });
      }
      node = node.parentElement;
    }
    return {
      rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
      viewport,
      ancestors,
    };
  });
  return raw;
}

export async function elementBox(locator: Locator, label: string): Promise<BoxFacts> {
  const raw = await rawElementGeometry(locator, label);
  return boxFactsFrom(raw, label);
}

export async function expectFullyVisible(locator: Locator, label: string): Promise<BoxFacts> {
  await bringIntoView(locator.page(), locator);
  const facts = await elementBox(locator, label);
  expect(
    facts.fullyInViewport,
    `${label} is fully visible inside the viewport and every clipping ancestor: ${JSON.stringify(facts)}`,
  ).toBe(true);
  return facts;
}

/**
 * Assert a container/card neither scrolls internally nor hides a required
 * child with a nested vertical scrollbar. The outer modal body is outside the
 * supplied container and remains the one allowed workflow scroller.
 */
export async function expectNoNestedVerticalScrollbar(
  container: Locator,
  label: string,
  allowedSelectors: readonly string[] = [],
): Promise<
  readonly {
    className: string;
    id: string;
    testId: string;
    scrollHeight: number;
    clientHeight: number;
  }[]
> {
  const offenders = await container.evaluate(
    (root, allowed) => {
      const nodes: Element[] = [root, ...root.querySelectorAll("*")];
      return nodes.flatMap((node) => {
        if (!(node instanceof HTMLElement)) return [];
        if (allowed.some((selector) => node.matches(selector))) return [];
        const style = getComputedStyle(node);
        if (!/(auto|scroll|overlay)/u.test(style.overflowY)) return [];
        const box = node.getBoundingClientRect();
        if (box.width <= 0 || box.height <= 0) return [];
        if (node.scrollHeight <= node.clientHeight + 1) return [];
        return [
          {
            className: typeof node.className === "string" ? node.className : "",
            id: node.id,
            testId: node.getAttribute("data-testid") ?? "",
            scrollHeight: node.scrollHeight,
            clientHeight: node.clientHeight,
          },
        ];
      });
    },
    [...allowedSelectors],
  );
  expect(
    offenders,
    `${label} has no nested vertical scrollbar or clipped cell scroller: ${JSON.stringify(offenders)}`,
  ).toEqual([]);
  return offenders;
}

export interface ScrollStateFacts {
  readonly window: { readonly x: number; readonly y: number };
  readonly document: { readonly top: number; readonly left: number };
  readonly ancestors: readonly {
    readonly tag: string;
    readonly id: string;
    readonly testId: string;
    readonly className: string;
    readonly scrollTop: number;
    readonly scrollLeft: number;
    readonly scrollHeight: number;
    readonly clientHeight: number;
  }[];
}

/** Record the actual scroll offsets of the window and every scroller around an element. */
export async function readScrollState(locator: Locator): Promise<ScrollStateFacts> {
  // eslint-disable-next-line complexity -- records every scrollable ancestor and the document scroll
  return locator.evaluate((element) => {
    const ancestors: {
      tag: string;
      id: string;
      testId: string;
      className: string;
      scrollTop: number;
      scrollLeft: number;
      scrollHeight: number;
      clientHeight: number;
    }[] = [];
    let node: Element | null = element.parentElement;
    while (node !== null) {
      if (node instanceof HTMLElement) {
        const style = getComputedStyle(node);
        const scrollable =
          /(auto|scroll|overlay)/u.test(style.overflowY) &&
          node.scrollHeight > node.clientHeight + 1;
        const scrollableX =
          /(auto|scroll|overlay)/u.test(style.overflowX) && node.scrollWidth > node.clientWidth + 1;
        if (scrollable || scrollableX) {
          ancestors.push({
            tag: node.tagName.toLowerCase(),
            id: node.id,
            testId: node.getAttribute("data-testid") ?? "",
            className: typeof node.className === "string" ? node.className : "",
            scrollTop: node.scrollTop,
            scrollLeft: node.scrollLeft,
            scrollHeight: node.scrollHeight,
            clientHeight: node.clientHeight,
          });
        }
      }
      node = node.parentElement;
    }
    const scrolling = document.scrollingElement;
    return {
      window: { x: window.scrollX, y: window.scrollY },
      document: {
        top: scrolling?.scrollTop ?? 0,
        left: scrolling?.scrollLeft ?? 0,
      },
      ancestors,
    };
  });
}

export interface RenderedLabelFact {
  readonly index: number;
  readonly text: string;
  readonly tag: string;
  readonly rect: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  };
  readonly clip: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  };
  readonly fullyVisible: boolean;
  readonly visibleRatio: number;
  readonly fontSize: number;
  readonly fill: string;
  readonly halo: string | null;
  readonly textShadow: string | null;
  readonly strokeWidth: number;
  readonly paintOrder: string;
  readonly backdropLayers: readonly string[];
  readonly contrast: number | null;
  readonly haloFillContrast: number | null;
  readonly haloBackdropContrast: number | null;
  readonly legible: boolean;
}

/**
 * Measure every rendered label's box, clipping-aware containment, backdrop and
 * contrast. The label's paint colour is read from computed styles, the
 * backdrop from the painted element at the glyph centre plus ancestor surface
 * backgrounds, and contrast is resolved with the same pure WCAG helper the
 * geometry unit tests exercise.
 */
export async function measureRenderedLabels(
  root: Locator,
  selector: string,
  options: { readonly visibleOnly?: boolean } = {},
): Promise<readonly RenderedLabelFact[]> {
  const visibleOnly = options.visibleOnly === true;
  const raw = await root.evaluate(
    (scope, args) => {
      const { query, onlyVisible } = args;
      // eslint-disable-next-line complexity, project/cognitive-complexity -- one label visibility calculation mirrors clipping rules
      const visibility = (element: Element) => {
        const rect = element.getBoundingClientRect();
        const viewport = {
          left: 0,
          top: 0,
          right: window.innerWidth,
          bottom: window.innerHeight,
        };
        let left = Math.max(rect.left, viewport.left);
        let top = Math.max(rect.top, viewport.top);
        let right = Math.min(rect.right, viewport.right);
        let bottom = Math.min(rect.bottom, viewport.bottom);
        let node: Element | null = element.parentElement;
        while (node !== null && node !== document.documentElement) {
          const style = getComputedStyle(node);
          const clipsX = style.overflowX !== "visible";
          const clipsY = style.overflowY !== "visible";
          if (clipsX || clipsY) {
            const box = node.getBoundingClientRect();
            const isHtml = node instanceof HTMLElement;
            const clientLeft = isHtml ? node.clientLeft : 0;
            const clientTop = isHtml ? node.clientTop : 0;
            const clientWidth = isHtml ? node.clientWidth : box.width;
            const clientHeight = isHtml ? node.clientHeight : box.height;
            if (clipsX) {
              left = Math.max(left, box.left + clientLeft);
              right = Math.min(right, box.left + clientLeft + clientWidth);
            }
            if (clipsY) {
              top = Math.max(top, box.top + clientTop);
              bottom = Math.min(bottom, box.top + clientTop + clientHeight);
            }
          }
          node = node.parentElement;
        }
        const width = Math.max(0, rect.right - rect.left);
        const height = Math.max(0, rect.bottom - rect.top);
        const visibleWidth = Math.max(0, Math.min(rect.right, right) - Math.max(rect.left, left));
        const visibleHeight = Math.max(0, Math.min(rect.bottom, bottom) - Math.max(rect.top, top));
        const ratio =
          width > 0 && height > 0 ? (visibleWidth * visibleHeight) / (width * height) : 0;
        return {
          clip: { left, top, right, bottom },
          fullyVisible:
            width > 0 &&
            height > 0 &&
            rect.left >= left - 1 &&
            rect.top >= top - 1 &&
            rect.right <= right + 1 &&
            rect.bottom <= bottom + 1,
          visibleRatio: Math.round(ratio * 10_000) / 10_000,
        };
      };
      // eslint-disable-next-line complexity, project/cognitive-complexity -- samples painted backdrop layers under the glyph
      const backdropFor = (node: Element, rect: DOMRect): string[] => {
        const layers: string[] = [];
        const own = new Set<Element>();
        for (
          let current: Element | null = node;
          current !== null;
          current = current.parentElement
        ) {
          own.add(current);
        }
        const stack = document.elementsFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        );
        // Only painted shape/text surfaces form a backdrop. SVG container nodes
        // (<g>, <svg>, <defs>) inherit a default black fill that is never painted;
        // counting it falsely reports dark text on a white canvas as dark-on-black.
        const filledSvgShapes = new Set([
          "path",
          "rect",
          "circle",
          "ellipse",
          "polygon",
          "polyline",
        ]);
        for (const candidate of stack) {
          if (own.has(candidate)) continue;
          const style = getComputedStyle(candidate);
          // Invisible hit-test helpers (for example OVE's opacity:0 hidden
          // axis circle) and fully transparent fills paint nothing.
          if (
            style.display === "none" ||
            style.visibility === "hidden" ||
            Number(style.opacity) === 0 ||
            Number(style.fillOpacity) === 0
          ) {
            continue;
          }
          if (candidate instanceof SVGElement) {
            const tag = candidate.tagName.toLowerCase();
            if (!filledSvgShapes.has(tag)) continue;
            if (
              style.fill !== "" &&
              style.fill !== "none" &&
              style.fill !== "transparent" &&
              style.fill !== "rgba(0, 0, 0, 0)"
            ) {
              layers.push(style.fill);
            }
          } else if (style.backgroundColor !== "" && style.backgroundColor !== "rgba(0, 0, 0, 0)") {
            layers.push(style.backgroundColor);
          }
          if (layers.length >= 6) break;
        }
        let ancestor: Element | null = node.parentElement;
        while (ancestor !== null) {
          // SVG containers never paint a CSS background; OVE's
          // `.veSelectionLayer { background:#0099ff }` rule is not a fill.
          if (!(ancestor instanceof SVGElement)) {
            const style = getComputedStyle(ancestor);
            if (style.backgroundColor !== "" && style.backgroundColor !== "rgba(0, 0, 0, 0)") {
              layers.push(style.backgroundColor);
            }
          }
          ancestor = ancestor.parentElement;
        }
        return layers;
      };
      const nodes = [...scope.querySelectorAll(query)];
      // eslint-disable-next-line complexity -- one label fact projection filters hidden nodes and reads styles
      return nodes.flatMap((node, index) => {
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        const text = (node.textContent ?? "").trim();
        if (
          text.length === 0 ||
          rect.width <= 0 ||
          rect.height <= 0 ||
          style.display === "none" ||
          style.visibility === "hidden" ||
          Number(style.opacity) === 0
        ) {
          return [];
        }
        const isSvg = node instanceof SVGElement;
        const fill = isSvg
          ? style.fill !== "" && style.fill !== "none"
            ? style.fill
            : style.color
          : style.color;
        const stroke =
          isSvg && style.stroke !== "" && style.stroke !== "none" ? style.stroke : null;
        const strokeWidth = Number.parseFloat(style.strokeWidth || "0");
        const paintOrder = style.paintOrder || "";
        const strokeHalo =
          stroke !== null && strokeWidth > 0 && /stroke/u.test(paintOrder) ? stroke : null;
        // HTML labels carry their surface casing through `text-shadow` (the
        // linear map and Sequence RowView labels use a surface-colour halo).
        // Read the first computed shadow colour as the casing, matching the
        // existing halo contrast rule used for SVG stroke casing.
        const textShadow =
          !isSvg && style.textShadow !== "" && style.textShadow !== "none"
            ? style.textShadow
            : null;
        const shadowColor =
          textShadow === null
            ? null
            : (/(?:rgba?|hsla?)\([^)]*\)|#[0-9a-f]{3,8}\b/iu.exec(textShadow)?.[0] ?? null);
        const halo = strokeHalo ?? shadowColor;
        const seen = visibility(node);
        // A scroll edge can clip a label from an off-viewport row; only
        // fully visible labels belong to the visible set for overview states.
        if (onlyVisible && !seen.fullyVisible) return [];
        return [
          {
            index,
            text,
            tag: node.tagName.toLowerCase(),
            rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
            clip: seen.clip,
            fullyVisible: seen.fullyVisible,
            visibleRatio: seen.visibleRatio,
            fontSize: Number.parseFloat(style.fontSize || "0"),
            fill,
            halo,
            textShadow,
            strokeWidth: Number.isFinite(strokeWidth) ? strokeWidth : 0,
            paintOrder,
            backdropLayers: backdropFor(node, rect),
          },
        ];
      });
    },
    { query: selector, onlyVisible: visibleOnly },
  );
  return raw.map((fact) => {
    const contrast = cssContrastRatio(fact.fill, fact.backdropLayers);
    const haloFillContrast = fact.halo === null ? null : cssContrastRatio(fact.fill, [fact.halo]);
    const haloBackdropContrast =
      fact.halo === null ? null : cssContrastRatio(fact.halo, fact.backdropLayers);
    const contrastOk = contrast !== null && contrast >= 4.5;
    const haloOk =
      haloFillContrast !== null &&
      haloBackdropContrast !== null &&
      haloFillContrast >= 4.5 &&
      haloBackdropContrast >= 3;
    return {
      ...fact,
      contrast,
      haloFillContrast,
      haloBackdropContrast,
      legible: contrastOk || haloOk,
    };
  });
}

/** Assert every measured required label is legible and fully visible. */
export function expectLabelsLegibleAndVisible(
  labels: readonly RenderedLabelFact[],
  context: string,
  options: { readonly requireVisible?: boolean; readonly requireLegible?: boolean } = {},
): void {
  expect(labels.length, `${context} renders at least one visible label`).toBeGreaterThan(0);
  for (const label of labels) {
    if (options.requireLegible !== false) {
      expect(
        label.legible,
        `${context}: label "${label.text}" is legible (contrast ${JSON.stringify(
          label.contrast,
        )}, fill ${label.fill}, backdrop ${JSON.stringify(label.backdropLayers)})`,
      ).toBe(true);
    }
    if (options.requireVisible !== false) {
      expect(
        label.fullyVisible,
        `${context}: label "${label.text}" is fully inside clipping bounds (${JSON.stringify({
          rect: label.rect,
          clip: label.clip,
          ratio: label.visibleRatio,
        })})`,
      ).toBe(true);
    }
  }
}

/** Assert labels do not overlap each other and expected identities are unique. */
export function expectLabelsDistinctAndNonOverlapping(
  labels: readonly RenderedLabelFact[],
  context: string,
  expected?: readonly string[],
): void {
  const texts = labels.map((label) => label.text);
  const matchesIdentity = (text: string, identity: string): boolean => {
    if (text === identity) return true;
    const trimmed = text.replace(/[\u2026.]+$/u, "").trim();
    return trimmed.length >= 6 && trimmed !== identity && identity.startsWith(trimmed);
  };
  for (const identity of expected ?? []) {
    const matches = texts.filter((text) => matchesIdentity(text, identity));
    expect(
      matches.length,
      `${context}: identity "${identity}" appears exactly once among visible labels (found ${String(
        matches.length,
      )}: ${texts.join(" | ")})`,
    ).toBe(1);
  }
  for (let first = 0; first < labels.length; first += 1) {
    for (let second = first + 1; second < labels.length; second += 1) {
      const left = labels[first]!;
      const right = labels[second]!;
      expect(
        rectsOverlap(left.rect, right.rect, 1),
        `${context}: labels "${left.text}" and "${right.text}" do not overlap (${JSON.stringify({
          first: left.rect,
          second: right.rect,
        })})`,
      ).toBe(false);
    }
  }
}

export interface PaintedContrastFact {
  /** Index of the sampled root node within this call (groups one shape's paints). */
  readonly element: number;
  readonly source: string;
  readonly paint: string;
  readonly color: string;
  readonly backdropLayers: readonly string[];
  readonly contrast: number | null;
}

/**
 * Measure actual rendered paint colours for non-text indicators (selection
 * highlights, carets, retained/excluded arcs) against the effective surface
 * background. Returns the flattened painted colours with their WCAG ratios.
 */
export async function measurePaintedContrast(
  root: Locator,
  selectors: readonly string[],
): Promise<readonly PaintedContrastFact[]> {
  const raw = await root.evaluate(
    (scope, selectorList) => {
      const selected = selectorList.flatMap((selector) => [...scope.querySelectorAll(selector)]);
      const unique = [...new Set(selected)];
      const layersFor = (node: Element): string[] => {
        const layers: string[] = [];
        let ancestor: Element | null = node.parentElement;
        while (ancestor !== null) {
          // SVG containers do not paint a CSS background; the shape itself is
          // sampled, not its <g>/<svg> ancestors.
          if (!(ancestor instanceof SVGElement)) {
            const style = getComputedStyle(ancestor);
            if (style.backgroundColor !== "" && style.backgroundColor !== "rgba(0, 0, 0, 0)") {
              layers.push(style.backgroundColor);
            }
          }
          ancestor = ancestor.parentElement;
        }
        return layers;
      };
      return unique.flatMap((node, elementIndex) => {
        const rootBox = node.getBoundingClientRect();
        if (rootBox.width <= 0 || rootBox.height <= 0) return [];
        const style = getComputedStyle(node);
        if (
          style.display === "none" ||
          style.visibility === "hidden" ||
          Number(style.opacity) === 0
        ) {
          return [];
        }
        const nodes: Element[] = [node, ...node.querySelectorAll("*")];
        const shapes = new Set([
          "path",
          "rect",
          "circle",
          "line",
          "polygon",
          "polyline",
          "ellipse",
        ]);
        // eslint-disable-next-line complexity -- one indicator pass flattens fill/stroke/background paints
        return nodes.flatMap((candidate) => {
          const box = candidate.getBoundingClientRect();
          if (box.width <= 0 || box.height <= 0) return [];
          const candidateStyle = getComputedStyle(candidate);
          if (
            candidateStyle.display === "none" ||
            candidateStyle.visibility === "hidden" ||
            Number(candidateStyle.opacity) === 0
          ) {
            return [];
          }
          const isSvg = candidate instanceof SVGElement;
          if (isSvg && !shapes.has(candidate.tagName.toLowerCase())) return [];
          const classText = candidate.getAttribute("class") ?? "";
          const source =
            candidate.getAttribute("data-testid") ??
            (classText !== "" ? classText : candidate.tagName.toLowerCase());
          const backdropLayers = layersFor(candidate);
          const paints: { kind: string; color: string }[] = [];
          // SVG shapes paint fill/stroke; line elements have no fill geometry
          // (the computed default black fill is never painted). HTML elements
          // paint background.
          const isLine = isSvg && candidate.tagName.toLowerCase() === "line";
          if (
            !isLine &&
            candidateStyle.fill !== "" &&
            candidateStyle.fill !== "none" &&
            candidateStyle.fill !== "rgba(0, 0, 0, 0)"
          ) {
            paints.push({ kind: "fill", color: candidateStyle.fill });
          }
          if (
            candidateStyle.stroke !== "" &&
            candidateStyle.stroke !== "none" &&
            candidateStyle.stroke !== "rgba(0, 0, 0, 0)"
          ) {
            paints.push({ kind: "stroke", color: candidateStyle.stroke });
          }
          if (
            !isSvg &&
            candidateStyle.backgroundColor !== "" &&
            candidateStyle.backgroundColor !== "rgba(0, 0, 0, 0)"
          ) {
            paints.push({ kind: "background", color: candidateStyle.backgroundColor });
          }
          return paints.map((paint) => ({
            element: elementIndex,
            source,
            paint: paint.kind,
            color: paint.color,
            backdropLayers,
          }));
        });
      });
    },
    [...selectors],
  );
  return raw
    .filter((entry) => {
      const parsed = parseCssColor(entry.color);
      return parsed !== null && parsed.a > 0;
    })
    .map((entry) => ({
      ...entry,
      contrast: cssContrastRatio(entry.color, entry.backdropLayers),
    }));
}

/** Assert rendered highlight/indicator paint clears the 3:1 non-text target. */
export function expectNonTextContrast(
  facts: readonly PaintedContrastFact[],
  context: string,
  minimum = 3,
): void {
  expect(
    facts.length,
    `${context} paints at least one measurable indicator colour`,
  ).toBeGreaterThan(0);
  // A single shape may carry both an indicator fill and a separating outline
  // halo (for example the caret polygon's white casing); the shape is visible
  // when at least one of its own painted colours clears the non-text target.
  const groups = new Map<number, PaintedContrastFact[]>();
  for (const fact of facts) {
    const group = groups.get(fact.element);
    if (group === undefined) groups.set(fact.element, [fact]);
    else group.push(fact);
  }
  for (const group of groups.values()) {
    const first = group[0];
    if (first === undefined) continue;
    const best = Math.max(...group.map((fact) => fact.contrast ?? 0));
    expect(
      best,
      `${context}: paints ${JSON.stringify(
        group.map(
          (fact) => `${fact.paint} ${fact.color} on ${JSON.stringify(fact.backdropLayers)}`,
        ),
      )} from ${first.source} clear ${String(minimum)}:1`,
    ).toBeGreaterThanOrEqual(minimum);
  }
}

/** Read visible marker callout texts, rejecting duplicates for one occurrence. */
export async function visibleCalloutTexts(canvas: Locator): Promise<readonly string[]> {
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
      return [text];
    }),
  );
}

export function expectUniqueCallouts(callouts: readonly string[], context: string): void {
  const duplicates = callouts.filter((text, index) => callouts.indexOf(text) !== index);
  expect(
    duplicates,
    `${context}: no duplicate callout label per occurrence (${callouts.join(" | ")})`,
  ).toEqual([]);
}

/** Count visible elements matching a locator with clipping-aware display filters. */
export async function countVisible(locator: Locator): Promise<number> {
  const boxes = await locator.evaluateAll((nodes) =>
    nodes.map((node) => {
      const rect = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        style.display !== "none" &&
        style.visibility !== "hidden" &&
        rect.right > 0 &&
        rect.bottom > 0 &&
        rect.left < window.innerWidth &&
        rect.top < window.innerHeight
      );
    }),
  );
  return boxes.filter(Boolean).length;
}
