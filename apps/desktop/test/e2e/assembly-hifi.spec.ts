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
 * G10 HiFi acceptance: NEBuilder HiFi DNA Assembly is a mode of the shared
 * terminal-homology wizard, not a second engine.
 *
 * `gibson-assembly` is the operation that runs, so every product byte comes from
 * the same science as Gibson; the differences this spec pins are the menu entry,
 * the dialog title, the mode-owned overlap window, the product name and the
 * `HIFI DNA ASSEMBLY` History prefix. The fixtures are composed from short
 * blocks instead of long literals so the geometry stays readable:
 *
 *   HIFIVEC is 102 bp circular with one SmaI site CCCGGG at 48, cut at 51, and
 *   one feature VEC_MARKER at 1..12. Restriction linearisation rotates it to
 *   `V[51..] + V[..51]`, whose ends are the two 40 bp homology tails.
 *
 *   HIFIVEC_INS is 75 bp linear. With the dialog's fixed-40 overlap option the
 *   amplicon is 40 + 75 + 40 = 155 bp and the kept insert is 75 bp, so the
 *   product is 102 + 75 = 177 bp, i.e. the rotated vector followed by the
 *   insert.
 *
 *   HIFI_INS_A is 75 bp and HIFI_INS_B is 80 bp. Both are template rows, the
 *   designer sends vector + A + B and each junction consumes its 40 bp tail, so
 *   the circular product is 102 + 75 + 80 = 257 bp in declared order.
 *
 * The vector carries VEC_MARKER through a real GenBank open (a New DNA document
 * cannot carry a feature), so the product's feature remap is observable rather
 * than assumed.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "assembly-hifi-e2e";

/** Match the shared fixture's documented window sizes. */
const WINDOW_SIZE_OVERRIDE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? { width: 960, height: 640 }
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? { width: 1600, height: 1000 }
      : null;

const VECTOR_NAME = "HIFI_VEC";
const INSERT_NAME = "HIFI_INS";
const INSERT_A_NAME = "HIFI_INS_A";
const INSERT_B_NAME = "HIFI_INS_B";
const VECTOR_FEATURE = "VEC_MARKER";
const MENU = "NEBuilder HiFi DNA Assembly®";

/**
 * A deterministic, non-repetitive sequence. A repeated block would give the PCR
 * step several amplicons (`science.pcr.ambiguous-product`) and the assembly
 * several valid overlaps at one junction, so the bases come from an xorshift
 * sequence seeded per part instead of a long literal.
 */
function uniqueResidues(length: number, seed: number): string {
  let state = seed >>> 0;
  let residues = "";
  for (let index = 0; index < length; index += 1) {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    residues += "ACGT"[state % 4] ?? "A";
  }
  return residues;
}

/** One SmaI site at 48; the blunt cut sits after CCC, at 51. */
const VECTOR_CORE = uniqueResidues(96, 0x1b873593);
const HIFIVEC = `${VECTOR_CORE.slice(0, 48)}CCCGGG${VECTOR_CORE.slice(48)}`;
const HIFIVEC_CUT = 51;
const ROTATED_VECTOR = `${HIFIVEC.slice(HIFIVEC_CUT)}${HIFIVEC.slice(0, HIFIVEC_CUT)}`;

const HIFIVEC_INS = uniqueResidues(75, 0x9e3779b9);
const HIFIVEC_INS_A = uniqueResidues(75, 0x85ebca6b);
const HIFIVEC_INS_B = uniqueResidues(80, 0xc2b2ae35);

/**
 * Vector-free single-fragment closure fixture: P is the fragment's own 20 bp
 * terminal repeat and M its 6 bp middle, so the 46 bp fragment closes through
 * P into the 26 bp circle P + M.
 */
const HIFI_CLOSURE_P = "TTGGCCAATTGGCCGTAACC";
const HIFI_CLOSURE_M = "CCGCGG";
const HIFI_CLOSURE_FRAGMENT = `${HIFI_CLOSURE_P}${HIFI_CLOSURE_M}${HIFI_CLOSURE_P}`;
const HIFI_CLOSURE_PRODUCT = `${HIFI_CLOSURE_P}${HIFI_CLOSURE_M}`;

/** The product strings, derived by hand from the rotation and the fixed 40 tails. */
const SINGLE_PRODUCT = `${ROTATED_VECTOR}${HIFIVEC_INS}`;
const SINGLE_PRODUCT_LENGTH = HIFIVEC.length + HIFIVEC_INS.length;
const MULTI_PRODUCT_LENGTH = HIFIVEC.length + HIFIVEC_INS_A.length + HIFIVEC_INS_B.length;
const PREVIEW_BASES = 120;
const SINGLE_PRODUCT_NAME = `HiFi DNA Assembly of ${VECTOR_NAME} + ${INSERT_NAME}`;

function createWorkspaceRoot(): string {
  return mkdtempSync(path.join(tmpdir(), "opengene-hifi-"));
}

interface GenbankFeature {
  readonly type: string;
  /** 1-based inclusive, the GenBank convention. */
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
    `LOCUS       ${name.padEnd(16)}${String(residues.length).padStart(11)} bp    DNA     ${topology} SYN 15-NOV-2026`,
    "DEFINITION  HiFi assembly fixture.",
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
  root: string,
): Promise<{ readonly app: ElectronApplication; readonly page: Page }> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(path.join(root, "user-data")),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  if (WINDOW_SIZE_OVERRIDE !== null) {
    await app.evaluate(({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
    }, WINDOW_SIZE_OVERRIDE);
    await expect
      .poll(async () => page.evaluate(() => window.innerWidth))
      .toBeLessThanOrEqual(WINDOW_SIZE_OVERRIDE.width);
  }
  return { app, page };
}

interface Seam {
  setNextOpenPath(path: string): void;
  setNextSavePath(path: string): void;
}

async function openFileThroughSeam(
  page: Page,
  app: ElectronApplication,
  target: string,
  expectedTabs: number,
): Promise<void> {
  await app.evaluate((_electron, next) => {
    const seam = (globalThis as typeof globalThis & { __slapgeneTestSeam?: Seam })
      .__slapgeneTestSeam;
    if (seam === undefined) throw new Error("dialog seam is not published");
    seam.setNextOpenPath(next);
  }, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

/** Save As through the same seam the open path uses. */
async function saveAs(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await app.evaluate((_electron, next) => {
    const seam = (globalThis as typeof globalThis & { __slapgeneTestSeam?: Seam })
      .__slapgeneTestSeam;
    if (seam === undefined) throw new Error("dialog seam is not published");
    seam.setNextSavePath(next);
  }, target);
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page
    .getByRole("menu", { name: "File menu" })
    .getByRole("menuitem", { name: "Save As…", exact: true })
    .click();
  await expect.poll(() => existsSync(target)).toBe(true);
  await expect(page.getByTestId("status-document-save")).toContainText("Saved");
}

/** Index of a History node, found by label so the click never depends on order. */
async function selectHistoryNode(page: Page, pattern: RegExp): Promise<void> {
  const labels = await page.getByTestId("history-label").allTextContents();
  const index = labels.findIndex((label) => pattern.test(label));
  expect(index, `no History node matching ${String(pattern)}`).toBeGreaterThanOrEqual(0);
  await page.getByTestId("history-event").nth(index).click();
}

async function createDnaDocument(
  page: Page,
  name: string,
  residues: string,
  topology: "linear" | "circular",
  expectedTabs: number,
): Promise<void> {
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page
    .getByRole("menu", { name: "File menu" })
    .getByRole("menuitem", { name: /^New DNA or RNA File/ })
    .click();
  const dialog = page.getByTestId("new-document-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("new-document-name").fill(name);
  await dialog.getByTestId("new-document-topology").selectOption(topology);
  await dialog.getByTestId("new-document-sequence").fill(residues);
  await dialog.getByTestId("new-document-create").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

async function activateDocument(page: Page, name: string): Promise<void> {
  await page.getByTestId("document-tab").filter({ hasText: name }).click();
  await expect(page.getByTestId("document-tab").filter({ hasText: name })).toHaveAttribute(
    "aria-selected",
    "true",
  );
}

async function openHiFi(page: Page, item?: string): Promise<Locator> {
  await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Actions menu" });
  const entry = menu.getByRole("menuitem", { name: MENU, exact: true });
  await expect(entry).toHaveAttribute("data-availability", "available");
  await entry.click();
  if (item !== undefined) {
    await page
      .getByRole("menu", { name: MENU })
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

/**
 * The Vector tab's restriction path: the only catalogue cut is SmaI, and the
 * dialog opens on the site the science found.
 */
async function lineariseAtSmaI(dialog: Locator): Promise<void> {
  await dialog.getByTestId("assembly-tab-vector").click();
  await dialog.getByTestId("assembly-gibson-linearization-restriction").check();
  await dialog.getByTestId("assembly-gibson-enzyme").selectOption("SmaI");
  await expect(dialog.getByTestId("assembly-gibson-site")).toHaveValue("SmaI:51");
  await dialog.getByTestId("assembly-gibson-site").selectOption("SmaI:51");
  await expect(dialog.getByTestId("assembly-vector-facts")).toContainText("cut at SmaI (52)");
}

/**
 * Make one listed row the active one: the multi entry mounts only that row's
 * inspector, which owns the source, mode, template and primer-summary fields.
 */
async function activateRow(dialog: Locator, index: number): Promise<void> {
  const activate = dialog.getByTestId(`assembly-row-activate-${String(index)}`);
  await expect(activate).toBeVisible();
  if ((await activate.getAttribute("aria-pressed")) !== "true") await activate.click();
  await expect(activate).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByTestId("assembly-fragment-inspector")).toBeVisible();
}

/** Design every ordered row once, with the dialog's fixed-40 overlap option. */
async function chooseFixed40Primers(page: Page, dialog: Locator): Promise<void> {
  await dialog.getByTestId("assembly-tab-product").click();
  // HiFi uses the same Product missing-primer remedy and shared dialog as
  // Gibson, not a separate primer-design path.
  const remedy = dialog.getByTestId("assembly-readiness-product-action");
  await expect(remedy).toHaveText("Design PCR primers");
  await remedy.click();
  const primerDialog = page.getByTestId("assembly-primer-dialog");
  await expect(primerDialog).toBeVisible();
  // GU8: the bounded mode is a compact range choice beside the overlap Tm.
  await expect(primerDialog.getByTestId("assembly-primer-overlap")).toContainText(
    "Choose within a range",
  );
  await expect(primerDialog.getByTestId("assembly-primer-overlap-range-min")).toHaveValue("15");
  await expect(primerDialog.getByTestId("assembly-primer-overlap-range-max")).toHaveValue("25");
  await primerDialog.getByTestId("assembly-primer-overlap-40").check();
  await primerDialog.getByTestId("assembly-primer-choose").click();
  await expect(primerDialog).toHaveCount(0);
}

interface Facts {
  readonly length: string;
  readonly revision: string;
  readonly history: string;
  readonly topology: string;
}

async function facts(page: Page): Promise<Facts> {
  return page.evaluate(() => {
    const text = (testId: string): string =>
      document.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ?? "";
    return {
      length: text("info-document-length"),
      revision: text("info-document-revision"),
      history: text("info-document-history"),
      topology: text("info-document-topology"),
    };
  });
}

test("prepares a SmaI-linearised HiFi insert, designs primers, and records the HIFI History chain", async () => {
  const root = createWorkspaceRoot();
  const vectorPath = path.join(root, "hifi-vector.gb");
  writeFileSync(
    vectorPath,
    genbank(VECTOR_NAME, "circular", HIFIVEC, [
      { type: "misc_feature", start: 1, end: 12, label: VECTOR_FEATURE },
    ]),
    "utf8",
  );
  const { app, page } = await launch(root);
  try {
    await openFileThroughSeam(page, app, vectorPath, 1);
    await createDnaDocument(page, INSERT_NAME, HIFIVEC_INS, "linear", 2);
    await activateDocument(page, VECTOR_NAME);

    const dialog = await openHiFi(page, "Insert Fragment…");
    await expect(
      page.getByRole("heading", { name: "HiFi DNA Assembly", exact: true }),
    ).toBeVisible();
    await expect(dialog.getByTestId("assembly-tab-vector")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await lineariseAtSmaI(dialog);

    // The insert slot is a PCR template, so the designer provides its pair.
    await dialog.getByTestId("assembly-tab-fragments").click();
    await expect(dialog.getByTestId("assembly-insert-slot")).toBeVisible();
    const insertValue = await optionValueFor(dialog, "assembly-row-source-0", INSERT_NAME);
    await dialog.getByTestId("assembly-row-source-0").selectOption(insertValue);
    await dialog.getByTestId("assembly-row-template-0").check();
    await expect(dialog.getByTestId("assembly-row-primers-missing-0")).toBeVisible();

    await chooseFixed40Primers(page, dialog);
    await dialog.getByTestId("assembly-tab-fragments").click();
    await expect(dialog.getByTestId("assembly-row-primers-0")).toContainText("fragment_2_forward");
    await expect(dialog.getByTestId("assembly-row-primers-0")).toContainText("fragment_2_reverse");
    await expect(dialog.getByTestId("assembly-row-amplicon-0")).toContainText(
      "Amplified region 1..75",
    );
    await expect(dialog.getByTestId("assembly-row-amplicon-0")).toContainText("155 bp");

    // Two junctions, each the designed 40 bp vector tail.
    await dialog.getByTestId("assembly-tab-product").click();
    for (const index of [0, 1]) {
      await expect(dialog.getByTestId(`assembly-gibson-overlap-${String(index)}`)).toContainText(
        "40 bp Tm",
      );
    }

    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    // The run is HiFi's even though the shared engine's id is `gibson-assembly`.
    await expect(dialog.locator(".assembly-products-table caption")).toContainText(
      "Products of the HiFi DNA Assembly operation",
    );
    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText(
      `${String(SINGLE_PRODUCT_LENGTH)} bp`,
    );
    await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
    await expect(dialog.getByTestId("assembly-product-composition-0")).toHaveText(
      `${VECTOR_NAME} (forward) then ${INSERT_NAME} (forward)`,
    );
    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product-length")).toHaveText(
      `${String(SINGLE_PRODUCT_LENGTH)} bp · circular`,
    );
    await expect(dialog.getByTestId("assembly-product-sequence")).toHaveText(
      SINGLE_PRODUCT.slice(0, PREVIEW_BASES),
    );
    await expect(dialog.getByTestId("assembly-product-name")).toHaveValue(SINGLE_PRODUCT_NAME);

    await dialog.getByTestId("assembly-product-create").click();
    await expect(page.getByTestId("status-message")).toContainText("two History nodes");
    await expect(page.getByTestId("status-message")).toContainText("HIFI DNA ASSEMBLY");
    await expect(page.getByTestId("status-message")).toContainText("1 feature(s)");

    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(3);
    const created = await facts(page);
    expect(created.length).toBe(`${String(SINGLE_PRODUCT_LENGTH)} bp`);
    expect(created.topology).toBe("circular");
    expect(created.revision).toBe("0");
    expect(created.history).toBe("2");

    // Root first: the PCR that made the amplicon, then the HiFi assembly using
    // it. `parameters.operation` stays gibson-assembly; only the label is HiFi.
    await page
      .getByRole("tablist", { name: "Document views" })
      .getByRole("tab", { name: "History", exact: true })
      .click();
    await expect(page.getByTestId("history-event-count")).toContainText("2 recorded events");
    const labels = await page.getByTestId("history-label").allTextContents();
    expect(labels).toHaveLength(2);
    expect(labels[0]).toMatch(/PCR/u);
    expect(labels[1]).toContain("HIFI DNA ASSEMBLY");
    expect(labels[1]).not.toContain("GIBSON");
    expect(labels[1]).toContain("Insert at SmaI (52)");
    expect(labels[1]).toContain("Overlap and insert 1..75");
    expect(labels[1]).toContain("PCR Amplify 1..75");

    // The vector feature was remapped onto the product by the same rules Gibson
    // uses, so HiFi is not falling through to the In-Fusion path.
    await page.getByRole("tab", { name: "Features", exact: true }).click();
    const featureRows = page.getByTestId("features-table").getByTestId("features-table-row");
    await expect(featureRows.filter({ hasText: VECTOR_FEATURE })).toHaveCount(1);

    // `.sdna` persistence: the creation label travels with the product, so
    // the HiFi node's name and its two sources must survive a save and reopen.
    const savedPath = path.join(root, "hifi-product.sdna");
    await saveAs(page, app, savedPath);
    await page.getByRole("button", { name: `Close ${SINGLE_PRODUCT_NAME}` }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await openFileThroughSeam(page, app, savedPath, 3);
    await activateDocument(page, SINGLE_PRODUCT_NAME);
    await page
      .getByRole("tablist", { name: "Document views" })
      .getByRole("tab", { name: "History", exact: true })
      .click();
    const savedLabels = await page.getByTestId("history-label").allTextContents();
    expect(savedLabels).toHaveLength(2);
    expect(savedLabels[1]).toContain("HIFI DNA ASSEMBLY");
    expect(savedLabels[1]).not.toContain("GIBSON");
    await selectHistoryNode(page, /HIFI DNA ASSEMBLY/u);
    const legend = page.getByTestId("history-source-legend");
    await expect(legend).toContainText(VECTOR_NAME);
    await expect(legend).toContainText(INSERT_NAME);
    await expect(page.getByTestId("history-source-region")).toHaveCount(2);
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("assembles two HiFi inserts in declared order from the multi entry", async () => {
  const root = createWorkspaceRoot();
  const vectorPath = path.join(root, "hifi-multi-vector.gb");
  writeFileSync(
    vectorPath,
    genbank(VECTOR_NAME, "circular", HIFIVEC, [
      { type: "misc_feature", start: 1, end: 12, label: VECTOR_FEATURE },
    ]),
    "utf8",
  );
  const { app, page } = await launch(root);
  try {
    await openFileThroughSeam(page, app, vectorPath, 1);
    await createDnaDocument(page, INSERT_A_NAME, HIFIVEC_INS_A, "linear", 2);
    await createDnaDocument(page, INSERT_B_NAME, HIFIVEC_INS_B, "linear", 3);
    await activateDocument(page, VECTOR_NAME);

    const dialog = await openHiFi(page, "Insert Multiple Fragments…");
    await expect(dialog.getByTestId("assembly-tab-fragments")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    // GP4: the multi entry lists the rows compactly and mounts only the active
    // row's editor, so the pair is read from the list.
    await expect(dialog.getByTestId("assembly-fragment-list-row-0")).toBeVisible();
    await expect(dialog.getByTestId("assembly-fragment-list-row-1")).toBeVisible();
    await expect(dialog.getByTestId("assembly-fragments-count")).toHaveText(
      "2 fragments, in product order after the vector",
    );
    await expect(dialog.getByTestId("assembly-tab-fragments")).toHaveText("Fragments (2)");
    // Both commands are present and open above the HiFi wizard. The behaviour is
    // shared with Gibson, so this is one smoke check, not a second journey.
    await dialog.getByTestId("assembly-fragments-count-open").click();
    const countDialog = page.getByTestId("assembly-fragments-count-dialog");
    await expect(countDialog).toBeVisible();
    await countDialog.getByTestId("assembly-fragments-count-cancel").click();
    await expect(countDialog).toHaveCount(0);
    await dialog.getByTestId("assembly-fragments-order-open").click();
    const orderDialog = page.getByTestId("assembly-fragments-order-dialog");
    await expect(orderDialog).toBeVisible();
    await orderDialog.getByTestId("assembly-fragments-order-cancel").click();
    await expect(orderDialog).toHaveCount(0);
    await lineariseAtSmaI(dialog);

    await dialog.getByTestId("assembly-tab-fragments").click();
    for (const [index, name] of [INSERT_A_NAME, INSERT_B_NAME].entries()) {
      await activateRow(dialog, index);
      const value = await optionValueFor(dialog, `assembly-row-source-${String(index)}`, name);
      await dialog.getByTestId(`assembly-row-source-${String(index)}`).selectOption(value);
      await dialog.getByTestId(`assembly-row-template-${String(index)}`).check();
    }

    await chooseFixed40Primers(page, dialog);
    await dialog.getByTestId("assembly-tab-fragments").click();
    for (const [index, name] of ["fragment_2", "fragment_3"].entries()) {
      await activateRow(dialog, index);
      const summary = dialog.getByTestId(`assembly-row-primers-summary-${String(index)}`);
      await expect(summary).toContainText(`${name}_forward`);
      await expect(summary).toContainText(`${name}_reverse`);
    }

    // The Product tab lists each amplified row; one callout per junction, in
    // planned order plus the circular closure.
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-gibson-amplified-region-0")).toContainText("155 bp");
    await expect(dialog.getByTestId("assembly-gibson-amplified-region-1")).toContainText("160 bp");
    for (const index of [0, 1, 2]) {
      await expect(dialog.getByTestId(`assembly-gibson-overlap-${String(index)}`)).toContainText(
        "40 bp Tm",
      );
    }

    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText(
      `${String(MULTI_PRODUCT_LENGTH)} bp`,
    );
    await expect(dialog.getByTestId("assembly-product-composition-0")).toHaveText(
      `${VECTOR_NAME} (forward) then ${INSERT_A_NAME} (forward) then ${INSERT_B_NAME} (forward)`,
    );
    await expect(dialog.getByTestId("assembly-product-name")).toHaveValue(
      `HiFi DNA Assembly of ${VECTOR_NAME} + ${INSERT_A_NAME} + ${INSERT_B_NAME}`,
    );

    await dialog.getByTestId("assembly-product-create").click();
    await expect(page.getByTestId("status-message")).toContainText("3 History nodes");
    await expect(page.getByTestId("status-message")).toContainText("HIFI DNA ASSEMBLY");

    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(4);
    const created = await facts(page);
    expect(created.length).toBe(`${String(MULTI_PRODUCT_LENGTH)} bp`);
    expect(created.history).toBe("3");

    await page
      .getByRole("tablist", { name: "Document views" })
      .getByRole("tab", { name: "History", exact: true })
      .click();
    const labels = await page.getByTestId("history-label").allTextContents();
    expect(labels).toHaveLength(3);
    expect(labels.filter((label) => label.startsWith("PCR amplification:"))).toHaveLength(2);
    expect(labels[2]).toContain("HIFI DNA ASSEMBLY");
    expect(labels[2]).not.toContain("GIBSON");
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("closes one pasted fragment into the HiFi vector-free circle and records the HIFI History node", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    // The open DNA document satisfies the Actions gate; the vector-free entry
    // never offers it as a part.
    await createDnaDocument(page, VECTOR_NAME, uniqueResidues(40, 0x1234567), "linear", 1);

    const dialog = await openHiFi(page, "Assemble Multiple Fragments…");
    await expect(
      page.getByRole("heading", { name: "HiFi DNA Assembly", exact: true }),
    ).toBeVisible();
    await expect(dialog.getByTestId("assembly-tab-vector")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-tab-fragments")).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // The vector-free entry seeds two empty rows; reduce them to none so the
    // pasted 46 bp terminal-repeat fragment is the only part.
    await dialog.getByTestId("assembly-row-remove-0").click();
    await dialog.getByTestId("assembly-row-remove-0").click();
    // Fragment contract: expand the secondary paste method.
    await dialog.getByTestId("assembly-paste-summary").click();
    await dialog.getByTestId("assembly-paste-text").fill(HIFI_CLOSURE_FRAGMENT);
    await dialog.getByTestId("assembly-add-paste").click();
    await dialog.getByTestId("assembly-row-name-0").fill("HIFI_PMP closure");

    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText(
      `${String(HIFI_CLOSURE_PRODUCT.length)} bp`,
    );
    await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
    await expect(dialog.getByTestId("assembly-product-name")).toHaveValue(
      "HiFi DNA Assembly of HIFI_PMP closure",
    );
    await expect(dialog.getByTestId("assembly-new-document-detail")).toContainText(
      "HIFI DNA ASSEMBLY",
    );
    await expect(dialog.getByTestId("assembly-product-sequence")).toHaveText(HIFI_CLOSURE_PRODUCT);
    await dialog.getByTestId("assembly-product-create").click();

    await expect(page.getByTestId("status-message")).toContainText("HIFI DNA ASSEMBLY");
    await expect(page.getByTestId("status-message")).not.toContainText("GIBSON");
    await expect(page.getByTestId("status-message")).toContainText("The fragments are unchanged.");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(2);

    const created = await facts(page);
    expect(created.length).toBe(`${String(HIFI_CLOSURE_PRODUCT.length)} bp`);
    expect(created.topology).toBe("circular");
    expect(created.revision).toBe("0");
    expect(created.history).toBe("1");

    await page
      .getByRole("tablist", { name: "Document views" })
      .getByRole("tab", { name: "History", exact: true })
      .click();
    const labels = await page.getByTestId("history-label").allTextContents();
    expect(labels).toHaveLength(1);
    expect(labels[0]).toContain("HIFI DNA ASSEMBLY");
    expect(labels[0]).not.toContain("GIBSON");
    expect(labels[0]).not.toContain("vector");
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("refuses a HiFi run with only the vector and leaves the document unchanged", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, VECTOR_NAME, HIFIVEC, "circular", 1);
    const before = await facts(page);

    const dialog = await openHiFi(page, "Insert Fragment…");
    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-tab-product").click();

    // The empty slot is refused by its own row-level code before the plan can
    // complain that fewer than two parts exist.
    await expect(dialog.getByTestId("assembly-refusal-code")).toHaveText(
      "assembly.wizard.empty-fragment",
    );
    await expect(dialog.getByTestId("assembly-refusal")).toContainText("has no residues");
    await expect(dialog.getByTestId("assembly-products")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product")).toHaveCount(0);

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    expect(await facts(page)).toEqual(before);
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});
