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
 * G10 PR C acceptance: Gibson product annotations, History and persistence.
 *
 * This spec pins the PR C contract on top of the merged PR A wizard
 * (`6874a1cc`). PR C is not implemented at this tip, so the assertions below
 * fail; they are the acceptance surface, not a description of current
 * behaviour:
 *
 * 1. Annotations are remapped onto the created product. A feature that lives on
 *    the vector keeps its name and moves with the vector's cut rotation; the CDS
 *    selected in the wizard map stays the insert and keeps its name and
 *    length. Primer records are the pair designed in the wizard, with their 3'
 *    annealing footprints placed at the product junctions.
 * 2. History records two nodes, root first: the PCR amplification that made the
 *    insert amplicon (its pair and amplified region) and the GIBSON ASSEMBLY
 *    node whose inputs are the vector and that amplicon.
 * 3. The product saves to `.sdna`, closes, reopens and keeps its residues,
 *    topology, feature/primer coordinates and both History nodes.
 * 4. The History view shows where the product came from: a legend naming the
 *    vector and insert sources with their product spans, so the provenance is
 *    readable without opening the event inspector.
 *
 * Fixtures are written here instead of added as binaries: a `New DNA` document
 * cannot carry a feature, and the annotated sources are the whole point.
 *
 * Geometry, computed by hand (the science is never asked for the expectation):
 *
 *   GIBSON_VECTOR is 200 bp circular with one SmaI site CCCGGG at 60, cut at 63,
 *   and one feature VEC_MARKER at 1..20. The restriction plan rotates the vector
 *   to `V[63..] + V[..63]`, so VEC_MARKER lands at rotated 137..157.
 *
 *   GIBSON_INS is 120 bp linear: a 20 bp left flank, the 60 bp CDS at 21..80 and
 *   a 40 bp right flank. Selecting the CDS in the wizard map makes the row's
 *   region 21..80, so the PCR template is exactly those 60 bp. The designed
 *   40 bp tails are the vector's two ends, so the amplicon is 60 + 40 + 40 =
 *   140 bp and the product is 200 + 140 - 40 - 40 = 260 bp, i.e.
 *   `rotated` + CDS. INSERT_CDS therefore lands at 200..260.
 *
 *   Primer records carry the binding footprint the Primers table can draw (one
 *   span, one strand): the forward primer anneals at the start of the insert
 *   (200..200+b) and the reverse primer at its end (260-b..260, reverse strand).
 *   Both sit on a junction: the forward one starts at junction 1 and the reverse
 *   one ends where the product closes.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "assembly-gibson-persistence-e2e";

const WINDOW_SIZE = { width: 1280, height: 800 } as const;

/**
 * The 200 bp circular Gibson vector from the merged assembly spec, so the
 * product's residues are the ones that spec already pins.
 */
const GIBSON_VECTOR =
  "AAGCCCAATAAACCACTCTGACTGGCCGAATAGGGATATAGGCAACGACATGTGCGGCGACCCGGGCGACAGTGACGCTTTCGCCGTTGCCTAAACCTATTTGAAGGAGTCTAGCAGCCGCAGTAAGGCACAATACCTCGTCCGTGTTACCAGACCAAACAAGACGTCCTCTTCAATGTTTAAATGACCCTCTCGTCATA";
const GIBSON_CUT = 63;
/** The 60 bp insert whose primer pair the merged spec already proves. */
const GIBSON_FRAGMENT = "AAACCTTTCTACTATGTGTTCCGCAAGAATCAACAACTACAATGGCGCGTCGTGAATAAC";
const INSERT_LEFT = "TTGACCGTACCTGATCGTAC";
const INSERT_RIGHT = "GGCATTAGCGGATCCTTAGCAAGGTTACCAGGGGTTACGC";
const GIBSON_INSERT = `${INSERT_LEFT}${GIBSON_FRAGMENT}${INSERT_RIGHT}`;
/** 0-based half-open CDS span inside GIBSON_INS (GenBank 21..80). */
const CDS_START = 20;
const CDS_END = 80;
/** A source feature outside the selected insert region, so it must be excluded. */
const INSERT_FLANK = "INSERT_FLANK";
const INSERT_FLANK_END = 10;
/** The vector marker's GenBank end, 1-based inclusive (its start is 1). */
const VECTOR_FEATURE_END = 20;

const VECTOR_NAME = "GIBSON_VEC";
const INSERT_NAME = "GIBSON_INS";
const VECTOR_FEATURE = "VEC_MARKER";
const INSERT_FEATURE = "INSERT_CDS";
const PRODUCT_NAME = `Gibson Assembly of ${VECTOR_NAME} + ${INSERT_NAME}`;

const OVERLAP_LENGTH = 40;
const ROTATED_VECTOR = `${GIBSON_VECTOR.slice(GIBSON_CUT)}${GIBSON_VECTOR.slice(0, GIBSON_CUT)}`;
const EXPECTED_PRODUCT = `${ROTATED_VECTOR}${GIBSON_FRAGMENT}`;

/** 0-based half-open product spans, derived from the rotation and the insert. */
const VECTOR_FEATURE_SPAN = "137–157";
const INSERT_FEATURE_SPAN = "200–260";

const VECTOR_FEATURE_SOURCE_SPAN = { start: "0", end: "200" } as const;
const INSERT_FEATURE_SOURCE_SPAN = { start: "200", end: "260" } as const;

/** Test-local reverse complement; the oracle must not call the science under test. */
function reverseComplement(sequence: string): string {
  const complements: Record<string, string> = { A: "T", C: "G", G: "C", T: "A" };
  return [...sequence]
    .reverse()
    .map((base) => complements[base] ?? base)
    .join("");
}

interface Workspace {
  readonly root: string;
  readonly vector: string;
  readonly insert: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-gibson-persistence-"));
  const vector = path.join(root, "gibson-vector.gb");
  const insert = path.join(root, "gibson-insert.gb");
  writeFileSync(
    vector,
    genbank(VECTOR_NAME, "circular", GIBSON_VECTOR, [
      { type: "misc_feature", start: 1, end: VECTOR_FEATURE_END, label: VECTOR_FEATURE },
    ]),
    "utf8",
  );
  writeFileSync(
    insert,
    genbank(INSERT_NAME, "linear", GIBSON_INSERT, [
      {
        type: "misc_feature",
        start: 1,
        end: INSERT_FLANK_END,
        label: INSERT_FLANK,
      },
      {
        type: "CDS",
        start: CDS_START + 1,
        end: CDS_END,
        label: INSERT_FEATURE,
      },
    ]),
    "utf8",
  );
  return { root, vector, insert };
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
    "DEFINITION  Gibson assembly persistence fixture.",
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
  // Showing and focusing the window keeps Chromium's animation frames running,
  // so Playwright's actionability checks do not stall under xvfb.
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

/** The option value (the document id) a select uses for one name. */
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

/** The sequence the pinned OVE row view renders, read from its own props. */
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

function primerRow(page: Page, name: string): Locator {
  return primerRows(page).filter({ hasText: name });
}

interface DesignedPair {
  readonly forwardPrimer: string;
  readonly reversePrimer: string;
  readonly forwardBinding: string;
  readonly reverseBinding: string;
  /** Product spans (0-based half-open) of the two binding footprints. */
  readonly forwardSpan: string;
  readonly reverseSpan: string;
  /** Product span of the insert source region (the CDS). */
  readonly insertSpan: string;
  readonly productLength: number;
}

interface BuildOptions {
  /** Restore both SmaI half-sites, adding three bases to each insert end. */
  readonly regenerate?: boolean;
  /** Ask for the optional 5' phosphorylation synthesis metadata. */
  readonly phosphorylate?: boolean;
}

/**
 * Run the real single-insert Gibson journey over the two annotated sources and
 * return the pair the science designed plus its hand-derived product spans.
 */
async function buildProduct(
  page: Page,
  app: ElectronApplication,
  workspace: Workspace,
  options: BuildOptions = {},
): Promise<DesignedPair> {
  const regenerate = options.regenerate === true;
  const extensionLength = regenerate ? 3 : 0;
  const insertOffset = ROTATED_VECTOR.length + extensionLength;
  const insertKeptLength = GIBSON_FRAGMENT.length + extensionLength * 2;
  const expectedProductLength = ROTATED_VECTOR.length + insertKeptLength;
  const expectedProduct = `${ROTATED_VECTOR}${regenerate ? "GGG" : ""}${GIBSON_FRAGMENT}${
    regenerate ? "CCC" : ""
  }`;
  await openFileThroughSeam(page, app, workspace.vector, 1);
  await expect(page.getByTestId("info-document-features")).toHaveText("1");
  await openFileThroughSeam(page, app, workspace.insert, 2);
  await expect(page.getByTestId("info-document-features")).toHaveText("2");
  await activateDocument(page, VECTOR_NAME);

  const dialog = await openAssembly(page, "Gibson Assembly®", "Insert Fragment…");

  // Vector step: declare the restriction intent explicitly (a bare gesture
  // would now declare a replacement), choose SmaI, then pick the cut in the
  // wizard's own map so the site is a real map gesture, not only a select value.
  await dialog.getByTestId("assembly-gibson-linearization-restriction").click();
  await dialog.getByTestId("assembly-gibson-enzyme").selectOption("SmaI");
  await expect(dialog.getByTestId("assembly-gibson-site")).toHaveValue("SmaI:63");
  await dialog.getByTestId("assembly-vector-workspace-enzymes").click();
  const siteRow = dialog.getByTestId("assembly-vector-workspace-enzyme-SmaI:63");
  await expect(siteRow).toContainText("SmaI (64)");
  await siteRow.click();
  await expect(dialog.getByTestId("assembly-vector-workspace")).toHaveAttribute(
    "data-selected-text",
    "residues 61–61",
  );
  await expect(dialog.getByTestId("assembly-vector-plan")).toContainText("Open at SmaI (64)");
  await expect(dialog.getByTestId("assembly-vector-facts")).toContainText("cut at SmaI (64)");

  // Fragment step: the annotated insert fills the single slot, then click its
  // CDS in the wizard map.
  await dialog.getByTestId("assembly-tab-fragments").click();
  await expect(dialog.getByTestId("assembly-insert-slot")).toBeVisible();
  await expect(dialog.getByTestId("assembly-row-0")).toBeVisible();
  const insertValue = await optionValueFor(dialog, "assembly-row-source-0", INSERT_NAME);
  await dialog.getByTestId("assembly-row-source-0").selectOption(insertValue);
  const fragmentWorkspace = dialog.getByTestId("assembly-fragment-workspace");
  await expect(fragmentWorkspace).toHaveAttribute("data-document-id", /.+/u);
  await fragmentWorkspace.getByText(INSERT_FEATURE).filter({ visible: true }).first().click();
  await expect(fragmentWorkspace).toHaveAttribute("data-selected-text", "residues 21–80");
  await expect(dialog.getByTestId("assembly-row-region-0")).toHaveValue("selection");
  await expect(dialog.getByTestId("assembly-row-facts-0")).toContainText("residues 21–80");
  await dialog.getByTestId("assembly-row-template-0").check();

  // Design the overlapping pair through the real operation.
  await dialog.getByTestId("assembly-tab-product").click();
  await dialog.getByTestId("assembly-gibson-choose-primers").click();
  const primerDialog = page.getByTestId("assembly-primer-dialog");
  await expect(primerDialog).toBeVisible();
  await primerDialog.getByTestId("assembly-primer-target-tm").fill("60");
  await primerDialog.getByTestId("assembly-primer-overlap-40").check();
  // Regeneration and phosphorylation are the dialog's Advanced choices.
  await primerDialog
    .getByTestId("assembly-primer-advanced")
    .evaluate((element: HTMLDetailsElement) => {
      element.open = true;
    });
  if (regenerate) {
    // Both boxes name the SmaI half the cut left on that flank.
    await primerDialog.getByTestId("assembly-primer-regenerate-upstream").check();
    await primerDialog.getByTestId("assembly-primer-regenerate-downstream").check();
  }
  if (options.phosphorylate === true) {
    await primerDialog.getByTestId("assembly-primer-phosphorylate-5-prime").check();
  }
  await primerDialog.getByTestId("assembly-primer-choose").click();
  await expect(primerDialog).toHaveCount(0);

  await dialog.getByTestId("assembly-tab-fragments").click();
  await expect(dialog.getByTestId("assembly-row-primers-0")).toContainText("fragment_2_forward");
  await expect(dialog.getByTestId("assembly-row-primers-0")).toContainText("fragment_2_reverse");
  await expect(dialog.getByTestId("assembly-row-amplicon-0")).toContainText(
    "Amplified region 21..80",
  );
  await expect(dialog.getByTestId("assembly-row-amplicon-0")).toContainText(
    `${String(140 + extensionLength * 2)} bp`,
  );
  const forwardPrimer = await dialog.getByTestId("assembly-primer-sequence-0").inputValue();
  const reversePrimer = await dialog.getByTestId("assembly-primer-sequence-1").inputValue();

  // The tails are the vector's rotated ends; the 3' remainder anneals to the
  // CDS, after any restored half-site bases. Every expected value below is
  // recomputed here, not read back.
  const forwardTail = ROTATED_VECTOR.slice(-OVERLAP_LENGTH);
  const reverseTail = reverseComplement(ROTATED_VECTOR.slice(0, OVERLAP_LENGTH));
  expect(forwardPrimer.startsWith(forwardTail)).toBe(true);
  expect(reversePrimer.startsWith(reverseTail)).toBe(true);
  const forwardBinding = forwardPrimer.slice(OVERLAP_LENGTH + extensionLength);
  const reverseBinding = reversePrimer.slice(OVERLAP_LENGTH + extensionLength);
  expect(forwardBinding.length).toBeGreaterThanOrEqual(18);
  expect(GIBSON_FRAGMENT.startsWith(forwardBinding)).toBe(true);
  expect(reverseBinding.length).toBeGreaterThanOrEqual(18);
  expect(GIBSON_FRAGMENT.endsWith(reverseComplement(reverseBinding))).toBe(true);

  // Product step: the part blocks and the two fusion points at the junctions.
  await dialog.getByTestId("assembly-tab-product").click();
  await expect(dialog.getByTestId("assembly-gibson-vector-block")).toContainText("200 bp");
  await expect(dialog.getByTestId("assembly-gibson-fragment-block")).toContainText(
    `${String(140 + extensionLength * 2)} bp`,
  );
  await dialog.getByTestId("assembly-tab-product").click();
  await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
  await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText(
    `${String(expectedProductLength)} bp`,
  );
  await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
  // Product contract: a sole candidate is selected without a radio.
  await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
    "data-selected",
    "true",
  );
  await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
  await expect(dialog.getByTestId("assembly-product-length")).toHaveText(
    `${String(expectedProductLength)} bp · circular`,
  );
  await expect(dialog.getByTestId("assembly-junction-0")).toContainText(
    "Junction 1 at 201 (circular offset +200)",
  );
  await expect(dialog.getByTestId("assembly-junction-0")).toContainText(
    `${VECTOR_NAME} (forward) → ${INSERT_NAME} (forward)`,
  );
  await expect(dialog.getByTestId("assembly-junction-1")).toContainText(
    "Junction 2 at 1 (circular offset +0)",
  );
  await expect(dialog.getByTestId("assembly-product-sequence")).toHaveText(
    expectedProduct.slice(0, 120),
  );

  await dialog.getByTestId("assembly-product-create").click();
  await expect(page.getByTestId("status-message")).toContainText(PRODUCT_NAME);
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("document-tab")).toHaveCount(3);

  return {
    forwardPrimer,
    reversePrimer,
    forwardBinding,
    reverseBinding,
    // The forward footprint starts at the insert's kept start; the reverse one
    // ends at the template's end, before any reverse half-site.
    forwardSpan: `${String(insertOffset)}–${String(insertOffset + forwardBinding.length)}`,
    reverseSpan: `${String(
      insertOffset + GIBSON_FRAGMENT.length - reverseBinding.length,
    )}–${String(insertOffset + GIBSON_FRAGMENT.length)}`,
    insertSpan: `${String(insertOffset)}–${String(insertOffset + GIBSON_FRAGMENT.length)}`,
    productLength: expectedProductLength,
  };
}

/** The created product's own annotations, read from its Features and Primers views. */
async function assertProductAnnotations(page: Page, pair: DesignedPair): Promise<void> {
  const created = await facts(page);
  expect(created.length).toBe(`${String(pair.productLength)} bp`);
  expect(created.topology).toBe("circular");
  expect(created.revision).toBe("0");
  // Two source features and the designed pair are the product's annotations.
  expect(created.features).toBe("2");
  expect(created.primers).toBe("2");
  expect(created.history).toBe("2");

  await openView(page, "Features");
  await expect(featureRows(page)).toHaveCount(2);
  const vectorFeature = featureRow(page, VECTOR_FEATURE);
  await expect(vectorFeature.getByTestId("feature-location")).toHaveText(VECTOR_FEATURE_SPAN);
  await expect(vectorFeature).toContainText("misc_feature");
  const insertFeature = featureRow(page, INSERT_FEATURE);
  await expect(insertFeature.getByTestId("feature-location")).toHaveText(pair.insertSpan);
  await expect(insertFeature).toContainText("CDS");

  await openView(page, "Primers");
  await expect(primerRows(page)).toHaveCount(2);
  const forward = primerRow(page, "fragment_2_forward");
  await expect(forward.getByTestId("primer-binding")).toContainText(pair.forwardSpan);
  await expect(forward.getByTestId("primer-strand")).toHaveText("forward strand");
  await expect(forward).toContainText(pair.forwardBinding);
  const reverse = primerRow(page, "fragment_2_reverse");
  await expect(reverse.getByTestId("primer-binding")).toContainText(pair.reverseSpan);
  await expect(reverse.getByTestId("primer-strand")).toHaveText("reverse strand");
  await expect(reverse).toContainText(pair.reverseBinding);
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

/** Every persisted property this contract names, in one comparable record. */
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

/** Index of a history node, found by label so the click never depends on order. */
async function selectHistoryNode(page: Page, pattern: RegExp): Promise<void> {
  const labels = await page.getByTestId("history-label").allTextContents();
  const index = labels.findIndex((label) => pattern.test(label));
  expect(index, `no History node matching ${String(pattern)}`).toBeGreaterThanOrEqual(0);
  await page.getByTestId("history-event").nth(index).click();
}

test("remaps the vector feature and selected CDS onto the product and records the PCR and GIBSON History nodes", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    const pair = await buildProduct(page, app, workspace);
    await assertProductAnnotations(page, pair);

    await openView(page, "History");
    await expect(page.getByTestId("history-event-count")).toContainText("2 recorded events");
    const labels = await page.getByTestId("history-label").allTextContents();
    expect(labels).toHaveLength(2);
    // Root first: the PCR that made the amplicon, then the assembly that used it.
    expect(labels[0]).toMatch(/PCR/u);
    expect(labels[1]).toContain("GIBSON ASSEMBLY");
    expect(labels[1]).toContain("Insert at SmaI (64)");
    expect(labels[1]).toContain("1..60");

    // The PCR node carries the designed pair and the amplified region.
    await selectHistoryNode(page, /PCR/u);
    await expect(page.getByTestId("inspector-history-inputs")).toContainText(INSERT_NAME);
    const pcrParameters = page.getByTestId("inspector-history-parameters");
    await expect(pcrParameters).toContainText("fragment_2_forward");
    await expect(pcrParameters).toContainText(pair.forwardPrimer);
    await expect(pcrParameters).toContainText("fragment_2_reverse");
    await expect(pcrParameters).toContainText(pair.reversePrimer);
    await expect(pcrParameters).toContainText("21");
    await expect(pcrParameters).toContainText("80");

    // The assembly node takes the vector and the amplified insert as inputs.
    await selectHistoryNode(page, /GIBSON ASSEMBLY/u);
    const inputs = page.getByTestId("inspector-history-inputs").locator("li");
    await expect(inputs).toHaveCount(2);
    const inputText = (await inputs.allTextContents()).join(" ");
    expect(inputText).toContain(VECTOR_NAME);
    expect(inputText).toContain(INSERT_NAME);

    // The insert's flank feature was outside the selected region: the child
    // records the exclusion instead of dropping it silently.
    const assemblyParameters = page.getByTestId("inspector-history-parameters");
    await expect(assemblyParameters).toContainText(INSERT_FLANK);
    await expect(assemblyParameters).toContainText("outside-window");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("keeps the insert feature beside restored half-sites at the shifted kept window", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    const pair = await buildProduct(page, app, workspace, { regenerate: true });
    // The features move to the shifted window (203..263), and the designed
    // pair's footprints are the stored 3' sites, not adapter-healed ones.
    await assertProductAnnotations(page, pair);

    // The product is the rotated vector, the forward half-site, the CDS and
    // the reverse complement of the reverse half-site.
    await openView(page, "Sequence");
    expect(await renderedSequence(page)).toBe(`${ROTATED_VECTOR}GGG${GIBSON_FRAGMENT}CCC`);

    await openView(page, "History");
    const labels = await page.getByTestId("history-label").allTextContents();
    expect(labels).toHaveLength(2);
    await expect(page.getByTestId("history-label").nth(0)).toContainText("146 bp");
    // The kept insert is the 60 bp CDS plus the six restored half-site bases.
    await expect(page.getByTestId("history-label").nth(1)).toContainText("1..66");
    await expect(page.getByTestId("history-label").nth(1)).toContainText("PCR Amplify 21..80");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("keeps residues, topology, annotations and both History nodes through an .sdna save and reopen", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await buildProduct(page, app, workspace);
    // Read the product before saving, round-trip it, and compare. The equality
    // first isolates the persistence path from the PR C annotation contract
    // below: at this tip the product has no annotations to lose yet.
    const before = await captureProduct(page);

    const savedPath = path.join(workspace.root, "gibson-product.sdna");
    await saveAs(page, app, savedPath);
    expect(existsSync(savedPath)).toBe(true);

    // Close the product's own tab, then reopen the saved container.
    await page.getByRole("button", { name: `Close ${PRODUCT_NAME}` }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await openFileThroughSeam(page, app, savedPath, 3);
    await activateDocument(page, PRODUCT_NAME);

    const after = await captureProduct(page);
    expect(after.residues).toBe(EXPECTED_PRODUCT);
    expect(after).toEqual(before);

    expect(after.facts.length).toBe("260 bp");
    expect(after.facts.topology).toBe("circular");
    expect(after.facts.revision).toBe("0");
    // PR C: the annotations and the second History node survive the round trip.
    expect(after.facts.features).toBe("2");
    expect(after.facts.primers).toBe("2");
    expect(after.facts.history).toBe("2");
    expect(after.features.map((feature) => feature.location)).toEqual([
      VECTOR_FEATURE_SPAN,
      INSERT_FEATURE_SPAN,
    ]);
    expect(after.primers).toHaveLength(2);
    expect(after.history).toHaveLength(2);
    // The recorded exclusion is part of the persisted GIBSON parameters, not a
    // view-time derivation.
    await selectHistoryNode(page, /GIBSON ASSEMBLY/u);
    const persistedParameters = page.getByTestId("inspector-history-parameters");
    await expect(persistedParameters).toContainText(INSERT_FLANK);
    await expect(persistedParameters).toContainText("outside-window");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("records optional 5' phosphorylation on the created pair and keeps it through .sdna", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await buildProduct(page, app, workspace, { phosphorylate: true });

    const assertPhosphorylated = async (): Promise<void> => {
      await openView(page, "Primers");
      await primerRow(page, "fragment_2_forward").click();
      await expect(
        page
          .getByRole("region", { name: "Inspector details" })
          .getByTestId("inspector-primer-phosphorylated"),
      ).toHaveText("yes");
      await primerRow(page, "fragment_2_reverse").click();
      await expect(
        page
          .getByRole("region", { name: "Inspector details" })
          .getByTestId("inspector-primer-phosphorylated"),
      ).toHaveText("yes");
    };

    await assertPhosphorylated();

    const savedPath = path.join(workspace.root, "gibson-phosphorylated.sdna");
    await saveAs(page, app, savedPath);
    await page.getByRole("button", { name: `Close ${PRODUCT_NAME}` }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await openFileThroughSeam(page, app, savedPath, 3);
    await activateDocument(page, PRODUCT_NAME);
    await assertPhosphorylated();
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("shows the product's vector and insert source regions in the History view with a legend", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await buildProduct(page, app, workspace);
    await openView(page, "History");

    const legend = page.getByTestId("history-source-legend");
    await expect(legend).toBeVisible();
    await expect(legend).toContainText(VECTOR_NAME);
    await expect(legend).toContainText(INSERT_NAME);

    const regions = page.getByTestId("history-source-region");
    await expect(regions).toHaveCount(2);

    // Provenance is the product span each source contributes: the backbone is
    // the rotated vector, the insert is the CDS kept from the amplicon.
    const vectorRegion = regions.filter({ hasText: VECTOR_NAME });
    await expect(vectorRegion).toHaveCount(1);
    await expect(vectorRegion).toHaveAttribute(
      "data-source-start",
      VECTOR_FEATURE_SOURCE_SPAN.start,
    );
    await expect(vectorRegion).toHaveAttribute("data-source-end", VECTOR_FEATURE_SOURCE_SPAN.end);

    const insertRegion = regions.filter({ hasText: INSERT_NAME });
    await expect(insertRegion).toHaveCount(1);
    await expect(insertRegion).toHaveAttribute(
      "data-source-start",
      INSERT_FEATURE_SOURCE_SPAN.start,
    );
    await expect(insertRegion).toHaveAttribute("data-source-end", INSERT_FEATURE_SOURCE_SPAN.end);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
