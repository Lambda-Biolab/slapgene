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
 * VF06F1: In-Fusion multi-fragment acceptance.
 *
 * The multi entry joins the shared terminal-homology workflow through
 * `Actions > In-Fusion Cloning > Insert Multiple Fragments…`: vector plus two
 * ordered inserts, their designed pairs, the shared annotation/primer remap,
 * and a distinct `IN-FUSION CLONING` History node whose operation parameter is
 * `in-fusion-assembly`. The product survives save and reopen.
 *
 * Geometry, computed by hand (the science is never asked for the expectation):
 *
 *   MULTI_VECTOR is the 200 bp circular vector with one SmaI CCCGGG at 60,
 *   cut at 63. Restriction linearisation rotates it to V[63..] + V[..63], so
 *   VEC_MARKER (source 1..20) lands at rotated 137..157.
 *
 *   Each insert is 120 bp linear: a 20 bp left flank, a 60 bp CDS at source
 *   21..80 and a 40 bp right flank. Selecting the CDS makes the row's region
 *   20..80 and its template preparation sends the 60 bp amplicon. With the
 *   dialog's 40-base overlap mode the kept contribution is 60 bp.
 *
 *   The product is the rotated vector + INF_A + INF_B = 320 bp.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "assembly-infusion-multi-e2e";

const WINDOW_SIZE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? ({ width: 960, height: 640 } as const)
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? ({ width: 1600, height: 1000 } as const)
      : ({ width: 1280, height: 800 } as const);

const MULTI_VECTOR =
  "AAGCCCAATAAACCACTCTGACTGGCCGAATAGGGATATAGGCAACGACATGTGCGGCGACCCGGGCGACAGTGACGCTTTCGCCGTTGCCTAAACCTATTTGAAGGAGTCTAGCAGCCGCAGTAAGGCACAATACCTCGTCCGTGTTACCAGACCAAACAAGACGTCCTCTTCAATGTTTAAATGACCCTCTCGTCATA"; // pragma: allowlist secret
const MULTI_CUT = 63;
const VECTOR_NAME = "MULTI_VEC";
const VECTOR_FEATURE = "VEC_MARKER";
const VECTOR_FEATURE_END = 20;
const VECTOR_FEATURE_SPAN = "137–157";

const CDS_A = "AAACCTTTCTACTATGTGTTCCGCAAGAATCAACAACTACAATGGCGCGTCGTGAATAAC";
const CDS_B = "GATGGATAATTCCCCGTATAGCTAAACCAGCTTGTACTTAGCAAATGCGTACTGATGATG"; // pragma: allowlist secret

interface InsertFixture {
  readonly name: string;
  readonly feature: string;
  readonly left: string;
  readonly right: string;
  readonly cds: string;
}

const INSERTS: readonly InsertFixture[] = [
  {
    name: "INF_A",
    feature: "A_CDS",
    left: "TTGACCGTACCTGATCGTAC",
    right: "GGCATTAGCGGATCCTTAGCAAGGTTACCAGGGGTTACGC",
    cds: CDS_A,
  },
  {
    name: "INF_B",
    feature: "B_CDS",
    left: "GCTAGCTAGCATCGATCGTA",
    right: "TTGGCCAATTGGCCAATTGGCCAATTGGCCAATTGGCCAA",
    cds: CDS_B,
  },
];

const FLANK_END = 10;
const CDS_START = 20;
const CDS_END = 80;
const ROTATED_VECTOR = `${MULTI_VECTOR.slice(MULTI_CUT)}${MULTI_VECTOR.slice(0, MULTI_CUT)}`;
const PLANNED_PRODUCT = `${ROTATED_VECTOR}${CDS_A}${CDS_B}`;
const PRODUCT_NAME = "In-Fusion Cloning of MULTI_VEC + INF_A + INF_B";

function insertResidues(insert: InsertFixture): string {
  return `${insert.left}${insert.cds}${insert.right}`;
}

interface Workspace {
  readonly root: string;
  readonly vector: string;
  readonly inserts: readonly string[];
}

interface GenbankFeature {
  readonly type: string;
  readonly start: number;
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
    `LOCUS       ${name.padEnd(16)}${String(residues.length).padStart(11)} bp    DNA     ${topology} SYN 20-DEC-2026`,
    "DEFINITION  In-Fusion multi-fragment assembly fixture.",
    "FEATURES             Location/Qualifiers",
    ...featureLines,
    "ORIGIN",
    ...origin,
    "//",
    "",
  ].join("\n");
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-infusion-multi-"));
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

async function openAssembly(page: Page, label: string, item: string): Promise<Locator> {
  await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Actions menu" });
  const entry = menu.getByRole("menuitem", { name: label, exact: true });
  await expect(entry).toHaveAttribute("data-availability", "available");
  await entry.click();
  await page
    .getByRole("menu", { name: label })
    .getByRole("menuitem", { name: item, exact: true })
    .click();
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

async function activateRow(dialog: Locator, index: number): Promise<void> {
  const activate = dialog.getByTestId(`assembly-row-activate-${String(index)}`);
  await expect(activate).toBeVisible();
  if ((await activate.getAttribute("aria-pressed")) !== "true") await activate.click();
  await expect(activate).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByTestId("assembly-fragment-inspector")).toBeVisible();
}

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

test("assembles two ordered In-Fusion fragments with shared History, annotations, primers and save/reopen", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFileThroughSeam(page, app, workspace.vector, 1);
    for (const [index, target] of workspace.inserts.entries()) {
      await openFileThroughSeam(page, app, target, index + 2);
    }
    await activateDocument(page, VECTOR_NAME);

    const dialog = await openAssembly(page, "In-Fusion Cloning", "Insert Multiple Fragments…");
    await expect(dialog.getByTestId("assembly-tab-fragments")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-fragment-list-row-0")).toBeVisible();
    await expect(dialog.getByTestId("assembly-fragment-list-row-1")).toBeVisible();
    await expect(dialog.getByTestId("assembly-fragments-count")).toHaveText(
      "2 fragments, in product order after the vector",
    );

    await configureRow(dialog, 0, INSERTS[0]!);
    await configureRow(dialog, 1, INSERTS[1]!);
    for (const index of [0, 1]) {
      await activateRow(dialog, index);
      await dialog.getByTestId(`assembly-row-template-${String(index)}`).check();
    }

    await dialog.getByTestId("assembly-tab-product").click();
    // In-Fusion multi shares the Product missing-primer remedy and dialog.
    const remedy = dialog.getByTestId("assembly-readiness-product-action");
    await expect(remedy).toHaveText("Design PCR primers");
    await remedy.click();
    const primerDialog = page.getByTestId("assembly-primer-dialog");
    await expect(primerDialog).toBeVisible();
    const regions = primerDialog.getByTestId("assembly-gibson-regions").locator("li");
    await expect(regions).toHaveCount(2);
    for (const insert of INSERTS) {
      await expect(primerDialog.getByTestId("assembly-gibson-regions")).toContainText(insert.name);
    }
    await primerDialog.getByTestId("assembly-primer-overlap-40").check();
    await primerDialog.getByTestId("assembly-primer-choose").click();
    await expect(primerDialog).toHaveCount(0);

    await dialog.getByTestId("assembly-tab-fragments").click();
    for (const [index, name] of ["fragment_2", "fragment_3"].entries()) {
      await activateRow(dialog, index);
      const summary = dialog.getByTestId(`assembly-row-primers-summary-${String(index)}`);
      await expect(summary).toContainText(`${name}_forward`);
      await expect(summary).toContainText(`${name}_reverse`);
      await expect(summary).toContainText("amplified 21..80");
    }

    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText("320 bp");
    await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
    await expect(dialog.getByTestId("assembly-product-composition-0")).toHaveText(
      "MULTI_VEC (forward) then INF_A (forward) then INF_B (forward)",
    );
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product-sequence")).toHaveText(
      PLANNED_PRODUCT.slice(0, 120),
    );

    await dialog.getByTestId("assembly-product-create").click();
    await expect(page.getByTestId("status-message")).toContainText(PRODUCT_NAME);
    await expect(page.getByTestId("status-message")).toContainText("IN-FUSION CLONING");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(4);

    const created = await facts(page);
    expect(created.length).toBe("320 bp");
    expect(created.topology).toBe("circular");
    expect(created.revision).toBe("0");
    expect(created.features).toBe("3");
    expect(created.primers).toBe("4");
    expect(created.history).toBe("3");

    await openView(page, "Features");
    await expect(featureRows(page)).toHaveCount(3);
    await expect(featureRow(page, VECTOR_FEATURE).getByTestId("feature-location")).toHaveText(
      VECTOR_FEATURE_SPAN,
    );
    await expect(featureRow(page, "A_CDS").getByTestId("feature-location")).toHaveText("200–260");
    await expect(featureRow(page, "B_CDS").getByTestId("feature-location")).toHaveText("260–320");

    await openView(page, "Primers");
    await expect(primerRows(page)).toHaveCount(4);
    for (const name of [
      "fragment_2_forward",
      "fragment_2_reverse",
      "fragment_3_forward",
      "fragment_3_reverse",
    ]) {
      await expect(primerRows(page).filter({ hasText: name })).toHaveCount(1);
    }

    await openView(page, "History");
    await expect(page.getByTestId("history-event-count")).toContainText("3 recorded events");
    const labels = await page.getByTestId("history-label").allTextContents();
    expect(labels).toHaveLength(3);
    expect(labels[0]).toMatch(/PCR/u);
    expect(labels[0]).toContain("INF_A");
    expect(labels[1]).toContain("INF_B");
    expect(labels[2]).toContain("IN-FUSION CLONING");
    expect(labels[2]).toContain("Fragment 1 Overlap and insert 1..60");
    expect(labels[2]).toContain("Fragment 2 Overlap and insert 1..60");
    expect(labels[2]).toContain("320 bp");
    await selectHistoryNode(page, /IN-FUSION CLONING/u);
    await expect(page.getByTestId("inspector-history-parameters")).toContainText(
      "in-fusion-assembly",
    );
    await expect(page.getByTestId("inspector-history-parameters")).toContainText("INF_A_FLANK");
    await expect(page.getByTestId("inspector-history-parameters")).toContainText("outside-window");

    const before = await captureProduct(page);
    const savedPath = path.join(workspace.root, "infusion-multi-product.sdna");
    await saveAs(page, app, savedPath);
    expect(existsSync(savedPath)).toBe(true);
    await page.getByRole("button", { name: `Close ${PRODUCT_NAME}` }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(3);
    await openFileThroughSeam(page, app, savedPath, 4);
    await activateDocument(page, PRODUCT_NAME);
    const after = await captureProduct(page);
    expect(after.residues).toBe(PLANNED_PRODUCT);
    expect(after).toEqual(before);
    expect(after.facts).toMatchObject({
      length: "320 bp",
      topology: "circular",
      features: "3",
      primers: "4",
      history: "3",
    });
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
