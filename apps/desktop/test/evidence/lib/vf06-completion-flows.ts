/**
 * VF06 completion synthetic fixtures and real-Electron capture workflows.
 *
 * Every expectation here is derived by hand from synthetic sequences and the
 * documented public chemistry constants; production planners, science engines
 * and renderer models are never imported to compute an expected product.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";

import {
  activateDocument,
  choosePrimers,
  chooseRowSource,
  openGibsonAssembly,
  openThroughSeam,
  openView,
  optionValueFor,
  selectRowFeature,
  waitForScience,
} from "../../fixtures/gibson-linear/harness";
import {
  INSERT_NAME,
  INSERT_SPAN,
  PRODUCT_LENGTH as GIBSON_PRODUCT_LENGTH,
  PRODUCT_RESIDUES as GIBSON_PRODUCT_RESIDUES,
  VECTOR_FEATURES as GIBSON_VECTOR_FEATURES,
  VECTOR_NAME,
  WINDOW_FEATURE,
  writeTwoPartFixtures,
} from "../../fixtures/gibson-linear/experiment";
import { writeVr07StressOverviewFixture } from "../../fixtures/vr07/scenario-fixtures";
import {
  fixtureRecord,
  nextFrame,
  writeVf06Capture,
  type Vf06CaptureContext,
  type Vf06ExpectedFacts,
  type Vf06FeatureFact,
  type Vf06FixtureRecord,
  type Vf06RuntimeProvenance,
  type Vf06Theme,
  type Vf06Viewport,
} from "./vf06-completion-evidence";
import { measureRenderedLabels } from "./vr07-flows";
import { launchVr07App, resizeVr07 } from "./vr07-capture";

export async function withCaptureApp(
  root: string,
  outDir: string,
  theme: Vf06Theme,
  viewport: Vf06Viewport,
  runtime: Vf06RuntimeProvenance,
  testName: string,
  run: (context: Vf06CaptureContext) => Promise<void>,
): Promise<void> {
  const { app, page } = await launchVr07App(root, theme, runtime.buildId);
  try {
    await resizeVr07(app, page, viewport);
    await run({ root, outDir, theme, viewport, runtime, testName, app, page });
  } finally {
    await app.close().catch(() => undefined);
  }
}

export function cleanupRoot(root: string): void {
  rmSync(root, { recursive: true, force: true });
}

/* ------------------------------------------------------------------------- *
 * Shared Electron interactions and snapshots
 * ------------------------------------------------------------------------- */

async function openActionsSubmenuItem(
  page: Page,
  submenuLabel: string,
  itemLabel: string,
  dialogTestId: string,
): Promise<Locator> {
  await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Actions menu" });
  const parent = menu.getByRole("menuitem", { name: submenuLabel, exact: true });
  await expect(parent).toHaveAttribute("data-availability", "available");
  await parent.click();
  const entry = page
    .getByRole("menu", { name: submenuLabel })
    .getByRole("menuitem", { name: itemLabel, exact: true });
  await expect(entry).toHaveAttribute("data-availability", "available");
  await entry.click();
  const dialog = page.getByTestId(dialogTestId);
  await expect(dialog).toBeVisible();
  return dialog;
}

async function openFiles(
  page: Page,
  app: Vf06CaptureContext["app"],
  targets: readonly string[],
): Promise<void> {
  let count = await page.getByTestId("document-tab").count();
  for (const target of targets) {
    count += 1;
    await openThroughSeam(page, app, target, count);
  }
}

async function renderedSequence(page: Page): Promise<string> {
  return page.evaluate(() => {
    const node = document.querySelector('.ove-surface--active[data-panel="sequence"] .veRowView');
    if (node === null) throw new Error("sequence row is not mounted");
    const fiberKey = Object.keys(node).find((key) => key.startsWith("__reactFiber$"));
    if (fiberKey === undefined) throw new Error("sequence row has no React fiber");
    interface Fiber {
      readonly memoizedProps?: {
        readonly sequence?: unknown;
        readonly sequenceData?: { readonly sequence?: unknown };
      };
      readonly return?: Fiber | null;
    }
    const sequenceOf = (fiber: Fiber): string | null => {
      const candidate =
        fiber.memoizedProps?.sequence ?? fiber.memoizedProps?.sequenceData?.sequence;
      return typeof candidate === "string" && candidate.length > 0 ? candidate : null;
    };
    let fiber = (node as unknown as Record<string, unknown>)[fiberKey] as Fiber | null;
    while (fiber !== null && fiber !== undefined) {
      const sequence = sequenceOf(fiber);
      if (sequence !== null) return sequence;
      fiber = fiber.return ?? null;
    }
    throw new Error("sequence row has no sequence prop");
  });
}

interface DocumentFacts {
  readonly length: string;
  readonly topology: string;
  readonly features: string;
  readonly primers: string;
  readonly history: string;
  readonly revision: string;
}

async function documentFacts(page: Page): Promise<DocumentFacts> {
  return page.evaluate(() => {
    const text = (testId: string): string =>
      document.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ?? "";
    return {
      length: text("info-document-length"),
      topology: text("info-document-topology"),
      features: text("info-document-features"),
      primers: text("info-document-primers"),
      history: text("info-document-history"),
      revision: text("info-document-revision"),
    };
  });
}

async function featureRows(page: Page): Promise<readonly Vf06FeatureFact[]> {
  const rows = page.getByTestId("features-table").getByTestId("features-table-row");
  const count = await rows.count();
  const output: Vf06FeatureFact[] = [];
  for (let index = 0; index < count; index += 1) {
    const row = rows.nth(index);
    output.push({
      name: ((await row.getByTestId("feature-name").textContent()) ?? "").trim(),
      location: ((await row.getByTestId("feature-location").textContent()) ?? "").trim(),
    });
  }
  return output;
}

async function primerNames(page: Page): Promise<readonly string[]> {
  const rows = page.getByTestId("primers-table").getByTestId("primers-table-row");
  const count = await rows.count();
  const names: string[] = [];
  for (let index = 0; index < count; index += 1) {
    names.push(((await rows.nth(index).getByTestId("primer-name").textContent()) ?? "").trim());
  }
  return names;
}

async function historyLabels(page: Page): Promise<readonly string[]> {
  return (await page.getByTestId("history-label").allTextContents()).map((label) => label.trim());
}

async function historySnapshot(
  page: Page,
  pattern: RegExp,
  occurrence = 0,
): Promise<{
  readonly labels: readonly string[];
  readonly selectedLabel: string;
  readonly parameters: string;
}> {
  await openView(page, "History");
  const labels = await historyLabels(page);
  const matches = labels
    .map((label, index) => ({ label, index }))
    .filter((entry) => pattern.test(entry.label));
  const target = matches[occurrence];
  expect(
    target,
    `History has no node #${String(occurrence)} matching ${String(pattern)}`,
  ).toBeDefined();
  if (target === undefined) throw new Error("history target missing");
  await page.getByTestId("history-event").nth(target.index).click();
  const parameters = (
    (await page.getByTestId("inspector-history-parameters").textContent()) ?? ""
  ).trim();
  return { labels, selectedLabel: labels[target.index] ?? "", parameters };
}

function expectFeatureFactsEqual(
  actual: readonly Vf06FeatureFact[],
  expected: readonly Vf06FeatureFact[],
): void {
  expect(actual).toEqual(expected.map((feature) => ({ ...feature })));
}

function textOf(locator: Locator): Promise<string> {
  return locator.textContent().then((text) => (text ?? "").replace(/\s+/gu, " ").trim());
}

/* ------------------------------------------------------------------------- *
 * Synthetic GenBank fixture writer
 * ------------------------------------------------------------------------- */

interface GenbankFeature {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly label: string;
  readonly reverse?: boolean;
}

function genbankText(options: {
  readonly name: string;
  readonly topology: "linear" | "circular";
  readonly residues: string;
  readonly features: readonly GenbankFeature[];
  readonly definition: string;
  readonly nameWidth: number;
  readonly sortFeatures: boolean;
}): string {
  const origin: string[] = [];
  for (let index = 0; index < options.residues.length; index += 60) {
    const chunk =
      options.residues
        .slice(index, index + 60)
        .toLowerCase()
        .match(/.{1,10}/gu) ?? [];
    origin.push(`${String(index + 1).padStart(9)} ${chunk.join(" ")}`);
  }
  const features = options.sortFeatures
    ? [...options.features].sort((left, right) => left.start - right.start)
    : options.features;
  const featureLines = features.flatMap((feature) => {
    const location = feature.reverse
      ? `complement(${String(feature.start)}..${String(feature.end)})`
      : `${String(feature.start)}..${String(feature.end)}`;
    return [
      `     ${feature.type.padEnd(16)}${location}`,
      `                     /label="${feature.label}"`,
    ];
  });
  return [
    `LOCUS       ${options.name.slice(0, options.nameWidth).padEnd(options.nameWidth)}${String(options.residues.length).padStart(11)} bp    DNA     ${options.topology} SYN 20-DEC-2026`,
    `DEFINITION  ${options.definition}`,
    "FEATURES             Location/Qualifiers",
    ...featureLines,
    "ORIGIN",
    ...origin,
    "//",
    "",
  ].join("\n");
}

function writeGenbank(
  target: string,
  options: Omit<Parameters<typeof genbankText>[0], "nameWidth" | "sortFeatures"> & {
    readonly nameWidth?: number;
    readonly sortFeatures?: boolean;
  },
): string {
  const contents = genbankText({
    ...options,
    nameWidth: options.nameWidth ?? 16,
    sortFeatures: options.sortFeatures ?? false,
  });
  writeFileSync(target, contents, "utf8");
  return target;
}

/* ------------------------------------------------------------------------- *
 * F1 In-Fusion multi-fragment flow
 * ------------------------------------------------------------------------- */

const F1_VECTOR =
  "AAGCCCAATAAACCACTCTGACTGGCCGAATAGGGATATAGGCAACGACATGTGCGGCGACCCGGGCGACAGTGACGCTTTCGCCGTTGCCTAAACCTATTTGAAGGAGTCTAGCAGCCGCAGTAAGGCACAATACCTCGTCCGTGTTACCAGACCAAACAAGACGTCCTCTTCAATGTTTAAATGACCCTCTCGTCATA"; // pragma: allowlist secret
const F1_MULTI_CUT = 63;
const F1_VECTOR_NAME = "MULTI_VEC";
const F1_VECTOR_FEATURE = "VEC_MARKER";
const F1_VECTOR_FEATURE_SPAN = "137\u2013157";
const F1_CDS_A = "AAACCTTTCTACTATGTGTTCCGCAAGAATCAACAACTACAATGGCGCGTCGTGAATAAC";
const F1_CDS_B = "GATGGATAATTCCCCGTATAGCTAAACCAGCTTGTACTTAGCAAATGCGTACTGATGATG"; // pragma: allowlist secret
const F1_INSERTS = [
  {
    name: "INF_A",
    feature: "A_CDS",
    left: "TTGACCGTACCTGATCGTAC",
    right: "GGCATTAGCGGATCCTTAGCAAGGTTACCAGGGGTTACGC",
    cds: F1_CDS_A,
  },
  {
    name: "INF_B",
    feature: "B_CDS",
    left: "GCTAGCTAGCATCGATCGTA",
    right: "TTGGCCAATTGGCCAATTGGCCAATTGGCCAATTGGCCAA",
    cds: F1_CDS_B,
  },
] as const;
const F1_FLANK_END = 10;
const F1_CDS_START = 20;
const F1_CDS_END = 80;
const F1_ROTATED_VECTOR = `${F1_VECTOR.slice(F1_MULTI_CUT)}${F1_VECTOR.slice(0, F1_MULTI_CUT)}`;
const F1_PRODUCT = `${F1_ROTATED_VECTOR}${F1_CDS_A}${F1_CDS_B}`;
const F1_PRODUCT_NAME = "In-Fusion Cloning of MULTI_VEC + INF_A + INF_B";
const F1_PRIMER_NAMES = [
  "fragment_2_forward",
  "fragment_2_reverse",
  "fragment_3_forward",
  "fragment_3_reverse",
] as const;

interface F1Fixture {
  readonly vectorPath: string;
  readonly insertPaths: readonly string[];
  readonly record: Vf06FixtureRecord;
  readonly expected: Vf06ExpectedFacts;
}

function createF1Fixture(root: string): F1Fixture {
  const directory = path.join(root, "fixtures");
  mkdirSync(directory, { recursive: true });
  const vectorPath = writeGenbank(path.join(directory, "multi-vector.gb"), {
    name: F1_VECTOR_NAME,
    topology: "circular",
    residues: F1_VECTOR,
    definition: "In-Fusion multi-fragment assembly synthetic vector fixture.",
    features: [{ type: "misc_feature", start: 1, end: 20, label: F1_VECTOR_FEATURE }],
  });
  const insertPaths = F1_INSERTS.map((insert) => {
    const residues = `${insert.left}${insert.cds}${insert.right}`;
    return writeGenbank(path.join(directory, `${insert.name.toLowerCase()}.gb`), {
      name: insert.name,
      topology: "linear",
      residues,
      definition: "In-Fusion multi-fragment synthetic insert fixture.",
      features: [
        { type: "misc_feature", start: 1, end: F1_FLANK_END, label: `${insert.name}_FLANK` },
        { type: "CDS", start: F1_CDS_START + 1, end: F1_CDS_END, label: insert.feature },
      ],
    });
  });
  const record = fixtureRecord({
    id: "f1-infusion-multi",
    files: [
      { name: "multi-vector.gb", role: "vector", path: vectorPath },
      ...insertPaths.map((insertPath, index) => ({
        name: `${F1_INSERTS[index]?.name.toLowerCase() ?? "insert"}.gb`,
        role: `insert-${String(index + 1)}`,
        path: insertPath,
      })),
    ],
  });
  return {
    vectorPath,
    insertPaths,
    record,
    expected: {
      productName: F1_PRODUCT_NAME,
      productResidues: F1_PRODUCT,
      productLength: F1_PRODUCT.length,
      productTopology: "circular",
      productFeatures: [
        { name: F1_VECTOR_FEATURE, location: F1_VECTOR_FEATURE_SPAN },
        { name: "A_CDS", location: "200\u2013260" },
        { name: "B_CDS", location: "260\u2013320" },
      ],
      historyLabel: "IN-FUSION CLONING",
      primerNames: F1_PRIMER_NAMES,
      insertNames: F1_INSERTS.map((insert) => insert.name),
    },
  };
}

async function configureF1Row(
  dialog: Locator,
  index: number,
  insert: (typeof F1_INSERTS)[number],
): Promise<void> {
  const activate = dialog.getByTestId(`assembly-row-activate-${String(index)}`);
  await expect(activate).toBeVisible();
  if ((await activate.getAttribute("aria-pressed")) !== "true") await activate.click();
  await expect(activate).toHaveAttribute("aria-pressed", "true");
  const value = await optionValueFor(dialog, `assembly-row-source-${String(index)}`, insert.name);
  await dialog.getByTestId(`assembly-row-source-${String(index)}`).selectOption(value);
  const workspace = dialog.getByTestId("assembly-fragment-workspace");
  await expect(workspace).toHaveAttribute("data-document-id", /.+/u);
  await workspace.getByText(insert.feature).filter({ visible: true }).first().click();
  await expect(dialog.getByTestId(`assembly-row-region-${String(index)}`)).toHaveValue("selection");
  await expect(dialog.getByTestId(`assembly-row-facts-${String(index)}`)).toContainText(
    "residues 21\u201380",
  );
}

async function prepareF1Dialog(page: Page, fixture: F1Fixture): Promise<Locator> {
  const dialog = await openActionsSubmenuItem(
    page,
    "In-Fusion Cloning",
    "Insert Multiple Fragments\u2026",
    "assembly-dialog",
  );
  await expect(dialog.getByTestId("assembly-fragments-count")).toHaveText(
    "2 fragments, in product order after the vector",
  );
  await configureF1Row(dialog, 0, F1_INSERTS[0]!);
  await configureF1Row(dialog, 1, F1_INSERTS[1]!);
  for (const index of [0, 1]) {
    const activate = dialog.getByTestId(`assembly-row-activate-${String(index)}`);
    if ((await activate.getAttribute("aria-pressed")) !== "true") await activate.click();
    await dialog.getByTestId(`assembly-row-template-${String(index)}`).check();
  }
  await dialog.getByTestId("assembly-tab-product").click();
  await dialog.getByTestId("assembly-gibson-choose-primers").click();
  const primerDialog = page.getByTestId("assembly-primer-dialog");
  await expect(primerDialog).toBeVisible();
  const regions = primerDialog.getByTestId("assembly-gibson-regions");
  await expect(regions.locator("li")).toHaveCount(2);
  for (const insert of F1_INSERTS) await expect(regions).toContainText(insert.name);
  await primerDialog.getByTestId("assembly-primer-overlap-40").check();
  await primerDialog.getByTestId("assembly-primer-choose").click();
  await expect(primerDialog).toHaveCount(0);
  await dialog.getByTestId("assembly-tab-fragments").click();
  for (const [index, name] of ["fragment_2", "fragment_3"].entries()) {
    const activate = dialog.getByTestId(`assembly-row-activate-${String(index)}`);
    if ((await activate.getAttribute("aria-pressed")) !== "true") await activate.click();
    const summary = dialog.getByTestId(`assembly-row-primers-summary-${String(index)}`);
    await expect(summary).toContainText(`${name}_forward`);
    await expect(summary).toContainText(`${name}_reverse`);
    await expect(summary).toContainText("amplified 21..80");
  }
  await dialog.getByTestId("assembly-tab-product").click();
  const science = await waitForScience(dialog);
  expect(science.outcome, science.text).toBe("product");
  await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
  await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText(
    `${F1_PRODUCT.length} bp`,
  );
  await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
  await expect(dialog.getByTestId("assembly-product-composition-0")).toHaveText(
    "MULTI_VEC (forward) then INF_A (forward) then INF_B (forward)",
  );
  await expect(dialog.getByTestId("assembly-product-sequence")).toHaveText(
    F1_PRODUCT.slice(0, 120),
  );
  expect(fixture.expected.historyLabel).toBe("IN-FUSION CLONING");
  return dialog;
}

async function captureF1ProductPreview(
  context: Vf06CaptureContext,
  fixture: F1Fixture,
  dialog: Locator,
): Promise<void> {
  const observed = {
    selector: '[data-testid="assembly-dialog"]',
    productLength: await textOf(dialog.getByTestId("assembly-product-length-0")),
    productTopology: await textOf(dialog.getByTestId("assembly-product-topology-0")),
    composition: await textOf(dialog.getByTestId("assembly-product-composition-0")),
    productsSummary: await textOf(dialog.getByTestId("assembly-products-summary")),
    sequencePrefix: await textOf(dialog.getByTestId("assembly-product-sequence")),
    selectors: [
      "assembly-dialog",
      "assembly-products-summary",
      "assembly-product-length-0",
      "assembly-product-topology-0",
      "assembly-product-composition-0",
      "assembly-product-sequence",
    ],
  };
  await writeVf06Capture(context, "F1-product-preview", {
    fixture: fixture.record,
    expected: fixture.expected,
    workflow: {
      menu: "Actions > In-Fusion Cloning > Insert Multiple Fragments\u2026",
      sources: [F1_VECTOR_NAME, ...F1_INSERTS.map((insert) => insert.name)],
      primerOverlapMode: 40,
      state: "Product tab ready with one product",
    },
    observed,
    assertions: [
      "dialog and product preview visible",
      "one 320 bp circular product with exact composition and sequence prefix",
      "exact product residues, features and IN-FUSION CLONING History label recorded",
    ],
  });
}

async function captureF1CreatedHistory(
  context: Vf06CaptureContext,
  fixture: F1Fixture,
  dialog: Locator,
): Promise<void> {
  await dialog.getByTestId("assembly-product-create").click();
  await expect(context.page.getByTestId("status-message")).toContainText(F1_PRODUCT_NAME);
  await expect(context.page.getByTestId("status-message")).toContainText("IN-FUSION CLONING");
  await expect(dialog).toHaveCount(0);
  await expect(context.page.getByTestId("document-tab")).toHaveCount(4);
  await expect(
    context.page.getByRole("tab", { name: F1_PRODUCT_NAME, exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  const facts = await documentFacts(context.page);
  expect(facts).toMatchObject({
    length: "320 bp",
    topology: "circular",
    features: "3",
    primers: "4",
    history: "3",
    revision: "0",
  });
  await openView(context.page, "Sequence");
  const residues = await renderedSequence(context.page);
  expect(residues).toBe(F1_PRODUCT);
  await openView(context.page, "Features");
  const features = await featureRows(context.page);
  expectFeatureFactsEqual(features, fixture.expected.productFeatures);
  await openView(context.page, "Primers");
  const primers = await primerNames(context.page);
  expect(primers).toEqual([...F1_PRIMER_NAMES]);
  const history = await historySnapshot(context.page, /IN-FUSION CLONING/u);
  expect(history.labels).toHaveLength(3);
  expect(history.labels[0]).toContain("PCR");
  expect(history.labels[0]).toContain("INF_A");
  expect(history.labels[1]).toContain("PCR");
  expect(history.labels[1]).toContain("INF_B");
  expect(history.selectedLabel).toContain("IN-FUSION CLONING");
  expect(history.selectedLabel).toContain("Fragment 1 Overlap and insert 1..60");
  expect(history.selectedLabel).toContain("Fragment 2 Overlap and insert 1..60");
  expect(history.selectedLabel).toContain("320 bp");
  expect(history.parameters).toContain("in-fusion-assembly");
  expect(history.parameters).toContain("INF_A_FLANK");
  expect(history.parameters).toContain("outside-window");
  await writeVf06Capture(context, "F1-created-history", {
    fixture: fixture.record,
    expected: fixture.expected,
    workflow: {
      menu: "Actions > In-Fusion Cloning > Insert Multiple Fragments\u2026",
      createdProduct: F1_PRODUCT_NAME,
      activeView: "History",
    },
    observed: {
      selector: '[data-testid="history-label"]',
      facts,
      residues,
      features,
      primers,
      historyLabels: history.labels,
      selectedHistoryLabel: history.selectedLabel,
      historyParameters: history.parameters,
      selectors: [
        "document-tab",
        "info-document-length",
        "info-document-topology",
        "info-document-features",
        "info-document-primers",
        "info-document-history",
        "history-label",
        "history-event",
        "inspector-history-parameters",
      ],
    },
    assertions: [
      "product created with 320 bp circular, 3 features, 4 primers and 3 History events",
      "rendered Sequence residues and Features table match the hand-derived oracle",
      "History node IN-FUSION CLONING selected with in-fusion-assembly parameters",
    ],
  });
}

export async function runF1Capture(
  context: Vf06CaptureContext,
  options: { readonly includeHistory: boolean },
): Promise<void> {
  const fixture = createF1Fixture(context.root);
  await openFiles(context.page, context.app, [fixture.vectorPath, ...fixture.insertPaths]);
  await activateDocument(context.page, F1_VECTOR_NAME);
  const dialog = await prepareF1Dialog(context.page, fixture);
  await captureF1ProductPreview(context, fixture, dialog);
  if (options.includeHistory) await captureF1CreatedHistory(context, fixture, dialog);
  else {
    await dialog.getByRole("button", { name: "Cancel", exact: true }).last().click();
    await expect(dialog).toHaveCount(0);
  }
}

/* ------------------------------------------------------------------------- *
 * TA / GC / TOPO physical-end cloning flow
 * ------------------------------------------------------------------------- */

export type PhysicalModeKey = "ta" | "gc" | "topo-ta" | "topo-blunt" | "topo-directional";

interface PhysicalModeSpec {
  readonly key: PhysicalModeKey;
  readonly statePrefix: string;
  readonly parentLabel: string;
  readonly itemLabel: string;
  readonly title: string;
  readonly historyLabel: string;
  readonly operation: string;
  readonly productTag: string;
  readonly orientationIndex: 0 | 1;
  readonly single: boolean;
  readonly customEnds: boolean;
  readonly vector: string;
  readonly insert: string;
  readonly forward: string;
  readonly reverse: string;
}

export const PHYSICAL_MODES: readonly PhysicalModeSpec[] = [
  {
    key: "ta",
    statePrefix: "TA",
    parentLabel: "TA or GC Cloning",
    itemLabel: "TA Cloning\u2026",
    title: "TA Cloning",
    historyLabel: "TA CLONING",
    operation: "ta-cloning",
    productTag: "TA cloning",
    orientationIndex: 0,
    single: false,
    customEnds: false,
    vector: "AACCGGTTAGCGTAAGCTTT",
    insert: "GATTACAGTCGGCATTAA",
    forward: "AACCGGTTAGCGTAAGCTTTGATTACAGTCGGCATTAA",
    reverse: "AACCGGTTAGCGTAAGCTTTTAATGCCGACTGTAATCA",
  },
  {
    key: "gc",
    statePrefix: "GC",
    parentLabel: "TA or GC Cloning",
    itemLabel: "GC Cloning\u2026",
    title: "GC Cloning",
    historyLabel: "GC CLONING",
    operation: "gc-cloning",
    productTag: "GC cloning",
    orientationIndex: 1,
    single: false,
    customEnds: true,
    vector: "AACCGGTTAGCGTAAGCTTC",
    insert: "GATTACAGTCGGCATTAG",
    forward: "AACCGGTTAGCGTAAGCTTCGATTACAGTCGGCATTAG",
    reverse: "AACCGGTTAGCGTAAGCTTCTAATGCCGACTGTAATCG",
  },
  {
    key: "topo-ta",
    statePrefix: "TOPO-TA",
    parentLabel: "TOPO Cloning",
    itemLabel: "TA TOPO Cloning\u2026",
    title: "TOPO TA Cloning",
    historyLabel: "TOPO TA CLONING",
    operation: "topo-ta-cloning",
    productTag: "TOPO TA cloning",
    orientationIndex: 0,
    single: false,
    customEnds: false,
    vector: "AACCGGTTAGCGTAAGCTTT",
    insert: "GATTACAGTCGGCATTAA",
    forward: "AACCGGTTAGCGTAAGCTTTGATTACAGTCGGCATTAA",
    reverse: "AACCGGTTAGCGTAAGCTTTTAATGCCGACTGTAATCA",
  },
  {
    key: "topo-blunt",
    statePrefix: "TOPO-BLUNT",
    parentLabel: "TOPO Cloning",
    itemLabel: "Blunt TOPO Cloning\u2026",
    title: "TOPO Blunt Cloning",
    historyLabel: "TOPO BLUNT CLONING",
    operation: "topo-blunt-cloning",
    productTag: "TOPO blunt cloning",
    orientationIndex: 1,
    single: false,
    customEnds: false,
    vector: "AACCGGTTAGCGTAAGCTTA",
    insert: "GATTACAGTCGGCATTAC",
    forward: "AACCGGTTAGCGTAAGCTTA" + "GATTACAGTCGGCATTAC",
    reverse: "AACCGGTTAGCGTAAGCTTAGTAATGCCGACTGTAATC",
  },
  {
    key: "topo-directional",
    statePrefix: "TOPO-DIRECTIONAL",
    parentLabel: "TOPO Cloning",
    itemLabel: "Directional TOPO Cloning\u2026",
    title: "Directional TOPO Cloning",
    historyLabel: "TOPO DIRECTIONAL CLONING",
    operation: "topo-directional-cloning",
    productTag: "TOPO directional cloning",
    orientationIndex: 0,
    single: true,
    customEnds: false,
    vector: "AACCGGTTAGCGTAAGCTTG",
    insert: "CACCGATTACAGTCGGCA",
    forward: "AACCGGTTAGCGTAAGCTTGCACCGATTACAGTCGGCA",
    reverse: "AACCGGTTAGCGTAAGCTTGCACCGATTACAGTCGGCA",
  },
];

const PC_VECTOR_NAME = "PC_VECTOR";
const PC_INSERT_NAME = "PC_INSERT";
const PC_VECTOR_FEATURE = "VEC_MARK";
const PC_INSERT_FEATURE = "INS_CDS";
const PC_VECTOR_LENGTH = 20;
const PC_INSERT_LENGTH = 18;
const PC_PRODUCT_LENGTH = PC_VECTOR_LENGTH + PC_INSERT_LENGTH;
const PC_VECTOR_FEATURE_SPAN = "0\u20138";
const PC_FORWARD_INSERT_SPAN = "24\u201332";
const PC_REVERSE_INSERT_SPAN = "26\u201334";

export function physicalModeByPrefix(prefix: string): PhysicalModeSpec {
  const spec = PHYSICAL_MODES.find((entry) => entry.statePrefix === prefix);
  if (spec === undefined) throw new Error(`unknown physical cloning mode ${prefix}`);
  return spec;
}

interface PhysicalFixture {
  readonly vectorPath: string;
  readonly insertPath: string;
  readonly record: Vf06FixtureRecord;
  readonly productName: string;
  readonly expectedResidues: string;
  readonly expectedFeatures: readonly Vf06FeatureFact[];
  readonly orientationLabel: "forward" | "reverse";
  readonly expected: Vf06ExpectedFacts;
}

function createPhysicalFixture(root: string, spec: PhysicalModeSpec): PhysicalFixture {
  const directory = path.join(root, "fixtures");
  mkdirSync(directory, { recursive: true });
  const vectorPath = writeGenbank(path.join(directory, "pc-vector.gb"), {
    name: PC_VECTOR_NAME,
    topology: "linear",
    residues: spec.vector,
    definition: "Physical-end cloning synthetic vector fixture.",
    features: [{ type: "misc_feature", start: 1, end: 8, label: PC_VECTOR_FEATURE }],
  });
  const insertPath = writeGenbank(path.join(directory, "pc-insert.gb"), {
    name: PC_INSERT_NAME,
    topology: "linear",
    residues: spec.insert,
    definition: "Physical-end cloning synthetic insert fixture.",
    features: [{ type: "CDS", start: 5, end: 12, label: PC_INSERT_FEATURE }],
  });
  const reverse = spec.orientationIndex === 1 && !spec.single;
  const orientationLabel: "forward" | "reverse" = reverse ? "reverse" : "forward";
  const productName = `${PC_INSERT_NAME} in ${PC_VECTOR_NAME} (${spec.productTag}, ${orientationLabel})`;
  const expectedFeatures: readonly Vf06FeatureFact[] = [
    { name: PC_VECTOR_FEATURE, location: PC_VECTOR_FEATURE_SPAN },
    {
      name: PC_INSERT_FEATURE,
      location: reverse ? PC_REVERSE_INSERT_SPAN : PC_FORWARD_INSERT_SPAN,
    },
  ];
  const expectedResidues = reverse ? spec.reverse : spec.forward;
  const record = fixtureRecord({
    id: `physical-${spec.key}`,
    files: [
      { name: "pc-vector.gb", role: "vector", path: vectorPath },
      { name: "pc-insert.gb", role: "insert", path: insertPath },
    ],
  });
  return {
    vectorPath,
    insertPath,
    record,
    productName,
    expectedResidues,
    expectedFeatures,
    orientationLabel,
    expected: {
      productName,
      productResidues: expectedResidues,
      productLength: expectedResidues.length,
      productTopology: "circular",
      productFeatures: expectedFeatures,
      historyLabel: spec.historyLabel,
      operation: spec.operation,
      mode: spec.key,
      orientation: orientationLabel,
      sources: [PC_VECTOR_NAME, PC_INSERT_NAME],
    },
  };
}

async function declarePhysicalCustom(
  dialog: Locator,
  role: "vector" | "insert",
  leftKind: "3'" | "5'" | "blunt",
  leftSequence: string,
  rightKind: "3'" | "5'" | "blunt",
  rightSequence: string,
): Promise<void> {
  await dialog.getByTestId(`physical-cloning-${role}-left-end-kind`).selectOption(leftKind);
  if (leftKind !== "blunt") {
    await dialog.getByTestId(`physical-cloning-${role}-left-end-sequence`).fill(leftSequence);
  }
  await dialog.getByTestId(`physical-cloning-${role}-right-end-kind`).selectOption(rightKind);
  if (rightKind !== "blunt") {
    await dialog.getByTestId(`physical-cloning-${role}-right-end-sequence`).fill(rightSequence);
  }
  await dialog.getByTestId(`physical-cloning-${role}-declare`).click();
  await expect(dialog.getByTestId(`physical-cloning-${role}-declared-status`)).toContainText(
    "Declared ends:",
  );
}

async function declarePhysicalPreset(dialog: Locator, role: "vector" | "insert"): Promise<void> {
  await dialog.getByTestId(`physical-cloning-${role}-preset`).click();
  await expect(dialog.getByTestId(`physical-cloning-${role}-declared-status`)).toContainText(
    "Declared ends:",
  );
}

interface PhysicalPreparation {
  readonly vectorStatus: string;
  readonly insertStatus: string;
  readonly sourceFacts: {
    readonly vector: string;
    readonly insert: string;
    readonly activeStep: "fragment";
  };
}

async function preparePhysicalDialog(
  page: Page,
  spec: PhysicalModeSpec,
): Promise<{ readonly dialog: Locator; readonly preparation: PhysicalPreparation }> {
  const dialog = await openActionsSubmenuItem(
    page,
    spec.parentLabel,
    spec.itemLabel,
    "physical-cloning-dialog",
  );
  await expect(dialog).toContainText(spec.title);
  if (spec.customEnds) {
    await declarePhysicalCustom(dialog, "vector", "3'", "C", "3'", "C");
  } else {
    await declarePhysicalPreset(dialog, "vector");
  }
  const vectorStatus = await textOf(dialog.getByTestId("physical-cloning-vector-declared-status"));
  const vectorDocument = await textOf(dialog.getByTestId("physical-cloning-vector-document"));
  await dialog.getByTestId("physical-cloning-tab-fragment").click();
  const insertValue = await optionValueFor(
    dialog,
    "physical-cloning-insert-source",
    PC_INSERT_NAME,
  );
  await dialog.getByTestId("physical-cloning-insert-source").selectOption(insertValue);
  await expect(dialog.getByTestId("physical-cloning-insert-document")).toContainText(
    PC_INSERT_NAME,
  );
  if (spec.customEnds) {
    await declarePhysicalCustom(dialog, "insert", "3'", "G", "3'", "G");
  } else {
    await declarePhysicalPreset(dialog, "insert");
  }
  const insertStatus = await textOf(dialog.getByTestId("physical-cloning-insert-declared-status"));
  const insertDocument = await textOf(dialog.getByTestId("physical-cloning-insert-document"));
  return {
    dialog,
    preparation: {
      vectorStatus,
      insertStatus,
      sourceFacts: { vector: vectorDocument, insert: insertDocument, activeStep: "fragment" },
    },
  };
}

async function selectPhysicalCandidate(
  dialog: Locator,
  spec: PhysicalModeSpec,
  fixture: PhysicalFixture,
): Promise<void> {
  await dialog.getByTestId("physical-cloning-tab-product").click();
  if (spec.single) {
    await expect(dialog.getByTestId("physical-cloning-single-candidate")).toBeVisible();
    await expect(dialog.getByTestId("physical-cloning-candidate-0")).toHaveCount(0);
    await expect(dialog.getByTestId("physical-cloning-orientation")).toHaveCount(0);
  } else {
    await expect(dialog.getByTestId("physical-cloning-candidate-0")).toBeVisible();
    await expect(dialog.getByTestId("physical-cloning-candidate-1")).toBeVisible();
    await expect(dialog.getByTestId("physical-cloning-product-create")).toBeDisabled();
    await dialog.getByTestId(`physical-cloning-candidate-${String(spec.orientationIndex)}`).click();
    if (spec.orientationIndex === 1) {
      await expect(dialog.getByTestId("physical-cloning-orientation")).toHaveAttribute(
        "data-orientation",
        "-",
      );
    }
  }
  await expect(dialog.getByTestId("physical-cloning-product-name")).toHaveValue(
    fixture.productName,
  );
  await expect(dialog.getByTestId("physical-cloning-readiness")).toHaveAttribute(
    "data-state",
    "ready",
  );
  await expect(dialog.getByTestId("physical-cloning-candidate-summary")).toContainText(
    `${String(PC_PRODUCT_LENGTH)} bp`,
  );
  await expect(dialog.getByTestId("physical-cloning-annotation-summary")).toContainText("2 mapped");
  await expect(dialog.getByTestId("physical-cloning-product-create")).toBeEnabled();
}

async function capturePhysicalSource(
  context: Vf06CaptureContext,
  spec: PhysicalModeSpec,
  fixture: PhysicalFixture,
  preparation: PhysicalPreparation,
): Promise<void> {
  expect(preparation.vectorStatus).toContain("Declared ends:");
  expect(preparation.insertStatus).toContain("Declared ends:");
  await writeVf06Capture(context, `${spec.statePrefix}-source-declared`, {
    fixture: fixture.record,
    expected: fixture.expected,
    workflow: {
      menu: `Actions > ${spec.parentLabel} > ${spec.itemLabel}`,
      steps: ["vector", "fragment", "product"],
      declaredEnds: spec.customEnds
        ? { vector: "3' C -> 3' C", insert: "3' G -> 3' G" }
        : { vector: "preset explicit declaration", insert: "preset explicit declaration" },
    },
    observed: {
      selector: '[data-testid="physical-cloning-dialog"]',
      vectorDeclaredStatus: preparation.vectorStatus,
      insertDeclaredStatus: preparation.insertStatus,
      sources: preparation.sourceFacts,
      selectors: [
        "physical-cloning-dialog",
        "physical-cloning-vector-declared-status",
        "physical-cloning-insert-declared-status",
        "physical-cloning-tab-fragment",
        "physical-cloning-insert-source",
      ],
    },
    assertions: [
      "both vector and insert ends are explicitly declared without terminal-letter inference",
      "fragment step shows the insert source and its declared ends",
      "expected product residues, features and History label recorded in the sidecar",
    ],
  });
}

async function capturePhysicalPreview(
  context: Vf06CaptureContext,
  spec: PhysicalModeSpec,
  fixture: PhysicalFixture,
  dialog: Locator,
): Promise<void> {
  const candidateText = spec.single
    ? await textOf(dialog.getByTestId("physical-cloning-single-candidate"))
    : await textOf(dialog.getByTestId("physical-cloning-candidates"));
  const orientationAttr =
    (await dialog.getByTestId("physical-cloning-orientation").count()) === 0
      ? null
      : await dialog.getByTestId("physical-cloning-orientation").getAttribute("data-orientation");
  const observed = {
    selector: '[data-testid="physical-cloning-dialog"]',
    readiness: await dialog.getByTestId("physical-cloning-readiness").getAttribute("data-state"),
    productName: await dialog.getByTestId("physical-cloning-product-name").inputValue(),
    candidateText,
    orientation: orientationAttr,
    candidateSummary: await textOf(dialog.getByTestId("physical-cloning-candidate-summary")),
    annotationSummary: await textOf(dialog.getByTestId("physical-cloning-annotation-summary")),
    vectorEnds: await textOf(dialog.getByTestId("physical-cloning-product-vector-ends")),
    insertEnds: await textOf(dialog.getByTestId("physical-cloning-product-insert-ends")),
    selectors: [
      "physical-cloning-dialog",
      "physical-cloning-candidates",
      "physical-cloning-single-candidate",
      "physical-cloning-candidate-summary",
      "physical-cloning-annotation-summary",
      "physical-cloning-product-config",
    ],
  };
  await writeVf06Capture(context, `${spec.statePrefix}-product-preview`, {
    fixture: fixture.record,
    expected: fixture.expected,
    workflow: {
      menu: `Actions > ${spec.parentLabel} > ${spec.itemLabel}`,
      operation: spec.operation,
      mode: spec.key,
      selectedCandidate: spec.orientationIndex,
      singleForwardOnly: spec.single,
    },
    observed,
    assertions: [
      spec.single
        ? "Directional TOPO exposes one forward-only product and no orientation flip control"
        : "both physical-insert candidate orientations are visible and the selected candidate is explicit",
      `selected ${String(PC_PRODUCT_LENGTH)} bp circular product matches the hand-derived residues and features`,
      "explicit vector and insert declared ends remain visible before clone creation",
    ],
  });
}

async function capturePhysicalHistory(
  context: Vf06CaptureContext,
  spec: PhysicalModeSpec,
  fixture: PhysicalFixture,
  dialog: Locator,
): Promise<void> {
  await dialog.getByTestId("physical-cloning-product-create").click();
  await expect(dialog).toHaveCount(0);
  await expect(context.page.getByTestId("document-tab")).toHaveCount(3);
  await expect(
    context.page.getByRole("tab", { name: fixture.productName, exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  const facts = await documentFacts(context.page);
  expect(facts).toMatchObject({
    length: `${String(PC_PRODUCT_LENGTH)} bp`,
    topology: "circular",
    features: "2",
    primers: "0",
    history: "1",
    revision: "0",
  });
  await openView(context.page, "Sequence");
  const residues = await renderedSequence(context.page);
  expect(residues).toBe(fixture.expectedResidues);
  await openView(context.page, "Features");
  const features = await featureRows(context.page);
  expectFeatureFactsEqual(features, fixture.expectedFeatures);
  const insertRow = context.page
    .getByTestId("features-table")
    .getByTestId("features-table-row")
    .filter({ hasText: PC_INSERT_FEATURE });
  await expect(insertRow).toContainText(fixture.orientationLabel);
  const history = await historySnapshot(context.page, new RegExp(`^${spec.historyLabel}$`, "u"));
  expect(history.labels).toEqual([spec.historyLabel]);
  expect(history.selectedLabel).toBe(spec.historyLabel);
  expect(history.parameters).toContain(spec.operation);
  expect(history.parameters).toContain(spec.key);
  expect(history.parameters).toContain(PC_VECTOR_NAME);
  expect(history.parameters).toContain(PC_INSERT_NAME);
  expect(history.parameters).toContain(fixture.orientationLabel);
  expect(history.parameters).toContain(String(PC_PRODUCT_LENGTH));
  await writeVf06Capture(context, `${spec.statePrefix}-created-history`, {
    fixture: fixture.record,
    expected: fixture.expected,
    workflow: {
      menu: `Actions > ${spec.parentLabel} > ${spec.itemLabel}`,
      createdProduct: fixture.productName,
      activeView: "History",
    },
    observed: {
      selector: '[data-testid="history-label"]',
      facts,
      residues,
      features,
      historyLabels: history.labels,
      selectedHistoryLabel: history.selectedLabel,
      historyParameters: history.parameters,
      selectors: [
        "document-tab",
        "info-document-length",
        "info-document-topology",
        "info-document-features",
        "info-document-history",
        "features-table",
        "history-label",
        "inspector-history-parameters",
      ],
    },
    assertions: [
      "created product has exact hand-derived residues, 2 mapped features and 1 History event",
      "product is circular with 0 fabricated primers",
      `History label ${spec.historyLabel} and ${spec.operation} parameters match`,
    ],
  });
}

export async function runPhysicalCapture(
  context: Vf06CaptureContext,
  spec: PhysicalModeSpec,
  options: { readonly includeSourceAndHistory: boolean },
): Promise<void> {
  const fixture = createPhysicalFixture(context.root, spec);
  await openFiles(context.page, context.app, [fixture.vectorPath, fixture.insertPath]);
  await activateDocument(context.page, PC_VECTOR_NAME);
  const { dialog, preparation } = await preparePhysicalDialog(context.page, spec);
  if (options.includeSourceAndHistory) {
    await capturePhysicalSource(context, spec, fixture, preparation);
  }
  await selectPhysicalCandidate(dialog, spec, fixture);
  await capturePhysicalPreview(context, spec, fixture, dialog);
  if (options.includeSourceAndHistory) {
    await capturePhysicalHistory(context, spec, fixture, dialog);
  } else {
    await dialog.getByTestId("physical-cloning-cancel").click();
    await expect(dialog).toHaveCount(0);
  }
}

/* ------------------------------------------------------------------------- *
 * Gateway BP / LR / BP + LR oracle and flows
 * ------------------------------------------------------------------------- */

type AttKind = "attB" | "attP" | "attL" | "attR";
type AttVariant = 1 | 2 | 3 | 4 | 5;
type Strand = 1 | -1;
type Topology = "linear" | "circular";

interface GatewaySite {
  readonly kind: AttKind;
  readonly variant: AttVariant;
  readonly strand: Strand;
  readonly start: number;
  readonly end: number;
  readonly coreStart: number;
  readonly coreEnd: number;
}

interface GatewayFragment {
  readonly residues: string;
  readonly topology: Topology;
  readonly sites: readonly GatewaySite[];
}

interface GatewayResultSiteSpec {
  readonly kind: AttKind;
  readonly variant: AttVariant;
  readonly strand: Strand;
}

interface GatewayProductOracle {
  readonly residues: string;
  readonly sites: readonly GatewaySite[];
}

const GW_BP_HISTORY_LABEL = "GATEWAY BP CLONING";
const GW_LR_HISTORY_LABEL = "GATEWAY LR CLONING";

const GW_P_LEFT = "AAATAATGATTTTATTTTGACTGATAGTGACCTGTTCGTTGCAACAAATTGATAAGCAATGCTTTTTTATAATGCCAAC";
const GW_P_RIGHT =
  "TGAACGAGAAACGTAAAATGATATAAATATCAATATATTAAATTAGATTTTGCATAAAAAACAGACTACATAATACTGTAAAACACAACATATCCAGTCACTATGAATCAACTACTTAGATGGTATTAGTGACCTGTA";
const GW_VARIANT_ARMS: Readonly<
  Record<AttVariant, { readonly core: string; readonly bLeft: string; readonly bRight: string }>
> = {
  1: { core: "TTTGTACAAAAAAGC", bLeft: "ACAAG", bRight: "AGGCT" },
  2: { core: "TTTGTACAAGAAAGC", bLeft: "ACCAC", bRight: "TGGGT" },
  3: { core: "TTTGTATAATAAAGT", bLeft: "ACAAC", bRight: "TG" },
  4: { core: "TTTGTATAGAAAAGT", bLeft: "ACAAC", bRight: "TG" },
  5: { core: "TTTGTATACAAAAGT", bLeft: "ACAAC", bRight: "TG" },
};
const GW_COMPLEMENTS: Readonly<Record<string, string>> = { A: "T", C: "G", G: "C", T: "A" };

function gwReverseComplement(sequence: string): string {
  let result = "";
  for (let index = sequence.length - 1; index >= 0; index -= 1) {
    const base = sequence[index];
    if (base === undefined) throw new Error("missing base");
    const complement = GW_COMPLEMENTS[base];
    if (complement === undefined) throw new Error(`cannot complement ${JSON.stringify(base)}`);
    result += complement;
  }
  return result;
}

function gwSiteGeometry(
  kind: AttKind,
  variant: AttVariant,
): { readonly sequence: string; readonly leftLength: number; readonly rightLength: number } {
  const arms = GW_VARIANT_ARMS[variant];
  const parts = ((): { readonly left: string; readonly right: string } => {
    if (kind === "attB") return { left: arms.bLeft, right: arms.bRight };
    if (kind === "attP") return { left: GW_P_LEFT, right: GW_P_RIGHT };
    if (kind === "attL") return { left: GW_P_LEFT, right: arms.bRight };
    return { left: arms.bLeft, right: GW_P_RIGHT };
  })();
  return {
    sequence: `${parts.left}${arms.core}${parts.right}`,
    leftLength: parts.left.length,
    rightLength: parts.right.length,
  };
}

function gwSiteTop(kind: AttKind, variant: AttVariant, strand: Strand): string {
  const geometry = gwSiteGeometry(kind, variant);
  return strand === 1 ? geometry.sequence : gwReverseComplement(geometry.sequence);
}

type GatewayFragmentPart =
  | string
  | { readonly kind: AttKind; readonly variant: AttVariant; readonly strand: Strand };

function gwAssembleFragment(
  topology: Topology,
  parts: readonly GatewayFragmentPart[],
): GatewayFragment {
  let residues = "";
  const sites: GatewaySite[] = [];
  for (const part of parts) {
    if (typeof part === "string") {
      residues += part.toUpperCase();
      continue;
    }
    const sequence = gwSiteTop(part.kind, part.variant, part.strand);
    const geometry = gwSiteGeometry(part.kind, part.variant);
    const start = residues.length;
    const end = start + sequence.length;
    const prefixLength = part.strand === 1 ? geometry.leftLength : geometry.rightLength;
    const coreStart = start + prefixLength;
    const coreEnd = coreStart + 15;
    sites.push({
      kind: part.kind,
      variant: part.variant,
      strand: part.strand,
      start,
      end,
      coreStart,
      coreEnd,
    });
    residues += sequence;
  }
  return { residues, topology, sites };
}

function gwLinearFragment(parts: readonly GatewayFragmentPart[]): GatewayFragment {
  return gwAssembleFragment("linear", parts);
}

function gwCircularFragment(parts: readonly GatewayFragmentPart[]): GatewayFragment {
  return gwAssembleFragment("circular", parts);
}

function gwSiteLabel(site: Pick<GatewaySite, "kind" | "variant" | "strand">): string {
  return `${site.kind}${String(site.variant)}${site.strand === -1 ? "r" : ""}`;
}

function gwOracleProduct(
  host: GatewayFragment,
  sources: readonly GatewayFragment[],
  resultSiteSpecs: readonly GatewayResultSiteSpec[],
): GatewayProductOracle {
  if (resultSiteSpecs.length !== sources.length + 1) {
    throw new Error("oracle expects one more result site than sources");
  }
  let residues = "";
  const sites: GatewaySite[] = [];
  const appendSite = (spec: GatewayResultSiteSpec): void => {
    const sequence = gwSiteTop(spec.kind, spec.variant, spec.strand);
    const geometry = gwSiteGeometry(spec.kind, spec.variant);
    const start = residues.length;
    const prefixLength = spec.strand === 1 ? geometry.leftLength : geometry.rightLength;
    const coreStart = start + prefixLength;
    const coreEnd = coreStart + 15;
    residues += sequence;
    sites.push({
      kind: spec.kind,
      variant: spec.variant,
      strand: spec.strand,
      start,
      end: residues.length,
      coreStart,
      coreEnd,
    });
  };
  const firstSpec = resultSiteSpecs[0];
  if (firstSpec === undefined) throw new Error("oracle needs a first result site");
  appendSite(firstSpec);
  sources.forEach((source, index) => {
    const left = source.sites[0];
    const right = source.sites[1];
    if (left === undefined || right === undefined) throw new Error("oracle source needs two sites");
    residues += source.residues.slice(left.end, right.start);
    const nextSpec = resultSiteSpecs[index + 1];
    if (nextSpec === undefined) throw new Error("oracle missing result site");
    appendSite(nextSpec);
  });
  const hostLeft = host.sites[0];
  const hostRight = host.sites[1];
  if (hostLeft === undefined || hostRight === undefined) {
    throw new Error("oracle host needs two sites");
  }
  residues += host.residues.slice(hostRight.end) + host.residues.slice(0, hostLeft.start);
  return { residues, sites };
}

const GW_DONOR_PREFIX = "GATTACAGT";
const GW_DONOR_STUFFER = "CGTAGCTAAGCTTCCGGAATT";
const GW_DONOR_SUFFIX = "TTGCAAGGTC";
const GW_INSERT_PREFIX = "ACGTTA";
const GW_INSERT_SUFFIX = "GGATCC";
const GW_DEST_PREFIX = "TTGACAGG";
const GW_DEST_SUFFIX = "CCTGAAGT";
const GW_DEST_STUFFER = "GCTTACGGAATCCTAGGCTA";
const GW_INSERT_BODIES = [
  "ACGTTGCAAGTCCTAGGA",
  "TTGACCGGATAAGCTTCG",
  "CAGTCGATACGGTTAACC",
  "GGCATTACGATCTAGGA",
] as const;
const GW_ENTRY_BACKBONES = [
  "AACCGGTTAGCTAGGATCC",
  "TTGGCCAATCGGTACCTAG",
  "CCGGTTAACGGAATTCCTA",
  "GGAACCCTTAAGGTTCGAT",
] as const;

interface GatewayDescriptor {
  readonly leftVariant: AttVariant;
  readonly leftStrand: Strand;
  readonly rightVariant: AttVariant;
  readonly rightStrand: Strand;
  readonly body: string;
}

interface GatewayScheme {
  readonly fragments: readonly GatewayDescriptor[];
  readonly expectedSites: readonly GatewayResultSiteSpec[];
}

const GW_SCHEMES: Readonly<Record<1 | 2, GatewayScheme>> = {
  1: {
    fragments: [
      {
        leftVariant: 1,
        leftStrand: 1,
        rightVariant: 2,
        rightStrand: -1,
        body: GW_INSERT_BODIES[0],
      },
    ],
    expectedSites: [
      { kind: "attB", variant: 1, strand: 1 },
      { kind: "attB", variant: 2, strand: -1 },
    ],
  },
  2: {
    fragments: [
      { leftVariant: 1, leftStrand: 1, rightVariant: 5, rightStrand: 1, body: GW_INSERT_BODIES[0] },
      {
        leftVariant: 5,
        leftStrand: 1,
        rightVariant: 2,
        rightStrand: -1,
        body: GW_INSERT_BODIES[1],
      },
    ],
    expectedSites: [
      { kind: "attB", variant: 1, strand: 1 },
      { kind: "attB", variant: 5, strand: 1 },
      { kind: "attB", variant: 2, strand: -1 },
    ],
  },
};

function gwDonorFragment(
  leftVariant: AttVariant,
  leftStrand: Strand,
  rightVariant: AttVariant,
  rightStrand: Strand,
): GatewayFragment {
  return gwCircularFragment([
    GW_DONOR_PREFIX,
    { kind: "attP", variant: leftVariant, strand: leftStrand },
    GW_DONOR_STUFFER,
    { kind: "attP", variant: rightVariant, strand: rightStrand },
    GW_DONOR_SUFFIX,
  ]);
}

function gwInsertFragment(
  leftVariant: AttVariant,
  leftStrand: Strand,
  body: string,
  rightVariant: AttVariant,
  rightStrand: Strand,
): GatewayFragment {
  return gwLinearFragment([
    GW_INSERT_PREFIX,
    { kind: "attB", variant: leftVariant, strand: leftStrand },
    body,
    { kind: "attB", variant: rightVariant, strand: rightStrand },
    GW_INSERT_SUFFIX,
  ]);
}

function gwDestinationFragment(): GatewayFragment {
  return gwCircularFragment([
    GW_DEST_PREFIX,
    { kind: "attR", variant: 1, strand: 1 },
    GW_DEST_STUFFER,
    { kind: "attR", variant: 2, strand: -1 },
    GW_DEST_SUFFIX,
  ]);
}

function gwEntryFragment(
  left: GatewayResultSiteSpec,
  body: string,
  right: GatewayResultSiteSpec,
  backbone: string,
): GatewayFragment {
  return gwCircularFragment([left, body, right, backbone]);
}

function gwBpExpectedSites(
  descriptor: GatewayDescriptor,
): readonly [GatewayResultSiteSpec, GatewayResultSiteSpec] {
  return [
    {
      kind: descriptor.leftStrand === 1 ? "attL" : "attR",
      variant: descriptor.leftVariant,
      strand: descriptor.leftStrand,
    },
    {
      kind: descriptor.rightStrand === 1 ? "attR" : "attL",
      variant: descriptor.rightVariant,
      strand: descriptor.rightStrand,
    },
  ];
}

function gwCircularFragmentFromProduct(product: GatewayProductOracle): GatewayFragment {
  return { residues: product.residues, topology: "circular", sites: product.sites };
}

function gwSiteFeatures(fragment: GatewayFragment): readonly GenbankFeature[] {
  return fragment.sites.map((site) => ({
    type: "misc_feature",
    start: site.start + 1,
    end: site.end,
    label: gwSiteLabel(site),
    reverse: site.strand === -1,
  }));
}

function gwRangeFeature(type: string, label: string, start0: number, end0: number): GenbankFeature {
  return { type, start: start0 + 1, end: end0, label, reverse: false };
}

function gwWriteFile(
  directory: string,
  fileName: string,
  name: string,
  topology: Topology,
  residues: string,
  features: readonly GenbankFeature[],
): string {
  return writeGenbank(path.join(directory, fileName), {
    name,
    topology,
    residues,
    features,
    definition: "Gateway cloning synthetic fixture.",
    nameWidth: 20,
    sortFeatures: true,
  });
}

interface GatewayBpFixture {
  readonly donorName: string;
  readonly insertName: string;
  readonly donorPath: string;
  readonly insertPath: string;
  readonly oracle: GatewayProductOracle;
  readonly markerName: string;
  readonly markerFeature: GenbankFeature;
}

interface GatewayLrFixture {
  readonly entryNames: readonly string[];
  readonly entryPaths: readonly string[];
  readonly destinationName: string;
  readonly destinationPath: string;
  readonly oracle: GatewayProductOracle;
}

interface GatewayBpLrFixture {
  readonly insertNames: readonly string[];
  readonly donorNames: readonly string[];
  readonly insertPaths: readonly string[];
  readonly donorPaths: readonly string[];
  readonly destinationName: string;
  readonly destinationPath: string;
  readonly intermediateOracles: readonly GatewayProductOracle[];
  readonly finalOracle: GatewayProductOracle;
}

interface GatewayFixtureSet {
  readonly bp: GatewayBpFixture;
  readonly lr2: GatewayLrFixture;
  readonly bplr2: GatewayBpLrFixture;
  readonly record: Vf06FixtureRecord;
}

const GW_DESTINATION_NAME = "GW_DESTINATION";

function createGatewayFixtures(root: string): GatewayFixtureSet {
  const directory = path.join(root, "fixtures");
  mkdirSync(directory, { recursive: true });
  const destination = gwDestinationFragment();
  const destinationPath = gwWriteFile(
    directory,
    "gw-destination.gb",
    GW_DESTINATION_NAME,
    "circular",
    destination.residues,
    gwSiteFeatures(destination),
  );

  const bpDescriptor = GW_SCHEMES[1].fragments[0]!;
  if (bpDescriptor === undefined) throw new Error("BP descriptor missing");
  const bpDonor = gwDonorFragment(
    bpDescriptor.leftVariant,
    bpDescriptor.leftStrand,
    bpDescriptor.rightVariant,
    bpDescriptor.rightStrand,
  );
  const bpInsert = gwInsertFragment(
    bpDescriptor.leftVariant,
    bpDescriptor.leftStrand,
    bpDescriptor.body,
    bpDescriptor.rightVariant,
    bpDescriptor.rightStrand,
  );
  const markerStart = (bpInsert.sites[0]?.end ?? 0) + 2;
  const markerEnd = markerStart + 10;
  const markerName = "GW_BODY_MARKER";
  const markerFeature = gwRangeFeature("misc_feature", markerName, markerStart, markerEnd);
  const bpDonorPath = gwWriteFile(
    directory,
    "gw-bp-donor.gb",
    "GW_BP_DONOR",
    "circular",
    bpDonor.residues,
    gwSiteFeatures(bpDonor),
  );
  const bpInsertPath = gwWriteFile(
    directory,
    "gw-bp-insert.gb",
    "GW_BP_INSERT",
    "linear",
    bpInsert.residues,
    [...gwSiteFeatures(bpInsert), markerFeature],
  );
  const bpOracle = gwOracleProduct(bpDonor, [bpInsert], gwBpExpectedSites(bpDescriptor));

  const lrScheme = GW_SCHEMES[2]!;
  const lrFragments = lrScheme.fragments.map((descriptor, index) => {
    const [left, right] = gwBpExpectedSites(descriptor);
    const backbone = GW_ENTRY_BACKBONES[index];
    if (backbone === undefined) throw new Error(`entry backbone ${String(index)} missing`);
    return gwEntryFragment(left, descriptor.body, right, backbone);
  });
  const lrEntryNames = lrFragments.map((_fragment, index) => `GW_LR2_ENTRY_${String(index + 1)}`);
  const lrEntryPaths = lrFragments.map((fragment, index) =>
    gwWriteFile(
      directory,
      `gw-lr2-entry-${String(index + 1)}.gb`,
      lrEntryNames[index] ?? "GW_LR2_ENTRY",
      "circular",
      fragment.residues,
      gwSiteFeatures(fragment),
    ),
  );
  const lrOracle = gwOracleProduct(destination, lrFragments, lrScheme.expectedSites);

  const bplrScheme = GW_SCHEMES[2]!;
  const bplrInsertNames: string[] = [];
  const bplrDonorNames: string[] = [];
  const bplrInsertPaths: string[] = [];
  const bplrDonorPaths: string[] = [];
  const bplrPairs = bplrScheme.fragments.map((descriptor, index) => {
    const insert = gwInsertFragment(
      descriptor.leftVariant,
      descriptor.leftStrand,
      descriptor.body,
      descriptor.rightVariant,
      descriptor.rightStrand,
    );
    const donor = gwDonorFragment(
      descriptor.leftVariant,
      descriptor.leftStrand,
      descriptor.rightVariant,
      descriptor.rightStrand,
    );
    const insertName = `GW_BPLR2_INSERT_${String(index + 1)}`;
    const donorName = `GW_BPLR2_DONOR_${String(index + 1)}`;
    bplrInsertNames.push(insertName);
    bplrDonorNames.push(donorName);
    bplrInsertPaths.push(
      gwWriteFile(
        directory,
        `gw-bplr2-insert-${String(index + 1)}.gb`,
        insertName,
        "linear",
        insert.residues,
        gwSiteFeatures(insert),
      ),
    );
    bplrDonorPaths.push(
      gwWriteFile(
        directory,
        `gw-bplr2-donor-${String(index + 1)}.gb`,
        donorName,
        "circular",
        donor.residues,
        gwSiteFeatures(donor),
      ),
    );
    return { descriptor, insert, donor };
  });
  const intermediateOracles = bplrPairs.map((pair) =>
    gwOracleProduct(pair.donor, [pair.insert], gwBpExpectedSites(pair.descriptor)),
  );
  const finalOracle = gwOracleProduct(
    destination,
    intermediateOracles.map(gwCircularFragmentFromProduct),
    bplrScheme.expectedSites,
  );

  const record = fixtureRecord({
    id: "gateway-bp-lr-bplr2",
    files: [
      { name: "gw-destination.gb", role: "destination", path: destinationPath },
      { name: "gw-bp-donor.gb", role: "bp-donor", path: bpDonorPath },
      { name: "gw-bp-insert.gb", role: "bp-insert", path: bpInsertPath },
      ...lrEntryPaths.map((entryPath, index) => ({
        name: `gw-lr2-entry-${String(index + 1)}.gb`,
        role: `lr-entry-${String(index + 1)}`,
        path: entryPath,
      })),
      ...bplrInsertPaths.map((insertPath, index) => ({
        name: `gw-bplr2-insert-${String(index + 1)}.gb`,
        role: `bplr-insert-${String(index + 1)}`,
        path: insertPath,
      })),
      ...bplrDonorPaths.map((donorPath, index) => ({
        name: `gw-bplr2-donor-${String(index + 1)}.gb`,
        role: `bplr-donor-${String(index + 1)}`,
        path: donorPath,
      })),
    ],
  });

  return {
    bp: {
      donorName: "GW_BP_DONOR",
      insertName: "GW_BP_INSERT",
      donorPath: bpDonorPath,
      insertPath: bpInsertPath,
      oracle: bpOracle,
      markerName,
      markerFeature,
    },
    lr2: {
      entryNames: lrEntryNames,
      entryPaths: lrEntryPaths,
      destinationName: GW_DESTINATION_NAME,
      destinationPath,
      oracle: lrOracle,
    },
    bplr2: {
      insertNames: bplrInsertNames,
      donorNames: bplrDonorNames,
      insertPaths: bplrInsertPaths,
      donorPaths: bplrDonorPaths,
      destinationName: GW_DESTINATION_NAME,
      destinationPath,
      intermediateOracles,
      finalOracle,
    },
    record,
  };
}

async function openGateway(page: Page, itemLabel: string): Promise<Locator> {
  return openActionsSubmenuItem(page, "Gateway Cloning", itemLabel, "gateway-dialog");
}

async function pickGatewaySource(
  dialog: Locator,
  roleKey: string,
  documentName: string,
): Promise<void> {
  await dialog.getByTestId(`gateway-role-${roleKey}`).click();
  const testId = `gateway-${roleKey}-source`;
  const value = await optionValueFor(dialog, testId, documentName);
  await dialog.getByTestId(testId).selectOption(value);
  await expect(dialog.getByTestId(`gateway-${roleKey}-document`)).toContainText(documentName);
}

async function expectGatewaySitesExtracted(dialog: Locator, roleKey: string): Promise<void> {
  await dialog.getByTestId(`gateway-role-${roleKey}`).click();
  await expect(dialog.getByTestId(`gateway-${roleKey}-sites-status`)).toContainText(
    "Extracted sites:",
  );
}

interface GatewayRoleStatus {
  readonly role: string;
  readonly dataStatus: string | null;
  readonly sitesStatus: string;
}

async function gatewaySourceSnapshot(
  dialog: Locator,
  roleKeys: readonly string[],
  activeRole: string,
): Promise<readonly GatewayRoleStatus[]> {
  const statuses: GatewayRoleStatus[] = [];
  for (const roleKey of roleKeys) {
    await dialog.getByTestId(`gateway-role-${roleKey}`).click();
    const roleButton = dialog.getByTestId(`gateway-role-${roleKey}`);
    statuses.push({
      role: roleKey,
      dataStatus: await roleButton.getAttribute("data-status"),
      sitesStatus: await textOf(dialog.getByTestId(`gateway-${roleKey}-sites-status`)),
    });
  }
  await dialog.getByTestId(`gateway-role-${activeRole}`).click();
  return statuses;
}

interface GatewayPreviewObservation {
  readonly readiness: string | null;
  readonly createProductName: string;
  readonly previewProductName: string;
  readonly residues: string;
  readonly facts: string;
  readonly sites: readonly string[];
  readonly junctions: readonly string[];
  readonly composition: readonly string[];
  readonly annotations: string;
  readonly creationOrder: readonly string[];
  readonly selector: readonly {
    readonly testId: string;
    readonly text: string;
    readonly pressed: string | null;
  }[];
  readonly previewLabel: string | null;
}

async function gatewayListTexts(dialog: Locator, testId: string): Promise<readonly string[]> {
  const items = dialog.getByTestId(testId).locator("li");
  const count = await items.count();
  const texts: string[] = [];
  for (let index = 0; index < count; index += 1) {
    texts.push(((await items.nth(index).textContent()) ?? "").replace(/\s+/gu, " ").trim());
  }
  return texts;
}

async function readGatewayPreview(dialog: Locator): Promise<GatewayPreviewObservation> {
  const selectorGroup = dialog.getByTestId("gateway-preview-selector");
  const selector: { testId: string; text: string; pressed: string | null }[] = [];
  if ((await selectorGroup.count()) > 0) {
    const buttons = selectorGroup.locator("button");
    const count = await buttons.count();
    for (let index = 0; index < count; index += 1) {
      const button = buttons.nth(index);
      selector.push({
        testId: (await button.getAttribute("data-testid")) ?? "",
        text: ((await button.textContent()) ?? "").trim(),
        pressed: await button.getAttribute("aria-pressed"),
      });
    }
  }
  const previewLabelLocator = dialog.getByTestId("gateway-preview-label");
  return {
    readiness: await dialog.getByTestId("gateway-readiness").getAttribute("data-state"),
    createProductName: await dialog.getByTestId("gateway-product-name").inputValue(),
    previewProductName: await textOf(dialog.getByTestId("gateway-preview-product-name")),
    residues: ((await dialog.getByTestId("gateway-product-residues").textContent()) ?? "").trim(),
    facts: await textOf(dialog.getByTestId("gateway-product-facts")),
    sites: await gatewayListTexts(dialog, "gateway-product-sites"),
    junctions: await gatewayListTexts(dialog, "gateway-product-junctions"),
    composition: await gatewayListTexts(dialog, "gateway-product-composition"),
    annotations: await textOf(dialog.getByTestId("gateway-product-annotations")),
    creationOrder: (await gatewayListTexts(dialog, "gateway-creation-order")).map((line) =>
      line.replace(/^\d+\.\s*/u, ""),
    ),
    selector,
    previewLabel:
      (await previewLabelLocator.count()) === 0 ? null : await textOf(previewLabelLocator),
  };
}

function gatewayFeatureRows(oracle: GatewayProductOracle): readonly Vf06FeatureFact[] {
  return oracle.sites.map((site) => ({
    name: gwSiteLabel(site),
    location: `${String(site.start)}\u2013${String(site.end)}`,
  }));
}

function bpExpectedFeatures(bp: GatewayBpFixture): readonly Vf06FeatureFact[] {
  // The synthetic marker was placed two bases after the insert's first attB
  // site; the product starts with that site's result geometry (attL1).
  const leftSiteEnd = bp.markerFeature.start - 1 - 2;
  const siteZeroLength = bp.oracle.sites[0]?.end ?? 0;
  const markerSourceStart0 = bp.markerFeature.start - 1;
  const markerSourceLength = bp.markerFeature.end - markerSourceStart0;
  const markerProductStart0 = siteZeroLength + (markerSourceStart0 - leftSiteEnd);
  const markerProductEnd = markerProductStart0 + markerSourceLength;
  return [
    {
      name: bp.markerName,
      location: `${String(markerProductStart0)}\u2013${String(markerProductEnd)}`,
    },
    ...gatewayFeatureRows(bp.oracle),
  ];
}

function expectGatewayPreviewMatches(
  observation: GatewayPreviewObservation,
  expected: {
    readonly oracle: GatewayProductOracle;
    readonly historyLabel: string;
    readonly createProductName?: string;
    readonly previewProductName?: string;
  },
): void {
  expect(observation.readiness).toBe("ready");
  if (expected.createProductName !== undefined) {
    expect(observation.createProductName).toBe(expected.createProductName);
  }
  if (expected.previewProductName !== undefined) {
    expect(observation.previewProductName).toBe(expected.previewProductName);
  }
  expect(observation.residues).toBe(expected.oracle.residues);
  expect(observation.facts).toContain(`${String(expected.oracle.residues.length)} bp`);
  expect(observation.facts).toContain(expected.historyLabel);
  expect(observation.sites).toHaveLength(expected.oracle.sites.length);
  expect(observation.junctions).toHaveLength(expected.oracle.sites.length);
  expected.oracle.sites.forEach((site, index) => {
    const row = observation.sites[index] ?? "";
    expect(row).toContain(gwSiteLabel(site));
    expect(row).toContain(`[${String(site.start)}, ${String(site.end)})`);
    expect(row).toContain(`core [${String(site.coreStart)}, ${String(site.coreEnd)})`);
  });
  for (const junction of observation.junctions) {
    expect(junction).toMatch(/^J\d+\s+\S+\s+·\s+[+-]\s+strand\s+·\s+position\s+\d+/u);
  }
  expect(observation.composition.length).toBeGreaterThan(0);
  expect(observation.annotations).toContain("planned");
}

async function expectCreatedGatewayProduct(
  page: Page,
  expected: {
    readonly name: string;
    readonly oracle: GatewayProductOracle;
    readonly features: readonly Vf06FeatureFact[];
    readonly historyLabels: readonly string[];
    readonly historyLabel: string;
    readonly historyOccurrence: number;
    readonly historyParamsContains: readonly string[];
  },
): Promise<{
  readonly facts: DocumentFacts;
  readonly residues: string;
  readonly features: readonly Vf06FeatureFact[];
  readonly historyLabels: readonly string[];
  readonly selectedHistoryLabel: string;
  readonly parameters: string;
}> {
  await expect(page.getByRole("tab", { name: expected.name, exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const facts = await documentFacts(page);
  expect(facts).toMatchObject({
    length: `${String(expected.oracle.residues.length)} bp`,
    topology: "circular",
    features: String(expected.features.length),
    primers: "0",
    history: String(expected.historyLabels.length),
  });
  await openView(page, "Sequence");
  const residues = await renderedSequence(page);
  expect(residues).toBe(expected.oracle.residues);
  await openView(page, "Features");
  const features = await featureRows(page);
  expectFeatureFactsEqual(features, expected.features);
  const history = await historySnapshot(
    page,
    new RegExp(`^${expected.historyLabel}$`, "u"),
    expected.historyOccurrence,
  );
  expect(history.labels).toEqual([...expected.historyLabels]);
  for (const fragment of expected.historyParamsContains) {
    expect(history.parameters).toContain(fragment);
  }
  return {
    facts,
    residues,
    features,
    historyLabels: history.labels,
    selectedHistoryLabel: history.selectedLabel,
    parameters: history.parameters,
  };
}

function gatewayExpected(
  oracle: GatewayProductOracle,
  historyLabel: string,
  extra: Record<string, unknown>,
): Vf06ExpectedFacts {
  return {
    productResidues: oracle.residues,
    productLength: oracle.residues.length,
    productTopology: "circular",
    productFeatures: gatewayFeatureRows(oracle),
    historyLabel,
    resultSites: oracle.sites.map((site) => ({
      name: gwSiteLabel(site),
      start: site.start,
      end: site.end,
      coreStart: site.coreStart,
      coreEnd: site.coreEnd,
      strand: site.strand === 1 ? "+" : "-",
    })),
    ...extra,
  };
}

async function captureGatewaySources(
  context: Vf06CaptureContext,
  stateId: string,
  fixture: Vf06FixtureRecord,
  expected: Vf06ExpectedFacts,
  workflow: Record<string, unknown>,
  roleStatuses: readonly GatewayRoleStatus[],
  activeRole: string,
): Promise<void> {
  await writeVf06Capture(context, stateId, {
    fixture,
    expected,
    workflow,
    observed: {
      selector: '[data-testid="gateway-dialog"]',
      activeRole,
      sources: roleStatuses,
      selectors: [
        "gateway-dialog",
        "gateway-role-selector",
        "gateway-source-panel",
        "gateway-sites-status",
      ],
    },
    assertions: [
      "sources were selected through the real Actions > Gateway Cloning menu and source selectors",
      "extracted revision-bound att sites are visible for every role",
      "expected Gateway product residues, result sites and History label recorded",
    ],
  });
}

async function captureGatewayPreview(
  context: Vf06CaptureContext,
  stateId: string,
  fixture: Vf06FixtureRecord,
  expected: Vf06ExpectedFacts,
  workflow: Record<string, unknown>,
  dialog: Locator,
  observation: GatewayPreviewObservation,
): Promise<void> {
  await expect(dialog.getByTestId("gateway-product-preview")).toBeVisible();
  await writeVf06Capture(context, stateId, {
    fixture,
    expected,
    workflow,
    observed: {
      dialogSelector: '[data-testid="gateway-dialog"]',
      ...observation,
      selectors: [
        "gateway-dialog",
        "gateway-product-preview",
        "gateway-product-residues",
        "gateway-product-facts",
        "gateway-product-sites",
        "gateway-product-junctions",
        "gateway-product-composition",
        "gateway-preview-selector",
        "gateway-creation-order",
      ],
    },
    assertions: [
      "ready Gateway product preview renders exact residues, result sites, att-site joins and composition",
      "science facts and History label are visible and match the independent oracle",
      "creation order and preview selector state are recorded from the live dialog",
    ],
  });
}

async function captureGatewayHistory(
  context: Vf06CaptureContext,
  stateId: string,
  fixture: Vf06FixtureRecord,
  expected: Vf06ExpectedFacts,
  workflow: Record<string, unknown>,
  snapshot: {
    readonly facts: DocumentFacts;
    readonly residues: string;
    readonly features: readonly Vf06FeatureFact[];
    readonly historyLabels: readonly string[];
    readonly selectedHistoryLabel: string;
    readonly parameters: string;
  },
): Promise<void> {
  await writeVf06Capture(context, stateId, {
    fixture,
    expected,
    workflow,
    observed: {
      selector: '[data-testid="history-label"]',
      ...snapshot,
      selectors: [
        "document-tab",
        "info-document-length",
        "info-document-topology",
        "info-document-features",
        "info-document-history",
        "features-table",
        "history-label",
        "history-event",
        "inspector-history-parameters",
      ],
    },
    assertions: [
      "created Gateway product matches the hand-derived residues, result-site features and History labels",
      "selected History node and parameters are visible in the History view",
      "source documents remain open and unmodified",
    ],
  });
}

export async function runGatewayBpCapture(context: Vf06CaptureContext): Promise<void> {
  const fixtures = createGatewayFixtures(context.root);
  const bp = fixtures.bp;
  await openFiles(context.page, context.app, [bp.donorPath, bp.insertPath]);
  await activateDocument(context.page, bp.insertName);
  const dialog = await openGateway(context.page, "BP Cloning\u2026");
  await expect(dialog.locator('[id="gateway-dialog-title"]')).toContainText("Gateway BP Cloning");
  await pickGatewaySource(dialog, "insert", bp.insertName);
  await expectGatewaySitesExtracted(dialog, "insert");
  await pickGatewaySource(dialog, "donor", bp.donorName);
  await expectGatewaySitesExtracted(dialog, "donor");
  const roleStatuses = await gatewaySourceSnapshot(dialog, ["insert", "donor"], "insert");
  const productName = `${bp.insertName} + ${bp.donorName} Entry Clone`;
  const expected = gatewayExpected(bp.oracle, GW_BP_HISTORY_LABEL, {
    productName,
    markerFeature: { name: bp.markerName },
  });
  await expect(dialog.getByTestId("gateway-readiness")).toHaveAttribute("data-state", "ready");
  expect(await dialog.getByTestId("gateway-product-name").inputValue()).toBe(productName);
  const previewObservation = await readGatewayPreview(dialog);
  expectGatewayPreviewMatches(previewObservation, {
    oracle: bp.oracle,
    historyLabel: GW_BP_HISTORY_LABEL,
    createProductName: productName,
    previewProductName: productName,
  });
  await captureGatewaySources(
    context,
    "Gateway-BP-sources",
    fixtures.record,
    expected,
    { menu: "Actions > Gateway Cloning > BP Cloning\u2026", mode: "bp", arity: 1 },
    roleStatuses,
    "insert",
  );
  await dialog.getByTestId("gateway-role-donor").click();
  await captureGatewayPreview(
    context,
    "Gateway-BP-product-preview",
    fixtures.record,
    expected,
    {
      menu: "Actions > Gateway Cloning > BP Cloning\u2026",
      mode: "bp",
      arity: 1,
      historyLabel: GW_BP_HISTORY_LABEL,
    },
    dialog,
    previewObservation,
  );
  await expect(dialog.getByTestId("gateway-product-create")).toHaveText("Clone");
  await dialog.getByTestId("gateway-product-create").click();
  await expect(dialog).toHaveCount(0);
  await expect(context.page.getByTestId("document-tab")).toHaveCount(3);
  const created = await expectCreatedGatewayProduct(context.page, {
    name: productName,
    oracle: bp.oracle,
    features: bpExpectedFeatures(bp),
    historyLabels: [GW_BP_HISTORY_LABEL],
    historyLabel: GW_BP_HISTORY_LABEL,
    historyOccurrence: 0,
    historyParamsContains: [
      "gateway-bp",
      "bp",
      bp.insertName,
      bp.donorName,
      String(bp.oracle.residues.length),
    ],
  });
  await captureGatewayHistory(
    context,
    "Gateway-BP-created-history",
    fixtures.record,
    expected,
    { createdProduct: productName, activeView: "History", historyLabel: GW_BP_HISTORY_LABEL },
    created,
  );
}

export async function runGatewayLr2Capture(context: Vf06CaptureContext): Promise<void> {
  const fixtures = createGatewayFixtures(context.root);
  const lr = fixtures.lr2;
  await openFiles(context.page, context.app, [lr.destinationPath, ...lr.entryPaths]);
  const dialog = await openGateway(context.page, "LR Cloning: Two Fragments\u2026");
  await expect(dialog.locator('[id="gateway-dialog-title"]')).toContainText(
    "Gateway LR Cloning (2 Fragments)",
  );
  for (const [index, name] of lr.entryNames.entries()) {
    await pickGatewaySource(dialog, `entry-${String(index + 1)}`, name);
    await expectGatewaySitesExtracted(dialog, `entry-${String(index + 1)}`);
  }
  await pickGatewaySource(dialog, "destination", lr.destinationName);
  await expectGatewaySitesExtracted(dialog, "destination");
  const roleStatuses = await gatewaySourceSnapshot(
    dialog,
    ["entry-1", "entry-2", "destination"],
    "entry-1",
  );
  const productName = `${[...lr.entryNames, lr.destinationName].join(" + ")} Expression Clone`;
  const expected = gatewayExpected(lr.oracle, GW_LR_HISTORY_LABEL, { productName });
  await expect(dialog.getByTestId("gateway-readiness")).toHaveAttribute("data-state", "ready");
  expect(await dialog.getByTestId("gateway-product-name").inputValue()).toBe(productName);
  const previewObservation = await readGatewayPreview(dialog);
  expectGatewayPreviewMatches(previewObservation, {
    oracle: lr.oracle,
    historyLabel: GW_LR_HISTORY_LABEL,
    createProductName: productName,
    previewProductName: productName,
  });
  await captureGatewaySources(
    context,
    "Gateway-LR2-sources",
    fixtures.record,
    expected,
    { menu: "Actions > Gateway Cloning > LR Cloning: Two Fragments\u2026", mode: "lr", arity: 2 },
    roleStatuses,
    "entry-1",
  );
  await dialog.getByTestId("gateway-role-destination").click();
  await captureGatewayPreview(
    context,
    "Gateway-LR2-product-preview",
    fixtures.record,
    expected,
    {
      menu: "Actions > Gateway Cloning > LR Cloning: Two Fragments\u2026",
      mode: "lr",
      arity: 2,
      historyLabel: GW_LR_HISTORY_LABEL,
    },
    dialog,
    previewObservation,
  );
  await expect(dialog.getByTestId("gateway-product-create")).toHaveText("Recombine");
  await dialog.getByTestId("gateway-product-create").click();
  await expect(dialog).toHaveCount(0);
  await expect(context.page.getByTestId("document-tab")).toHaveCount(4);
  const created = await expectCreatedGatewayProduct(context.page, {
    name: productName,
    oracle: lr.oracle,
    features: gatewayFeatureRows(lr.oracle),
    historyLabels: [GW_LR_HISTORY_LABEL],
    historyLabel: GW_LR_HISTORY_LABEL,
    historyOccurrence: 0,
    historyParamsContains: [
      "gateway-lr",
      "lr",
      "2",
      lr.destinationName,
      ...lr.entryNames,
      String(lr.oracle.residues.length),
    ],
  });
  await captureGatewayHistory(
    context,
    "Gateway-LR2-created-history",
    fixtures.record,
    expected,
    {
      createdProduct: productName,
      activeView: "History",
      historyLabel: GW_LR_HISTORY_LABEL,
    },
    created,
  );
}

interface BpLrSetup {
  readonly fixtures: GatewayFixtureSet;
  readonly dialog: Locator;
  readonly roleStatuses: readonly GatewayRoleStatus[];
  readonly intermediateName: string;
  readonly finalName: string;
}

async function prepareBpLr2(context: Vf06CaptureContext): Promise<BpLrSetup> {
  const fixtures = createGatewayFixtures(context.root);
  const bplr = fixtures.bplr2;
  await openFiles(context.page, context.app, [
    bplr.destinationPath,
    ...bplr.insertPaths.flatMap((insertPath, index) => {
      const donorPath = bplr.donorPaths[index];
      if (donorPath === undefined) throw new Error("donor path missing");
      return [insertPath, donorPath];
    }),
  ]);
  const dialog = await openGateway(context.page, "BP + LR Cloning: Two Fragments\u2026");
  await expect(dialog.locator('[id="gateway-dialog-title"]')).toContainText(
    "Gateway BP + LR Cloning (2 Fragment Pairs)",
  );
  for (let index = 0; index < 2; index += 1) {
    const insertName = bplr.insertNames[index];
    const donorName = bplr.donorNames[index];
    if (insertName === undefined || donorName === undefined) throw new Error("BP+LR name missing");
    await pickGatewaySource(dialog, `pair-${String(index + 1)}-insert`, insertName);
    await expectGatewaySitesExtracted(dialog, `pair-${String(index + 1)}-insert`);
    await pickGatewaySource(dialog, `pair-${String(index + 1)}-donor`, donorName);
    await expectGatewaySitesExtracted(dialog, `pair-${String(index + 1)}-donor`);
  }
  await pickGatewaySource(dialog, "destination", bplr.destinationName);
  await expectGatewaySitesExtracted(dialog, "destination");
  const roleStatuses = await gatewaySourceSnapshot(
    dialog,
    ["pair-1-insert", "pair-1-donor", "pair-2-insert", "pair-2-donor", "destination"],
    "pair-1-insert",
  );
  const intermediateName = `${bplr.insertNames[0] ?? ""} + ${bplr.donorNames[0] ?? ""} Entry Clone`;
  const intermediateNames = bplr.insertNames.map(
    (insertName, index) => `${insertName} + ${String(bplr.donorNames[index] ?? "")} Entry Clone`,
  );
  const finalName = `${[...intermediateNames, bplr.destinationName].join(" + ")} Expression Clone`;
  return { fixtures, dialog, roleStatuses, intermediateName, finalName };
}

export async function runGatewayBpLr2Capture(
  context: Vf06CaptureContext,
  options: { readonly compactFinalOnly: boolean },
): Promise<void> {
  const setup = await prepareBpLr2(context);
  const { fixtures, dialog, roleStatuses } = setup;
  const bplr = fixtures.bplr2;
  const finalOracle = bplr.finalOracle;
  const intermediateOracles = bplr.intermediateOracles;
  const firstIntermediate = intermediateOracles[0];
  if (firstIntermediate === undefined) throw new Error("missing intermediate oracle");
  const finalExpected = gatewayExpected(finalOracle, GW_LR_HISTORY_LABEL, {
    productName: setup.finalName,
    intermediateProducts: intermediateOracles.map((oracle, index) => ({
      name: `${bplr.insertNames[index] ?? ""} + ${bplr.donorNames[index] ?? ""} Entry Clone`,
      residues: oracle.residues,
      length: oracle.residues.length,
    })),
  });
  await expect(dialog.getByTestId("gateway-readiness")).toHaveAttribute("data-state", "ready");
  expect(await dialog.getByTestId("gateway-product-name").inputValue()).toBe(setup.finalName);
  await expect(dialog.getByTestId("gateway-preview-selector")).toBeVisible();
  if (options.compactFinalOnly) {
    await dialog.getByTestId("gateway-preview-final").click();
    const previewObservation = await readGatewayPreview(dialog);
    expectGatewayPreviewMatches(previewObservation, {
      oracle: finalOracle,
      historyLabel: GW_LR_HISTORY_LABEL,
      createProductName: setup.finalName,
      previewProductName: setup.finalName,
    });
    const overflow = await dialog.evaluate((element) => ({
      width: element.getBoundingClientRect().width,
      viewport: window.innerWidth,
      overflowX: getComputedStyle(element).overflowX,
    }));
    expect(overflow.width).toBeLessThanOrEqual(overflow.viewport + 1);
    await captureGatewayPreview(
      context,
      "Gateway-BPLR2-product-final",
      fixtures.record,
      finalExpected,
      {
        menu: "Actions > Gateway Cloning > BP + LR Cloning: Two Fragments\u2026",
        mode: "bp-lr",
        arity: 2,
        historyLabel: GW_LR_HISTORY_LABEL,
        compactOverflow: overflow,
      },
      dialog,
      previewObservation,
    );
    await dialog.getByTestId("gateway-cancel").click();
    await expect(dialog).toHaveCount(0);
    return;
  }

  await captureGatewaySources(
    context,
    "Gateway-BPLR2-sources",
    fixtures.record,
    finalExpected,
    {
      menu: "Actions > Gateway Cloning > BP + LR Cloning: Two Fragments\u2026",
      mode: "bp-lr",
      arity: 2,
    },
    roleStatuses,
    "pair-1-insert",
  );
  await dialog.getByTestId("gateway-role-destination").click();

  await dialog.getByTestId("gateway-preview-entry-0").click();
  const intermediateObservation = await readGatewayPreview(dialog);
  expectGatewayPreviewMatches(intermediateObservation, {
    oracle: firstIntermediate,
    historyLabel: GW_BP_HISTORY_LABEL,
    createProductName: setup.finalName,
    previewProductName: setup.intermediateName,
  });
  expect(intermediateObservation.selector).toHaveLength(3);
  expect(
    intermediateObservation.selector.find((entry) => entry.testId === "gateway-preview-entry-0")
      ?.pressed,
  ).toBe("true");
  const intermediateExpected = gatewayExpected(firstIntermediate, GW_BP_HISTORY_LABEL, {
    productName: setup.intermediateName,
    previewProductName: setup.intermediateName,
    finalProduct: {
      name: setup.finalName,
      residues: finalOracle.residues,
      length: finalOracle.residues.length,
    },
  });
  await captureGatewayPreview(
    context,
    "Gateway-BPLR2-product-intermediate",
    fixtures.record,
    intermediateExpected,
    {
      menu: "Actions > Gateway Cloning > BP + LR Cloning: Two Fragments\u2026",
      mode: "bp-lr",
      arity: 2,
      selectedPreview: "entry-0",
      visibleIntermediateAndFinal: true,
    },
    dialog,
    intermediateObservation,
  );

  await dialog.getByTestId("gateway-preview-final").click();
  const finalObservation = await readGatewayPreview(dialog);
  expectGatewayPreviewMatches(finalObservation, {
    oracle: finalOracle,
    historyLabel: GW_LR_HISTORY_LABEL,
    createProductName: setup.finalName,
    previewProductName: setup.finalName,
  });
  expect(finalObservation.selector).toHaveLength(3);
  expect(
    finalObservation.selector.find((entry) => entry.testId === "gateway-preview-final")?.pressed,
  ).toBe("true");
  expect(finalObservation.creationOrder).toHaveLength(3);
  expect(finalObservation.creationOrder[0]).toContain("Entry Clone");
  expect(finalObservation.creationOrder[1]).toContain("Entry Clone");
  expect(finalObservation.creationOrder[2]).toContain("Expression Clone");
  await captureGatewayPreview(
    context,
    "Gateway-BPLR2-product-final",
    fixtures.record,
    finalExpected,
    {
      menu: "Actions > Gateway Cloning > BP + LR Cloning: Two Fragments\u2026",
      mode: "bp-lr",
      arity: 2,
      selectedPreview: "final",
      visibleIntermediateAndFinal: true,
    },
    dialog,
    finalObservation,
  );

  await dialog.getByTestId("gateway-product-create").click();
  await expect(dialog).toHaveCount(0);
  await expect(context.page.getByTestId("document-tab")).toHaveCount(8);
  const createdTabs = await context.page.getByTestId("document-tab").allTextContents();
  const createdSlice = createdTabs.slice(5).map((text) => text.trim());
  expect(createdSlice).toHaveLength(3);
  const finalHistoryLabels = [
    GW_LR_HISTORY_LABEL,
    GW_BP_HISTORY_LABEL,
    GW_BP_HISTORY_LABEL,
  ] as const;
  const finalSnapshot = await expectCreatedGatewayProduct(context.page, {
    name: setup.finalName,
    oracle: finalOracle,
    features: gatewayFeatureRows(finalOracle),
    historyLabels: finalHistoryLabels,
    historyLabel: GW_LR_HISTORY_LABEL,
    historyOccurrence: 0,
    historyParamsContains: [
      "gateway-bp-lr",
      "bp-lr",
      '"arity": 2',
      "provenanceChildren",
      GW_BP_HISTORY_LABEL,
      String(finalOracle.residues.length),
    ],
  });
  await captureGatewayHistory(
    context,
    "Gateway-BPLR2-created-history-final",
    fixtures.record,
    finalExpected,
    {
      createdProduct: setup.finalName,
      activeView: "History",
      historyLabel: GW_LR_HISTORY_LABEL,
      createdTabs: createdSlice,
    },
    finalSnapshot,
  );

  const intermediateTab = context.page.getByRole("tab", {
    name: setup.intermediateName,
    exact: true,
  });
  await intermediateTab.click();
  await expect(intermediateTab).toHaveAttribute("aria-selected", "true");
  const intermediateSnapshot = await expectCreatedGatewayProduct(context.page, {
    name: setup.intermediateName,
    oracle: firstIntermediate,
    features: gatewayFeatureRows(firstIntermediate),
    historyLabels: [GW_BP_HISTORY_LABEL],
    historyLabel: GW_BP_HISTORY_LABEL,
    historyOccurrence: 0,
    historyParamsContains: [
      "gateway-bp",
      "gateway-bp-lr",
      '"pairIndex": 0',
      String(firstIntermediate.residues.length),
    ],
  });
  await captureGatewayHistory(
    context,
    "Gateway-BPLR2-created-history-intermediate",
    fixtures.record,
    intermediateExpected,
    {
      createdProduct: setup.intermediateName,
      activeView: "History",
      historyLabel: GW_BP_HISTORY_LABEL,
      workflowOperation: "gateway-bp-lr",
    },
    intermediateSnapshot,
  );
}

/* ------------------------------------------------------------------------- *
 * Bounded quality follow-up captures
 * ------------------------------------------------------------------------- */

const QUALITY_EXPECTED_FEATURES: readonly Vf06FeatureFact[] = [
  { name: "VEC_HEAD", location: "0\u2013120" },
  { name: "VEC_CORE", location: "1200\u20131400" },
  { name: "VEC_TAIL", location: "2400\u20132600" },
  { name: "INS_EDGE", location: "2600\u20132700" },
  { name: "INS_REGION", location: "2600\u20133400" },
  { name: "INS_INSIDE", location: "2800\u20133000" },
];

async function readProductFeatureNames(dialog: Locator): Promise<readonly string[]> {
  const rows = dialog.locator('button[data-testid^="assembly-product-inspector-feature-"]');
  const count = await rows.count();
  const names: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const text = ((await rows.nth(index).locator("strong").textContent()) ?? "").trim();
    names.push(text);
  }
  return names;
}

export async function runQualityProductStickyCapture(context: Vf06CaptureContext): Promise<void> {
  await resizeVr07(context.app, context.page, { label: "1280x800", width: 1280, height: 800 });
  const fixtures = writeTwoPartFixtures(context.root);
  const record = fixtureRecord({
    id: "quality-gibson-two-part",
    files: [
      { name: "glin-vector-linear.gb", role: "vector", path: fixtures.vector },
      { name: "glin-insert-linear.gb", role: "insert", path: fixtures.insert },
    ],
  });
  await openFiles(context.page, context.app, [fixtures.vector, fixtures.insert]);
  await activateDocument(context.page, VECTOR_NAME);
  const dialog = await openGibsonAssembly(context.page);
  await dialog.getByTestId("assembly-tab-fragments").click();
  await chooseRowSource(dialog, 0, INSERT_NAME);
  await selectRowFeature(
    dialog,
    0,
    WINDOW_FEATURE,
    `residues ${String(INSERT_SPAN.start + 1)}\u2013${String(INSERT_SPAN.end)}`,
  );
  const designed = await choosePrimers(context.page, dialog);
  expect(designed.ok, designed.ok ? "" : `${designed.code}: ${designed.text}`).toBe(true);
  if (!designed.ok) return;
  await dialog.getByTestId("assembly-tab-product").click();
  const science = await waitForScience(dialog);
  expect(science.outcome, science.text).toBe("product");
  await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText(
    `${GIBSON_PRODUCT_LENGTH.toLocaleString("en-US")} bp`,
  );
  await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
  await expect(dialog.getByTestId("assembly-junctions")).toHaveAttribute(
    "data-junction-count",
    "2",
  );
  await resizeVr07(context.app, context.page, context.viewport);
  await dialog.getByTestId("assembly-tab-product").click();
  await dialog.getByTestId("assembly-product-inspector-tab-sequence").click();
  await expect(dialog.getByTestId("assembly-product-inspector-sequence")).toBeVisible();
  const sequenceCanvas = dialog.getByTestId("assembly-product-inspector-residues-canvas");
  await expect(sequenceCanvas.locator(".veRowView")).toBeVisible();
  const compactRow = dialog.locator(".product-inspector__panel--sequence .veRowView");
  await expect
    .poll(async () => await compactRow.evaluate((row) => row.scrollHeight - row.clientHeight), {
      timeout: 10_000,
    })
    .toBeLessThanOrEqual(1);
  expect(
    await compactRow.evaluate((row) => getComputedStyle(row).overflowY),
    "the compact row view stays expanded",
  ).toBe("visible");
  const featureNames = await readProductFeatureNames(dialog);
  const expectedNames = QUALITY_EXPECTED_FEATURES.map((feature) => feature.name);
  expect([...featureNames].sort()).toEqual([...expectedNames].sort());
  expect(GIBSON_VECTOR_FEATURES.length).toBeGreaterThan(0);
  await dialog.evaluate((root) => {
    const body = root.querySelector<HTMLElement>(".modal__body");
    if (body !== null) {
      body.scrollTop = Math.min(420, Math.max(0, body.scrollHeight - body.clientHeight));
    }
  });
  await nextFrame(context.page);
  const geometry = await dialog.evaluate((root) => {
    const box = (node: Element | null): { top: number; bottom: number } | null => {
      if (node === null) return null;
      const rect = node.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom };
    };
    const body = root.querySelector<HTMLElement>(".modal__body");
    return {
      body: box(body),
      bodyScrollTop: body?.scrollTop ?? 0,
      bodyScrollMax: body === null ? 0 : body.scrollHeight - body.clientHeight,
      workflow: box(root.querySelector<HTMLElement>(".assembly-wizard__tabs")),
      inspector: box(root.querySelector<HTMLElement>(".product-inspector > .og-tabstrip")),
    };
  });
  expect(geometry.body, "compact body renders").not.toBeNull();
  expect(geometry.workflow, "compact workflow strip renders").not.toBeNull();
  expect(geometry.inspector, "compact inspector strip renders").not.toBeNull();
  expect(geometry.bodyScrollTop).toBeGreaterThan(0);
  expect(geometry.bodyScrollMax).toBeGreaterThanOrEqual(geometry.bodyScrollTop);
  if (geometry.body !== null && geometry.workflow !== null && geometry.inspector !== null) {
    expect(geometry.workflow.top).toBeGreaterThanOrEqual(geometry.body.top - 1);
    expect(geometry.workflow.top).toBeLessThanOrEqual(geometry.body.top + 1);
    expect(geometry.inspector.top).toBeGreaterThanOrEqual(geometry.workflow.bottom - 1);
    expect(geometry.inspector.top).toBeLessThanOrEqual(geometry.workflow.bottom + 1);
    expect(geometry.inspector.bottom).toBeLessThanOrEqual(geometry.body.bottom + 1);
  }
  await writeVf06Capture(context, "Quality-product-sticky-strips", {
    fixture: record,
    expected: {
      productName: `Gibson Assembly of ${VECTOR_NAME} + ${INSERT_NAME}`,
      productResidues: GIBSON_PRODUCT_RESIDUES,
      productLength: GIBSON_PRODUCT_RESIDUES.length,
      productTopology: "circular",
      productFeatures: QUALITY_EXPECTED_FEATURES,
      historyLabel: "GIBSON ASSEMBLY",
    },
    workflow: {
      menu: "Actions > Gibson Assembly\u00ae > Insert Fragment\u2026",
      view: "Compact Product > Sequence tab with the modal body scrolled under the sticky tab strips",
      viewport: context.viewport,
    },
    observed: {
      selector: '[data-testid="assembly-dialog"]',
      productLength: await textOf(dialog.getByTestId("assembly-product-length-0")),
      productTopology: await textOf(dialog.getByTestId("assembly-product-topology-0")),
      junctionCount: await dialog
        .getByTestId("assembly-junctions")
        .getAttribute("data-junction-count"),
      featureNames,
      stickyGeometry: geometry,
      selectors: [
        "assembly-dialog",
        "assembly-wizard__tabs",
        "product-inspector > .og-tabstrip",
        "assembly-product-inspector-sequence",
        "assembly-product-inspector-residues",
      ],
    },
    assertions: [
      "compact Product view pins the workflow strip and inspector tab strip at the body top in order",
      "the modal body is the single scroll surface while the OVE sequence rows stay expanded",
      "product length, topology, junction count and mapped feature names match the hand-derived fixture",
    ],
  });
}

// eslint-disable-next-line complexity -- one small GenBank feature parser for the synthetic stress fixture
function parseFixtureFeatures(filePath: string): readonly Vf06FeatureFact[] {
  const lines = readFileSync(filePath, "utf8").split("\n");
  const features: Vf06FeatureFact[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const match = /^\s{5}(\S+)\s+(?:complement\()?(\d+)\.\.(\d+)\)?/u.exec(line);
    if (match === null) continue;
    const start = Number(match[2]) - 1;
    const end = Number(match[3]);
    let label = "";
    for (let next = index + 1; next < lines.length; next += 1) {
      const candidate = lines[next] ?? "";
      if (candidate.trim() !== "" && !/^\s{21}/u.test(candidate)) break;
      const labelMatch = /\/label="([^"]+)"/u.exec(candidate);
      if (labelMatch !== null) {
        label = labelMatch[1] ?? "";
        break;
      }
    }
    if (label !== "") {
      features.push({ name: label, location: `${String(start)}\u2013${String(end)}` });
    }
  }
  return features;
}

function parseFixtureResidues(filePath: string): string {
  const text = readFileSync(filePath, "utf8");
  const origin = text.slice(text.indexOf("ORIGIN"));
  const residues: string[] = [];
  for (const line of origin.split("\n").slice(1)) {
    if (line.startsWith("//")) break;
    residues.push(line.replace(/[^A-Za-z]/gu, ""));
  }
  return residues.join("").toUpperCase();
}

export async function runQualitySequenceLabelsCapture(context: Vf06CaptureContext): Promise<void> {
  const fixturePath = writeVr07StressOverviewFixture(context.root);
  const residues = parseFixtureResidues(fixturePath);
  const features = parseFixtureFeatures(fixturePath);
  expect(residues).toHaveLength(3600);
  expect(features.length).toBeGreaterThan(0);
  const record = fixtureRecord({
    id: "quality-stress-overview",
    files: [{ name: "vr07-stress-overview.gb", role: "sequence-document", path: fixturePath }],
  });
  await openThroughSeam(context.page, context.app, fixturePath, 1);
  const toolbar = context.page.getByRole("toolbar", { name: "Document toolbar" });
  await toolbar.getByRole("button", { name: "Project" }).click();
  await expect(context.page.getByRole("complementary", { name: "Project" })).toHaveCount(0);
  await toolbar.getByRole("button", { name: "Info" }).click();
  await expect(context.page.getByRole("complementary", { name: "Info" })).toHaveCount(0);
  await openView(context.page, "Sequence");
  const section = context.page.getByTestId("sequence-minimap");
  await expect(section).toBeVisible();
  const disclosure = context.page.getByTestId("sequence-minimap-disclosure");
  if ((await disclosure.getAttribute("open")) === null) {
    await disclosure.locator("summary").click();
  }
  await expect(disclosure).toHaveAttribute("open", "");
  const first = context.page
    .getByTestId("sequence-minimap-list")
    .getByTestId("sequence-minimap-feature-item")
    .first();
  await first.scrollIntoViewIfNeeded();
  await first.focus();
  await context.page.keyboard.press("Enter");
  await expect(section).toHaveAttribute("data-selected-feature", "genbank:feature:1");
  await context.page.locator(".view-panel--sequence").evaluate((panel) => {
    panel.scrollTop = 0;
  });
  await nextFrame(context.page);
  const surface = context.page.locator('.ove-surface--active[data-panel="sequence"]');
  await expect(surface.locator(".veRowView")).toBeVisible();
  const labels = await measureRenderedLabels(
    surface,
    ".veRowViewLabelsContainer .veLabelText:not(.veCutsiteLabel)",
    { visibleOnly: true },
  );
  expect(labels.length, "stress Sequence external labels render").toBeGreaterThan(0);
  expect(
    labels.some((label) => label.text.startsWith("VeryLongUnbrokenStressFeatureLabel")),
    "selected stress feature label is visible",
  ).toBe(true);
  for (const label of labels) {
    expect(label.textShadow, `${label.text} carries computed text-shadow casing`).not.toBeNull();
    expect(label.halo, `${label.text} casing colour is resolved as the label halo`).not.toBeNull();
    expect(
      label.haloFillContrast,
      `${label.text} glyph over casing contrast`,
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      label.haloBackdropContrast,
      `${label.text} casing over backdrop contrast`,
    ).toBeGreaterThanOrEqual(3);
    expect(label.legible, `${label.text} is legible with surface casing`).toBe(true);
  }
  const labelSummary = labels.map((label) => ({
    text: label.text,
    fill: label.fill,
    halo: label.halo,
    haloFillContrast: label.haloFillContrast,
    haloBackdropContrast: label.haloBackdropContrast,
    legible: label.legible,
  }));
  await writeVf06Capture(context, "Quality-sequence-focused-labels", {
    fixture: record,
    expected: {
      productResidues: residues,
      productLength: residues.length,
      productTopology: "circular",
      productFeatures: features,
      historyLabel: null,
      selectedFeature: "genbank:feature:1",
      selectedFeatureLabel: "VeryLongUnbrokenStressFeatureLabelThatCannotBreakAcrossTheRow",
    },
    workflow: {
      fixture: "vr07-stress-overview.gb (synthetic 30-feature stress sequence)",
      view: "Sequence with Project and Info collapsed, focused feature from the overview list",
      viewport: context.viewport,
    },
    observed: {
      selector: '[data-testid="sequence-minimap"]',
      selectedFeature: await section.getAttribute("data-selected-feature"),
      labels: labelSummary,
      labelCount: labels.length,
      selectors: [
        "sequence-minimap",
        "sequence-minimap-disclosure",
        "sequence-minimap-list",
        "sequence-minimap-feature-item",
        "sequence-minimap-summary",
        ".ove-surface--active[data-panel=sequence]",
        ".veRowViewLabelsContainer .veLabelText",
      ],
    },
    assertions: [
      "compact collapsed-sidebar focused Sequence view renders external annotation labels",
      "the selected long unbroken feature label is visible with resolved surface casing",
      "every visible label clears glyph-halo and halo-backdrop contrast thresholds",
    ],
  });
}
