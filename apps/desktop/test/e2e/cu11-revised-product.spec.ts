/**
 * CU11 revised Product lane: the genuine pending plan and the ready hierarchy.
 *
 * The independent review named two supported-state blockers this lane owns:
 * the approved pending Product ("Product not yet available", a planned
 * reaction marked not verified, callouts identified without impersonating a
 * placed join, and no generated product map) and the ready Product information
 * hierarchy (prepared contributions, one statement of each fact, the design
 * overlaps as secondary detail, and stable creation controls).
 *
 * The spec drives the real Electron app with the retained two-part fixture
 * (SYNPUC19CV + the synthetic SLOT_INS_A_syn insert) and asserts only
 * user-visible outcomes. It never asserts a product, join, length or state the
 * science did not publish; the pending case leaves the template pair
 * undesigned, exactly the state the approved pending reference shows.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";

import {
  activateDocument,
  choosePrimers,
  chooseRowSource,
  closeAndCleanup,
  createWorkspaceRoot,
  launchApp,
  openGibsonAssembly,
  openThroughSeam,
} from "../fixtures/gibson-linear/harness";
import { SINGLE_INSERT_A_NAME, writeSingleInsertFixtures } from "../fixtures/gibson2/fixtures";

test.describe.configure({ timeout: 360_000 });

const CAPTURE_DIR = process.env.SLAPGENE_CU11_PRODUCT_CAPTURE_DIR;

/** Opt-in defect capture, keyed by the same env convention as the QA harness. */
async function capture(name: string, dialog: Locator, facts: unknown): Promise<void> {
  if (CAPTURE_DIR === undefined) return;
  mkdirSync(CAPTURE_DIR, { recursive: true });
  await dialog.screenshot({ path: path.join(CAPTURE_DIR, `${name}.png`) });
  writeFileSync(
    path.join(CAPTURE_DIR, `${name}.json`),
    `${JSON.stringify(facts, null, 2)}\n`,
    "utf8",
  );
}

interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");

async function resize(app: ElectronApplication, page: Page, size: ViewportSize): Promise<void> {
  await app.evaluate(({ BrowserWindow }, target) => {
    const window = BrowserWindow.getAllWindows()[0];
    window?.show();
    window?.focus();
    window?.setContentSize(target.width, target.height);
  }, size);
  await page.bringToFront();
  await expect
    .poll(async () => page.evaluate(() => window.innerWidth), { timeout: 15_000 })
    .toBe(size.width);
  await expect
    .poll(async () => page.evaluate(() => window.innerHeight), { timeout: 15_000 })
    .toBe(size.height);
}

/** The ready first view stays separated from reachable scroll: at normal and
 * large desktop sizes the Ready headline, candidate row/composition,
 * selected-product facts and output actions sit in the initial unscrolled view
 * without clipping or a nested cell scroll. */
async function expectReadyProductViewFits(
  app: ElectronApplication,
  page: Page,
  dialog: Locator,
): Promise<void> {
  for (const size of [
    { width: 1280, height: 800 },
    { width: 1600, height: 1000 },
  ] as const) {
    await resize(app, page, size);
    await nextFrame(page);
    const context = `${String(size.width)}x${String(size.height)} ready Product`;
    const validation = await cellFit(dialog, "assembly-quad-product-validation");
    expect(validation.scrollTop, `${context}: validation cell opens at its top`).toBe(0);
    expect(
      validation.scrollHeight - validation.clientHeight,
      `${context}: validation facts fit the initial view without a nested scroll (${JSON.stringify(validation)})`,
    ).toBeLessThanOrEqual(1);
    const config = await cellFit(dialog, "assembly-quad-product-config");
    expect(config.scrollTop, `${context}: config cell opens at its top`).toBe(0);
    expect(
      config.scrollHeight - config.clientHeight,
      `${context}: prepared summary and output fit the initial view without a nested scroll (${JSON.stringify(config)})`,
    ).toBeLessThanOrEqual(1);
    for (const [testId, label, interactive] of [
      ["assembly-readiness-product-phase", "Ready headline", false],
      ["assembly-products-heading", "Products heading", false],
      ["assembly-product-length-0", "Sole product length", false],
      ["assembly-product-composition-0", "Candidate composition", false],
      ["assembly-product-heading", "Selected product heading", false],
      ["assembly-gibson-choose-primers", "Choose primers action", true],
      ["assembly-gibson-parts-title", "Prepared DNA heading", false],
      ["assembly-save-pcr-documents", "Output PCR checkbox", true],
    ] as const) {
      await expectInitialControl(dialog, testId, `${context}: ${label}`, interactive);
    }
    const outputCheckbox = await dialog.getByTestId("assembly-save-pcr-documents").boundingBox();
    expect(
      outputCheckbox?.height ?? 0,
      `${context}: output control keeps the 24 px target floor`,
    ).toBeGreaterThanOrEqual(24);
  }
}

/** Single-candidate summaries and selected facts stay available without
 * repeating the visible candidate row or map facts. */
async function expectHiddenSecondaryProductFacts(dialog: Locator): Promise<void> {
  for (const testId of [
    "assembly-products-summary",
    "assembly-product-length",
    "assembly-product-topology-summary",
  ]) {
    const fact = dialog.getByTestId(testId);
    await expect(fact).toHaveCount(1);
    const shape = await fact.evaluate((element) => {
      const hidden = element.closest<HTMLElement>(".visually-hidden");
      if (hidden === null) return null;
      const style = getComputedStyle(hidden);
      const box = hidden.getBoundingClientRect();
      return { clip: style.clipPath, width: box.width, height: box.height };
    });
    expect(shape, `${testId} has a visually-hidden ancestor`).not.toBeNull();
    expect(shape?.clip, `${testId} is clipped for visual removal`).toContain("inset(50%");
    expect(shape?.width, `${testId} occupies no visible column`).toBeLessThanOrEqual(1);
    expect(shape?.height, `${testId} occupies no visible row`).toBeLessThanOrEqual(1);
  }
}

/** The inspect controls are actual pointer targets, not just visible text. */
async function expectInspectTargetSize(locator: Locator): Promise<void> {
  const box = await locator.boundingBox();
  expect(box, "the inspect control has a layout box").not.toBeNull();
  expect(box?.width ?? 0, "the inspect control is at least 24 px wide").toBeGreaterThanOrEqual(24);
  expect(box?.height ?? 0, "the inspect control is at least 24 px high").toBeGreaterThanOrEqual(24);
}

interface InitialControlFit {
  readonly label: string;
  readonly found: boolean;
  readonly box: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
    readonly width: number;
    readonly height: number;
  } | null;
  readonly withinViewport: boolean;
  readonly clippedBy: readonly string[];
  readonly scroll: {
    readonly windowY: number;
    readonly document: number;
    readonly body: number;
    readonly productConfig: number;
    readonly dialog: number;
  };
  readonly productConfigOverflow: number;
  readonly centerHitsControl: boolean;
  readonly centerTop: string;
}

/** Read initial geometry without scrolling or changing the dialog state. */
async function initialControlFit(
  dialog: Locator,
  testId: string,
  label: string,
): Promise<InitialControlFit> {
  return dialog.evaluate(
    // eslint-disable-next-line complexity -- one self-contained initial-geometry probe
    (root, args) => {
      const describe = (node: Element | null): string => {
        if (node === null) return "none";
        const id = node.getAttribute("data-testid");
        const cls = node.classList[0];
        return `${node.tagName.toLowerCase()}${id === null ? "" : `[${id}]`}${cls === undefined ? "" : `.${cls}`}`;
      };
      const element = root.querySelector<HTMLElement>(`[data-testid="${args.testId}"]`);
      const scrollTop = (selector: string): number =>
        root.querySelector<HTMLElement>(selector)?.scrollTop ?? 0;
      const config = root.querySelector<HTMLElement>(
        '[data-testid="assembly-quad-product-config"]',
      );
      const dialogNode = root as HTMLElement;
      const scrolling = document.scrollingElement ?? document.documentElement;
      const baseScroll = {
        windowY: window.scrollY,
        document: scrolling.scrollTop,
        body: scrollTop(".modal__body"),
        productConfig: config?.scrollTop ?? 0,
        dialog: dialogNode.scrollTop,
      };
      const configOverflow =
        config === null ? 0 : Math.max(0, config.scrollHeight - config.clientHeight);
      if (element === null) {
        return {
          label: args.label,
          found: false,
          box: null,
          withinViewport: false,
          clippedBy: [],
          scroll: baseScroll,
          productConfigOverflow: configOverflow,
          centerHitsControl: false,
          centerTop: "none",
        };
      }
      const rect = element.getBoundingClientRect();
      const box = {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
      };
      const clippedBy: string[] = [];
      for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        if (style.overflowX === "visible" && style.overflowY === "visible") continue;
        const parentRect = parent.getBoundingClientRect();
        const left = parentRect.left + parent.clientLeft;
        const top = parentRect.top + parent.clientTop;
        const right = left + parent.clientWidth;
        const bottom = top + parent.clientHeight;
        const clipped =
          box.left < left - 0.5 ||
          box.top < top - 0.5 ||
          box.right > right + 0.5 ||
          box.bottom > bottom + 0.5;
        if (clipped) clippedBy.push(describe(parent));
      }
      const withinViewport =
        box.left >= -0.5 &&
        box.top >= -0.5 &&
        box.right <= window.innerWidth + 0.5 &&
        box.bottom <= window.innerHeight + 0.5;
      const centerX = (box.left + box.right) / 2;
      const centerY = (box.top + box.bottom) / 2;
      const hit = document.elementFromPoint(centerX, centerY);
      const centerHitsControl = hit !== null && (hit === element || element.contains(hit));
      return {
        label: args.label,
        found: true,
        box,
        withinViewport,
        clippedBy,
        scroll: baseScroll,
        productConfigOverflow: configOverflow,
        centerHitsControl,
        centerTop: describe(hit),
      };
    },
    { testId, label },
  );
}

async function nextFrame(page: Page): Promise<void> {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(0))));
}

interface CellFit {
  readonly clientHeight: number;
  readonly scrollHeight: number;
  readonly scrollTop: number;
  readonly clientWidth: number;
  readonly scrollWidth: number;
}

async function cellFit(dialog: Locator, testId: string): Promise<CellFit> {
  return dialog.getByTestId(testId).evaluate((element) => {
    const node = element as HTMLElement;
    return {
      clientHeight: node.clientHeight,
      scrollHeight: node.scrollHeight,
      scrollTop: node.scrollTop,
      clientWidth: node.clientWidth,
      scrollWidth: node.scrollWidth,
    };
  });
}

/**
 * A control the ready Product must show in its initial first view: no scroll
 * offset was introduced to make it visible, no clipping ancestor cuts it and
 * its centre hit-tests to the control itself when it is interactive.
 */
async function expectInitialControl(
  dialog: Locator,
  testId: string,
  label: string,
  interactive = false,
): Promise<void> {
  const fit = await initialControlFit(dialog, testId, label);
  expect(fit.found, `${label} renders`).toBe(true);
  expect(
    fit.scroll,
    `${label} is measured at the initial scroll position: ${JSON.stringify(fit)}`,
  ).toEqual({ windowY: 0, document: 0, body: 0, productConfig: 0, dialog: 0 });
  expect(fit.clippedBy, `${label} is not clipped by an ancestor: ${JSON.stringify(fit)}`).toEqual(
    [],
  );
  expect(fit.withinViewport, `${label} is inside the viewport: ${JSON.stringify(fit)}`).toBe(true);
  if (interactive) {
    expect(
      fit.centerHitsControl,
      `${label} is the actual hit target at its centre: ${fit.centerTop}`,
    ).toBe(true);
  }
}

/**
 * The retained pending fixture: PUC19 as the SmaI-linearised vector, one
 * synthetic insert declared as a PCR template, and no designed pair yet.
 */
async function openTemplatePending(page: Page, app: ElectronApplication, insertA: string) {
  await openThroughSeam(page, app, PUC19_FIXTURE, 1);
  await openThroughSeam(page, app, insertA, 2);
  await activateDocument(page, "SYNPUC19CV");
  const dialog = await openGibsonAssembly(page);
  await dialog.getByTestId("assembly-gibson-enzyme").selectOption("SmaI");
  await expect(dialog.getByTestId("assembly-gibson-site")).toHaveValue(/^SmaI:/u);
  await dialog.getByTestId("assembly-tab-fragments").click();
  if ((await dialog.getByTestId("assembly-row-source-0").count()) === 0) {
    await dialog.getByTestId("assembly-add-document").click();
  }
  await chooseRowSource(dialog, 0, SINGLE_INSERT_A_NAME);
  await dialog.getByTestId("assembly-row-template-0").check();
  await dialog.getByTestId("assembly-tab-product").click();
  return dialog;
}

test("1280x800 light: the pending Product states the absent product and an unverified plan", async () => {
  const root = createWorkspaceRoot();
  const { insertA } = writeSingleInsertFixtures(root);
  const { app, page } = await launchApp(root, "light");
  try {
    await resize(app, page, { width: 1280, height: 800 });
    const dialog = await openTemplatePending(page, app, insertA);

    // The pending Product opens at its initial scroll position. The direct
    // threshold and the design action are inside the first view and every
    // clipping ancestor before any interaction or scrolling, and the compact
    // settings no longer require the config cell to scroll.
    const thresholdFit = await initialControlFit(
      dialog,
      "assembly-overlap",
      "Detection threshold (direct fragments)",
    );
    expect(thresholdFit.found, "the direct threshold input renders").toBe(true);
    expect(thresholdFit.scroll, "the pending Product opens unscrolled").toEqual({
      windowY: 0,
      document: 0,
      body: 0,
      productConfig: 0,
      dialog: 0,
    });
    expect(
      thresholdFit.productConfigOverflow,
      "the pending Product config fits its first view without a nested scroll",
    ).toBeLessThanOrEqual(1);
    expect(
      thresholdFit.clippedBy,
      `the threshold is inside every clipping ancestor: ${JSON.stringify(thresholdFit)}`,
    ).toEqual([]);
    expect(thresholdFit.withinViewport, "the threshold is inside the viewport").toBe(true);
    expect(
      thresholdFit.centerHitsControl,
      `the threshold is the actual hit target at its centre: ${thresholdFit.centerTop}`,
    ).toBe(true);
    expect(
      thresholdFit.box?.height ?? 0,
      "the threshold meets the 24 px target floor",
    ).toBeGreaterThanOrEqual(24);
    const chooseFit = await initialControlFit(
      dialog,
      "assembly-gibson-choose-primers",
      "Choose primers",
    );
    expect(chooseFit.clippedBy, "the design action is unclipped in the first view").toEqual([]);
    expect(chooseFit.withinViewport, "the design action is inside the viewport").toBe(true);
    const planFit = await initialControlFit(dialog, "assembly-planning-map", "planned overview");
    expect(planFit.found, "the planned overview graphic renders").toBe(true);
    expect(planFit.clippedBy, "the planned overview graphic is unclipped").toEqual([]);
    expect(planFit.withinViewport, "the planned overview graphic is in the first view").toBe(true);
    const remedyFit = await initialControlFit(
      dialog,
      "assembly-readiness-product-action",
      "Product remedy",
    );
    expect(remedyFit.found, "the executable Product remedy renders").toBe(true);
    expect(remedyFit.clippedBy, "the Product remedy is unclipped").toEqual([]);
    expect(remedyFit.withinViewport, "the Product remedy is inside the viewport").toBe(true);
    expect(
      remedyFit.box?.height ?? 0,
      "the Product remedy meets the 24 px target floor",
    ).toBeGreaterThanOrEqual(24);

    await expect(dialog.getByTestId("assembly-readiness-product")).toHaveAttribute(
      "data-phase",
      "blocked",
    );

    // The upper-left is the truthful absent-product placeholder: the approved
    // heading and caption, no plan diagram and no map.
    const heading = dialog.getByTestId("assembly-product-pending-heading");
    await expect(heading).toBeVisible();
    await expect(heading).toHaveText("Product not yet available");
    await expect(dialog.getByTestId("assembly-product-pending-status")).toHaveText(
      "No current product",
    );
    await expect(dialog.getByTestId("assembly-product-pending-placeholder")).toBeVisible();
    await expect(dialog.getByTestId("assembly-product-preview-idle")).toHaveCount(0);
    const dnaCell = dialog.getByTestId("assembly-quad-product-dna");
    await expect(dnaCell.getByTestId("assembly-product-planning")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product-preview-canvas")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product-inspector")).toHaveCount(0);

    // The approved planned assembly overview is the lower-left cell, not empty
    // prose: ordered part bars, a dashed planned product and numbered callouts.
    const schematicCell = dialog.getByTestId("assembly-quad-product-schematic");
    await expect(schematicCell.getByTestId("assembly-product-planning")).toBeVisible();
    await expect(schematicCell.getByTestId("assembly-planning-heading")).toHaveText(
      "Assembly overview",
    );
    await expect(schematicCell.getByTestId("assembly-junctions-empty")).toHaveCount(0);

    // The declared vector mode/direction and the row's declared mode/direction
    // fill the plan. Nothing here infers a join, placement or coordinate.
    const vectorPiece = schematicCell.getByTestId("assembly-planning-piece-0");
    await expect(vectorPiece).toHaveAttribute("data-orientation", "+");
    await expect(vectorPiece).toHaveAttribute("data-prepared", "restriction cut");
    await expect(vectorPiece).toContainText("forward →");
    const insertPiece = schematicCell.getByTestId("assembly-planning-piece-1");
    await expect(insertPiece).toHaveAttribute("data-orientation", "+");
    await expect(insertPiece).toHaveAttribute("data-prepared", "PCR template");
    await expect(insertPiece).toContainText("PCR template");

    // One identified callout per intended join. The pending PCR tails are
    // named as a pending primer design, never as direct ends.
    for (const index of [0, 1]) {
      const joined = schematicCell.getByTestId(`assembly-planning-join-${String(index)}`);
      await expect(joined).toBeVisible();
      await expect(joined).toContainText(`J${String(index + 1)}`);
      await expect(joined).toHaveAttribute("data-status", "pending");
      await expect(joined).toContainText("pending primer design");
      await expect(joined).not.toContainText("direct ends");
      await expect(
        schematicCell.getByTestId(`assembly-planning-join-status-${String(index)}`),
      ).toHaveText("pending, not yet verified");
    }
    const planned = schematicCell.getByTestId("assembly-planning-product");
    await expect(planned).toBeVisible();
    await expect(planned).toContainText("Planned product");
    await expect(planned).toContainText("Not yet verified");
    await expect(planned).toContainText("length pending");
    await expect(planned).toHaveAttribute("data-verified", "false");
    await expect(schematicCell.getByTestId("assembly-planning-piece-0")).toBeVisible();
    await expect(schematicCell.getByTestId("assembly-planning-piece-1")).toBeVisible();
    // A plan is not a published placement: its figure carries no published
    // layout claim, no product coordinates and no product text.
    const plannedFigure = schematicCell.locator(".reaction-schematic__figure");
    await expect(plannedFigure).not.toHaveAttribute("data-placement", "published");
    await expect(plannedFigure.locator("[data-start], [data-end]")).toHaveCount(0);
    const plannedContributions = await schematicCell
      .getByTestId("assembly-planning-contributions")
      .textContent();
    expect(plannedContributions ?? "").not.toMatch(/product\s+\d/u);
    // The plan fits its fixed-height lower-left cell without a nested scroll
    // and without clipping the Plan intent disclosure below the map.
    const overviewFit = await dialog.evaluate((root) => {
      const cell = root.querySelector<HTMLElement>(
        '[data-testid="assembly-quad-product-schematic"]',
      );
      const map = cell?.querySelector<HTMLElement>('[data-testid="assembly-planning-map"]');
      const intent = cell?.querySelector<HTMLElement>('[data-testid="assembly-planning-intent"]');
      if (
        cell === null ||
        map === null ||
        map === undefined ||
        intent === null ||
        intent === undefined
      ) {
        return null;
      }
      const cellRect = cell.getBoundingClientRect();
      const mapRect = map.getBoundingClientRect();
      const intentRect = intent.getBoundingClientRect();
      return {
        scrollY: cell.scrollHeight - cell.clientHeight,
        scrollX: cell.scrollWidth - cell.clientWidth,
        mapBottom: mapRect.bottom,
        intentBottom: intentRect.bottom,
        cellBottom: cellRect.bottom,
        cellRight: cellRect.right,
        intentRight: intentRect.right,
      };
    });
    expect(overviewFit, "the pending overview layout measures").not.toBeNull();
    if (overviewFit !== null) {
      expect(
        overviewFit.scrollY,
        "the pending overview fits without a nested scroll",
      ).toBeLessThanOrEqual(1);
      expect(overviewFit.scrollX, "the pending overview fits horizontally").toBeLessThanOrEqual(1);
      expect(overviewFit.mapBottom, "the planned map is not clipped").toBeLessThanOrEqual(
        overviewFit.cellBottom + 1,
      );
      expect(overviewFit.intentBottom, "Plan intent stays unclipped").toBeLessThanOrEqual(
        overviewFit.cellBottom + 1,
      );
      expect(overviewFit.intentRight).toBeLessThanOrEqual(overviewFit.cellRight + 1);
    }

    // No candidate row or product panel exists yet.
    await expect(dialog.getByTestId("assembly-products")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product")).toHaveCount(0);

    // The direct threshold keeps its accessible name, exact default and
    // numeric validation, and keyboard editing. The explanatory prose remains
    // reachable in a secondary disclosure without occupying the first view.
    const threshold = dialog.getByTestId("assembly-overlap");
    await expect(threshold).toHaveAccessibleName("Detection threshold (direct fragments)");
    await expect(threshold).toHaveValue("20");
    await expect(threshold).toHaveAttribute("min", "1");
    await expect(threshold).toHaveAttribute("step", "1");
    await expect(threshold).toHaveAttribute("aria-invalid", "false");
    await threshold.focus();
    await expect(threshold).toBeFocused();
    await page.keyboard.press("Control+A");
    await page.keyboard.type("40");
    await expect(threshold).toHaveValue("40");
    await expect(threshold).toHaveAttribute("aria-invalid", "false");
    await page.keyboard.press("Control+A");
    await page.keyboard.type("0");
    await expect(threshold).toHaveValue("0");
    await expect(threshold).toHaveAttribute("aria-invalid", "true");
    await page.keyboard.press("Control+A");
    await page.keyboard.type("20");
    await expect(threshold).toHaveValue("20");
    await expect(threshold).toHaveAttribute("aria-invalid", "false");

    const thresholdHelp = dialog.getByTestId("assembly-overlap-help");
    await expect(thresholdHelp).toBeVisible();
    await expect(dialog.getByTestId("assembly-overlap-semantics")).not.toBeVisible();
    const helpSummary = thresholdHelp.locator("summary");
    await expect(helpSummary).toHaveAccessibleName("How the threshold applies");
    const helpBox = await helpSummary.boundingBox();
    expect(
      helpBox?.height ?? 0,
      "the secondary settings disclosure meets the target floor",
    ).toBeGreaterThanOrEqual(24);
    await helpSummary.focus();
    await page.keyboard.press("Enter");
    await expect(dialog.getByTestId("assembly-overlap-semantics")).toBeVisible();
    await expect(dialog.getByTestId("assembly-homology-intent")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(dialog.getByTestId("assembly-overlap-semantics")).not.toBeVisible();

    // The existing opt-in PCR output control is grouped under Output with the
    // same label, state and test id; no second or renamed option is added.
    const outputGroup = dialog.getByTestId("assembly-product-output");
    await expect(outputGroup).toBeVisible();
    await expect(outputGroup.getByRole("heading", { name: "Output", exact: true })).toBeVisible();
    const savePcr = outputGroup.getByTestId("assembly-save-pcr-documents");
    await expect(dialog.getByTestId("assembly-save-pcr-documents")).toHaveCount(1);
    await expect(savePcr).toHaveAccessibleName("Also save each PCR product");
    await expect(savePcr).not.toBeChecked();
    await expect(savePcr).toBeDisabled();

    await capture("1280x800-light-product-pending", dialog, {
      viewport: { width: 1280, height: 800 },
      theme: "light",
      state: "SYNPUC19CV + SLOT_INS_A_syn template, no designed pair",
      heading: await heading.innerText(),
      status: await dialog.getByTestId("assembly-product-pending-status").innerText(),
      planOverview: (
        await schematicCell.getByTestId("assembly-planning-heading").innerText()
      ).trim(),
      vectorPiece: (await vectorPiece.innerText()).replace(/\s+/gu, " ").trim(),
      insertPiece: (await insertPiece.innerText()).replace(/\s+/gu, " ").trim(),
      plannedProduct: (await planned.innerText()).replace(/\s+/gu, " ").trim(),
      join0: (await schematicCell.getByTestId("assembly-planning-join-0").innerText())
        .replace(/\s+/gu, " ")
        .trim(),
      join1: (await schematicCell.getByTestId("assembly-planning-join-1").innerText())
        .replace(/\s+/gu, " ")
        .trim(),
      productMapCount: await dialog.getByTestId("assembly-product-preview-canvas").count(),
    });
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

test("1280x800 light: a plan the operation refuses is named by its code, never a product", async () => {
  const root = createWorkspaceRoot();
  const { insertA } = writeSingleInsertFixtures(root);
  const { app, page } = await launchApp(root, "light");
  try {
    await resize(app, page, { width: 1280, height: 800 });
    const dialog = await openTemplatePending(page, app, insertA);
    // Use the insert directly: the SmaI-cut vector ends and the blunt insert
    // share no terminal homology, so the operation refuses by name instead of
    // returning a product.
    await dialog.getByTestId("assembly-tab-fragments").click();
    await dialog.getByTestId("assembly-row-direct-0").check();
    await dialog.getByTestId("assembly-tab-product").click();
    const refusal = dialog.locator(
      '[data-testid="assembly-error-code"], [data-testid="assembly-refusal-code"]',
    );
    await expect(refusal).toHaveCount(1);
    await expect(refusal).toHaveText(/^(assembly|science)\./u);
    await expect(dialog.getByTestId("assembly-products")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product")).toHaveCount(0);

    // The map cell still names the absent product and draws no map; the
    // lower-left still draws only the plan, and no join claims a placed join.
    await expect(dialog.getByTestId("assembly-product-pending-placeholder")).toBeVisible();
    await expect(dialog.getByTestId("assembly-planning-join-0")).toHaveAttribute(
      "data-status",
      "pending",
    );
    await expect(dialog.getByTestId("assembly-planning-product")).toHaveAttribute(
      "data-verified",
      "false",
    );
    await expect(dialog.getByTestId("assembly-product-preview-canvas")).toHaveCount(0);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

test("1280x800 light: Prepared DNA inspects each source without changing readiness, candidate or documents", async () => {
  const root = createWorkspaceRoot();
  const { insertA } = writeSingleInsertFixtures(root);
  const { app, page } = await launchApp(root, "light");
  try {
    await resize(app, page, { width: 1280, height: 800 });
    const dialog = await openTemplatePending(page, app, insertA);
    const documentState = async (): Promise<unknown> =>
      page.evaluate(() => ({
        tabs: document.querySelectorAll('[data-testid="document-tab"]').length,
        selected:
          document
            .querySelector('[data-testid="document-tab"][aria-selected="true"]')
            ?.textContent?.trim() ?? null,
        revision:
          document.querySelector('[data-testid="info-document-revision"]')?.textContent?.trim() ??
          null,
        history:
          document.querySelector('[data-testid="info-document-history"]')?.textContent?.trim() ??
          null,
      }));
    const before = await documentState();

    const prepared = dialog.getByTestId("assembly-gibson-part-lengths");
    const fragmentAction = prepared
      .getByTestId("assembly-gibson-fragment-block")
      .getByRole("button", {
        name: "Inspect fragment source: Fragment 1, SLOT_INS_A_syn",
      });
    const vectorAction = prepared
      .getByTestId("assembly-gibson-vector-block")
      .getByRole("button", { name: "Inspect vector source: SYNPUC19CV", exact: true });
    await expect(fragmentAction).toBeVisible();
    await expect(vectorAction).toBeVisible();
    await expectInspectTargetSize(fragmentAction);
    await expectInspectTargetSize(vectorAction);

    // The pending preparation still routes to its real source editor and rows.
    await fragmentAction.focus();
    await expect(fragmentAction).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog.getByTestId("assembly-tab-fragments")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(
      dialog.getByTestId("assembly-insert-slot").locator('[data-row-key="row-1"]'),
    ).toBeVisible();
    const pendingFragmentSource = dialog.getByTestId("assembly-row-source-0");
    await expect(pendingFragmentSource).toBeFocused();
    await expect(pendingFragmentSource.locator("option:checked")).toContainText(
      SINGLE_INSERT_A_NAME,
    );

    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-readiness-product")).toHaveAttribute(
      "data-phase",
      "blocked",
    );
    await expect(dialog.getByTestId("assembly-product-pending-heading")).toBeVisible();

    const outcome = await choosePrimers(page, dialog);
    expect(outcome.ok, "the SmaI vector and template insert design a pair").toBe(true);
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    // Product contract: no selector for the single, already selected result.
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product")).toBeVisible();

    // A fragment action selects the existing row occurrence and lands focus on
    // its real source selector, leaving the chosen source and candidate intact.
    const readyPrepared = dialog.getByTestId("assembly-gibson-part-lengths");
    const readyFragmentAction = readyPrepared
      .getByTestId("assembly-gibson-fragment-block")
      .getByRole("button", {
        name: "Inspect fragment source: Fragment 1, SLOT_INS_A_syn",
      });
    await readyFragmentAction.focus();
    await expect(readyFragmentAction).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog.getByTestId("assembly-tab-fragments")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(
      dialog.getByTestId("assembly-insert-slot").locator('[data-row-key="row-1"]'),
    ).toBeVisible();
    const readyFragmentSource = dialog.getByTestId("assembly-row-source-0");
    await expect(readyFragmentSource).toBeFocused();
    await expect(readyFragmentSource.locator("option:checked")).toContainText(SINGLE_INSERT_A_NAME);

    // Returning to Product keeps the same selected candidate and ready state.
    await dialog.getByTestId("assembly-tab-product").click();
    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product")).toBeVisible();
    await expect(dialog.getByTestId("assembly-readiness-product")).toHaveAttribute(
      "data-phase",
      "ready",
    );

    // The vector action opens the Vector step with focus on the existing source
    // control, which still holds the resolved vector selection.
    const readyVectorAction = dialog
      .getByTestId("assembly-gibson-part-lengths")
      .getByTestId("assembly-gibson-vector-block")
      .getByRole("button", { name: "Inspect vector source: SYNPUC19CV", exact: true });
    await readyVectorAction.focus();
    await expect(readyVectorAction).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog.getByTestId("assembly-tab-vector")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const vectorSource = dialog.getByTestId("assembly-vector-source");
    await expect(vectorSource).toBeFocused();
    await expect(vectorSource.locator("option:checked")).toContainText("SYNPUC19CV");

    // Inspecting is read-only: no document tab, revision, History or candidate
    // changed while moving between steps in the same wizard.
    await dialog.getByTestId("assembly-tab-product").click();
    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-readiness-product")).toHaveAttribute(
      "data-phase",
      "ready",
    );
    await expect(dialog.getByTestId("assembly-product-create")).toBeEnabled();
    expect(await documentState()).toEqual(before);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

test("1280x800 and 960x640 light: the ready Product groups prepared DNA and states facts once", async () => {
  const root = createWorkspaceRoot();
  const { insertA } = writeSingleInsertFixtures(root);
  const { app, page } = await launchApp(root, "light");
  try {
    await resize(app, page, { width: 1280, height: 800 });
    const dialog = await openTemplatePending(page, app, insertA);
    const outcome = await choosePrimers(page, dialog);
    expect(outcome.ok, "the SmaI vector and template insert design a pair").toBe(true);
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    // Product contract: no selector for the single, already selected result.
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product")).toBeVisible();

    // The ready first view, separated from reachable scroll: at normal and
    // large desktop sizes the Ready headline, candidate selector/composition,
    // selected-product facts and output actions sit in the initial unscrolled
    // view without clipping or a nested cell scroll. Secondary detail stays
    // reachable through its existing disclosures and the sequence workspace.
    await expectReadyProductViewFits(app, page, dialog);
    // The catalogue row, map caption and accessibility tree carry the facts;
    // avoid repeating selected-product length/topology and the send-off copy
    // as a second visible summary.
    await expectHiddenSecondaryProductFacts(dialog);

    await resize(app, page, { width: 1280, height: 800 });
    await nextFrame(page);

    // The shared readiness panel's compact-ready variant keeps the same facts
    // and overlap test ids behind a native, visibly marked 24 px Details cue.
    const readinessDetails = dialog.getByTestId("assembly-readiness-product-diagnostic");
    const readinessSummary = readinessDetails.locator("summary");
    await expect(readinessDetails).not.toHaveAttribute("open", "");
    await expect(readinessSummary).toHaveAccessibleName("Details");
    const summaryBox = await readinessSummary.boundingBox();
    expect(
      summaryBox?.height ?? 0,
      "the Ready Details summary meets the target floor",
    ).toBeGreaterThanOrEqual(24);
    const summaryCue = await readinessSummary.evaluate((element) => {
      const style = getComputedStyle(element);
      return { display: style.display, listStyleType: style.listStyleType };
    });
    expect(summaryCue.display, "the native disclosure marker is not flattened").toBe("list-item");
    expect(summaryCue.listStyleType, "the native disclosure marker is visible").not.toBe("none");
    await readinessSummary.focus();
    await page.keyboard.press("Enter");
    await expect(readinessDetails).toHaveAttribute("open", "");
    await expect(dialog.getByTestId("assembly-readiness-product-retained")).toBeVisible();
    await expect(dialog.getByTestId("assembly-readiness-product-primers")).toBeVisible();
    const readinessOverlaps = dialog.locator(
      '[data-testid^="assembly-readiness-product-overlap-"]',
    );
    expect(
      await readinessOverlaps.count(),
      "the shared overlap test ids are preserved",
    ).toBeGreaterThan(0);
    for (const overlap of await readinessOverlaps.all()) {
      await expect(overlap).toBeVisible();
    }
    await page.keyboard.press("Enter");
    await expect(readinessDetails).not.toHaveAttribute("open", "");

    // Prepared contributions are grouped under the approved vocabulary, and
    // the template's own preparation is stated without a direct/PCR conflict.
    await expect(dialog.getByTestId("assembly-gibson-parts-title")).toHaveText("Prepared DNA");
    await expect(dialog.getByTestId("assembly-gibson-vector-block")).toContainText("bp");
    const fragmentBlock = dialog.getByTestId("assembly-gibson-fragment-block");
    await expect(fragmentBlock).toContainText("PCR amplicon with homology tails");
    await expect(fragmentBlock).not.toContainText("(direct)");

    // The design action and the prepared facts lead the configuration column;
    // the optional advanced diagnostics follow, and the tested threshold field
    // stays visible rather than being folded away.
    const config = dialog.getByTestId("assembly-quad-product-config");
    const orderedConfig = config.locator(
      '[data-testid="assembly-gibson-choose-primers"], [data-testid="assembly-overlap-advanced"]',
    );
    await expect(orderedConfig.first()).toHaveAttribute(
      "data-testid",
      "assembly-gibson-choose-primers",
    );
    await expect(config.getByTestId("assembly-overlap-advanced")).toBeVisible();

    await capture("1280x800-light-product-ready", dialog, {
      viewport: { width: 1280, height: 800 },
      theme: "light",
      state: "SYNPUC19CV SmaI + designed SLOT_INS_A_syn pair, one product",
      prepared: (await dialog.getByTestId("assembly-gibson-part-lengths").innerText())
        .replace(/\s+/gu, " ")
        .trim(),
      overlapsHidden: await dialog.getByTestId("assembly-gibson-overlap-0").isHidden(),
      duplicateCompositionLines: await dialog.getByTestId("assembly-product-composition").count(),
      compositionCell: (await dialog.getByTestId("assembly-product-composition-0").innerText())
        .replace(/\s+/gu, " ")
        .trim(),
    });

    // The shared PCR-document choice renders once in the active tab's location:
    // the Product inspector Output group on Product, the footer on other tabs.
    // Its checked state survives the tab switches without duplicating markup.
    const footer = dialog.locator(".modal__footer");
    const outputGroup = config.getByTestId("assembly-product-output");
    const productSavePcr = outputGroup.getByTestId("assembly-save-pcr-documents");
    await expect(productSavePcr).toBeVisible();
    await expect(dialog.getByTestId("assembly-save-pcr-documents")).toHaveCount(1);
    await expect(footer.getByTestId("assembly-save-pcr-documents")).toHaveCount(0);
    await expect(productSavePcr).toBeEnabled();
    await expect(productSavePcr).not.toBeChecked();
    await productSavePcr.check();
    await expect(productSavePcr).toBeChecked();

    await dialog.getByTestId("assembly-tab-fragments").click();
    await expect(dialog.getByTestId("assembly-product-output")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-save-pcr-documents")).toHaveCount(1);
    const fragmentSavePcr = footer.getByTestId("assembly-save-pcr-documents");
    await expect(fragmentSavePcr).toBeVisible();
    await expect(fragmentSavePcr).toBeChecked();

    await dialog.getByTestId("assembly-tab-vector").click();
    await expect(dialog.getByTestId("assembly-save-pcr-documents")).toHaveCount(1);
    await expect(footer.getByTestId("assembly-save-pcr-documents")).toBeChecked();

    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-save-pcr-documents")).toHaveCount(1);
    await expect(footer.getByTestId("assembly-save-pcr-documents")).toHaveCount(0);
    const restoredSavePcr = config.getByTestId("assembly-save-pcr-documents");
    await expect(restoredSavePcr).toBeChecked();
    await restoredSavePcr.uncheck();
    await expect(restoredSavePcr).not.toBeChecked();

    // The designed overlaps are secondary to the published junction facts, so
    // they rest behind one Details disclosure instead of repeating the same
    // length and Tm beside the prepared parts.
    const overlaps = dialog.getByTestId("assembly-gibson-overlaps");
    await expect(overlaps).toBeVisible();
    await expect(dialog.getByTestId("assembly-gibson-overlap-0")).not.toBeVisible();
    await overlaps.locator("summary").click();
    await expect(dialog.getByTestId("assembly-gibson-overlap-0")).toBeVisible();
    await expect(dialog.getByTestId("assembly-gibson-overlap-0")).toContainText("bp Tm");

    // Each fact is stated once: the product list's own Composition column
    // carries the composition, so the selected-product cell does not repeat it.
    await expect(dialog.getByTestId("assembly-product-composition-0")).toBeVisible();
    await expect(dialog.getByTestId("assembly-product-composition")).toHaveCount(0);
    const topologyFact = await dialog
      .getByTestId("assembly-product-topology-summary")
      .evaluate((element) => {
        const hidden = element.closest<HTMLElement>(".visually-hidden");
        if (hidden === null) return null;
        const box = hidden.getBoundingClientRect();
        return { clip: getComputedStyle(hidden).clipPath, width: box.width, height: box.height };
      });
    expect(topologyFact?.clip).toContain("inset(50%");
    expect(topologyFact?.width).toBeLessThanOrEqual(1);
    expect(topologyFact?.height).toBeLessThanOrEqual(1);

    // The ready lower-left is the shared graphical assembly overview beside the
    // visible labeled junction launchers. The schematic markers stay native
    // buttons, so activation is visible and no hidden tab stop is added; Back
    // restores focus to the marker that opened the detail.
    const overviewCell = dialog.getByTestId("assembly-quad-product-schematic");
    await expect(overviewCell.getByTestId("assembly-schematic-reaction")).toBeVisible();
    await expect(overviewCell.getByTestId("assembly-schematic-product")).toBeVisible();
    const schematicMarker = overviewCell
      .locator('[data-testid^="assembly-schematic-join-"]')
      .first();
    await expect(schematicMarker).toBeVisible();
    await schematicMarker.click();
    const detailHeading = dialog.getByTestId("assembly-junction-detail-heading");
    await expect(detailHeading).toBeVisible();
    await expect(detailHeading).toBeFocused();
    await dialog.getByTestId("assembly-junction-back").click();
    await expect(detailHeading).toHaveCount(0);
    await expect(schematicMarker).toBeFocused();

    // The visible junction row keeps its own contract: it opens the same
    // junction detail and Back restores focus to the row.
    const junctionRow = dialog.getByTestId("assembly-junction-select-0");
    await expect(junctionRow).toBeVisible();
    await junctionRow.click();
    await expect(detailHeading).toBeVisible();
    await expect(detailHeading).toBeFocused();
    await dialog.getByTestId("assembly-junction-back").click();
    await expect(detailHeading).toHaveCount(0);
    await expect(junctionRow).toBeFocused();

    // The visible junction rows stay in the same cell beside the graphic.
    await expect(dialog.getByTestId("assembly-junction-select-0")).toBeVisible();
    await expect(dialog.getByTestId("assembly-junction-select-1")).toBeVisible();

    // The creation controls stay stable and reachable at the normal size.
    await expect(dialog.getByTestId("assembly-product-name")).toBeVisible();
    await expect(dialog.getByTestId("assembly-product-create")).toBeEnabled();
    await expect(dialog.getByTestId("assembly-product-create")).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByTestId("assembly-cancel")).toBeInViewport({ ratio: 1 });

    // The compact fold keeps the same hierarchy without horizontal overflow.
    await resize(app, page, { width: 960, height: 640 });
    await expect(dialog.getByTestId("assembly-gibson-parts-title")).toBeVisible();
    await expect(dialog.getByTestId("assembly-product-preview-canvas")).toBeVisible();
    await expect(dialog.getByTestId("assembly-product-create")).toBeInViewport({ ratio: 1 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow, "the compact Product has no horizontal overflow").toBeLessThanOrEqual(1);
    await capture("960x640-light-product-ready", dialog, {
      viewport: { width: 960, height: 640 },
      theme: "light",
      state: "same designed product, compact fold",
      overflow,
      createInViewport: await dialog.getByTestId("assembly-product-create").evaluate((element) => {
        const box = element.getBoundingClientRect();
        return box.top >= 0 && box.bottom <= window.innerHeight + 1;
      }),
    });
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

/* ------------------------------------------------------------------------- *
 * Genuine three-fragment Product: row-owned facts and first-view hierarchy
 *
 * The ordered three-row fixture is reused verbatim from the existing CU11
 * multi state (MULTI_VEC + MULTI_A + reversed MULTI_C + MULTI_B). It is
 * copied here only to drive the Product step; no new scientific design or
 * sequence is introduced.
 * ------------------------------------------------------------------------- */

const MULTI_VECTOR =
  "AAGCCCAATAAACCACTCTGACTGGCCGAATAGGGATATAGGCAACGACATGTGCGGCGACCCGGGCGACAGTGACGCTTTCGCCGTTGCCTAAACCTATTTGAAGGAGTCTAGCAGCCGCAGTAAGGCACAATACCTCGTCCGTGTTACCAGACCAAACAAGACGTCCTCTTCAATGTTTAAATGACCCTCTCGTCATA"; // pragma: allowlist secret (synthetic DNA fixture, AWS-key heuristic false positive)
const MULTI_INSERTS = [
  {
    name: "MULTI_A",
    feature: "A_CDS",
    left: "TTGACCGTACCTGATCGTAC",
    right: "GGCATTAGCGGATCCTTAGCAAGGTTACCAGGGGTTACGC",
    cds: "AAACCTTTCTACTATGTGTTCCGCAAGAATCAACAACTACAATGGCGCGTCGTGAATAAC",
  },
  {
    name: "MULTI_B",
    feature: "B_CDS",
    left: "GCTAGCTAGCATCGATCGTA",
    right: "TTGGCCAATTGGCCAATTGGCCAATTGGCCAATTGGCCAA",
    cds: "GATGGATAATTCCCCGTATAGCTAAACCAGCTTGTACTTAGCAAATGCGTACTGATGATG", // pragma: allowlist secret (synthetic DNA fixture, AWS-key heuristic false positive)
  },
  {
    name: "MULTI_C",
    feature: "C_CDS",
    left: "CGATCGTAGCTAGCATCGAT",
    right: "AACCGGTTACGTACGTACGTCCGGAATTCCGGAATTCCGG",
    cds: "GATCGCTCAACCCATCGGCGTGCATAGGGGTGACAATATTGACAAGGGAAGCGGCCGCCG",
  },
] as const;

function multiInsertResidues(insert: (typeof MULTI_INSERTS)[number]): string {
  return `${insert.left}${insert.cds}${insert.right}`;
}

function multiGenbank(
  name: string,
  topology: "linear" | "circular",
  residues: string,
  features: readonly {
    readonly type: string;
    readonly start: number;
    readonly end: number;
    readonly label: string;
  }[],
): string {
  const origin: string[] = [];
  for (let index = 0; index < residues.length; index += 60) {
    const chunk =
      residues
        .slice(index, index + 60)
        .toLowerCase()
        .match(/.{1,10}/gu) ?? [];
    origin.push(`${String(index + 1).padStart(9)} ${chunk.join(" ")}`);
  }
  const featureLines = features.flatMap((feature) => [
    `     ${feature.type.padEnd(16)}${String(feature.start)}..${String(feature.end)}`,
    `                     /label="${feature.label}"`,
  ]);
  return [
    `LOCUS       ${name.padEnd(16)}${String(residues.length).padStart(11)} bp    DNA     ${topology} SYN 13-DEC-2026`,
    "DEFINITION  CU11 three-fragment Product hierarchy fixture.",
    "FEATURES             Location/Qualifiers",
    ...featureLines,
    "ORIGIN",
    ...origin,
    "//",
    "",
  ].join("\n");
}

function writeMultiProductFixtures(root: string): {
  readonly vector: string;
  readonly inserts: readonly string[];
} {
  const vector = path.join(root, "multi-vector.gb");
  writeFileSync(
    vector,
    multiGenbank("MULTI_VEC", "circular", MULTI_VECTOR, [
      { type: "misc_feature", start: 1, end: 20, label: "VEC_MARKER" },
    ]),
    "utf8",
  );
  const inserts = MULTI_INSERTS.map((insert) => {
    const target = path.join(root, `${insert.name.toLowerCase()}.gb`);
    writeFileSync(
      target,
      multiGenbank(insert.name, "linear", multiInsertResidues(insert), [
        { type: "misc_feature", start: 1, end: 10, label: `${insert.name}_FLANK` },
        { type: "CDS", start: 21, end: 80, label: insert.feature },
      ]),
      "utf8",
    );
    return target;
  });
  return { vector, inserts };
}

async function openThreeFragmentProduct(
  page: Page,
  app: ElectronApplication,
  root: string,
): Promise<Locator> {
  const fixtures = writeMultiProductFixtures(root);
  await openThroughSeam(page, app, fixtures.vector, 1);
  for (const [index, target] of fixtures.inserts.entries()) {
    await openThroughSeam(page, app, target, index + 2);
  }
  await activateDocument(page, "MULTI_VEC");
  const dialog = await openGibsonAssembly(page, "Insert Multiple Fragments…");
  await expect(dialog.getByTestId("assembly-tab-fragments")).toHaveAttribute(
    "aria-selected",
    "true",
  );

  for (const [index, insert] of MULTI_INSERTS.slice(0, 2).entries()) {
    await dialog.getByTestId(`assembly-row-activate-${String(index)}`).click();
    await chooseRowSource(dialog, index, insert.name);
    const workspace = dialog.getByTestId("assembly-fragment-workspace");
    await expect(workspace).toHaveAttribute("data-document-id", /.+/u);
    await workspace.getByText(insert.feature).filter({ visible: true }).first().click();
    await expect(dialog.getByTestId(`assembly-row-region-${String(index)}`)).toHaveValue(
      "selection",
    );
  }

  await dialog.getByTestId("assembly-fragments-more").click();
  await expect(dialog.getByTestId("assembly-fragment-list-row-2")).toBeVisible();
  const third = MULTI_INSERTS[2]!;
  await dialog.getByTestId("assembly-row-activate-2").click();
  await chooseRowSource(dialog, 2, third.name);
  const thirdWorkspace = dialog.getByTestId("assembly-fragment-workspace");
  await expect(thirdWorkspace).toHaveAttribute("data-document-id", /.+/u);
  await thirdWorkspace.getByText(third.feature).filter({ visible: true }).first().click();
  await expect(dialog.getByTestId("assembly-row-region-2")).toHaveValue("selection");

  await dialog.getByTestId("assembly-row-activate-2").click();
  await dialog.getByTestId("assembly-row-up-2").click();
  await dialog.getByTestId("assembly-row-activate-1").click();
  await dialog.getByTestId("assembly-row-reverse-1").click();

  const rowOrder: string[] = [];
  const rowOrientations: string[] = [];
  for (const index of [0, 1, 2]) {
    await dialog.getByTestId(`assembly-row-activate-${String(index)}`).click();
    await dialog.getByTestId(`assembly-row-template-${String(index)}`).check();
    rowOrder.push(await dialog.getByTestId(`assembly-row-name-${String(index)}`).inputValue());
    // UI contract, Fragment: the arrow group now owns the displayed sign.
    rowOrientations.push(
      (await dialog
        .getByTestId(`assembly-row-orientation-${String(index)}`)
        .getAttribute("data-orientation")) ?? "",
    );
  }
  expect(rowOrder).toEqual(["MULTI_A", "MULTI_C", "MULTI_B"]);
  expect(rowOrientations).toEqual(["+", "-", "+"]);
  await expect(dialog.getByTestId("assembly-fragments-count")).toContainText("3 fragments");

  const outcome = await choosePrimers(page, dialog);
  expect(outcome.ok, outcome.ok ? "" : `${outcome.code}: ${outcome.text}`).toBe(true);
  await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product", {
    timeout: 90_000,
  });
  // Product contract: a sole candidate is selected without a radio.
  await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
    "data-selected",
    "true",
  );
  await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
  await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText("380 bp");
  await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
  await expect(dialog.getByTestId("assembly-product-composition-0")).toHaveText(
    "MULTI_VEC (forward) then MULTI_A (forward) then MULTI_C (forward) then MULTI_B (forward)",
  );
  return dialog;
}

// eslint-disable-next-line complexity -- one end-to-end Product first-view and compact reachability journey
test("1280x800 and 960x640 light: three-fragment ready Product owns row facts and keeps the first view usable", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launchApp(root, "light");
  try {
    await resize(app, page, { width: 1280, height: 800 });
    const dialog = await openThreeFragmentProduct(page, app, root);
    await expect(dialog.getByTestId("assembly-product")).toBeVisible();
    const junctionCell = await cellFit(dialog, "assembly-quad-product-schematic");
    expect(
      junctionCell.scrollHeight - junctionCell.clientHeight,
      "all four junction cards fit the desktop lower-left without a cell scroll",
    ).toBeLessThanOrEqual(1);
    for (let index = 0; index < 4; index += 1) {
      await expect(dialog.getByTestId(`assembly-junction-select-${String(index)}`)).toBeVisible();
    }

    // Each amplified-region fact lives on its owning prepared row (with the
    // row's name and single length), not as a repeated anonymous line.
    const vectorBlock = dialog.getByTestId("assembly-gibson-vector-block");
    await expect(vectorBlock).toContainText("MULTI_VEC");
    await expect(vectorBlock).toContainText("200 bp");
    const vectorAction = vectorBlock.getByRole("button", {
      name: "Inspect vector source: MULTI_VEC",
      exact: true,
    });
    await expect(vectorAction).toBeVisible();
    await expectInspectTargetSize(vectorAction);

    const expectedRows = [
      { index: 0, name: "MULTI_A" },
      { index: 1, name: "MULTI_C" },
      { index: 2, name: "MULTI_B" },
    ] as const;
    const sourceNames: string[] = [];
    const rowKeys: string[] = [];
    for (const entry of expectedRows) {
      const block = dialog.getByTestId(`assembly-gibson-fragment-block-${String(entry.index)}`);
      await expect(block).toContainText(entry.name);
      await expect(block).toContainText("PCR amplicon with homology tails");
      const region = block.getByTestId(`assembly-gibson-amplified-region-${String(entry.index)}`);
      await expect(region).toHaveCount(1);
      await expect(region).toContainText("Amplified region 21..80");
      await expect(region).toContainText("140 bp");
      await expect(block.locator('[data-testid^="assembly-gibson-amplified-region"]')).toHaveCount(
        1,
      );
      const action = block.getByRole("button", { name: /^Inspect fragment source:/u });
      await expect(action).toHaveCount(1);
      const accessibleName = await action.getAttribute("aria-label");
      expect(accessibleName, `${entry.name} action names the visible label`).toBe(
        `Inspect fragment source: Fragment ${String(entry.index + 1)}, ${entry.name}`,
      );
      expect(accessibleName, `${entry.name} action omits internal row keys`).not.toContain("row-");
      const rowKey = await action.getAttribute("data-row-key");
      expect(rowKey, `${entry.name} action keeps its row routing identity`).toMatch(/^row-\d+$/u);
      sourceNames.push(accessibleName ?? "");
      rowKeys.push(rowKey ?? "");
      await expectInspectTargetSize(action);
    }
    expect(new Set(sourceNames).size, "the three fragment actions are distinct").toBe(3);
    expect(new Set(rowKeys).size, "the three routing identities stay distinct").toBe(3);
    await expect(dialog.locator('[data-testid^="assembly-gibson-amplified-region-"]')).toHaveCount(
      3,
    );
    await expect(dialog.getByTestId("assembly-gibson-amplified-region")).toHaveCount(0);

    // Normal and large desktop first views: all three prepared rows, the Ready
    // headline, the candidate composition/selection context and the output
    // action fit without a nested cell scroll or an ancestor clip.
    for (const size of [
      { width: 1280, height: 800 },
      { width: 1600, height: 1000 },
    ] as const) {
      await resize(app, page, size);
      await nextFrame(page);
      const context = `${String(size.width)}x${String(size.height)} three-fragment Product`;
      const validation = await cellFit(dialog, "assembly-quad-product-validation");
      expect(validation.scrollTop, `${context}: validation opens at its top`).toBe(0);
      expect(
        validation.scrollHeight - validation.clientHeight,
        `${context}: readiness, candidate and selected product fit the initial cell (${JSON.stringify(validation)})`,
      ).toBeLessThanOrEqual(1);
      const config = await cellFit(dialog, "assembly-quad-product-config");
      expect(config.scrollTop, `${context}: config opens at its top`).toBe(0);
      expect(
        config.scrollHeight - config.clientHeight,
        `${context}: all three prepared rows and output fit the initial cell (${JSON.stringify(config)})`,
      ).toBeLessThanOrEqual(1);
      for (const [testId, label, interactive] of [
        ["assembly-readiness-product-phase", "Ready headline", false],
        ["assembly-products-heading", "Products heading", false],
        ["assembly-product-length-0", "Sole product length", false],
        ["assembly-product-composition-0", "Three-fragment composition", false],
        ["assembly-product-heading", "Selected product heading", false],
        ["assembly-gibson-choose-primers", "Choose primers action", true],
        ["assembly-gibson-parts-title", "Prepared DNA heading", false],
        ["assembly-gibson-vector-block", "Vector prepared row", false],
        ["assembly-gibson-fragment-block-0", "Fragment 1 prepared row", false],
        ["assembly-gibson-fragment-block-1", "Fragment 2 prepared row", false],
        ["assembly-gibson-fragment-block-2", "Fragment 3 prepared row", false],
        ["assembly-save-pcr-documents", "Output PCR checkbox", true],
      ] as const) {
        await expectInitialControl(dialog, testId, `${context}: ${label}`, interactive);
      }
      await expectHiddenSecondaryProductFacts(dialog);
    }

    // The shared compact-ready details retains the multi-product overlap test
    // ids as well, behind the same native disclosure.
    const multiReadinessDetails = dialog.getByTestId("assembly-readiness-product-diagnostic");
    const multiReadinessSummary = multiReadinessDetails.locator("summary");
    await multiReadinessSummary.click();
    await expect(multiReadinessDetails).toHaveAttribute("open", "");
    const multiOverlaps = dialog.locator('[data-testid^="assembly-readiness-product-overlap-"]');
    expect(
      await multiOverlaps.count(),
      "the multi-product shared overlap test ids are preserved",
    ).toBeGreaterThan(0);
    for (const overlap of await multiOverlaps.all()) {
      await expect(overlap).toBeVisible();
    }
    await multiReadinessSummary.click();
    await expect(multiReadinessDetails).not.toHaveAttribute("open", "");

    // Compact: the single body scroll owns the route to the stacked cells and
    // the three named rows plus their distinct inspect actions stay reachable.
    await resize(app, page, { width: 960, height: 640 });
    await nextFrame(page);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow, "the compact Product has no horizontal overflow").toBeLessThanOrEqual(1);
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    for (const entry of expectedRows) {
      await expect(
        dialog.getByTestId(`assembly-gibson-fragment-block-${String(entry.index)}`),
      ).toContainText(entry.name);
    }
    await expect(dialog.getByRole("button", { name: /^Inspect fragment source:/u })).toHaveCount(3);
    const body = dialog.locator(".modal__body");
    const bodyBox = await body.boundingBox();
    expect(bodyBox, "the compact body has a layout box").not.toBeNull();
    const output = dialog.getByTestId("assembly-save-pcr-documents");
    let outputReached = false;
    if (bodyBox !== null) {
      await page.mouse.move(bodyBox.x + 4, bodyBox.y + bodyBox.height / 2);
      for (let step = 0; step < 40 && !outputReached; step += 1) {
        const box = await output.boundingBox();
        outputReached =
          box !== null &&
          box.y >= 0 &&
          box.y + box.height <= 640 &&
          box.x >= 0 &&
          box.x + box.width <= 960;
        if (!outputReached) {
          await page.mouse.wheel(0, 80);
          await nextFrame(page);
        }
      }
    }
    expect(outputReached, "the body scroll reaches the compact output action").toBe(true);
    await expect(dialog.getByTestId("assembly-product-create")).toBeInViewport({ ratio: 1 });
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});
