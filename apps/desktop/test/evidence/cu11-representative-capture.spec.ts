/**
 * CU11 independent representative capture. OPT-IN EVIDENCE HARNESS.
 *
 * This spec does nothing unless `SLAPGENE_CU11_CAPTURE_DIR` names a destination.
 * It drives only views the reviewed head actually offers, through the published
 * test ids and ordinary user gestures, and writes a full-viewport PNG plus a
 * facts/geometry/contrast JSON per state. It never edits production, never
 * invents a fixture from a biological design, and never fabricates a state:
 *
 *  - implemented and reachable: Gibson Vector/Fragment/ready Product, the
 *    product Sequence tab, the junction overview and in-place detail, the
 *    restriction Vector/Fragment/ready Product, the annotated two-part linear
 *    journey, and the ordered multi-fragment editor;
 *  - approved deferrals not asserted here: the v2-shared primer wording and a
 *    separate oriented "Join evidence" view beside the sequence window. Their
 *    absence is recorded in the run manifest and the result note, not replaced
 *    with a light-only or fabricated stand-in.
 *
 * The dark contrast gate uses the rendered glyph colour and backdrop. For
 * primer text it composites the rendered hatch stroke over the canvas rather
 * than letting the dominant canvas pixels in the screenshot crop mask the
 * hatch. Measured pairs must clear normal-text AA; missing pairs are recorded.
 *
 * This file lives in the isolated evidence suite, not `test/e2e`, so the
 * regular full Electron run does not gain always-skipped capture cases.
 * `playwright.evidence.config.ts` already selects one worker and no traces.
 *
 * Baseline capture (this lane, 02bfe7fa), from `apps/desktop`:
 *
 *   SLAPGENE_CU11_CAPTURE_DIR=evidence/rewrite/cu11-closure-before-02bfe7fa \
 *   SLAPGENE_CU11_CONTACT_OUT=evidence/rewrite/cu11-closure-before-02bfe7fa/contact-sheets \
 *   xvfb-run -a npx playwright test --config playwright.evidence.config.ts \
 *     cu11-representative-capture.spec.ts
 *
 * AFTER integration, point the contact sheet at both capture directories:
 *
 *   SLAPGENE_CU11_CAPTURE_DIR=.../after \
 *   SLAPGENE_CU11_CONTACT_BEFORE=.../before \
 *   SLAPGENE_CU11_CONTACT_AFTER=.../after \
 *   SLAPGENE_CU11_CONTACT_OUT=.../after/contact-sheets \
 *   xvfb-run -a npx playwright test --config playwright.evidence.config.ts \
 *     cu11-representative-capture.spec.ts
 *
 * Run it through one host lock when another lane may launch Electron:
 * `flock -w 300 /tmp/opencode/cu11-electron.lock ...`; the evidence config
 * already pins `workers: 1`.
 * For defect-specific work set `SLAPGENE_CU11_CAPTURE_TARGET=flow:state`,
 * for example `gibson:gibson-product-pending`, and select the affected
 * theme/viewport with `-g`. This drives the real flow but writes only the
 * nominated state. Missing or duplicate target captures fail the run.
 * The dense annotated restriction flow is target-only
 * (`restriction-annotated:restriction-annotated-product`) so the default
 * baseline capture matrix keeps its original state count.
 */
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";

import {
  VECTOR_NAME,
  INSERT_NAME,
  INSERT_SPAN,
  WINDOW_FEATURE,
  writeTwoPartFixtures,
} from "../fixtures/gibson-linear/experiment";
import {
  choosePrimers,
  chooseRowSource,
  chooseTopology,
  closeAndCleanup,
  createWorkspaceRoot,
  launchApp,
  openGibsonAssembly,
  openThroughSeam,
  optionValueFor,
  readiness,
  readTopology,
  saveAs,
  selectRowFeature,
  waitForScience,
} from "../fixtures/gibson-linear/harness";
import { SINGLE_INSERT_A_NAME, writeSingleInsertFixtures } from "../fixtures/gibson2/fixtures";
import {
  VIEWPORTS,
  buildContactSheets,
  captureDirectory,
  captureState as writeCapture,
  createSession,
  type CaptureInput,
  type CaptureSession,
  type Viewport,
} from "../fixtures/cu11/representative-capture";
import { measureControlFit, type ControlFitFacts } from "../fixtures/cu11/measurement";

const CAPTURE_DIR = captureDirectory();
const CAPTURE_TARGET = parseCaptureTarget(process.env.SLAPGENE_CU11_CAPTURE_TARGET);
const THREE_ROW_ACTIVE_STATE = "multi-fragment-three-row-active";
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");
const PUC19_NAME = "SYNPUC19CV";
/** Previously tracked annotated restriction inputs (not the 21 bp pUC19 regression). */
const ANNOTATED_VECTOR_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.gb",
);
const ANNOTATED_VECTOR_NAME = "annotated_preservation";
const ANNOTATED_INSERT_FIXTURE = path.resolve(
  __dirname,
  "../../../../tests/ove/fixtures/annotated_linear.gb",
);
const ANNOTATED_INSERT_NAME = "annotated_linear";
const ANNOTATED_VECTOR_FEATURES = ["rev join", "wrap fwd", "wrap rev", "color feature"] as const;
const ANNOTATED_INSERT_FEATURES = ["test CDS", "rev promoter", "misc marker"] as const;
const ANNOTATED_PRODUCT_FEATURES = [
  ...ANNOTATED_VECTOR_FEATURES,
  ...ANNOTATED_INSERT_FEATURES,
] as const;

test.describe.configure({ timeout: 900_000 });

test.describe("CU11 representative capture (opt-in)", () => {
  test.skip(CAPTURE_DIR === null, "set SLAPGENE_CU11_CAPTURE_DIR to capture");

  for (const theme of ["light", "dark"] as const) {
    for (const viewport of VIEWPORTS) {
      test(`${viewport.label} ${theme}: representative cloning surfaces`, async () => {
        const root = createWorkspaceRoot();
        const { app, page } = await launchApp(root, theme);
        const session = await createSession(app, page, theme, viewport, CAPTURE_DIR!);
        const failures: string[] = [];
        try {
          await resize(app, page, viewport);
          for (const flow of selectedFlows()) {
            try {
              await flow.run(page, app, session, viewport);
            } catch (error) {
              failures.push(`${flow.name}: ${errorMessage(error)}`);
              await dismissAnyDialog(page);
            }
          }
          assertDarkContrast(session);
          expect(failures, `representative flows that must be reachable at this head`).toEqual([]);
          if (CAPTURE_TARGET !== undefined) {
            expect(session.captures.map(({ state }) => state)).toEqual([CAPTURE_TARGET.state]);
          }
        } finally {
          await closeAndCleanup({ app, page, root });
        }
      });
    }
  }
});

test.afterAll(async () => {
  const out = process.env.SLAPGENE_CU11_CONTACT_OUT;
  if (out === undefined || out.trim() === "") return;
  const before = process.env.SLAPGENE_CU11_CONTACT_BEFORE;
  const after = process.env.SLAPGENE_CU11_CONTACT_AFTER;
  const fallback = CAPTURE_DIR;
  await buildContactSheets({
    before:
      before !== undefined
        ? { label: "BEFORE", dir: path.resolve(before) }
        : after === undefined && fallback !== null
          ? { label: "BEFORE", dir: fallback }
          : null,
    after: after === undefined ? null : { label: "AFTER", dir: path.resolve(after) },
    outDir: path.resolve(out),
    title: "CU11 representative capture",
  });
});

/* ------------------------------------------------------------------------- *
 * Assertions and shared interaction
 * ------------------------------------------------------------------------- */

function parseCaptureTarget(
  value: string | undefined,
): { flow: string; state: string } | undefined {
  if (value === undefined) return undefined;
  const [flow, state, ...extra] = value.split(":");
  if (!flow || !state || extra.length !== 0) {
    throw new Error("SLAPGENE_CU11_CAPTURE_TARGET must be flow:state");
  }
  // The original opt-in target now resolves to the actual in-wizard state.
  if (flow === "primer-inspector" && state === "primer-binding-inspector") {
    return { flow: "linear-terminal-homology", state };
  }
  return { flow, state };
}

function selectedFlows(): typeof FLOWS {
  if (CAPTURE_TARGET === undefined) return FLOWS;
  const chosen = [...FLOWS, ...TARGET_ONLY_FLOWS].find((flow) => flow.name === CAPTURE_TARGET.flow);
  if (chosen === undefined) throw new Error(`Unknown CU11 capture flow: ${CAPTURE_TARGET.flow}`);
  return [chosen];
}

async function captureState(session: CaptureSession, input: CaptureInput): Promise<void> {
  if (CAPTURE_TARGET !== undefined && input.state !== CAPTURE_TARGET.state) return;
  await writeCapture(session, input);
}

/** A dark pair that was rendered must clear AA; absence is recorded, not failed. */
function assertDarkContrast(session: CaptureSession): void {
  if (session.theme !== "dark") return;
  if (CAPTURE_TARGET === undefined || CAPTURE_TARGET.state === "gibson-junction-detail") {
    const primerHatch = session.captures
      .find((capture) => capture.state === "gibson-junction-detail")
      ?.contrast.find((measurement) => measurement.label === "primer bases on hatch");
    expect(
      primerHatch?.hatchRatio ?? 0,
      "junction primer text on its own hatch",
    ).toBeGreaterThanOrEqual(4.5);
  }
  const failures = session.captures.flatMap((capture) =>
    capture.contrast
      .filter((measurement) => measurement.passed === false)
      .map(
        (measurement) =>
          `${capture.state} · ${measurement.label}: ${(measurement.measuredRatio ?? 0).toFixed(2)}:1 < ${String(
            measurement.threshold,
          )}:1 (${measurement.limitation ?? "rendered pair"})`,
      ),
  );
  expect(failures, "dark rendered text clears normal-text AA").toEqual([]);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Resize the Electron content area: the layout uses CSS px. */
async function resize(app: ElectronApplication, page: Page, size: Viewport): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, target) => {
      const window = BrowserWindow.getAllWindows()[0];
      window?.show();
      window?.focus();
      window?.setContentSize(target.width, target.height);
    },
    { width: size.width, height: size.height },
  );
  await page.bringToFront();
  await expect
    .poll(async () => page.evaluate(() => window.innerWidth), { timeout: 15_000 })
    .toBe(size.width);
  await expect
    .poll(async () => page.evaluate(() => window.innerHeight), { timeout: 15_000 })
    .toBe(size.height);
}

async function dismissAnyDialog(page: Page): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (
      (await page.getByTestId("assembly-dialog").count()) === 0 &&
      (await page.getByTestId("cloning-dialog").count()) === 0 &&
      (await page.getByTestId("enzyme-picker-dialog").count()) === 0
    ) {
      return;
    }
    await page.keyboard.press("Escape");
    await page.waitForTimeout(100);
  }
}

/**
 * Activate one document by its exact tab name.
 *
 * The digest product carries the source name plus its enzyme suffix, so a
 * substring filter is a strict-mode ambiguity. Exact matching keeps the source
 * and its derived documents distinct.
 */
async function activateExact(page: Page, name: string): Promise<void> {
  const tab = page.getByRole("tab", { name, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

/** Open a source only when this workspace does not already carry it. */
async function ensureDocument(
  page: Page,
  app: ElectronApplication,
  target: string,
  name: string,
): Promise<void> {
  if ((await page.getByRole("tab", { name, exact: true }).count()) === 0) {
    const expected = (await page.getByTestId("document-tab").count()) + 1;
    await openThroughSeam(page, app, target, expected);
  }
  await activateExact(page, name);
}

async function optionalText(locator: Locator): Promise<string | null> {
  if ((await locator.count()) === 0) return null;
  return (await locator.innerText()).trim();
}

async function closeDialog(page: Page, dialog: Locator): Promise<void> {
  const cancel = dialog.getByTestId("assembly-cancel");
  if ((await cancel.count()) > 0) await cancel.click();
  else await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
}

async function openActions(page: Page, item: RegExp | string): Promise<void> {
  await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
  await page
    .getByRole("menu", { name: "Actions menu" })
    .getByRole("menuitem", { name: item })
    .click();
}

/* ------------------------------------------------------------------------- *
 * Previously uncovered states reachable at this head
 * ------------------------------------------------------------------------- */

/**
 * Open the Product step's overlapping-primer dialog without choosing a pair.
 *
 * The dialog is the committed v1 per-primer-arm surface. The approved
 * `primer-design-dialog` asset illustrates the unverified v2-shared state, so
 * the capture records the v1 wording and never presents it as that asset.
 */
async function openPrimerDesign(page: Page, dialog: Locator): Promise<Locator> {
  await dialog.getByTestId("assembly-tab-product").click();
  const choose = dialog.getByTestId("assembly-gibson-choose-primers");
  await expect(choose).toBeEnabled();
  await choose.click();
  const primerDialog = page.getByTestId("assembly-primer-dialog");
  await expect(primerDialog).toBeVisible();
  await expect(primerDialog.getByTestId("assembly-gibson-regions")).toBeVisible();
  return primerDialog;
}

/** Close the optional "make a primer from the selection" prompt, if it is up. */
async function dismissSelectionPrompt(page: Page): Promise<void> {
  const prompt = page.getByTestId("primer-from-selection-dialog");
  if ((await prompt.count()) > 0) {
    await prompt.getByTestId("primer-from-selection-cancel").click();
    await expect(prompt).toHaveCount(0);
  }
}

/**
 * Record control geometry and reachability without scrolling the control into
 * view. Known layout clips are diagnostic residuals in the facts, not capture
 * failures and not acceptance.
 */
async function recordControlFit(
  page: Page,
  locator: Locator,
  label: string,
): Promise<ControlFitFacts> {
  return measureControlFit(page, locator, label);
}

interface VisibleMapLabel {
  readonly text: string;
  readonly title: string;
}

/** Distinct feature labels the shipped OVE surface actually paints. */
async function visibleFeatureLabels(canvas: Locator): Promise<readonly VisibleMapLabel[]> {
  return canvas.locator(".veLabelText").evaluateAll((nodes) => {
    const labels = nodes
      .map((node) => {
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        const text = (node.textContent ?? "").replace(/\s+/gu, " ").trim();
        const title = (node.getAttribute("data-title") ?? text).replace(/\s+/gu, " ").trim();
        return {
          text,
          title,
          visible:
            text.length > 0 &&
            rect.width > 0 &&
            rect.height > 0 &&
            style.display !== "none" &&
            style.visibility !== "hidden",
        };
      })
      .filter((entry) => entry.visible)
      .map(({ text, title }) => ({ text, title }));
    const seen = new Set<string>();
    return labels.filter((label) => {
      const key = `${label.text}\u0000${label.title}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  });
}

/** Assert each retained feature name is painted as a visible label on the map. */
function expectPaintedFeatures(
  labels: readonly VisibleMapLabel[],
  expected: readonly string[],
  context: string,
): void {
  for (const name of expected) {
    const shortened = (label: VisibleMapLabel): boolean => {
      if (!label.text.endsWith("..")) return false;
      const prefix = label.text.slice(0, -2).trim();
      return prefix.length > 0 && name.startsWith(prefix);
    };
    expect(
      labels.some(
        (label) =>
          label.text === name ||
          label.text.startsWith(name) ||
          label.title === name ||
          label.title.startsWith(`${name} `) ||
          label.title.includes(name) ||
          shortened(label),
      ),
      `${context} paints retained feature ${name}: ${JSON.stringify(labels)}`,
    ).toBe(true);
  }
}

/* ------------------------------------------------------------------------- *
 * Restriction insertion and ligation (CU10)
 * ------------------------------------------------------------------------- */

/** The ready restriction Fragment overview fits its quadrant with no clipping. */
async function expectFragmentReactionFits(dialog: Locator): Promise<void> {
  const facts = await dialog.evaluate((root) => {
    const cell = root.querySelector<HTMLElement>('[data-testid="cloning-quad-fragment-schematic"]');
    const figure = cell?.querySelector<HTMLElement>(".cloning-overview .reaction-schematic");
    if (cell === null || figure === null || figure === undefined) return null;
    const cellRect = cell.getBoundingClientRect();
    const nodes = [
      ...figure.querySelectorAll<HTMLElement>(
        ".reaction-schematic__caption, .reaction-schematic__source, .reaction-schematic__product, .reaction-schematic__shape, .reaction-schematic__figure, .reaction-schematic__source-name, .reaction-schematic__source-length, .reaction-schematic__source-strand, .reaction-schematic__product-name, .reaction-schematic__product-length",
      ),
    ];
    const clipped = nodes.flatMap((node) => {
      const rect = node.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return [];
      const inside =
        rect.left >= cellRect.left - 1 &&
        rect.right <= cellRect.right + 1 &&
        rect.top >= cellRect.top - 1 &&
        rect.bottom <= cellRect.bottom + 1;
      return inside ? [] : [{ className: node.className, bottom: rect.bottom, right: rect.right }];
    });
    return {
      scrollY: cell.scrollHeight - cell.clientHeight,
      scrollX: cell.scrollWidth - cell.clientWidth,
      clipped,
    };
  });
  expect(facts, "the ready Fragment reaction overview renders").not.toBeNull();
  if (facts === null) return;
  expect(facts.scrollY, "the Fragment overview owns no vertical cell scroll").toBeLessThanOrEqual(
    1,
  );
  expect(facts.scrollX, "the Fragment overview owns no horizontal cell scroll").toBeLessThanOrEqual(
    1,
  );
  expect(facts.clipped, "every Fragment overview shape and label stays inside its cell").toEqual(
    [],
  );
}

/** The pending Product plan fits its cell without an internal scroll or clipped intent. */
async function expectPendingPlanFits(dialog: Locator): Promise<void> {
  const facts = await dialog.evaluate((root) => {
    const cell = root.querySelector<HTMLElement>('[data-testid="assembly-quad-product-schematic"]');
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
      intentRight: intentRect.right,
      cellBottom: cellRect.bottom,
      cellRight: cellRect.right,
    };
  });
  expect(facts, "the pending plan overview renders").not.toBeNull();
  if (facts === null) return;
  expect(facts.scrollY, "the pending overview owns no vertical cell scroll").toBeLessThanOrEqual(1);
  expect(facts.scrollX, "the pending overview owns no horizontal cell scroll").toBeLessThanOrEqual(
    1,
  );
  expect(facts.mapBottom, "the planned map stays inside its cell").toBeLessThanOrEqual(
    facts.cellBottom + 1,
  );
  expect(facts.intentBottom, "Plan intent stays inside its cell").toBeLessThanOrEqual(
    facts.cellBottom + 1,
  );
  expect(facts.intentRight, "Plan intent fits horizontally").toBeLessThanOrEqual(
    facts.cellRight + 1,
  );
}

/** Choose the first two offered vector cuts through the shared site selects. */
async function chooseFirstTwoVectorCuts(
  dialog: Locator,
): Promise<{ readonly cutCount: number; readonly cutLabels: readonly string[] }> {
  const first = dialog.getByTestId("cloning-vector-first-cut");
  const second = dialog.getByTestId("cloning-vector-second-cut");
  const cutLabels = (await first.locator("option").allInnerTexts())
    .map((text) => text.trim())
    .filter((text) => text !== "" && text !== "Choose first cut…" && text !== "Unavailable cut");
  const firstValue = await first.locator("option").nth(1).getAttribute("value");
  if (firstValue === null) throw new Error("missing vector first cut");
  await first.selectOption(firstValue);
  const secondValue = await second.locator("option").nth(1).getAttribute("value");
  if (secondValue === null) throw new Error("missing vector second cut");
  await second.selectOption(secondValue);
  return { cutCount: cutLabels.length, cutLabels };
}

/** Pick an insert source from the shared document selector by visible name. */
async function chooseInsertDocumentByName(dialog: Locator, name: string): Promise<void> {
  const select = dialog.getByTestId("cloning-insert-document");
  const value = await select.evaluate((element, wanted) => {
    const options = [...(element as HTMLSelectElement).options];
    return (
      options.find((option) => (option.textContent ?? "").trim().startsWith(`${wanted} (`))
        ?.value ?? ""
    );
  }, name);
  if (value === "") throw new Error(`insert document ${name} is not offered`);
  await select.selectOption(value);
}

async function restrictionFlow(
  page: Page,
  app: ElectronApplication,
  session: CaptureSession,
): Promise<void> {
  await ensureDocument(page, app, PUC19_FIXTURE, PUC19_NAME);

  await page.keyboard.press("Control+e");
  const picker = page.getByTestId("enzyme-picker-dialog");
  await expect(picker).toBeVisible();
  await picker.getByTestId("enzyme-picker-select-none").click();
  for (const enzyme of ["EcoRI", "BamHI"]) {
    await picker.getByTestId("enzyme-picker-search").fill(enzyme);
    await picker.getByRole("checkbox", { name: new RegExp(`^${enzyme} \\(`, "u") }).check();
  }
  await picker.getByTestId("enzyme-picker-search").fill("");
  await picker.getByTestId("enzyme-picker-done").click();
  await expect(picker).toHaveCount(0);

  // A real digest product is the insert, so the Fragment workspace inspects
  // published prepared ends rather than a raw range extraction.
  await openActions(page, /^Digest into Fragments/u);
  const digest = page.getByTestId("digest-dialog");
  await expect(digest).toBeVisible();
  await digest
    .getByTestId("digest-fragment-table")
    .getByTestId("digest-fragment-table-row")
    .first()
    .click();
  await digest.getByTestId("digest-create").click();
  await expect(digest).toHaveCount(0);
  const fragmentName = (await page.getByTestId("document-tab").last().innerText()).trim();
  await activateExact(page, PUC19_NAME);

  await openActions(page, /^Insert Fragment…/u);
  const dialog = page.getByTestId("cloning-dialog");
  await expect(dialog).toBeVisible();
  const sourceMap = dialog.getByTestId("cloning-source-workspace-canvas");
  await expect(sourceMap).toBeVisible();
  const { cutCount } = await chooseFirstTwoVectorCuts(dialog);
  await captureState(session, {
    app,
    page,
    dialog,
    state: "restriction-vector",
    label: "Restriction Vector: source, two physical cuts, prepared ends",
    method: "restriction",
    selectedState: "vector-cuts-selected",
    contrastWithin: '[data-testid="cloning-dialog"]',
    facts: {
      fixture: "tests/data/pUC19.gb",
      fixtureName: PUC19_NAME,
      enzymes: ["EcoRI", "BamHI"],
      cutCount,
      sourceMap: await sourceMap.boundingBox(),
      activePreview: await dialog.getByTestId("cloning-source-workspace").getAttribute("data-view"),
    },
  });

  await dialog.getByRole("tab", { name: "Fragment", exact: true }).click();
  await dialog.getByTestId("cloning-insert-add").click();
  await chooseInsertDocumentByName(dialog, fragmentName);
  const fragmentMap = dialog.getByTestId("cloning-fragment-workspace-canvas");
  await expect(fragmentMap).toBeVisible();
  await expect
    .poll(() =>
      dialog
        .getByTestId("cloning-quad-fragment-config")
        .evaluate((node) => node.scrollWidth - node.clientWidth),
    )
    .toBeLessThanOrEqual(1);
  await expectFragmentReactionFits(dialog);
  await captureState(session, {
    app,
    page,
    dialog,
    state: "restriction-fragment",
    label: "Restriction Fragment: digested insert with its prepared ends",
    method: "restriction",
    selectedState: "fragment-document-selected",
    contrastWithin: '[data-testid="cloning-dialog"]',
    facts: {
      insertDocument: fragmentName,
      fragmentMap: await fragmentMap.boundingBox(),
      endsText: await dialog.getByTestId("cloning-insert-ends").innerText(),
      renderedFeatureLabels: await visibleFeatureLabels(fragmentMap),
    },
  });

  await dialog.getByRole("tab", { name: "Product", exact: true }).click();
  const panel = dialog.getByTestId("cloning-readiness");
  await expect(panel).toHaveAttribute("data-state", "ready");
  await expect(dialog.getByTestId("cloning-product-create")).toBeEnabled();
  const output = dialog.getByTestId("cloning-output");
  const productName = dialog.getByTestId("cloning-product-name");
  await expect(output).toContainText(fragmentName);
  const productNameValue = await productName.inputValue();
  expect(productNameValue).toContain(fragmentName);
  await captureState(session, {
    app,
    page,
    dialog,
    state: "restriction-product",
    label: "Restriction Product: ready to create, exact payload",
    method: "restriction",
    selectedState: "product-ready",
    contrastWithin: '[data-testid="cloning-dialog"]',
    facts: {
      readiness: await panel.getAttribute("data-state"),
      readinessText: (await panel.innerText()).replace(/\s+/gu, " ").trim(),
      summary: (await dialog.getByTestId("cloning-product-summary").innerText())
        .replace(/\s+/gu, " ")
        .trim(),
      length: (await dialog.getByTestId("cloning-product-length").innerText()).trim(),
      topology: (await dialog.getByTestId("cloning-product-topology").innerText()).trim(),
      name: productNameValue,
      outputName: (await output.locator("dd").innerText()).trim(),
      markerCount: await dialog
        .getByTestId("cloning-product-workspace-canvas")
        .getAttribute("data-marker-count"),
    },
  });

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
}

async function restrictionAnnotatedFlow(
  page: Page,
  app: ElectronApplication,
  session: CaptureSession,
): Promise<void> {
  const insertWorkspace = createWorkspaceRoot();
  try {
    await ensureDocument(page, app, ANNOTATED_VECTOR_FIXTURE, ANNOTATED_VECTOR_NAME);
    await ensureDocument(page, app, ANNOTATED_INSERT_FIXTURE, ANNOTATED_INSERT_NAME);
    // Both tracked fixtures are annotated. Saving the linear insert as .dna
    // through the real Save As action and reopening it gives its feature IDs
    // an independent namespace from the GenBank vector without changing any
    // residue or annotation; the 21 bp pUC19 digest-only insert remains the
    // existing restriction-cloning regression, not this representative visual.
    await activateExact(page, ANNOTATED_INSERT_NAME);
    const insertDna = path.join(insertWorkspace, "annotated_linear.dna");
    await saveAs(page, app, insertDna);
    await page.keyboard.press("Control+w");
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await openThroughSeam(page, app, insertDna, 2);
    const fragmentName = (await page.getByTestId("document-tab").last().innerText()).trim();
    expect(fragmentName).toContain(ANNOTATED_INSERT_NAME);
    await activateExact(page, ANNOTATED_VECTOR_NAME);

    await page.keyboard.press("Control+e");
    const picker = page.getByTestId("enzyme-picker-dialog");
    await expect(picker).toBeVisible();
    await picker.getByTestId("enzyme-picker-select-none").click();
    for (const enzyme of ["HpyCH4V"]) {
      await picker.getByTestId("enzyme-picker-search").fill(enzyme);
      await picker.getByRole("checkbox", { name: new RegExp(`^${enzyme} \\(`, "u") }).check();
    }
    await picker.getByTestId("enzyme-picker-search").fill("");
    await picker.getByTestId("enzyme-picker-done").click();
    await expect(picker).toHaveCount(0);

    await openActions(page, /^Insert Fragment…/u);
    const dialog = page.getByTestId("cloning-dialog");
    await expect(dialog).toBeVisible();
    const sourceMap = dialog.getByTestId("cloning-source-workspace-canvas");
    await expect(sourceMap).toBeVisible();
    const vectorLength = Number(await sourceMap.getAttribute("data-workspace-length"));
    expect(vectorLength, "the vector workspace publishes the source length").toBe(240);
    const { cutCount, cutLabels } = await chooseFirstTwoVectorCuts(dialog);
    expect(cutCount).toBe(2);
    const cutEnzymes = cutLabels.map((label) => label.replace(/\s*\(.*$/u, ""));
    expect(cutEnzymes).toEqual(["HpyCH4V", "HpyCH4V"]);
    const cutPositions = cutLabels.map(
      (label) => /\(([^)]+)\)/u.exec(label)?.[1]?.replace(/,/gu, "") ?? "",
    );
    expect(cutPositions).toEqual(["97", "148"]);
    const vectorFeatureLabels = await visibleFeatureLabels(sourceMap);
    expectPaintedFeatures(vectorFeatureLabels, ANNOTATED_VECTOR_FEATURES, "the vector map");
    const pendingReaction = dialog.getByTestId("cloning-pending-reaction");
    await expect(pendingReaction).toBeVisible();
    const vectorAnnotationNames = (
      await dialog.getByTestId("cloning-vector-annotations-item").allTextContents()
    ).map((text) => text.trim());
    expect(vectorAnnotationNames).toHaveLength(ANNOTATED_VECTOR_FEATURES.length);
    expect(vectorAnnotationNames).toEqual(expect.arrayContaining([...ANNOTATED_VECTOR_FEATURES]));
    const vectorEndsText = (await dialog.getByTestId("cloning-pending-ends-vector").innerText())
      .replace(/\s+/gu, " ")
      .trim();
    await captureState(session, {
      app,
      page,
      dialog,
      state: "restriction-annotated-vector",
      label: "Restriction Vector: annotated source, two physical cuts, prepared ends",
      method: "restriction",
      selectedState: "vector-cuts-selected",
      contrastWithin: '[data-testid="cloning-dialog"]',
      facts: {
        fixture: "packages/formats/test/fixtures/annotated_preservation.gb",
        fixtureName: ANNOTATED_VECTOR_NAME,
        insertFixture: "tests/ove/fixtures/annotated_linear.gb",
        enzymes: ["HpyCH4V"],
        cutCount,
        cutPositions,
        renderedFeatureLabels: vectorFeatureLabels,
        featureNames: [...ANNOTATED_VECTOR_FEATURES],
        accessibleAnnotationNames: vectorAnnotationNames,
        overviewState: await dialog
          .getByTestId("cloning-reaction-overview")
          .getAttribute("data-state"),
        pendingReactionState: await pendingReaction.getAttribute("data-state"),
        vectorEndsText,
        sourceMap: await sourceMap.boundingBox(),
      },
    });

    await dialog.getByRole("tab", { name: "Fragment", exact: true }).click();
    await dialog.getByTestId("cloning-insert-add").click();
    await chooseInsertDocumentByName(dialog, fragmentName);
    const insertMap = dialog.getByTestId("cloning-fragment-workspace-canvas");
    await expect(insertMap).toBeVisible();
    await expect
      .poll(() =>
        dialog
          .getByTestId("cloning-quad-fragment-config")
          .evaluate((node) => node.scrollWidth - node.clientWidth),
      )
      .toBeLessThanOrEqual(1);
    const insertFeatureLabels = await visibleFeatureLabels(insertMap);
    expectPaintedFeatures(insertFeatureLabels, ANNOTATED_INSERT_FEATURES, "the insert map");
    const endsText = await dialog.getByTestId("cloning-insert-ends").innerText();
    await expectFragmentReactionFits(dialog);
    await captureState(session, {
      app,
      page,
      dialog,
      state: "restriction-annotated-fragment",
      label: "Restriction Fragment: annotated insert with its prepared ends",
      method: "restriction",
      selectedState: "fragment-document-selected",
      contrastWithin: '[data-testid="cloning-dialog"]',
      facts: {
        insertDocument: fragmentName,
        insertFixture: "tests/ove/fixtures/annotated_linear.gb",
        renderedFeatureLabels: insertFeatureLabels,
        featureNames: [...ANNOTATED_INSERT_FEATURES],
        fragmentMap: await insertMap.boundingBox(),
        endsText,
      },
    });

    await dialog.getByTestId("cloning-insert-first-cut").selectOption({ label: "HpyCH4V (97)" });
    await dialog.getByTestId("cloning-insert-second-cut").selectOption({ label: "HpyCH4V (148)" });
    await expect(dialog.getByTestId("cloning-insert-fragment-summary")).toContainText(
      "Prepared fragment: 51 bp",
    );
    const cutEndsText = await dialog.getByTestId("cloning-insert-ends").innerText();
    expect(cutEndsText).toContain("51 bp · forward · blunt → blunt");
    const cutFeatureLabels = await visibleFeatureLabels(insertMap);
    expectPaintedFeatures(cutFeatureLabels, ANNOTATED_INSERT_FEATURES, "the cut insert map");
    await captureState(session, {
      app,
      page,
      dialog,
      state: "fragment-restriction-cut",
      label:
        "Restriction Fragment: annotated source cut to the selected fragment with prepared ends",
      method: "restriction",
      selectedState: "fragment-cut-selected",
      contrastWithin: '[data-testid="cloning-dialog"]',
      facts: {
        insertDocument: fragmentName,
        insertFixture: "tests/ove/fixtures/annotated_linear.gb",
        enzymes: ["HpyCH4V"],
        firstCut: "HpyCH4V (97)",
        secondCut: "HpyCH4V (148)",
        fragmentSummary: (await dialog.getByTestId("cloning-insert-fragment-summary").innerText())
          .replace(/\s+/gu, " ")
          .trim(),
        endsText: cutEndsText,
        renderedFeatureLabels: cutFeatureLabels,
        featureNames: [...ANNOTATED_INSERT_FEATURES],
        fragmentMap: await insertMap.boundingBox(),
      },
    });

    // Restore the whole source so the existing Product capture key keeps its
    // original whole-document behavior.
    await dialog.getByTestId("cloning-insert-fragment").selectOption("");
    await expect(dialog.getByTestId("cloning-insert-ends")).toContainText(
      "240 bp · forward · blunt → blunt",
    );

    await dialog.getByRole("tab", { name: "Product", exact: true }).click();
    const panel = dialog.getByTestId("cloning-readiness");
    await expect(panel).toHaveAttribute("data-state", "ready");
    await expect(dialog.getByTestId("cloning-product-create")).toBeEnabled();
    const output = dialog.getByTestId("cloning-output");
    const productName = dialog.getByTestId("cloning-product-name");
    await expect(output).toContainText(fragmentName);
    const productNameValue = await productName.inputValue();
    expect(productNameValue).toContain(fragmentName);
    const productCanvas = dialog.getByTestId("cloning-product-workspace-canvas");
    await expect(productCanvas).toBeVisible();
    const insertLength = Number(/·\s*([\d,]+)\s+bp\s*·/u.exec(endsText)?.[1]?.replace(/,/gu, ""));
    expect(insertLength, "the insert line publishes the source length").toBe(240);
    const expectedProductLength =
      vectorLength - (Number(cutPositions[1]) - Number(cutPositions[0])) + insertLength;
    expect(expectedProductLength, "the declared cuts and insert determine the product length").toBe(
      429,
    );
    await expect(dialog.getByTestId("cloning-product-length")).toHaveText(
      `${expectedProductLength.toLocaleString("en-US")} bp`,
    );
    await expect(dialog.getByTestId("cloning-product-topology")).toHaveText("circular");
    await expect(dialog.getByTestId("cloning-product-summary")).toContainText(
      `${String(ANNOTATED_PRODUCT_FEATURES.length)} features kept`,
    );
    await expect(productCanvas).toHaveAttribute(
      "data-workspace-length",
      String(expectedProductLength),
    );
    await expect(productCanvas).toHaveAttribute("data-workspace-topology", "circular");
    await expect(productCanvas).toHaveAttribute(
      "data-feature-count",
      String(ANNOTATED_PRODUCT_FEATURES.length),
    );
    await expect(productCanvas).toHaveAttribute("data-marker-count", "2");
    const productFeatureLabels = await visibleFeatureLabels(productCanvas);
    expectPaintedFeatures(
      productFeatureLabels,
      ANNOTATED_PRODUCT_FEATURES,
      "the ready Product map",
    );
    const productAnnotationNames = (
      await dialog.getByTestId("cloning-product-annotations-item").allTextContents()
    ).map((text) => text.trim());
    expect(productAnnotationNames).toHaveLength(ANNOTATED_PRODUCT_FEATURES.length);
    expect(productAnnotationNames).toEqual(expect.arrayContaining([...ANNOTATED_PRODUCT_FEATURES]));
    await captureState(session, {
      app,
      page,
      dialog,
      state: "restriction-annotated-product",
      label: "Restriction Product: ready to create, exact payload with retained features",
      method: "restriction",
      selectedState: "product-ready",
      contrastWithin: '[data-testid="cloning-dialog"]',
      facts: {
        readiness: await panel.getAttribute("data-state"),
        readinessText: (await panel.innerText()).replace(/\s+/gu, " ").trim(),
        summary: (await dialog.getByTestId("cloning-product-summary").innerText())
          .replace(/\s+/gu, " ")
          .trim(),
        length: (await dialog.getByTestId("cloning-product-length").innerText()).trim(),
        topology: (await dialog.getByTestId("cloning-product-topology").innerText()).trim(),
        name: productNameValue,
        outputName: (await output.locator("dd").innerText()).trim(),
        vectorFixture: "packages/formats/test/fixtures/annotated_preservation.gb",
        insertFixture: "tests/ove/fixtures/annotated_linear.gb",
        cutPositions,
        expectedProductLength,
        renderedFeatureLabels: productFeatureLabels,
        featureNames: [...ANNOTATED_PRODUCT_FEATURES],
        accessibleAnnotationNames: productAnnotationNames,
      },
    });

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  } finally {
    rmSync(insertWorkspace, { recursive: true, force: true });
  }
}

/* ------------------------------------------------------------------------- *
 * Circular Gibson with a designed pair
 * ------------------------------------------------------------------------- */

async function gibsonFlow(
  page: Page,
  app: ElectronApplication,
  session: CaptureSession,
): Promise<void> {
  await ensureDocument(page, app, PUC19_FIXTURE, PUC19_NAME);
  const inserts = writeSingleInsertFixtures(createWorkspaceRoot());
  await ensureDocument(page, app, inserts.insertA, SINGLE_INSERT_A_NAME);
  await activateExact(page, PUC19_NAME);

  const dialog = await openGibsonAssembly(page);
  await dialog.getByTestId("assembly-gibson-enzyme").selectOption("SmaI");
  await expect(dialog.getByTestId("assembly-gibson-site")).toHaveValue(/^SmaI:/u);
  await captureState(session, {
    app,
    page,
    dialog,
    state: "gibson-vector",
    label: "Gibson Vector: annotated pUC19, blunt preparation site",
    method: "gibson",
    selectedState: "vector-site-selected",
    contrastWithin: '[data-testid="assembly-dialog"]',
    facts: {
      fixture: "tests/data/pUC19.gb",
      fixtureName: PUC19_NAME,
      enzyme: await dialog.getByTestId("assembly-gibson-enzyme").inputValue(),
      site: await dialog.getByTestId("assembly-gibson-site").inputValue(),
      knownVectorFeatures: ["source 1..2686"],
    },
  });

  await dialog.getByTestId("assembly-tab-fragments").click();
  if ((await dialog.getByTestId("assembly-row-source-0").count()) === 0) {
    await dialog.getByTestId("assembly-add-document").click();
  }
  await chooseRowSource(dialog, 0, SINGLE_INSERT_A_NAME);
  await dialog.getByTestId("assembly-row-template-0").check();
  await expect(dialog.getByTestId("assembly-row-facts-0")).toContainText("300 bp");
  await captureState(session, {
    app,
    page,
    dialog,
    state: "gibson-fragment",
    label: "Gibson Fragment: annotated insert source in its editor",
    method: "gibson",
    selectedState: "fragment-source-selected",
    contrastWithin: '[data-testid="assembly-dialog"]',
    facts: {
      fixtureName: SINGLE_INSERT_A_NAME,
      knownInsertFeatures: ["SLOT_INS_A 21..120"],
      rowFacts: (await dialog.getByTestId("assembly-row-facts-0").innerText())
        .replace(/\s+/gu, " ")
        .trim(),
    },
  });

  // The Product step before any pair is designed is the committed pending
  // state: the planning schematic and idle product region, not a fabricated
  // product map and not the refused state.
  await dialog.getByTestId("assembly-tab-product").click();
  await expect(dialog.getByTestId("assembly-readiness-product")).toBeVisible();
  await expectPendingPlanFits(dialog);
  await captureState(session, {
    app,
    page,
    dialog,
    state: "gibson-product-pending",
    label: "Gibson Product pending: planned parts and joins before primer design",
    method: "gibson",
    selectedState: "product-pending",
    contrastWithin: '[data-testid="assembly-dialog"]',
    facts: {
      readiness: await readiness(dialog),
      idle: await optionalText(dialog.getByTestId("assembly-product-idle")),
      previewIdle: await optionalText(dialog.getByTestId("assembly-product-preview-idle")),
      planningPieces: await dialog.locator('[data-testid^="assembly-planning-piece-"]').count(),
      planningJoins: await dialog.locator('[data-testid^="assembly-planning-join-"]').count(),
      planningFreeEnds: await dialog
        .locator('[data-testid^="assembly-planning-free-end-"]')
        .count(),
      chooseEnabled: await dialog.getByTestId("assembly-gibson-choose-primers").isEnabled(),
    },
  });

  const primerDialog = await openPrimerDesign(page, dialog);
  await captureState(session, {
    app,
    page,
    dialog: primerDialog,
    state: "primer-design-v1",
    label: "Overlapping primer design dialog: truthful v1 per-primer-arm overlap",
    method: "gibson",
    selectedState: "primer-design-open",
    contrastWithin: '[data-testid="assembly-primer-dialog"]',
    facts: {
      regions: (await primerDialog.getByTestId("assembly-gibson-regions").innerText())
        .replace(/\s+/gu, " ")
        .trim(),
      regionRows: await primerDialog.getByTestId("assembly-gibson-regions").locator("li").count(),
      targetTm: await primerDialog.getByTestId("assembly-primer-target-tm").inputValue(),
      fixedOverlapSelected: await primerDialog
        .getByTestId("assembly-primer-overlap-40")
        .isChecked(),
      fixedLength: await primerDialog
        .getByTestId("assembly-primer-overlap-fixed-length")
        .inputValue(),
      semantics: (await primerDialog.getByTestId("assembly-primer-overlap-semantics").innerText())
        .replace(/\s+/gu, " ")
        .trim(),
      request: await optionalText(primerDialog.getByTestId("assembly-primer-overlap-request")),
      advancedPresent: (await primerDialog.getByTestId("assembly-primer-advanced").count()) > 0,
      chooseEnabled: await primerDialog.getByTestId("assembly-primer-choose").isEnabled(),
    },
  });
  await primerDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(primerDialog).toHaveCount(0);

  const primerOutcome = await choosePrimers(page, dialog);
  expect(primerOutcome.ok, "the circular insert pair designs").toBe(true);
  await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
  // The Fragment step's editable pair is the committed workbench: both rows,
  // their oligos, footprints and native region disclosures.
  await dialog.getByTestId("assembly-tab-fragments").click();
  await expect(dialog.getByTestId("assembly-primer-name-0")).toBeVisible();
  await expect(dialog.getByTestId("assembly-primer-name-1")).toBeVisible();
  const workbench = dialog.getByTestId("assembly-quad-fragments-schematic");
  if (session.viewport.width >= 1280) {
    await expect(dialog.getByTestId("assembly-primer-name-0")).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByTestId("assembly-primer-name-1")).toBeInViewport({ ratio: 1 });
  }
  await captureState(session, {
    app,
    page,
    dialog,
    state: "primer-workbench",
    label: "Fragment primer workbench: both editable designed rows",
    method: "gibson",
    selectedState: "designed-pair-rows",
    contrastWithin: '[data-testid="assembly-quad-fragments-schematic"]',
    facts: {
      forwardName: await dialog.getByTestId("assembly-primer-name-0").inputValue(),
      reverseName: await dialog.getByTestId("assembly-primer-name-1").inputValue(),
      forwardSequence: await dialog.getByTestId("assembly-primer-sequence-0").inputValue(),
      reverseSequence: await dialog.getByTestId("assembly-primer-sequence-1").inputValue(),
      footprints: await dialog.locator('[data-testid^="assembly-primer-footprint-0-"]').count(),
      regionsDisclosures: await dialog
        .locator('[data-testid^="assembly-primer-regions-0-"]')
        .count(),
      regionsOpen: await dialog
        .locator('[data-testid^="assembly-primer-regions-0-"][open]')
        .count(),
      amplicon: await optionalText(dialog.getByTestId("assembly-row-amplicon-0")),
      summary: await optionalText(dialog.getByTestId("assembly-row-primers-summary-0")),
      copyButtons: await workbench.getByRole("button", { name: /^Copy/iu }).count(),
      inspectButtons: await workbench.getByRole("button", { name: /^Inspect/iu }).count(),
    },
  });
  await dialog.getByTestId("assembly-tab-product").click();
  const choose = dialog.getByTestId("assembly-product-select-0");
  if ((await choose.count()) > 0 && !(await choose.isChecked())) await choose.check();
  await expect(dialog.getByTestId("assembly-product-inspector-map")).toBeVisible();
  await captureState(session, {
    app,
    page,
    dialog,
    state: "gibson-product-overview",
    label: "Gibson Product: selected ready candidate map and junction overview",
    method: "gibson",
    selectedState: "product-selected",
    contrastWithin: '[data-testid="assembly-dialog"]',
    facts: {
      summary: (await dialog.getByTestId("assembly-products-summary").innerText())
        .replace(/\s+/gu, " ")
        .trim(),
      readiness: await readiness(dialog),
      junctions: await dialog.getByTestId("assembly-junctions").getAttribute("data-junction-count"),
      productLength: await dialog.getByTestId("assembly-product-length").innerText(),
      productTopology: await optionalText(dialog.getByTestId("assembly-product-topology-0")),
    },
  });

  await dialog.getByTestId("assembly-product-inspector-tab-sequence").click();
  await expect(dialog.getByTestId("assembly-product-inspector-sequence")).toBeVisible();
  await captureState(session, {
    app,
    page,
    dialog,
    state: "gibson-product-sequence",
    label: "Gibson Product Sequence: exact payload with features and primers",
    method: "gibson",
    selectedState: "inspector-sequence",
    contrastWithin: '[data-testid="assembly-product-inspector-sequence"]',
    facts: {
      payloadBases: (await dialog.getByTestId("assembly-product-inspector-sequence").innerText())
        .replace(/\s+/gu, " ")
        .trim()
        .slice(0, 180),
      primerRows: await dialog
        .locator('[data-testid^="assembly-product-inspector-primer-"]')
        .count(),
      featureRows: await dialog
        .locator('[data-testid^="assembly-product-inspector-feature-"]')
        .count(),
    },
  });

  // Return from an actual inspection. Unlike the initial Product overview,
  // this state has a selected join and focus on its original row.
  await dialog.getByTestId("assembly-product-inspector-tab-map").click();
  await expect(dialog.getByTestId("assembly-product-inspector-map")).toBeVisible();
  const opener = dialog.getByTestId("assembly-junction-select-0");
  await opener.click();
  await dialog.getByTestId("assembly-junction-back").click();
  await expect(opener).toBeFocused();
  await expect(opener).toHaveAttribute("aria-current", "true");
  await expect(dialog.getByTestId("assembly-junction-detail")).toHaveCount(0);
  await captureState(session, {
    app,
    page,
    dialog,
    state: "gibson-junction-overview",
    label: "Gibson Junction overview: every join with sources and overlap",
    method: "gibson",
    selectedState: "map-overview-after-back",
    contrastWithin: '[data-testid="assembly-junctions"]',
    facts: {
      selectedJoin: await opener.getAttribute("data-testid"),
      junctionCount: await dialog
        .getByTestId("assembly-junctions")
        .getAttribute("data-junction-count"),
      junctionRows: await dialog.locator('[data-testid^="assembly-junction-select-"]').count(),
    },
  });

  assertDistinctOverview(session);
  await opener.click();
  const detail = dialog.getByTestId("assembly-junction-detail");
  await expect(detail).toBeVisible();
  await captureState(session, {
    app,
    page,
    dialog,
    state: "gibson-junction-detail",
    label: "Gibson Junction detail: window map, annotated sequence and meeting items",
    method: "gibson",
    selectedState: "junction-detail",
    contrastWithin: '[data-testid="assembly-junction-detail"]',
    facts: {
      heading: (await dialog.getByTestId("assembly-junction-detail-heading").innerText()).trim(),
      window: (await dialog.getByTestId("assembly-junction-window-0").innerText())
        .replace(/\s+/gu, " ")
        .trim(),
      shared: (await dialog.getByTestId("assembly-junction-shared-0").innerText())
        .replace(/\s+/gu, " ")
        .trim(),
      primerItems: await dialog.locator('[data-testid="assembly-junction-primers-0"] li').count(),
      featureItems: await dialog.locator('[data-testid="assembly-junction-features-0"] li').count(),
      evidenceToggle: await dialog.getByText(/join evidence/iu).count(),
    },
  });

  await dialog.getByTestId("assembly-junction-focus-sequence").click();
  await expect(dialog.getByTestId("assembly-product-inspector-sequence")).toBeVisible();
  await captureState(session, {
    app,
    page,
    dialog,
    state: "gibson-junction-focus",
    label: "Gibson Focus sequence: main inspector centred on the selected junction",
    method: "gibson",
    selectedState: "junction-focused-sequence",
    contrastWithin: '[data-testid="assembly-product-inspector-sequence"]',
    facts: {
      heading: (await dialog.getByTestId("assembly-junction-detail-heading").innerText()).trim(),
      selection: (await dialog.getByTestId("assembly-product-inspector-selection").innerText())
        .replace(/\s+/gu, " ")
        .trim(),
    },
  });

  // The accessible map legend is the implemented navigation to a junction when
  // the passive OVE surface has no stable marker gesture. Capture that detail
  // path separately from the summary-row path above.
  await dialog.getByTestId("assembly-junction-back").click();
  await expect(dialog.getByTestId("assembly-junction-detail")).toHaveCount(0);
  await dialog.getByTestId("assembly-product-inspector-tab-map").click();
  const legendOpener = dialog.getByTestId("assembly-product-preview-junction-open-0");
  await expect(legendOpener).toBeVisible();
  await legendOpener.click();
  await expect(dialog.getByTestId("assembly-junction-detail")).toBeVisible();
  await captureState(session, {
    app,
    page,
    dialog,
    state: "gibson-junction-legend",
    label: "Gibson Junction detail opened from the accessible map legend",
    method: "gibson",
    selectedState: "junction-detail-from-map-legend",
    contrastWithin: '[data-testid="assembly-junction-detail"]',
    facts: {
      opener: "assembly-product-preview-junction-open-0",
      heading: (await dialog.getByTestId("assembly-junction-detail-heading").innerText()).trim(),
      junctionIndex: await dialog
        .getByTestId("assembly-junction-detail")
        .getAttribute("data-junction-index"),
      legendButtons: await dialog
        .locator('[data-testid^="assembly-product-preview-junction-open-"]')
        .count(),
    },
  });
  await dialog.getByTestId("assembly-junction-back").click();
  await expect(dialog.getByTestId("assembly-junction-detail")).toHaveCount(0);
  expect(
    await page.evaluate(() => document.activeElement?.getAttribute("data-testid") ?? null),
    "Back returns focus to the legend action that opened the detail",
  ).toBe("assembly-product-preview-junction-open-0");

  await closeDialog(page, dialog);
}

/* ------------------------------------------------------------------------- *
 * Annotated two-part linear terminal-homology journey
 * ------------------------------------------------------------------------- */

async function linearFlow(
  page: Page,
  app: ElectronApplication,
  session: CaptureSession,
): Promise<void> {
  const fixtures = writeTwoPartFixtures(createWorkspaceRoot());
  await ensureDocument(page, app, fixtures.vector, VECTOR_NAME);
  await ensureDocument(page, app, fixtures.insert, INSERT_NAME);
  await activateExact(page, VECTOR_NAME);

  const dialog = await openGibsonAssembly(page);
  await chooseTopology(dialog, "linear");
  await captureState(session, {
    app,
    page,
    dialog,
    state: "linear-vector",
    label: "Linear Gibson Vector: direct annotated vector, declared linear",
    method: "gibson-linear-terminal-homology",
    selectedState: "vector-declared-linear",
    contrastWithin: '[data-testid="assembly-dialog"]',
    facts: {
      fixtureNames: [VECTOR_NAME, INSERT_NAME],
      knownVectorFeatures: ["VEC_HEAD", "VEC_CORE", "VEC_TAIL"],
      topology: await readTopology(dialog),
    },
  });

  await dialog.getByTestId("assembly-tab-fragments").click();
  await chooseRowSource(dialog, 0, INSERT_NAME);
  await selectRowFeature(
    dialog,
    0,
    WINDOW_FEATURE,
    `residues ${String(INSERT_SPAN.start + 1)}\u2013${String(INSERT_SPAN.end)}`,
  );
  await captureState(session, {
    app,
    page,
    dialog,
    state: "linear-fragment",
    label: "Linear Gibson Fragment: annotated selected interval before design",
    method: "gibson-linear-terminal-homology",
    selectedState: "fragment-region-before-design",
    contrastWithin: '[data-testid="assembly-dialog"]',
    facts: {
      knownInsertFeatures: ["INS_OUTSIDE", "INS_EDGE", "INS_REGION", "INS_INSIDE"],
      selectedResidues: `residues ${String(INSERT_SPAN.start + 1)}\u2013${String(INSERT_SPAN.end)}`,
      rowFacts: (await dialog.getByTestId("assembly-row-facts-0").innerText())
        .replace(/\s+/gu, " ")
        .trim(),
    },
  });

  const primerOutcome = await choosePrimers(page, dialog);
  expect(primerOutcome.ok, "the linear insert pair designs").toBe(true);
  const science = await waitForScience(dialog);
  expect(science.outcome, `the two annotated linear parts yield a product: ${science.text}`).toBe(
    "product",
  );
  if (CAPTURE_TARGET === undefined || CAPTURE_TARGET.state === "primer-binding-inspector") {
    await captureBindingInspector(session, app, page, dialog);
  }
  const choose = dialog.getByTestId("assembly-product-select-0");
  if ((await choose.count()) > 0 && !(await choose.isChecked())) await choose.check();
  await expect(dialog.getByTestId("assembly-product-inspector-map")).toBeVisible();
  await captureState(session, {
    app,
    page,
    dialog,
    state: "linear-product",
    label: "Linear Gibson Product: one internal junction, two free ends",
    method: "gibson-linear-terminal-homology",
    selectedState: "product-selected",
    contrastWithin: '[data-testid="assembly-dialog"]',
    facts: {
      summary: (await dialog.getByTestId("assembly-products-summary").innerText())
        .replace(/\s+/gu, " ")
        .trim(),
      readiness: await readiness(dialog),
      junctionCount: await dialog
        .getByTestId("assembly-junctions")
        .getAttribute("data-junction-count"),
      productLength: await dialog.getByTestId("assembly-product-length").innerText(),
      productTopology: await optionalText(dialog.getByTestId("assembly-product-topology-0")),
    },
  });

  await dialog.getByTestId("assembly-junction-select-0").click();
  await expect(dialog.getByTestId("assembly-junction-detail")).toBeVisible();
  await captureState(session, {
    app,
    page,
    dialog,
    state: "linear-junction-detail",
    label: "Linear Gibson junction detail: exact terminal match window",
    method: "gibson-linear-terminal-homology",
    selectedState: "junction-detail",
    contrastWithin: '[data-testid="assembly-junction-detail"]',
    facts: {
      heading: (await dialog.getByTestId("assembly-junction-detail-heading").innerText()).trim(),
      window: (await dialog.getByTestId("assembly-junction-window-0").innerText())
        .replace(/\s+/gu, " ")
        .trim(),
      shared: (await dialog.getByTestId("assembly-junction-shared-0").innerText())
        .replace(/\s+/gu, " ")
        .trim(),
      evidenceToggle: await dialog.getByText(/join evidence/iu).count(),
    },
  });

  await closeDialog(page, dialog);
}

/* ------------------------------------------------------------------------- *
 * Ordered multi-fragment editor (compact fold)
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

function insertResidues(insert: (typeof MULTI_INSERTS)[number]): string {
  return `${insert.left}${insert.cds}${insert.right}`;
}

// Reason: the ordered multi-fragment fixture is the reviewed synthetic DNA
// already pinned by the wave-acceptance spec; it is reused verbatim so the
// capture never introduces a biological design.

function genbank(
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
    "DEFINITION  CU11 multi-fragment representative capture fixture.",
    "FEATURES             Location/Qualifiers",
    ...featureLines,
    "ORIGIN",
    ...origin,
    "//",
    "",
  ].join("\n");
}

interface CompactProductScrollState {
  readonly windowY: number;
  readonly documentTop: number;
  readonly dialog: number;
  readonly body: number | null;
  readonly inspector: number | null;
  readonly cells: readonly {
    readonly id: string;
    readonly top: number;
    readonly left: number;
  }[];
}

/** Read or establish the intended initial compact Product scroll state. */
async function compactProductScrollState(
  dialog: Locator,
  reset = false,
): Promise<CompactProductScrollState> {
  return dialog.evaluate((root, shouldReset) => {
    const zero = (element: HTMLElement | null): void => {
      if (shouldReset && element !== null) {
        element.scrollTop = 0;
        element.scrollLeft = 0;
      }
    };
    const dialogElement = root as HTMLElement;
    zero(dialogElement);
    const body = root.querySelector<HTMLElement>(".modal__body");
    zero(body);
    const inspector = root.querySelector<HTMLElement>(".product-inspector");
    zero(inspector);
    const cells = [...root.querySelectorAll<HTMLElement>("[data-quadrant]")];
    for (const cell of cells) zero(cell);
    if (shouldReset) window.scrollTo(0, 0);
    const scrolling = document.scrollingElement ?? document.documentElement;
    return {
      windowY: window.scrollY,
      documentTop: scrolling.scrollTop,
      dialog: dialogElement.scrollTop,
      body: body?.scrollTop ?? null,
      inspector: inspector?.scrollTop ?? null,
      cells: cells.map((cell) => ({
        id: cell.dataset["testid"] ?? cell.dataset["quadrant"] ?? "cell",
        top: cell.scrollTop,
        left: cell.scrollLeft,
      })),
    };
  }, reset);
}

// eslint-disable-next-line complexity, sonarjs/cognitive-complexity -- one flow records the existing editor state, then extends it to the Product state
async function multiFlow(
  page: Page,
  app: ElectronApplication,
  session: CaptureSession,
  viewport: Viewport,
): Promise<void> {
  const root = createWorkspaceRoot();
  const vector = path.join(root, "multi-vector.gb");
  writeFileSync(
    vector,
    genbank("MULTI_VEC", "circular", MULTI_VECTOR, [
      { type: "misc_feature", start: 1, end: 20, label: "VEC_MARKER" },
    ]),
    "utf8",
  );
  const inserts = MULTI_INSERTS.map((insert) => {
    const target = path.join(root, `${insert.name.toLowerCase()}.gb`);
    writeFileSync(
      target,
      genbank(insert.name, "linear", insertResidues(insert), [
        { type: "misc_feature", start: 1, end: 10, label: `${insert.name}_FLANK` },
        { type: "CDS", start: 21, end: 80, label: insert.feature },
      ]),
      "utf8",
    );
    return target;
  });

  await ensureDocument(page, app, vector, "MULTI_VEC");
  for (const target of inserts) {
    await ensureDocument(page, app, target, path.basename(target, ".gb").toUpperCase());
  }
  await activateExact(page, "MULTI_VEC");
  const dialog = await openGibsonAssembly(page, "Insert Multiple Fragments…");
  await expect(dialog.getByTestId("assembly-tab-fragments")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(dialog.getByTestId("assembly-fragments-count")).toContainText("2 fragments");

  // Preserve the two-row editor state: configure the first two rows only.
  const initialInserts = MULTI_INSERTS.slice(0, 2);
  for (const [index, insert] of initialInserts.entries()) {
    await dialog.getByTestId(`assembly-row-activate-${String(index)}`).click();
    await dialog
      .getByTestId(`assembly-row-source-${String(index)}`)
      .selectOption(
        await optionValueFor(dialog, `assembly-row-source-${String(index)}`, insert.name),
      );
    const workspace = dialog.getByTestId("assembly-fragment-workspace");
    await expect(workspace).toHaveAttribute("data-document-id", /.+/u);
    await workspace.getByText(insert.feature).filter({ visible: true }).first().click();
    await expect(dialog.getByTestId(`assembly-row-region-${String(index)}`)).toHaveValue(
      "selection",
    );
  }

  // The compact review defect was the active editor starting below the fold.
  // Reveal the second row after both are populated so the capture exercises the
  // selection-to-editor path at the measured viewport.
  const active = viewport.width <= 960 ? 1 : 0;
  await dialog.getByTestId(`assembly-row-activate-${String(active)}`).click();
  await expect(dialog.getByTestId(`assembly-row-activate-${String(active)}`)).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(dialog.getByTestId("assembly-fragment-inspector")).toBeVisible();
  await captureState(session, {
    app,
    page,
    dialog,
    state: "multi-fragment-active",
    label: "Ordered multi-fragment editor with the active occurrence in view",
    method: "gibson-multi",
    selectedState: `active-row-${String(active)}`,
    contrastWithin: '[data-testid="assembly-dialog"]',
    facts: {
      activeRow: active,
      sources: initialInserts.map((insert) => insert.name),
      activeSourceFit: await recordControlFit(
        page,
        dialog.getByTestId(`assembly-row-source-${String(active)}`),
        "active fragment source",
      ),
      createFit: await recordControlFit(
        page,
        dialog.getByTestId("assembly-product-create"),
        "creation action",
      ),
    },
  });

  // A targeted capture of the existing editor state stops here rather than
  // entering the Product setup; the default matrix run still captures both
  // the old editor state and the new three-fragment Product state.
  if (
    CAPTURE_TARGET !== undefined &&
    CAPTURE_TARGET.state !== "multi-fragment-product" &&
    CAPTURE_TARGET.state !== THREE_ROW_ACTIVE_STATE
  ) {
    await closeDialog(page, dialog);
    return;
  }

  // Extend the same editor to the accepted three-ordered-fragment journey:
  // add C, move it up to the middle, reverse it, then design one pair per row
  // and capture the actual selected ready Product (not the editor).
  await dialog.getByTestId("assembly-fragments-more").click();
  await expect(dialog.getByTestId("assembly-fragment-list-row-2")).toBeVisible();
  const third = MULTI_INSERTS[2]!;
  await dialog.getByTestId("assembly-row-activate-2").click();
  await dialog
    .getByTestId("assembly-row-source-2")
    .selectOption(await optionValueFor(dialog, "assembly-row-source-2", third.name));
  const thirdWorkspace = dialog.getByTestId("assembly-fragment-workspace");
  await expect(thirdWorkspace).toHaveAttribute("data-document-id", /.+/u);
  await thirdWorkspace.getByText(third.feature).filter({ visible: true }).first().click();
  await expect(dialog.getByTestId("assembly-row-region-2")).toHaveValue("selection");

  // Supplemental targeted evidence: the existing three-row editor is the
  // correct ordered editor, while the two-row matrix state is a documented
  // fixture mismatch. Capture the active three-row state through this existing
  // opt-in port without changing the matrix or adding fixture data.
  if (CAPTURE_TARGET?.state === THREE_ROW_ACTIVE_STATE) {
    await dialog.getByTestId("assembly-row-activate-1").click();
    await expect(dialog.getByTestId("assembly-row-activate-1")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await captureState(session, {
      app,
      page,
      dialog,
      state: THREE_ROW_ACTIVE_STATE,
      label: "Ordered three-fragment editor with the active occurrence in view",
      method: "gibson-multi",
      selectedState: "three-row-active-row-1",
      contrastWithin: '[data-testid="assembly-dialog"]',
      facts: {
        activeRow: 1,
        sources: MULTI_INSERTS.map((insert) => insert.name),
        rowOrder: await dialog
          .getByTestId("assembly-fragment-list")
          .locator("button")
          .evaluateAll((buttons) => buttons.map((button) => (button.textContent ?? "").trim())),
        activeSourceFit: await recordControlFit(
          page,
          dialog.getByTestId("assembly-row-source-1"),
          "active fragment source",
        ),
        previewLabel: (
          await dialog
            .getByTestId("assembly-row-preview-1")
            .locator(".static-map-preview__label")
            .innerText()
        ).replace(/\s+/gu, " "),
      },
    });
    await closeDialog(page, dialog);
    return;
  }

  await dialog.getByTestId("assembly-row-activate-2").click();
  await dialog.getByTestId("assembly-row-up-2").click();
  await dialog.getByTestId("assembly-row-activate-1").click();
  await dialog.getByTestId("assembly-row-reverse-1").click();

  const rowOrder: string[] = [];
  const rowOrientations: string[] = [];
  for (const index of [0, 1, 2]) {
    await dialog.getByTestId(`assembly-row-activate-${String(index)}`).click();
    await expect(dialog.getByTestId(`assembly-row-activate-${String(index)}`)).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    rowOrder.push(await dialog.getByTestId(`assembly-row-name-${String(index)}`).inputValue());
    // UI contract, Fragment: the arrow group now owns the displayed sign.
    rowOrientations.push(
      (await dialog
        .getByTestId(`assembly-row-orientation-${String(index)}`)
        .getAttribute("data-orientation")) ?? "",
    );
    await dialog.getByTestId(`assembly-row-template-${String(index)}`).check();
  }
  expect(rowOrder).toEqual(["MULTI_A", "MULTI_C", "MULTI_B"]);
  expect(rowOrientations).toEqual(["+", "-", "+"]);
  await expect(dialog.getByTestId("assembly-fragments-count")).toContainText("3 fragments");

  const primerOutcome = await choosePrimers(page, dialog);
  expect(
    primerOutcome.ok,
    primerOutcome.ok ? "" : `${primerOutcome.code}: ${primerOutcome.text}`,
  ).toBe(true);
  if (!primerOutcome.ok) return;
  const science = await waitForScience(dialog);
  expect(science.outcome, `the three ordered fragments yield a product: ${science.text}`).toBe(
    "product",
  );
  if (science.outcome !== "product") return;

  await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
  // Product contract: selection is automatic and there is no false choice.
  const productRow = dialog.getByTestId("assembly-product-row-0");
  await expect(productRow).toHaveAttribute("data-selected", "true");
  await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
  await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText("380 bp");
  await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
  const composition = (
    await dialog.getByTestId("assembly-product-composition-0").innerText()
  ).trim();
  expect(composition).toBe(
    "MULTI_VEC (forward) then MULTI_A (forward) then MULTI_C (forward) then MULTI_B (forward)",
  );
  await expect(dialog.getByTestId("assembly-junctions")).toHaveAttribute(
    "data-junction-count",
    "4",
  );
  const junctionRows = dialog.locator('[data-testid^="assembly-junction-select-"]');
  await expect(junctionRows).toHaveCount(4);
  await expect(dialog.getByTestId("assembly-junction-0")).toContainText(
    "Junction 1 at 201 (circular offset +200)",
  );
  await expect(dialog.getByTestId("assembly-junction-1")).toContainText(
    "Junction 2 at 301 (circular offset +300)",
  );
  await expect(dialog.getByTestId("assembly-junction-2")).toContainText(
    "Junction 3 at 361 (circular offset +360)",
  );
  await expect(dialog.getByTestId("assembly-junction-3")).toContainText(
    "Junction 4 at 1 (circular offset +0)",
  );
  await expect(dialog.getByTestId("assembly-junction-0")).toContainText(
    "MULTI_VEC (forward) → MULTI_A (forward)",
  );
  await expect(dialog.getByTestId("assembly-junction-1")).toContainText(
    "MULTI_A (forward) → MULTI_C (forward)",
  );
  await expect(dialog.getByTestId("assembly-junction-3")).toContainText(
    "MULTI_B (forward) → MULTI_VEC (forward)",
  );
  for (const [index, length] of [40, 80, 80, 40].entries()) {
    await expect(dialog.getByTestId(`assembly-junction-overlap-${String(index)}`)).toContainText(
      `${String(length)} bp homology · Tm`,
    );
  }
  await expect(dialog.locator('[data-testid^="assembly-junction-chip-"]')).toHaveCount(4);
  const productCanvas = dialog.getByTestId("assembly-product-preview-canvas");
  await expect(productCanvas).toBeVisible();
  await expect(productCanvas).toHaveAttribute("data-product-length", "380");
  await expect(productCanvas).toHaveAttribute("data-topology", "circular");
  await expect(productCanvas).toHaveAttribute("data-junction-count", "4");
  await expect(productCanvas).toHaveAttribute("data-feature-count", "4");
  await expect(productCanvas).toHaveAttribute("data-primer-count", "6");

  // The compact Product capture is the initial state of the one body scroll
  // surface: explicitly establish it before any measurement, then prove the
  // control-fit and capture measurements do not move it.
  const compactInitialState =
    viewport.width <= 960 ? await compactProductScrollState(dialog, true) : null;
  if (compactInitialState !== null) {
    expect(compactInitialState.windowY, "compact Product window starts at the top").toBe(0);
    expect(compactInitialState.documentTop, "compact Product document starts at the top").toBe(0);
    expect(compactInitialState.dialog, "compact Product dialog starts at its top").toBe(0);
    expect(
      compactInitialState.body,
      "compact Product opens at the top of its single body scroll surface",
    ).toBe(0);
    expect(compactInitialState.inspector, "compact Product map starts at its top").toBe(0);
    for (const cell of compactInitialState.cells) {
      expect(cell.top, `${cell.id} compact cell starts at its top`).toBe(0);
      expect(cell.left, `${cell.id} compact cell starts at its left`).toBe(0);
    }
  }

  const controlFits = {
    summary: await recordControlFit(
      page,
      dialog.getByTestId("assembly-products-summary"),
      "product summary",
    ),
    selectedLength: await recordControlFit(
      page,
      dialog.getByTestId("assembly-product-length-0"),
      "selected product length",
    ),
    composition: await recordControlFit(
      page,
      dialog.getByTestId("assembly-product-composition-0"),
      "product composition",
    ),
    map: await recordControlFit(page, productCanvas, "product map"),
    lastJunctionChip: await recordControlFit(
      page,
      dialog.getByTestId("assembly-junction-chip-3"),
      "last junction chip",
    ),
    lastJunctionRow: await recordControlFit(
      page,
      dialog.getByTestId("assembly-junction-select-3"),
      "last junction row",
    ),
    create: await recordControlFit(
      page,
      dialog.getByTestId("assembly-product-create"),
      "create product action",
    ),
  };
  await expect(productCanvas).toBeVisible();
  if (compactInitialState !== null) {
    expect(
      await compactProductScrollState(dialog),
      "control-fit measurement leaves the compact initial scroll state unchanged",
    ).toEqual(compactInitialState);
  }

  const junctions = (await junctionRows.allInnerTexts())
    .map((text) => text.replace(/\s+/gu, " ").trim())
    .filter((text) => text.length > 0);
  const overlaps = await dialog
    .locator('[data-testid^="assembly-junction-overlap-"]')
    .allInnerTexts();
  await captureState(session, {
    app,
    page,
    dialog,
    state: "multi-fragment-product",
    label: "Multi-fragment Product: three ordered parts, actual joins and selected create payload",
    method: "gibson-multi",
    selectedState: "product-selected",
    contrastWithin: '[data-testid="assembly-dialog"]',
    facts: {
      selectedProduct: (await productRow.getAttribute("data-selected")) === "true",
      summary: (await dialog.getByTestId("assembly-products-summary").innerText())
        .replace(/\s+/gu, " ")
        .trim(),
      length: (await dialog.getByTestId("assembly-product-length-0").innerText()).trim(),
      topology: (await dialog.getByTestId("assembly-product-topology-0").innerText()).trim(),
      composition,
      rowOrder,
      rowOrientations,
      junctionCount: await dialog
        .getByTestId("assembly-junctions")
        .getAttribute("data-junction-count"),
      junctions,
      overlaps: overlaps.map((text) => text.replace(/\s+/gu, " ").trim()),
      junctionChips: await dialog.locator('[data-testid^="assembly-junction-chip-"]').count(),
      preview: {
        length: await productCanvas.getAttribute("data-product-length"),
        topology: await productCanvas.getAttribute("data-topology"),
        junctionCount: await productCanvas.getAttribute("data-junction-count"),
        featureCount: await productCanvas.getAttribute("data-feature-count"),
        primerCount: await productCanvas.getAttribute("data-primer-count"),
      },
      controlFits,
    },
  });
  if (compactInitialState !== null) {
    expect(
      await compactProductScrollState(dialog),
      "capture measurement leaves the compact initial scroll state unchanged",
    ).toEqual(compactInitialState);
  }
  await closeDialog(page, dialog);
}

/* ------------------------------------------------------------------------- *
 * Standalone primer binding inspector (document primer)
 * ------------------------------------------------------------------------- */

/**
 * The binding inspector as this head offers it: the PrimerEditDialog's
 * template-context preview for a real document primer.
 *
 * The primer sequence is read out of the Tools "Design PCR Primers" result for
 * the active document, so the harness never invents an oligo. The design dialog
 * is closed without adding anything, and the Add Primer dialog is closed without
 * submitting; the document revision and primer count must be unchanged. The
 * approved reference draws a separate inspector page and an unpaired 5' tail;
 * this capture is the implemented in-dialog preview for an untailed primer.
 */
async function primerInspectorFlow(
  page: Page,
  app: ElectronApplication,
  session: CaptureSession,
): Promise<void> {
  await ensureDocument(page, app, PUC19_FIXTURE, PUC19_NAME);
  const revisionBefore = await optionalText(page.getByTestId("info-document-revision"));
  const primersBefore = await optionalText(page.getByTestId("info-document-primers"));
  expect(revisionBefore, "the active document publishes its revision").not.toBeNull();
  expect(primersBefore, "the active document publishes its primer count").not.toBeNull();

  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  await page
    .getByRole("menu", { name: "Edit menu" })
    .getByRole("menuitem", { name: "Select All", exact: true })
    .click();
  await expect(page.getByTestId("info-selection-length")).not.toHaveText("0");

  await page.getByRole("menuitem", { name: "Tools", exact: true }).click();
  const designItem = page
    .getByRole("menu", { name: "Tools menu" })
    .getByRole("menuitem", { name: "Design PCR Primers…", exact: true });
  await expect(designItem).toHaveAttribute("data-availability", "available");
  await designItem.click();
  const design = page.getByTestId("primer-design-dialog");
  await expect(design).toBeVisible();
  await expect
    .poll(
      async () =>
        (await design.getByTestId("primer-design-forward-sequence").count()) +
        (await design.getByTestId("primer-design-error").count()),
    )
    .toBeGreaterThan(0);
  const designError = await optionalText(design.getByTestId("primer-design-error"));
  expect(designError, "the Tools primer design over the selected molecule returns a pair").toBe(
    null,
  );
  const primerSequence = (
    await design.getByTestId("primer-design-forward-sequence").innerText()
  ).trim();
  expect(primerSequence, "the derived primer sequence is DNA").toMatch(/^[ACGT]+$/u);
  await design.getByRole("button", { name: "Close", exact: true }).first().click();
  await expect(design).toHaveCount(0);

  await page.keyboard.press("Control+r");
  const editor = page.getByTestId("primer-edit-dialog");
  await expect(editor).toBeVisible();
  await dismissSelectionPrompt(page);
  await editor.getByTestId("primer-identity-name").fill("CU11 binding probe");
  await editor.getByTestId("primer-sequence-input").fill(primerSequence);
  await dismissSelectionPrompt(page);
  await expect(editor.getByTestId("primer-science-site-count")).toHaveText(/exact site/u);
  await expect(editor.getByTestId("primer-hybridization-preview-window")).toBeVisible();
  await expect(page.getByTestId("primer-from-selection-dialog")).toHaveCount(0);
  const preview = editor.getByTestId("primer-hybridization-preview-window");
  await captureState(session, {
    app,
    page,
    dialog: editor,
    state: "standalone-primer-binding",
    label: "Primer binding inspector: template context for a real document primer",
    method: "primer-edit",
    selectedState: "binding-preview",
    contrastWithin: '[data-testid="primer-edit-dialog"]',
    facts: {
      document: PUC19_NAME,
      primerSequence,
      siteCount: await editor.getByTestId("primer-science-site-count").innerText(),
      site: await optionalText(editor.getByTestId("primer-science-site")),
      summary: (await editor.getByTestId("primer-science-summary").innerText())
        .replace(/\s+/gu, " ")
        .trim(),
      windowTopology: await preview.getAttribute("data-document-topology"),
      siteStrand: await preview.getAttribute("data-site-strand"),
      annealedLength: await preview.getAttribute("data-primer-annealed-length"),
      splitLegend: (await editor.getByTestId("primer-hybridization-preview-split").count()) > 0,
      splitText: await optionalText(editor.getByTestId("primer-hybridization-preview-split")),
    },
  });

  await editor
    .getByTestId("primer-edit-footer")
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByTestId("info-document-revision")).toHaveText(revisionBefore ?? "");
  await expect(page.getByTestId("info-document-primers")).toHaveText(primersBefore ?? "");
}

interface CaptureFlow {
  readonly name: string;
  readonly run: (
    page: Page,
    app: ElectronApplication,
    session: CaptureSession,
    viewport: Viewport,
  ) => Promise<void>;
}

const FLOWS: readonly CaptureFlow[] = [
  { name: "restriction", run: restrictionFlow },
  { name: "gibson", run: gibsonFlow },
  { name: "linear-terminal-homology", run: linearFlow },
  {
    name: "multi-fragment",
    run: (page, app, session, viewport) => multiFlow(page, app, session, viewport),
  },
  { name: "primer-inspector", run: primerInspectorFlow },
];

function assertDistinctOverview(session: CaptureSession): void {
  if (CAPTURE_TARGET !== undefined) return;
  const fingerprints = [
    "gibson-product-sequence",
    "gibson-product-overview",
    "gibson-junction-overview",
  ].map((state) => {
    const entry = session.captures.find((capture) => capture.state === state);
    if (!entry) throw new Error(`Missing required capture: ${state}`);
    return entry.pngSha256;
  });
  expect(
    new Set(fingerprints).size,
    "Sequence, initial map and selected overview are distinct",
  ).toBe(3);
}

async function captureBindingInspector(
  session: CaptureSession,
  app: ElectronApplication,
  page: Page,
  dialog: Locator,
): Promise<void> {
  await dialog.getByTestId("assembly-tab-fragments").click();
  const inspect = dialog.getByTestId("assembly-primer-inspect-0-0");
  await inspect.click();
  const panel = dialog
    .getByTestId("assembly-quad-fragments-dna")
    .getByTestId("assembly-primer-inspector");
  const heading = panel.getByTestId("assembly-primer-inspector-heading");
  await expect(heading).toBeFocused();
  await expect(panel).toHaveAttribute("data-coordinate-frame", "template");
  await expect(panel.getByTestId("primer-hybridization-preview-canvas")).toBeInViewport();
  await expect(dialog.getByTestId("assembly-fragment-workspace-sequence")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(dialog.getByTestId("assembly-fragment-workspace-canvas")).toHaveCount(0);
  await captureState(session, {
    app,
    page,
    dialog,
    state: "primer-binding-inspector",
    label: "Fragment binding inspector in the upper workspace",
    method: "gibson-linear-terminal-homology",
    selectedState: "fragment-binding-forward",
    contrastWithin: '[data-testid="assembly-primer-inspector"]',
    facts: {
      fixtureNames: [VECTOR_NAME, INSERT_NAME],
      heading: await heading.innerText(),
      context: await panel.getByTestId("assembly-primer-inspector-context").innerText(),
      selection: await dialog
        .getByTestId("assembly-fragment-workspace")
        .getAttribute("data-selected-text"),
      layers: await dialog
        .getByTestId("assembly-fragment-workspace")
        .getAttribute("data-display-layer"),
    },
  });
  await panel.getByTestId("assembly-primer-inspector-back").click();
  await expect(inspect).toBeFocused();
  await expect(panel).toHaveCount(0);
  await dialog.getByTestId("assembly-tab-product").click();
}

/** Capture the annotated source as opened, without selecting a site or scrolling. */
async function annotatedVectorFlow(
  page: Page,
  app: ElectronApplication,
  session: CaptureSession,
): Promise<void> {
  const fixture = "tests/ove/fixtures/synthetic_dense_vector.dna";
  await openThroughSeam(page, app, path.resolve(__dirname, "../../../..", fixture), 1);
  const dialog = await openGibsonAssembly(page);
  const workspace = dialog.getByTestId("assembly-vector-workspace");
  await expect(
    dialog.getByTestId("assembly-vector-workspace-canvas").locator("svg").first(),
  ).toBeVisible();
  await captureState(session, {
    app,
    page,
    dialog,
    state: "gibson-vector-initial",
    label: "Gibson Vector: synthetic dense vector on opening",
    method: "gibson",
    selectedState: "vector-initial",
    contrastWithin: '[data-testid="assembly-dialog"]',
    facts: {
      fixture,
      preparation: await dialog
        .getByTestId("assembly-gibson-linearization")
        .getAttribute("data-gibson-mode"),
      selection: await workspace.getAttribute("data-selected-text"),
      layers: await workspace.getAttribute("data-display-layer"),
      shape: await workspace.getAttribute("data-display-style"),
    },
  });
  await closeDialog(page, dialog);
}

/** Flows that run only when named by `SLAPGENE_CU11_CAPTURE_TARGET`. */
const TARGET_ONLY_FLOWS: readonly CaptureFlow[] = [
  { name: "gibson-annotated", run: annotatedVectorFlow },
  { name: "restriction-annotated", run: restrictionAnnotatedFlow },
];
