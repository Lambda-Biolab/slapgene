import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
import { forceExit } from "./force-exit";

/**
 * G10b acceptance: Gibson Assembly of multiple ordered inserts.
 *
 * The wizard already plans the vector and every row in order and the science
 * already designs one pair per ordered fragment. This spec pins the journey the
 * multi entry adds: three inserts, one of them reverse-complemented and the
 * rows reordered, every junction and its overlap, then create and save/reopen.
 *
 * Geometry, computed by hand (the science is never asked for the expectation):
 *
 *   MULTI_VECTOR is the 200 bp circular Gibson vector with one SmaI CCCGGG at
 *   60 (cut 63). Restriction linearisation rotates it to V[63..] + V[..63], so
 *   VEC_MARKER (source 1..20) lands at rotated 137..157.
 *
 *   Each insert is 120 bp linear: a 20 bp left flank, a 60 bp CDS at source
 *   21..80 (0-based 20..80) and a 40 bp right flank. Selecting the CDS makes
 *   the row's region 20..80, so the draft sent to the assembly is exactly 60 bp.
 *   With the dialog's 40-base overlap mode every designed tail is exactly 40
 *   bases and the kept contribution is the 60 bp region.
 *
 *   The two insert-to-insert joins share both adjacent 40-base arms, so the
 *   actual homology is the two arms end to end, 80 bp. The vector-to-A and
 *   B-to-vector joins share one arm, 40 bp. The designed overlap callouts stay
 *   40 bp; the Product tab reports the actual shared run.
 *
 *   Rows are A, C (reverse complement), B after one move-up. The product is the
 *   rotated vector + A + C(rc) + B = 380 bp, with the unique source sections at
 *   0, 200, 260, 320 and 380. The junction labels sit at the end of each left
 *   part's actual kept run: 200, 300 and 360, then the origin closure. The
 *   circular product has four junctions. The vector is input 0, so the designer
 *   names the insert pairs fragment_2, fragment_3 and fragment_4 in that order.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "assembly-gibson-multi-e2e";

/** Match the shared fixture's documented window sizes. */
const WINDOW_SIZE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? ({ width: 960, height: 640 } as const)
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? ({ width: 1600, height: 1000 } as const)
      : ({ width: 1280, height: 800 } as const);

/**
 * The 200 bp circular vector from the merged assembly specs: one SmaI site
 * CCCGGG at 60, cut at 63.
 */
const MULTI_VECTOR =
  "AAGCCCAATAAACCACTCTGACTGGCCGAATAGGGATATAGGCAACGACATGTGCGGCGACCCGGGCGACAGTGACGCTTTCGCCGTTGCCTAAACCTATTTGAAGGAGTCTAGCAGCCGCAGTAAGGCACAATACCTCGTCCGTGTTACCAGACCAAACAAGACGTCCTCTTCAATGTTTAAATGACCCTCTCGTCATA";
const MULTI_CUT = 63;
const VECTOR_NAME = "MULTI_VEC";
const VECTOR_FEATURE = "VEC_MARKER";
const VECTOR_FEATURE_END = 20;
/** The vector marker after the cut rotation: 137..157 in product coordinates. */
const VECTOR_FEATURE_SPAN = "137–157";

/** The three selected 60 bp CDS regions, in the order the rows are sent. */
const CDS_A = "AAACCTTTCTACTATGTGTTCCGCAAGAATCAACAACTACAATGGCGCGTCGTGAATAAC";
const CDS_C = "GATCGCTCAACCCATCGGCGTGCATAGGGGTGACAATATTGACAAGGGAAGCGGCCGCCG";
const CDS_B = "GATGGATAATTCCCCGTATAGCTAAACCAGCTTGTACTTAGCAAATGCGTACTGATGATG";

interface InsertFixture {
  readonly name: string;
  readonly feature: string;
  /** The 20 bp left flank and 40 bp right flank, outside the selected region. */
  readonly left: string;
  readonly right: string;
  readonly cds: string;
}

const INSERTS: readonly InsertFixture[] = [
  {
    name: "MULTI_A",
    feature: "A_CDS",
    left: "TTGACCGTACCTGATCGTAC",
    right: "GGCATTAGCGGATCCTTAGCAAGGTTACCAGGGGTTACGC",
    cds: CDS_A,
  },
  {
    name: "MULTI_B",
    feature: "B_CDS",
    left: "GCTAGCTAGCATCGATCGTA",
    right: "TTGGCCAATTGGCCAATTGGCCAATTGGCCAATTGGCCAA",
    cds: CDS_B,
  },
  {
    name: "MULTI_C",
    feature: "C_CDS",
    left: "CGATCGTAGCTAGCATCGAT",
    right: "AACCGGTTACGTACGTACGTCCGGAATTCCGGAATTCCGG",
    cds: CDS_C,
  },
];

const FLANK_END = 10;
const CDS_START = 20;
const CDS_END = 80;
const ROTATED_VECTOR = `${MULTI_VECTOR.slice(MULTI_CUT)}${MULTI_VECTOR.slice(0, MULTI_CUT)}`;
/** Row order after one move-up: A, C (reverse complement), B. */
const PLANNED_PRODUCT = `${ROTATED_VECTOR}${CDS_A}${reverseComplement(CDS_C)}${CDS_B}`;
const PRODUCT_NAME = "Gibson Assembly of MULTI_VEC + MULTI_A + MULTI_C + MULTI_B";

/** Test-local reverse complement; the oracle never calls the science under test. */
function reverseComplement(sequence: string): string {
  const complements: Record<string, string> = { A: "T", C: "G", G: "C", T: "A" };
  return [...sequence]
    .reverse()
    .map((base) => complements[base] ?? base)
    .join("");
}

function insertResidues(insert: InsertFixture): string {
  return `${insert.left}${insert.cds}${insert.right}`;
}

interface Workspace {
  readonly root: string;
  readonly vector: string;
  readonly inserts: readonly string[];
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-gibson-multi-"));
  const vector = path.join(root, "multi-vector.gb");
  writeFileSync(
    vector,
    genbank(VECTOR_NAME, "circular", MULTI_VECTOR, [
      { type: "misc_feature", start: 1, end: VECTOR_FEATURE_END, label: VECTOR_FEATURE },
    ]),
    "utf8",
  );
  const inserts = INSERTS.map((insert) => {
    const target = path.join(root, `${insert.name.toLowerCase()}.gb`);
    writeFileSync(
      target,
      genbank(insert.name, "linear", insertResidues(insert), [
        { type: "misc_feature", start: 1, end: FLANK_END, label: `${insert.name}_FLANK` },
        { type: "CDS", start: CDS_START + 1, end: CDS_END, label: insert.feature },
      ]),
      "utf8",
    );
    return target;
  });
  return { root, vector, inserts };
}

interface GenbankFeature {
  readonly type: string;
  /** 1-based inclusive, the GenBank convention. */
  readonly start: number;
  /** 1-based inclusive. */
  readonly end: number;
  readonly label: string;
}

function genbank(
  name: string,
  topology: "linear" | "circular",
  residues: string,
  features: readonly GenbankFeature[],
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
    `LOCUS       ${name.padEnd(16)}${String(residues.length).padStart(11)} bp    DNA     ${topology} SYN 12-NOV-2026`,
    "DEFINITION  Gibson multi-fragment assembly fixture.",
    "FEATURES             Location/Qualifiers",
    ...featureLines,
    "ORIGIN",
    ...origin,
    "//",
    "",
  ].join("\n");
}

function launchEnvironment(userDataDir: string): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = BUILD_ID;
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  environment.SLAPGENE_E2E_USER_DATA_DIR = userDataDir;
  return environment;
}

async function launch(
  workspace: Workspace,
): Promise<{ readonly app: ElectronApplication; readonly page: Page }> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(path.join(workspace.root, "user-data")),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  await app.evaluate(({ BrowserWindow }, size) => {
    const window = BrowserWindow.getAllWindows()[0];
    window?.show();
    window?.focus();
    window?.setSize(size.width, size.height);
  }, WINDOW_SIZE);
  await page.bringToFront();
  await expect
    .poll(async () => page.evaluate(() => window.innerWidth))
    .toBeLessThanOrEqual(WINDOW_SIZE.width);
  return { app, page };
}

type Seam = {
  setNextOpenPath(path: string | null): void;
  setNextSavePath(path: string | null): void;
};

async function setSeamPath(
  app: ElectronApplication,
  key: "setNextOpenPath" | "setNextSavePath",
  next: string,
): Promise<void> {
  await app.evaluate(
    (_electron, payload) => {
      const seam = (globalThis as typeof globalThis & { __slapgeneTestSeam?: Seam })
        .__slapgeneTestSeam;
      if (seam === undefined) throw new Error("dialog seam is not published");
      seam[payload.key](payload.path);
    },
    { key, path: next },
  );
}

async function openFileThroughSeam(
  page: Page,
  app: ElectronApplication,
  target: string,
  expectedTabs: number,
): Promise<void> {
  await setSeamPath(app, "setNextOpenPath", target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

async function saveAs(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setSeamPath(app, "setNextSavePath", target);
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page
    .getByRole("menu", { name: "File menu" })
    .getByRole("menuitem", { name: "Save As…", exact: true })
    .click();
  await expect.poll(() => existsSync(target)).toBe(true);
  await expect(page.getByTestId("status-document-save")).toContainText("Saved");
}

async function activateDocument(page: Page, name: string): Promise<void> {
  await page.getByTestId("document-tab").filter({ hasText: name }).click();
  await expect(page.getByTestId("document-tab").filter({ hasText: name })).toHaveAttribute(
    "aria-selected",
    "true",
  );
}

async function openView(
  page: Page,
  view: "Map" | "Features" | "History" | "Primers" | "Sequence",
): Promise<void> {
  await page.getByRole("tab", { name: view, exact: true }).click();
}

async function openAssembly(page: Page, label: string, item?: string): Promise<Locator> {
  await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Actions menu" });
  const entry = menu.getByRole("menuitem", { name: label, exact: true });
  await expect(entry).toHaveAttribute("data-availability", "available");
  await entry.click();
  if (item !== undefined) {
    await page
      .getByRole("menu", { name: label })
      .getByRole("menuitem", { name: item, exact: true })
      .click();
  }
  const dialog = page.getByTestId("assembly-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

async function optionValueFor(dialog: Locator, testId: string, name: string): Promise<string> {
  const value = await dialog
    .getByTestId(testId)
    .locator("option", { hasText: name })
    .first()
    .getAttribute("value");
  expect(value).not.toBeNull();
  return value!;
}

interface Facts {
  readonly length: string;
  readonly topology: string;
  readonly features: string;
  readonly primers: string;
  readonly history: string;
  readonly revision: string;
}

async function facts(page: Page): Promise<Facts> {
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

function featureRows(page: Page): Locator {
  return page.getByTestId("features-table").getByTestId("features-table-row");
}

function featureRow(page: Page, name: string): Locator {
  return featureRows(page).filter({ hasText: name });
}

function primerRows(page: Page): Locator {
  return page.getByTestId("primers-table").getByTestId("primers-table-row");
}

/**
 * Make one listed row the active one, so its inspector (source, region, name,
 * orientation, actions, primer summary) is the mounted editor.
 */
async function activateRow(dialog: Locator, index: number): Promise<void> {
  const activate = dialog.getByTestId(`assembly-row-activate-${String(index)}`);
  await expect(activate).toBeVisible();
  if ((await activate.getAttribute("aria-pressed")) !== "true") await activate.click();
  await expect(activate).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByTestId("assembly-fragment-inspector")).toBeVisible();
}

/** Configure one Fragments row from an annotated insert document. */
async function configureRow(dialog: Locator, index: number, insert: InsertFixture): Promise<void> {
  await activateRow(dialog, index);
  const value = await optionValueFor(dialog, `assembly-row-source-${String(index)}`, insert.name);
  await dialog.getByTestId(`assembly-row-source-${String(index)}`).selectOption(value);
  const workspace = dialog.getByTestId("assembly-fragment-workspace");
  await expect(workspace).toHaveAttribute("data-document-id", /.+/u);
  await workspace.getByText(insert.feature).filter({ visible: true }).first().click();
  await expect(dialog.getByTestId(`assembly-row-region-${String(index)}`)).toHaveValue("selection");
  await expect(dialog.getByTestId(`assembly-row-facts-${String(index)}`)).toContainText(
    "residues 21–80",
  );
}

interface ProductSnapshot {
  readonly residues: string;
  readonly facts: Facts;
  readonly features: readonly { readonly name: string; readonly location: string }[];
  readonly primers: readonly {
    readonly name: string;
    readonly binding: string;
    readonly strand: string;
  }[];
  readonly history: readonly string[];
}

async function captureProduct(page: Page): Promise<ProductSnapshot> {
  const base = await facts(page);
  await openView(page, "Sequence");
  const residues = await renderedSequence(page);

  await openView(page, "Features");
  const featureCount = await featureRows(page).count();
  const features: { name: string; location: string }[] = [];
  for (let index = 0; index < featureCount; index += 1) {
    const row = featureRows(page).nth(index);
    features.push({
      name: ((await row.getByTestId("feature-name").textContent()) ?? "").trim(),
      location: ((await row.getByTestId("feature-location").textContent()) ?? "").trim(),
    });
  }

  await openView(page, "Primers");
  const primerCount = await primerRows(page).count();
  const primers: { name: string; binding: string; strand: string }[] = [];
  for (let index = 0; index < primerCount; index += 1) {
    const row = primerRows(page).nth(index);
    primers.push({
      name: ((await row.getByTestId("primer-name").textContent()) ?? "").trim(),
      binding: ((await row.getByTestId("primer-binding").textContent()) ?? "").trim(),
      strand: ((await row.getByTestId("primer-strand").textContent()) ?? "").trim(),
    });
  }

  await openView(page, "History");
  const history = await page.getByTestId("history-label").allTextContents();
  return { residues, facts: base, features, primers, history };
}

async function selectHistoryNode(page: Page, pattern: RegExp): Promise<void> {
  const labels = await page.getByTestId("history-label").allTextContents();
  const index = labels.findIndex((label) => pattern.test(label));
  expect(index, `no History node matching ${String(pattern)}`).toBeGreaterThanOrEqual(0);
  await page.getByTestId("history-event").nth(index).click();
}

/**
 * Each row names the primer pair and the amplified span it was designed on; the
 * active row's AmpliconStatus owns the length, so the inspector summary does
 * not repeat it.
 */
async function expectPrimerSummaries(dialog: Locator): Promise<void> {
  for (const [index, name] of ["fragment_2", "fragment_3", "fragment_4"].entries()) {
    await activateRow(dialog, index);
    const summary = dialog.getByTestId(`assembly-row-primers-summary-${String(index)}`);
    await expect(summary).toContainText(`${name}_forward`);
    await expect(summary).toContainText(`${name}_reverse`);
    await expect(summary).toContainText("amplified 21..80");
    await expect(summary).not.toContainText("140 bp");
  }
}

/** The part blocks and the four junction callouts exist before the run. */
async function expectProductPreview(dialog: Locator): Promise<void> {
  for (const index of [0, 1, 2]) {
    await expect(
      dialog.getByTestId(`assembly-gibson-fragment-block-${String(index)}`),
    ).toContainText("140 bp");
  }
  for (const index of [0, 1, 2, 3]) {
    await expect(dialog.getByTestId(`assembly-gibson-overlap-${String(index)}`)).toContainText(
      "40 bp Tm",
    );
  }
}

/**
 * Four junctions: three internal boundaries and the origin closure.
 *
 * The vector ends and the closing arm each contribute one 40 bp tail. The two
 * insert-to-insert joins share both adjacent arms, so their actual homology is
 * the two 40 bp blocks end to end, 80 bp.
 */
async function expectJunctionOverlaps(dialog: Locator): Promise<void> {
  for (const [index, length] of [40, 80, 80, 40].entries()) {
    await expect(dialog.getByTestId(`assembly-junction-overlap-${String(index)}`)).toContainText(
      `${String(length)} bp homology · Tm`,
    );
  }
}

/** History: three PCR roots in row order plus the GIBSON node as the head. */
async function expectPrimerTable(page: Page): Promise<void> {
  for (const name of [
    "fragment_2_forward",
    "fragment_2_reverse",
    "fragment_3_forward",
    "fragment_3_reverse",
    "fragment_4_forward",
    "fragment_4_reverse",
  ]) {
    await expect(primerRows(page).filter({ hasText: name })).toHaveCount(1);
  }
}

/** The node's inputs name the vector and every insert, with each flank outside. */
async function expectAssemblyInputs(page: Page): Promise<void> {
  const inputs = page.getByTestId("inspector-history-inputs").locator("li");
  await expect(inputs).toHaveCount(4);
  const inputText = (await inputs.allTextContents()).join(" ");
  expect(inputText).toContain(VECTOR_NAME);
  for (const insert of INSERTS) expect(inputText).toContain(insert.name);
  // Each insert's flank feature was outside the selected region.
  const assemblyParameters = page.getByTestId("inspector-history-parameters");
  for (const insert of INSERTS) {
    await expect(assemblyParameters).toContainText(`${insert.name}_FLANK`);
  }
  await expect(assemblyParameters).toContainText("outside-window");
}

/** Legend: one span per source, in product order. */
async function legendSpans(page: Page): Promise<{ start: string | null; end: string | null }[]> {
  const legendRegions = page.getByTestId("history-source-region");
  await expect(legendRegions).toHaveCount(4);
  const spans: { start: string | null; end: string | null }[] = [];
  for (let index = 0; index < 4; index += 1) {
    const region = legendRegions.nth(index);
    spans.push({
      start: await region.getAttribute("data-source-start"),
      end: await region.getAttribute("data-source-end"),
    });
  }
  return spans;
}

test("assembles three ordered Gibson fragments, one reversed, and keeps the product through save and reopen", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFileThroughSeam(page, app, workspace.vector, 1);
    for (const [index, target] of workspace.inserts.entries()) {
      await openFileThroughSeam(page, app, target, index + 2);
    }
    await activateDocument(page, VECTOR_NAME);

    // The multi entry opens on Fragments with the default two rows.
    const dialog = await openAssembly(page, "Gibson Assembly®", "Insert Multiple Fragments…");
    await expect(dialog.getByTestId("assembly-tab-fragments")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    // GP4: the multi entry lists the rows compactly and mounts only the active
    // row's full editor, so the initial pair is read from the list.
    await expect(dialog.getByTestId("assembly-fragment-list-row-0")).toBeVisible();
    await expect(dialog.getByTestId("assembly-fragment-list-row-1")).toBeVisible();
    await expect(dialog.getByTestId("assembly-fragments-count")).toHaveText(
      "2 fragments, in product order after the vector",
    );

    // Add the third row, then pick A, C and B in the listed order.
    await dialog.getByTestId("assembly-fragments-more").click();
    await expect(dialog.getByTestId("assembly-fragment-list-row-2")).toBeVisible();
    await expect(dialog.getByTestId("assembly-fragments-count")).toContainText("3 fragments");
    await configureRow(dialog, 0, INSERTS[0]!);
    await configureRow(dialog, 1, INSERTS[1]!);
    await configureRow(dialog, 2, INSERTS[2]!);

    // C is moved up one place into the middle and then reversed.
    await activateRow(dialog, 2);
    await dialog.getByTestId("assembly-row-up-2").click();
    await activateRow(dialog, 1);
    await dialog.getByTestId("assembly-row-reverse-1").click();
    for (const [index, name] of ["MULTI_A", "MULTI_C", "MULTI_B"].entries()) {
      await activateRow(dialog, index);
      await expect(dialog.getByTestId(`assembly-row-name-${String(index)}`)).toHaveValue(name);
      await expect(dialog.getByTestId(`assembly-fragment-list-row-${String(index)}`)).toContainText(
        name,
      );
    }
    await activateRow(dialog, 1);
    // UI contract, Fragment: orientation arrows replace the select.
    await expect(
      dialog
        .getByTestId("assembly-row-orientation-1")
        .getByRole("radio", { name: /Reverse complement/ }),
    ).toBeChecked();

    for (const index of [0, 1, 2]) {
      await activateRow(dialog, index);
      await dialog.getByTestId(`assembly-row-template-${String(index)}`).check();
    }

    // Design one pair per ordered fragment over the vector and all three rows.
    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-gibson-choose-primers").click();
    const primerDialog = page.getByTestId("assembly-primer-dialog");
    await expect(primerDialog).toBeVisible();
    const regions = primerDialog.getByTestId("assembly-gibson-regions").locator("li");
    await expect(regions).toHaveCount(3);
    for (const name of ["MULTI_A", "MULTI_C", "MULTI_B"]) {
      await expect(primerDialog.getByTestId("assembly-gibson-regions")).toContainText(name);
    }
    await primerDialog.getByTestId("assembly-primer-overlap-40").check();
    await primerDialog.getByTestId("assembly-primer-choose").click();
    await expect(primerDialog).toHaveCount(0);

    await dialog.getByTestId("assembly-tab-fragments").click();
    await expectPrimerSummaries(dialog);

    // The part blocks and the four junction callouts exist before the run.
    await dialog.getByTestId("assembly-tab-product").click();
    await expectProductPreview(dialog);

    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText("380 bp");
    await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
    await expect(dialog.getByTestId("assembly-product-composition-0")).toHaveText(
      "MULTI_VEC (forward) then MULTI_A (forward) then MULTI_C (forward) then MULTI_B (forward)",
    );
    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);

    // Four junctions: three internal boundaries and the origin closure. The
    // titles name the end of each left part's actual kept run; the two 80 bp
    // insert-to-insert runs end at 300 and 360, not the planned section
    // boundaries at 260 and 320.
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
    await expectJunctionOverlaps(dialog);
    await expect(dialog.getByTestId("assembly-junction-0")).toContainText(
      "MULTI_VEC (forward) → MULTI_A (forward)",
    );
    await expect(dialog.getByTestId("assembly-junction-1")).toContainText(
      "MULTI_A (forward) → MULTI_C (forward)",
    );
    await expect(dialog.getByTestId("assembly-junction-3")).toContainText(
      "MULTI_B (forward) → MULTI_VEC (forward)",
    );
    // CU11: the overview header exposes one inspect control per junction, so
    // the last join is reachable without scrolling the summary list. The chip
    // opens the same candidate-scoped detail as the row and Back returns.
    await expect(dialog.locator('[data-testid^="assembly-junction-chip-"]')).toHaveCount(4);
    await dialog.getByTestId("assembly-junction-chip-3").click();
    await expect(dialog.getByTestId("assembly-junction-detail")).toContainText(
      "Junction 4 at 1 (circular offset +0)",
    );
    await dialog.getByTestId("assembly-junction-back").click();
    await expect(dialog.getByTestId("assembly-junction-detail")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-junction-chip-3")).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByTestId("assembly-product-sequence")).toHaveText(
      PLANNED_PRODUCT.slice(0, 120),
    );

    await dialog.getByTestId("assembly-product-create").click();
    await expect(page.getByTestId("status-message")).toContainText(PRODUCT_NAME);
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(5);

    // Annotations: one window per fragment in product order.
    const created = await facts(page);
    expect(created.length).toBe("380 bp");
    expect(created.topology).toBe("circular");
    expect(created.revision).toBe("0");
    expect(created.features).toBe("4");
    expect(created.primers).toBe("6");
    expect(created.history).toBe("4");

    await openView(page, "Features");
    await expect(featureRows(page)).toHaveCount(4);
    await expect(featureRow(page, VECTOR_FEATURE).getByTestId("feature-location")).toHaveText(
      VECTOR_FEATURE_SPAN,
    );
    await expect(featureRow(page, "A_CDS").getByTestId("feature-location")).toHaveText("200–260");
    const reversed = featureRow(page, "C_CDS");
    await expect(reversed.getByTestId("feature-location")).toHaveText("260–320");
    await expect(reversed).toContainText("reverse");
    await expect(featureRow(page, "B_CDS").getByTestId("feature-location")).toHaveText("320–380");

    await openView(page, "Primers");
    await expect(primerRows(page)).toHaveCount(6);
    await expectPrimerTable(page);

    // History: three PCR roots in row order plus the GIBSON node as the head.
    await openView(page, "History");
    await expect(page.getByTestId("history-event-count")).toContainText("4 recorded events");
    const labels = await page.getByTestId("history-label").allTextContents();
    expect(labels).toHaveLength(4);
    expect(labels[0]).toMatch(/PCR/u);
    expect(labels[0]).toContain("MULTI_A");
    expect(labels[1]).toContain("MULTI_C");
    expect(labels[2]).toContain("MULTI_B");
    expect(labels[3]).toContain("GIBSON ASSEMBLY");
    // The shipped label names the planned positions, not the source documents:
    // "Fragment 1/2/3 Overlap and insert 1..60". The packet records this
    // wording difference from the guide instead of changing the label.
    expect(labels[3]).toContain("Fragment 1 Overlap and insert 1..60");
    expect(labels[3]).toContain("Fragment 2 Overlap and insert 1..60");
    expect(labels[3]).toContain("Fragment 3 Overlap and insert 1..60");
    expect(labels[3]).toContain("380 bp");
    await selectHistoryNode(page, /GIBSON ASSEMBLY/u);
    await expectAssemblyInputs(page);

    // Legend: one span per source, in product order.
    await expect(page.getByTestId("history-source-legend")).toBeVisible();
    expect(await legendSpans(page)).toEqual([
      { start: "0", end: "200" },
      { start: "200", end: "260" },
      { start: "260", end: "320" },
      { start: "320", end: "380" },
    ]);

    // Save and reopen the whole chain: residues, features, primers, History.
    const before = await captureProduct(page);
    const savedPath = path.join(workspace.root, "gibson-multi-product.sdna");
    await saveAs(page, app, savedPath);
    expect(existsSync(savedPath)).toBe(true);
    await page.getByRole("button", { name: `Close ${PRODUCT_NAME}` }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(4);
    await openFileThroughSeam(page, app, savedPath, 5);
    await activateDocument(page, PRODUCT_NAME);
    const after = await captureProduct(page);
    expect(after.residues).toBe(PLANNED_PRODUCT);
    expect(after).toEqual(before);
    expect(after.facts).toMatchObject({
      length: "380 bp",
      topology: "circular",
      features: "4",
      primers: "6",
      history: "4",
    });
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

/** Design the multi entry's ordered pairs with the fixed-40 overlap option. */
async function chooseFixed40Primers(page: Page, dialog: Locator): Promise<void> {
  await dialog.getByTestId("assembly-tab-product").click();
  await dialog.getByTestId("assembly-gibson-choose-primers").click();
  const primerDialog = page.getByTestId("assembly-primer-dialog");
  await expect(primerDialog).toBeVisible();
  await primerDialog.getByTestId("assembly-primer-overlap-40").check();
  await primerDialog.getByTestId("assembly-primer-choose").click();
  await expect(primerDialog).toHaveCount(0);
}

/** The multi entry, three inserts open, the vector active and A, B, C listed. */
async function openThreeRowMulti(
  workspace: Workspace,
  app: ElectronApplication,
  page: Page,
): Promise<Locator> {
  await openFileThroughSeam(page, app, workspace.vector, 1);
  for (const [index, target] of workspace.inserts.entries()) {
    await openFileThroughSeam(page, app, target, index + 2);
  }
  await activateDocument(page, VECTOR_NAME);
  const dialog = await openAssembly(page, "Gibson Assembly®", "Insert Multiple Fragments…");
  await dialog.getByTestId("assembly-fragments-more").click();
  await expect(dialog.getByTestId("assembly-fragment-list-row-2")).toBeVisible();
  for (const [index, insert] of INSERTS.entries()) {
    await configureRow(dialog, index, insert);
  }
  for (const index of [0, 1, 2]) {
    await activateRow(dialog, index);
    await dialog.getByTestId(`assembly-row-template-${String(index)}`).check();
  }
  return dialog;
}

test("counts fragments from the dialog, warns before discarding content, and clears the pairs", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFileThroughSeam(page, app, workspace.vector, 1);
    for (const [index, target] of workspace.inserts.entries()) {
      await openFileThroughSeam(page, app, target, index + 2);
    }
    await activateDocument(page, VECTOR_NAME);

    const dialog = await openAssembly(page, "Gibson Assembly®", "Insert Multiple Fragments…");
    await configureRow(dialog, 0, INSERTS[0]!);
    await configureRow(dialog, 1, INSERTS[1]!);
    for (const index of [0, 1]) {
      await activateRow(dialog, index);
      await dialog.getByTestId(`assembly-row-template-${String(index)}`).check();
    }
    // A pair and a product exist, so a count change has something to clear.
    await chooseFixed40Primers(page, dialog);
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    await dialog.getByTestId("assembly-tab-fragments").click();
    await activateRow(dialog, 0);
    await expect(dialog.getByTestId("assembly-row-primers-summary-0")).toContainText(
      "fragment_2_forward",
    );

    // Invalid input keeps Apply disabled and one sentence names the bound.
    const opener = dialog.getByTestId("assembly-fragments-count-open");
    await opener.click();
    const countDialog = page.getByTestId("assembly-fragments-count-dialog");
    await expect(countDialog).toBeVisible();
    const field = countDialog.getByTestId("assembly-fragments-count-field");
    await expect(field).toHaveValue("2");
    await expect(countDialog.getByTestId("assembly-fragments-count-hint")).toContainText(
      "1–99 fragments",
    );
    await field.fill("0");
    await expect(countDialog.getByTestId("assembly-fragments-count-apply")).toBeDisabled();
    await expect(countDialog.getByTestId("assembly-fragments-count-error")).toHaveText(
      "Enter a whole number from 1 to 99.",
    );
    await field.fill("2.5");
    await expect(countDialog.getByTestId("assembly-fragments-count-apply")).toBeDisabled();
    // Escape closes only the top dialog and hands focus back to its opener.
    await page.keyboard.press("Escape");
    await expect(countDialog).toHaveCount(0);
    await expect(opener).toBeFocused();
    await expect(dialog.getByTestId("assembly-fragment-list-row-2")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-row-primers-summary-0")).toContainText(
      "fragment_2_forward",
    );

    // Counting up appends a fresh row, names it in the tab label and clears the
    // pairs and the product.
    await opener.click();
    await expect(field).toHaveValue("2");
    await field.fill("3");
    await countDialog.getByTestId("assembly-fragments-count-apply").click();
    await expect(countDialog).toHaveCount(0);
    // The appended row is a compact list line; its editor mounts only when the
    // row is activated.
    await expect(dialog.getByTestId("assembly-fragment-list-row-2")).toBeVisible();
    await expect(dialog.getByTestId("assembly-fragment-list-row-2")).toContainText("Fragment 3");
    await expect(dialog.getByTestId("assembly-tab-fragments")).toHaveText("Fragments (3)");
    await expect(dialog.getByTestId("assembly-fragments-count")).toHaveText(
      "3 fragments, in product order after the vector",
    );
    await activateRow(dialog, 0);
    await expect(dialog.getByTestId("assembly-row-primers-summary-0")).toHaveCount(0);
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products-summary")).toHaveCount(0);

    // Give the appended row a source too, so shrinking to one row discards two
    // rows that carry content; the dialog must say so before Apply.
    await dialog.getByTestId("assembly-tab-fragments").click();
    await configureRow(dialog, 2, INSERTS[2]!);
    await opener.click();
    await expect(field).toHaveValue("3");
    await field.fill("1");
    await expect(countDialog.getByTestId("assembly-fragments-count-discard")).toContainText(
      "2 rows already carry content",
    );
    await countDialog.getByTestId("assembly-fragments-count-apply").click();
    await expect(countDialog).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-fragment-list-row-1")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-tab-fragments")).toHaveText("Fragments (1)");
    await expect(dialog.getByTestId("assembly-fragments-count")).toHaveText(
      "1 fragment, in product order after the vector",
    );
    await expect(dialog.getByTestId("assembly-row-name-0")).toHaveValue(INSERTS[0]!.name);
    const selected = await dialog.getByTestId("assembly-row-source-0").inputValue();
    const secondSource = await optionValueFor(dialog, "assembly-row-source-0", INSERTS[1]!.name);
    expect(selected).not.toBe(secondSource);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("orders fragments only on Apply, and a row-list change clears the designed pairs", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    const dialog = await openThreeRowMulti(workspace, app, page);
    await chooseFixed40Primers(page, dialog);
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    await dialog.getByTestId("assembly-tab-fragments").click();
    await activateRow(dialog, 0);
    await expect(dialog.getByTestId("assembly-row-primers-summary-0")).toContainText(
      "fragment_2_forward",
    );

    // The third row moves to the top of the working order, then Cancel: the
    // list and the designs are untouched.
    const opener = dialog.getByTestId("assembly-fragments-order-open");
    await opener.click();
    const orderDialog = page.getByTestId("assembly-fragments-order-dialog");
    await expect(orderDialog).toBeVisible();
    await expect(orderDialog.getByTestId("assembly-fragments-order-name-0")).toHaveText(
      `1. ${INSERTS[0]!.name}`,
    );
    await orderDialog.getByTestId("assembly-fragments-order-up-2").click();
    await orderDialog.getByTestId("assembly-fragments-order-up-1").click();
    await expect(orderDialog.getByTestId("assembly-fragments-order-name-0")).toHaveText(
      `1. ${INSERTS[2]!.name}`,
    );
    await orderDialog.getByTestId("assembly-fragments-order-cancel").click();
    await expect(orderDialog).toHaveCount(0);
    await expect(opener).toBeFocused();
    for (const [index, insert] of INSERTS.entries()) {
      await activateRow(dialog, index);
      await expect(dialog.getByTestId(`assembly-row-name-${String(index)}`)).toHaveValue(
        insert.name,
      );
    }
    await activateRow(dialog, 0);
    await expect(dialog.getByTestId("assembly-row-primers-summary-0")).toContainText(
      "fragment_2_forward",
    );

    // Apply the same permutation: C, A, B, and both the pairs and the product
    // are gone because every row's neighbours moved.
    await opener.click();
    await orderDialog.getByTestId("assembly-fragments-order-up-2").click();
    await orderDialog.getByTestId("assembly-fragments-order-up-1").click();
    await orderDialog.getByTestId("assembly-fragments-order-apply").click();
    await expect(orderDialog).toHaveCount(0);
    for (const [index, insert] of [INSERTS[2]!, INSERTS[0]!, INSERTS[1]!].entries()) {
      await activateRow(dialog, index);
      await expect(dialog.getByTestId(`assembly-row-name-${String(index)}`)).toHaveValue(
        insert.name,
      );
    }
    await expect(dialog.getByTestId("assembly-tab-fragments")).toHaveText("Fragments (3)");
    await activateRow(dialog, 0);
    await expect(dialog.getByTestId("assembly-row-primers-summary-0")).toHaveCount(0);
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products-summary")).toHaveCount(0);

    // The row controls are row-list changes too: a fresh design disappears as
    // soon as one row moves.
    await chooseFixed40Primers(page, dialog);
    await dialog.getByTestId("assembly-tab-fragments").click();
    await activateRow(dialog, 0);
    await expect(dialog.getByTestId("assembly-row-primers-summary-0")).toContainText(
      "fragment_2_forward",
    );
    await activateRow(dialog, 1);
    await dialog.getByTestId("assembly-row-up-1").click();
    // The moved row is now the active first row, so its cleared summary is the
    // mounted one the move must have invalidated.
    await activateRow(dialog, 0);
    await expect(dialog.getByTestId("assembly-row-primers-summary-0")).toHaveCount(0);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("keeps the selected fragment editor visible in the compact multi layout", async () => {
  // CU11: at 960x640 the one-column layout stacks the source workspace above
  // the ordered rows. Activating a row must reveal that row's editor inside the
  // dialog's own scroll viewport, not leave it beneath the fold.
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    const dialog = await openThreeRowMulti(workspace, app, page);
    await activateRow(dialog, 2);

    const body = dialog.locator(".modal__body");
    await expect(body).toBeVisible();
    const bodyBox = await body.boundingBox();
    expect(bodyBox, "the dialog body has a layout box").not.toBeNull();
    if (bodyBox === null) return;

    const inspector = dialog.getByTestId("assembly-fragment-inspector");
    await expect(inspector).toBeVisible();
    await expect
      .poll(async () => {
        const box = await inspector.boundingBox();
        return box === null ? -1 : box.y;
      })
      .toBeGreaterThanOrEqual(bodyBox.y - 1);
    const inspectorBox = await inspector.boundingBox();
    expect(inspectorBox, "the selected editor has a layout box").not.toBeNull();
    if (inspectorBox === null) return;
    expect(inspectorBox.y).toBeLessThan(bodyBox.y + bodyBox.height);

    // The editor's source, method and range are reachable without another
    // scroll; the secondary name/orientation options may still sit below.
    await expect(dialog.getByTestId("assembly-row-source-2")).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByTestId("assembly-row-mode-2")).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByTestId("assembly-row-region-2")).toBeInViewport({ ratio: 1 });
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

async function resizeWindow(
  app: ElectronApplication,
  page: Page,
  size: { readonly width: number; readonly height: number },
): Promise<void> {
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

// eslint-disable-next-line complexity -- one end-to-end three-row editor
test("keeps three-row pending preparation truthful and compact ordered actions at 1280x900", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    const dialog = await openThreeRowMulti(workspace, app, page);
    await activateRow(dialog, 1);
    await resizeWindow(app, page, { width: 1280, height: 900 });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(0))));

    const list = dialog.getByTestId("assembly-fragment-list");
    await expect(list).toHaveJSProperty("tagName", "OL");
    await expect(list.locator(":scope > li")).toHaveCount(3);
    for (const [index, name] of ["MULTI_A", "MULTI_B", "MULTI_C"].entries()) {
      await expect(dialog.getByTestId(`assembly-row-activate-${String(index)}`)).toContainText(
        name,
      );
    }
    await expect(dialog.getByTestId("assembly-row-activate-1")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // UI contract, Fragment: compact icon-only actions keep a visible tooltip
    // and a full accessible name that starts with that command.
    for (const [testId, tooltip, name] of [
      ["assembly-row-up-1", "Move up", "Move up fragment 2"],
      ["assembly-row-down-1", "Move down", "Move down fragment 2"],
      ["assembly-row-reverse-1", "Reverse", "Reverse fragment 2"],
      ["assembly-row-remove-1", "Remove", "Remove fragment 2"],
    ] as const) {
      const control = dialog.getByTestId(testId);
      await expect(control).toHaveAccessibleName(name);
      await expect(control).toHaveAttribute("title", tooltip);
      expect(((await control.textContent()) ?? "").trim()).toBe("");
      expect(name.startsWith(tooltip), `${testId} begins with its tooltip`).toBe(true);
    }
    const actionBoxes = await Promise.all(
      [
        "assembly-row-up-1",
        "assembly-row-down-1",
        "assembly-row-reverse-1",
        "assembly-row-remove-1",
      ].map(async (testId) => await dialog.getByTestId(testId).boundingBox()),
    );
    for (const box of actionBoxes) expect(box).not.toBeNull();
    for (let index = 1; index < actionBoxes.length; index += 1) {
      expect(
        Math.abs((actionBoxes[0]?.y ?? 0) - (actionBoxes[index]?.y ?? 100)),
        "the ordered row actions share one compact line",
      ).toBeLessThanOrEqual(1);
    }

    const controls = await dialog.evaluate((root) => {
      const cell = root.querySelector<HTMLElement>(
        '[data-testid="assembly-quad-fragments-config"]',
      );
      if (cell === null) throw new Error("the Fragment configuration cell is not mounted");
      const cellRect = cell.getBoundingClientRect();
      const ids = [
        "assembly-row-source-1",
        "assembly-row-template-1",
        "assembly-row-direct-1",
        "assembly-row-region-1",
        "assembly-row-range-1-from",
        "assembly-row-range-1-to",
        "assembly-row-range-1-apply",
        "assembly-row-range-1-cancel",
        "assembly-row-name-1",
        "assembly-row-orientation-1",
        "assembly-row-up-1",
        "assembly-row-down-1",
        "assembly-row-reverse-1",
        "assembly-row-remove-1",
        "assembly-row-details-summary-1",
      ];
      return {
        scrollTop: cell.scrollTop,
        // eslint-disable-next-line complexity -- one DOM geometry audit per named control
        controls: ids.map((testId) => {
          const element = root.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
          if (element === null)
            return { testId, present: false, height: 0, inside: false, hit: false };
          const rect = element.getBoundingClientRect();
          const center = document.elementFromPoint(
            rect.left + rect.width / 2,
            rect.top + rect.height / 2,
          );
          return {
            testId,
            present: true,
            height: rect.height,
            inside:
              rect.width > 0 &&
              rect.height > 0 &&
              rect.top >= cellRect.top - 1 &&
              rect.bottom <= cellRect.bottom + 1 &&
              rect.left >= cellRect.left - 1 &&
              rect.right <= cellRect.right + 1 &&
              rect.top >= -1 &&
              rect.bottom <= window.innerHeight + 1,
            hit:
              center !== null &&
              (center === element || element.contains(center) || center.contains(element)),
          };
        }),
      };
    });
    expect(controls.scrollTop, "the config cell starts unscrolled").toBe(0);
    for (const control of controls.controls) {
      expect(control.present, `${control.testId} renders`).toBe(true);
      expect(
        control.height,
        `${control.testId} meets the 24 px target floor`,
      ).toBeGreaterThanOrEqual(24);
      expect(control.inside, `${control.testId} stays in the 1280x900 config view`).toBe(true);
      expect(control.hit, `${control.testId} is reachable under the pointer`).toBe(true);
    }

    const prep = dialog.getByTestId("assembly-fragment-prep-panel-1");
    const lengths = prep.getByTestId("assembly-fragment-prep-panel-1-lengths");
    await expect(prep).toHaveAttribute("data-prep", "pcr-pending");
    await expect(lengths).toHaveText("Source 120 bp · Pending primer design");
    await expect(prep).not.toContainText("Prepared 60 bp");
    // Fragment contract: secondary inspection is explicit.
    await dialog.getByTestId("assembly-fragment-prepared-details-summary").click();
    await expect(dialog.getByTestId("assembly-row-preview-1-canvas")).toBeVisible();
    await expect(dialog.getByTestId("assembly-row-preview-1")).toContainText(
      "Selected source region · residues 21–80",
    );
    await expect(dialog.getByTestId("assembly-row-primers-missing-1")).toBeVisible();

    await dialog.getByTestId("assembly-row-direct-1").check();
    await expect(prep).toHaveAttribute("data-prep", "direct");
    await expect(lengths).toHaveText("Source 120 bp · Prepared 60 bp");
    await dialog.getByTestId("assembly-row-template-1").check();
    await expect(prep).toHaveAttribute("data-prep", "pcr-pending");
    await expect(lengths).toHaveText("Source 120 bp · Pending primer design");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("a pending template preview names the source range resolved from the opened selection", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFileThroughSeam(page, app, workspace.vector, 1);
    for (const [index, target] of workspace.inserts.entries()) {
      await openFileThroughSeam(page, app, target, index + 2);
    }
    await activateDocument(page, "MULTI_A");
    // Leave the insert's CDS selected in the main workspace before opening the
    // dialog, so the row's Region menu can take the captured range while the
    // row's own selection stays null.
    await page.keyboard.press("Control+f");
    await expect(page.getByTestId("find-bar")).toBeVisible();
    await page.getByTestId("find-input").fill("A_CDS");
    await expect(page.getByTestId("find-count")).not.toHaveText("No matches");
    await page.getByTestId("find-close").click();
    await expect(page.getByTestId("find-bar")).toHaveCount(0);

    const dialog = await openAssembly(page, "Gibson Assembly®", "Insert Multiple Fragments…");
    // MULTI_A was active when the dialog opened, so it seeded the vector;
    // switch the vector to MULTI_VEC so MULTI_A can be the insert source.
    await dialog.getByTestId("assembly-tab-vector").click();
    const vectorValue = await optionValueFor(dialog, "assembly-vector-source", VECTOR_NAME);
    await dialog.getByTestId("assembly-vector-source").selectOption(vectorValue);
    await dialog.getByTestId("assembly-tab-fragments").click();

    await activateRow(dialog, 0);
    const sourceValue = await optionValueFor(dialog, "assembly-row-source-0", "MULTI_A");
    await dialog.getByTestId("assembly-row-source-0").selectOption(sourceValue);
    await dialog.getByTestId("assembly-row-region-0").selectOption("selection");
    await expect(dialog.getByTestId("assembly-row-facts-0")).toContainText("residues 21–80");
    await expect(dialog.getByTestId("assembly-fragment-prep-panel-0")).toHaveAttribute(
      "data-prep",
      "pcr-pending",
    );
    await expect(dialog.getByTestId("assembly-row-preview-0")).toContainText(
      "Selected source region · residues 21–80",
    );
    await expect(dialog.getByTestId("assembly-row-preview-0")).not.toContainText("whole molecule");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("count growth keeps the default fragment names unique after removing the first row", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFileThroughSeam(page, app, workspace.vector, 1);
    await activateDocument(page, VECTOR_NAME);
    const dialog = await openAssembly(page, "Gibson Assembly®", "Insert Multiple Fragments…");
    await activateRow(dialog, 0);
    await expect(dialog.getByTestId("assembly-row-name-0")).toHaveValue("Fragment 1");
    await activateRow(dialog, 1);
    await expect(dialog.getByTestId("assembly-row-name-1")).toHaveValue("Fragment 2");

    // Removing the first row leaves `Fragment 2` as the only row, so numbering
    // the appended row by its position would mint a second `Fragment 2`; the
    // run refuses duplicate names, so the count dialog must skip the used name.
    await activateRow(dialog, 0);
    await dialog.getByTestId("assembly-row-remove-0").click();
    await activateRow(dialog, 0);
    await expect(dialog.getByTestId("assembly-row-name-0")).toHaveValue("Fragment 2");

    await dialog.getByTestId("assembly-fragments-count-open").click();
    const countDialog = page.getByTestId("assembly-fragments-count-dialog");
    const field = countDialog.getByTestId("assembly-fragments-count-field");
    await expect(field).toHaveValue("1");
    await field.fill("2");
    await countDialog.getByTestId("assembly-fragments-count-apply").click();
    await expect(countDialog).toHaveCount(0);

    // Only the active row's editor is mounted, so read each row's name by
    // activating it; the name uniqueness is what the count growth must keep.
    const names: string[] = [];
    for (const index of [0, 1]) {
      await activateRow(dialog, index);
      names.push(await dialog.getByTestId(`assembly-row-name-${String(index)}`).inputValue());
    }
    expect(names).toHaveLength(2);
    expect(names[0]).toBe("Fragment 2");
    expect(new Set(names).size).toBe(2);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
