import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
 * Assembly wizard E2E: Gibson Assembly and In-Fusion Cloning over the real
 * Vector / Fragments / Product tabs.
 *
 * The flows run against the real Electron renderer, the real core authority
 * and the real in-process `@slapgene/science` operations; only the documented
 * main-process dialog seam is used, and this spec does not even need it: every
 * document comes from the New command.
 *
 * The two parts share a hand-computed 20 bp terminal overlap at both junctions,
 * so the only circular product is 44 + 46 - 20 - 20 = 50 bp:
 *
 *   OV1 = ACGTACGTACGTACGTACGT (A's suffix, B's prefix)
 *   OV2 = GGGGAAAACCCCTTTTGGGG (B's suffix, A's prefix)
 *   ASM_A = OV2 + CTAG + OV1 (44 bp), ASM_B = OV1 + TCAAGG + OV2 (46 bp)
 *
 * The product keeps the vector's origin at the start of the string, so it is
 * ASM_A's 44 residues plus the insert's six unique residues: exactly the 50
 * bases asserted below. In-Fusion sees the same blunt parts and answers the
 * same product. Rotation by two moves the vector's origin, so the product is
 * the same 50-base circle starting two bases later.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "assembly-wizard-e2e";

const OV1 = "ACGTACGTACGTACGTACGT";
const OV2 = "GGGGAAAACCCCTTTTGGGG";
const UNIQUE_A = "CTAG";
const UNIQUE_B = "TCAAGG";
const FRAGMENT_A = OV2 + UNIQUE_A + OV1;
const FRAGMENT_B = OV1 + UNIQUE_B + OV2;
const EXPECTED_PRODUCT = `${FRAGMENT_A}${UNIQUE_B}`;

/** Two parts with no shared terminal homology at all. */
const NO_OVERLAP_A = "A".repeat(24);
const NO_OVERLAP_B = "C".repeat(24);

/**
 * Gibson restriction fixture: a 200 bp circular vector with one SmaI site at
 * index 60 (cut at 63) and a 60 bp linear insert. A 40 bp fixed-overlap pair
 * makes a 140 bp amplicon, so the circle is 200 + 140 - 40 - 40 = 260 bp and
 * starts at the vector's cut origin.
 */
const GIBSON_VECTOR =
  "AAGCCCAATAAACCACTCTGACTGGCCGAATAGGGATATAGGCAACGACATGTGCGGCGACCCGGGCGACAGTGACGCTTTCGCCGTTGCCTAAACCTATTTGAAGGAGTCTAGCAGCCGCAGTAAGGCACAATACCTCGTCCGTGTTACCAGACCAAACAAGACGTCCTCTTCAATGTTTAAATGACCCTCTCGTCATA";
const GIBSON_FRAGMENT = "AAACCTTTCTACTATGTGTTCCGCAAGAATCAACAACTACAATGGCGCGTCGTGAATAAC";
const GIBSON_CUT = 63;
const GIBSON_VECTOR_NAME = "GIBSON_VEC";
const GIBSON_FRAGMENT_NAME = "GIBSON_INS";

/** Test-local reverse complement; the oracle must not call the science under test. */
function reverseComplement(sequence: string): string {
  const complements: Record<string, string> = { A: "T", C: "G", G: "C", T: "A" };
  return [...sequence]
    .reverse()
    .map((base) => complements[base] ?? base)
    .join("");
}

const NAME_A = "ASM_A";
const NAME_B = "ASM_B";

/**
 * Golden Gate fixture: the same hand-computed BsaI geometry the science suite
 * pins. The circular vector's reverse site at 20 and forward site at 40 cut at
 * 15 and 47; the linear insert's forward site at 0 and reverse site at 24 cut
 * at 7 and 19. The 40 bp product is the vector arc V[47..]+V[..15) followed by
 * the insert piece I[7..19), with junctions TTGC at 0 and AAGC at 28.
 */
const GG_VECTOR = "AAAACCCCGGGGTTTAAGCAGAGACCCCCCCCCCCCCCCCGGTCTCTTTGCTTTTGGGGG";
const GG_INSERT = "GGTCTCTAAGCGGGGCCCCTTGCAGAGACC";
const GG_PRODUCT = "TTGCTTTTGGGGGAAAACCCCGGGGTTTAAGCGGGGCCCC";
const GG_VECTOR_NAME = "GG_VECTOR";
const GG_INSERT_NAME = "GG_INSERT";
const GOLDEN_GATE_MENU = "Golden Gate Assembly — Insert Fragment…";
const GOLDEN_GATE_MULTI_MENU = "Golden Gate Assembly — Insert Multiple Fragments…";

/**
 * Two-insert Golden Gate fixture, hand-computed the same way: three distinct
 * junction overhangs (TTGC at the vector's left end, AAGC at the first
 * fragment's, CCAT at the second's), so the 52 bp product is the 28 bp vector
 * backbone plus two 12 bp kept pieces. Declared order is A then B; B then A
 * fails at junction 0 because B's left end is CCAT, not the vector's overhang.
 */
const GG_INSERT_A = "GGTCTCTAAGCGGGGCCCCCCATAGAGACC";
const GG_INSERT_B = "GGTCTCTCCATAAAATTTTTTGCAGAGACC";
const GG_MULTI_PRODUCT = "TTGCTTTTGGGGGAAAACCCCGGGGTTTAAGCGGGGCCCCCCATAAAATTTT";
const GG_INSERT_A_NAME = "GG_INS_A";
const GG_INSERT_B_NAME = "GG_INS_B";

/** Match the shared fixture's documented window sizes. */
const WINDOW_SIZE_OVERRIDE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? { width: 960, height: 640 }
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? { width: 1600, height: 1000 }
      : null;

function createWorkspaceRoot(): string {
  return mkdtempSync(path.join(tmpdir(), "opengene-assembly-"));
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

async function chooseMenuItem(page: Page, menu: string, item: RegExp | string): Promise<void> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  await page
    .getByRole("menu", { name: `${menu} menu` })
    .getByRole("menuitem", { name: item })
    .click();
}

/** Create one DNA document through the real New command. */
async function createDnaDocument(
  page: Page,
  name: string,
  residues: string,
  topology: "linear" | "circular",
  expectedTabs: number,
): Promise<void> {
  await chooseMenuItem(page, "File", /^New DNA or RNA File/);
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

/**
 * Make one listed row the active one: the multi entry mounts only that row's
 * inspector, which owns the source, overhang, orientation, facts and actions.
 */
async function activateRow(dialog: Locator, index: number): Promise<void> {
  const activate = dialog.getByTestId(`assembly-row-activate-${String(index)}`);
  await expect(activate).toBeVisible();
  if ((await activate.getAttribute("aria-pressed")) !== "true") await activate.click();
  await expect(activate).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByTestId("assembly-fragment-inspector")).toBeVisible();
}

/** Set the Vector tab source, then fill the single insert slot with the other document. */
async function planTwoParts(
  dialog: Locator,
  vectorName: string,
  fragmentName: string,
): Promise<void> {
  const vectorValue = await optionValueFor(dialog, "assembly-vector-source", vectorName);
  await dialog.getByTestId("assembly-vector-source").selectOption(vectorValue);
  await dialog.getByTestId("assembly-tab-fragments").click();
  // The one-insert entry opens with its editable slot; no add step is needed.
  await expect(dialog.getByTestId("assembly-insert-slot")).toBeVisible();
  await expect(dialog.getByTestId("assembly-row-0")).toBeVisible();
  const fragmentValue = await optionValueFor(dialog, "assembly-row-source-0", fragmentName);
  await dialog.getByTestId("assembly-row-source-0").selectOption(fragmentValue);
  await expect(dialog.getByTestId("assembly-row-1")).toHaveCount(0);
  await dialog.getByTestId("assembly-tab-product").click();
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

async function openSequenceView(page: Page): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name: "Sequence", exact: true })
    .click();
  await expect(page.locator('.ove-surface--active[data-panel="sequence"]')).toBeVisible();
}

/**
 * The whole happy path for one mode: three tabs in order, the map previews, one
 * 50 bp circular product with both parts forward, create, and the new document
 * behind the dialog.
 */
async function runAssemblyMode(
  page: Page,
  label: string,
  modeLabel: string,
  menuItem?: string,
): Promise<void> {
  await createDnaDocument(page, NAME_A, FRAGMENT_A, "linear", 1);
  await createDnaDocument(page, NAME_B, FRAGMENT_B, "linear", 2);

  const dialog = await openAssembly(page, label, menuItem);
  await expect(page.getByRole("heading", { name: modeLabel, exact: true })).toBeVisible();
  await expect(dialog.getByRole("tablist", { name: "Assembly steps" })).toBeVisible();
  await expect(dialog.getByTestId("assembly-tab-vector")).toHaveAttribute("aria-selected", "true");

  // Vector tab: the active document is the default source, with its own map.
  await expect(dialog.getByTestId("assembly-vector-facts")).toContainText("46 bp · linear");
  // Vector contract: the Gibson planned map is opt-in. In-Fusion still
  // uses its existing fallback preview, without this disclosure.
  if (label === "Gibson Assembly®") {
    await dialog.getByTestId("assembly-vector-prepared-details-summary").click();
  }
  await expect(dialog.getByTestId("assembly-vector-preview-canvas")).toBeVisible();
  const vectorValue = await optionValueFor(dialog, "assembly-vector-source", NAME_A);
  await dialog.getByTestId("assembly-vector-source").selectOption(vectorValue);
  await expect(dialog.getByTestId("assembly-vector-facts")).toContainText("44 bp · linear");
  await expect(dialog.getByTestId("assembly-vector-facts")).toContainText("whole molecule");
  // Closing-junction intent now lives in the Vector step as a compact control,
  // not as Product cards. The default declaration is still circular.
  await expect(dialog.getByTestId("assembly-intent-topology-circular")).toHaveAttribute(
    "data-checked",
    "true",
  );

  // Fragments tab: the single slot already exists, and the other open
  // document becomes its insert.
  await dialog.getByTestId("assembly-tab-fragments").click();
  await expect(dialog.getByTestId("assembly-insert-slot")).toBeVisible();
  // Gibson opens with the editable slot; In-Fusion starts with no rows and
  // creates its insert through the document port.
  if (label === "In-Fusion Cloning") {
    await dialog.getByTestId("assembly-add-document").click();
  }
  await expect(dialog.getByTestId("assembly-row-0")).toBeVisible();
  const fragmentValue = await optionValueFor(dialog, "assembly-row-source-0", NAME_B);
  await dialog.getByTestId("assembly-row-source-0").selectOption(fragmentValue);
  await expect(dialog.getByTestId("assembly-row-facts-0")).toContainText("46 bp · linear");
  await dialog.getByTestId("assembly-fragment-prepared-details-summary").click();
  await expect(dialog.getByTestId("assembly-row-preview-0-canvas")).toBeVisible();

  // Product tab: the documented defaults, then the operation's answer.
  await dialog.getByTestId("assembly-tab-product").click();
  await expect(dialog.getByTestId("assembly-product-idle")).toBeVisible();
  // The Product-overlap value is now an Advanced detection threshold, not the
  // closing-junction intent control (asserted above on the Vector step).
  await expect(dialog.getByTestId("assembly-overlap")).toHaveValue("20");
  await expect(dialog.getByTestId("assembly-overlap-advanced")).toBeVisible();

  await dialog.getByTestId("assembly-tab-product").click();
  await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
  await expect(dialog.getByTestId("assembly-product-row-1")).toHaveCount(0);
  await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText("50 bp");
  await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
  await expect(dialog.getByTestId("assembly-product-composition-0")).toHaveText(
    `${NAME_A} (forward) then ${NAME_B} (forward)`,
  );

  // One product is the default; the create block is already available.
  await expect(dialog.getByTestId("assembly-product")).toBeVisible();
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
  await expect(dialog.getByTestId("assembly-product-length")).toHaveText("50 bp · circular");
  await expect(dialog.getByTestId("assembly-product-preview-canvas")).toBeVisible();
  await expect(dialog.getByTestId("assembly-product-sequence")).toHaveText(EXPECTED_PRODUCT);
  await expect(dialog.getByTestId("assembly-product-truncated")).toHaveCount(0);
  await expect(dialog.getByTestId("assembly-product-name")).toHaveValue(
    `${modeLabel} of ${NAME_A} + ${NAME_B}`,
  );

  await dialog.getByTestId("assembly-product-create").click();
  await expect(page.getByTestId("status-message")).toContainText(
    `${modeLabel} of ${NAME_A} + ${NAME_B}`,
  );
  await expect(page.getByTestId("status-message")).toContainText("circular DNA document");
  await expect(page.getByTestId("status-message")).toContainText("50 bp and");
  await expect(page.getByTestId("status-message")).toContainText(
    modeLabel === "Gibson Assembly" ? "one GIBSON ASSEMBLY History node" : "no History",
  );
  // The status line is one clipped row; the whole created sentence must stay
  // reachable instead of only the visible prefix.
  await expect(page.getByTestId("status-message")).toHaveAttribute(
    "title",
    /The vector and fragments are unchanged\.$/u,
  );

  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("document-tab")).toHaveCount(3);
  await expect(page.getByTestId("document-tab").nth(2)).toHaveAttribute("aria-selected", "true");
  const created = await facts(page);
  expect(created.length).toBe("50 bp");
  expect(created.topology).toBe("circular");
  expect(created.revision).toBe("0");
  expect(created.history).toBe("1");
  await openSequenceView(page);
  expect(await renderedSequence(page)).toBe(EXPECTED_PRODUCT);
}

test("assembles two 20 bp-overlap documents with Gibson and creates the circular product", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await runAssemblyMode(page, "Gibson Assembly®", "Gibson Assembly", "Insert Fragment…");
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("assembles the same pair with In-Fusion Cloning and creates the circular product", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await runAssemblyMode(page, "In-Fusion Cloning", "In-Fusion Cloning", "Insert Fragment…");
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("drives the wizard steps from the keyboard as one ARIA tablist", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, NAME_A, FRAGMENT_A, "linear", 1);
    const dialog = await openAssembly(page, "Gibson Assembly®", "Insert Fragment…");
    const vector = dialog.getByTestId("assembly-tab-vector");
    const fragments = dialog.getByTestId("assembly-tab-fragments");
    const product = dialog.getByTestId("assembly-tab-product");

    // The arrow keys move selection and focus together; the strip is one stop.
    await vector.focus();
    await page.keyboard.press("ArrowRight");
    await expect(fragments).toBeFocused();
    await expect(fragments).toHaveAttribute("aria-selected", "true");
    await expect(dialog.getByTestId("assembly-insert-slot")).toBeVisible();
    await expect(vector).toHaveAttribute("tabindex", "-1");
    await page.keyboard.press("End");
    await expect(product).toBeFocused();
    await expect(product).toHaveAttribute("aria-selected", "true");
    await expect(dialog.getByTestId("assembly-overlap")).toBeVisible();
    await page.keyboard.press("ArrowLeft");
    await expect(fragments).toBeFocused();
    await page.keyboard.press("Home");
    await expect(vector).toBeFocused();
    await expect(vector).toHaveAttribute("tabindex", "0");
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("tabpanel")).toBeFocused();
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("In-Fusion uses the captured selection, plans a rotated circular vector, and assembles the whole circle", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, NAME_A, FRAGMENT_A, "circular", 1);
    await createDnaDocument(page, NAME_B, FRAGMENT_B, "linear", 2);
    await activateDocument(page, NAME_A);
    await chooseMenuItem(page, "Edit", /^Select All/);
    await expect(page.getByTestId("info-selection-spans")).toHaveText("1");

    const dialog = await openAssembly(page, "In-Fusion Cloning", "Insert Fragment…");
    // The selection captured at open is the default vector region.
    await expect(dialog.getByTestId("assembly-vector-region-selection")).toBeChecked();
    await expect(dialog.getByTestId("assembly-vector-facts")).toContainText("residues 1–44");

    // A circular vector can be linearised at an insertion point; the plan
    // rotates the residues so the cut sits at the origin. Rotating moves the
    // vector's ends away from the insert's overlaps, so this step proves the
    // plan (length, topology, preview) before the whole molecule is used.
    await dialog.getByTestId("assembly-vector-region-insertion").check();
    await dialog.getByTestId("assembly-vector-position").fill("2");
    await expect(dialog.getByTestId("assembly-vector-facts")).toContainText("insertion point 3");
    await expect(dialog.getByTestId("assembly-vector-facts")).toContainText("44 bp · linear");
    const rotatedPreview = dialog.getByTestId("assembly-vector-preview-canvas");
    await expect(rotatedPreview).toBeVisible();
    await expect(rotatedPreview).toHaveAttribute("data-preview-topology", "linear");
    await expect(rotatedPreview).toHaveAttribute("data-preview-length", "44");

    // Back to the whole circular vector: the captured selection's range is
    // still the one the dialog reads, and the two-part assembly forms.
    await dialog.getByTestId("assembly-vector-region-whole").check();
    await expect(dialog.getByTestId("assembly-vector-facts")).toContainText("44 bp · circular");

    await dialog.getByTestId("assembly-tab-fragments").click();
    await dialog.getByTestId("assembly-add-document").click();
    await expect(dialog.getByTestId("assembly-row-0")).toBeVisible();
    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-tab-product").click();

    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText("50 bp");
    await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product-sequence")).toHaveText(EXPECTED_PRODUCT);
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("clears an In-Fusion product when its source changes and leaves through Cancel without creating", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, NAME_A, FRAGMENT_A, "linear", 1);
    await createDnaDocument(page, NAME_B, FRAGMENT_B, "linear", 2);
    await createDnaDocument(page, "NO_OVERLAP", NO_OVERLAP_B, "linear", 3);
    await activateDocument(page, NAME_A);
    const before = await facts(page);

    const dialog = await openAssembly(page, "In-Fusion Cloning", "Insert Fragment…");
    const vectorValue = await optionValueFor(dialog, "assembly-vector-source", NAME_A);
    await dialog.getByTestId("assembly-vector-source").selectOption(vectorValue);
    await dialog.getByTestId("assembly-tab-fragments").click();
    await dialog.getByTestId("assembly-add-document").click();
    const fragmentValue = await optionValueFor(dialog, "assembly-row-source-0", NAME_B);
    await dialog.getByTestId("assembly-row-source-0").selectOption(fragmentValue);
    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-tab-product").click();

    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText("50 bp");
    await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product-sequence")).toHaveText(EXPECTED_PRODUCT);

    // Repoint the insert at a fragment with no shared terminal homology: the
    // previous answer is stale and must be withdrawn under the In-Fusion
    // operation's own refusal code.
    await dialog.getByTestId("assembly-tab-fragments").click();
    const noOverlapValue = await optionValueFor(dialog, "assembly-row-source-0", "NO_OVERLAP");
    await dialog.getByTestId("assembly-row-source-0").selectOption(noOverlapValue);
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-error-code")).toHaveText(
      "science.in-fusion-assembly.no-product",
    );
    await expect(dialog.getByTestId("assembly-products")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product-create")).toBeDisabled();

    const cancel = dialog.getByTestId("assembly-cancel");
    await cancel.focus();
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(3);
    expect(await facts(page)).toEqual(before);
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("refuses a non-IUPAC paste and an assembly with an empty insert by name", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, NAME_A, FRAGMENT_A, "linear", 1);
    await createDnaDocument(page, NAME_B, FRAGMENT_B, "linear", 2);

    const dialog = await openAssembly(page, "Gibson Assembly®", "Insert Fragment…");
    await dialog.getByTestId("assembly-tab-fragments").click();
    // Fragment contract: expand the secondary paste method.
    await dialog.getByTestId("assembly-paste-summary").click();
    await dialog.getByTestId("assembly-paste-text").fill("ACGTZ");
    await dialog.getByTestId("assembly-add-paste").click();
    await expect(dialog.getByTestId("assembly-paste-error-code")).toHaveText(
      "assembly.paste.non-iupac",
    );
    // The refused paste leaves the slot itself empty: one row, still no source.
    await expect(dialog.getByTestId("assembly-row-0")).toBeVisible();
    await expect(dialog.getByTestId("assembly-row-source-0")).toHaveValue("");

    await dialog.getByTestId("assembly-tab-product").click();
    // The primer designer cannot run for a direct row with no source: the
    // control is disabled with the same named reason the notice states, not a
    // silent no-op.
    await expect(dialog.getByTestId("assembly-gibson-choose-primers")).toBeDisabled();
    await expect(dialog.getByTestId("assembly-gibson-primer-notice-code")).toHaveText(
      "assembly.wizard.direct-fragment",
    );
    await dialog.getByTestId("assembly-tab-product").click();
    // The empty slot is named by its own row-level refusal before the plan can
    // complain that fewer than two parts exist.
    await expect(dialog.getByTestId("assembly-refusal-code")).toHaveText(
      "assembly.wizard.empty-fragment",
    );
    await expect(dialog.getByTestId("assembly-refusal")).toContainText("has no residues");
    await expect(dialog.getByTestId("assembly-products")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product")).toHaveCount(0);

    // Nothing was created: the two sources are still the only documents.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("refuses fragments with no shared overlap by the science code and creates nothing", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, NAME_A, NO_OVERLAP_A, "linear", 1);
    await createDnaDocument(page, NAME_B, NO_OVERLAP_B, "linear", 2);

    const dialog = await openAssembly(page, "Gibson Assembly®", "Insert Fragment…");
    await planTwoParts(dialog, NAME_A, NAME_B);
    await dialog.getByTestId("assembly-tab-product").click();

    await expect(dialog.getByTestId("assembly-error-code")).toHaveText(
      "science.gibson-assembly.no-product",
    );
    await expect(dialog.getByTestId("assembly-error")).toContainText(
      "No Gibson assembly exists for 2 fragments",
    );
    await expect(dialog.getByTestId("assembly-products")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product")).toHaveCount(0);

    // Nothing was created: the two fragments are still the only documents.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("leaves through the footer Cancel by keyboard and creates nothing", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, NAME_A, FRAGMENT_A, "linear", 1);
    await createDnaDocument(page, NAME_B, FRAGMENT_B, "linear", 2);

    const dialog = await openAssembly(page, "Gibson Assembly®", "Insert Fragment…");
    await planTwoParts(dialog, NAME_A, NAME_B);
    await dialog.getByTestId("assembly-tab-product").click();
    // The ready fixture: the plan answered and Assemble is enabled, so leaving
    // through Cancel must not take the create path with it.
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    await expect(dialog.getByTestId("assembly-readiness-product")).toHaveAttribute(
      "data-phase",
      "ready",
    );
    await expect(dialog.getByTestId("assembly-product-create")).toBeEnabled();

    // A real keyboard activation: focus the native footer Cancel and press
    // Enter. The control invokes the dialog's one existing close handler, the
    // same one the header Close uses.
    const cancel = dialog.getByTestId("assembly-cancel");
    await expect(cancel).toBeVisible();
    await cancel.focus();
    await expect(cancel).toBeFocused();
    await page.keyboard.press("Enter");

    // The modal is gone through that one close path, and no document was added:
    // the two sources are still the only documents.
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("offers only the one declarable product when the science returns the same pair in both orders", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    // Two identical linear fragments assembled without the circular-only
    // filter: the science can return the same pair in both orders, but only the
    // declared order can carry the rows' annotations, so exactly one product is
    // offered and the reversed candidate has no selectable control.
    const duplicate = "ACGTACGTACGTACGTACGTGGGG";
    await createDnaDocument(page, NAME_A, duplicate, "linear", 1);
    await createDnaDocument(page, NAME_B, duplicate, "linear", 2);

    const dialog = await openAssembly(page, "Gibson Assembly®", "Insert Fragment…");
    const vectorValue = await optionValueFor(dialog, "assembly-vector-source", NAME_A);
    await dialog.getByTestId("assembly-vector-source").selectOption(vectorValue);
    await expect(dialog.getByTestId("assembly-vector-plan")).toContainText(
      "Use the linear vector as it is",
    );
    await dialog.getByTestId("assembly-tab-fragments").click();
    await dialog.getByTestId("assembly-add-document").click();
    const fragmentValue = await optionValueFor(dialog, "assembly-row-source-0", NAME_B);
    await dialog.getByTestId("assembly-row-source-0").selectOption(fragmentValue);
    // The closing-junction intent moved from Product to the Vector step.
    await dialog.getByTestId("assembly-tab-vector").click();
    await dialog.getByTestId("assembly-intent-topology-linear").click();
    await dialog.getByTestId("assembly-tab-product").click();

    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText(
      "selected by default",
    );
    // The science found the pair in both orders; the filtered list must still
    // report that, or the test would pass even if only one candidate existed.
    await expect(dialog.getByTestId("assembly-products-filtered")).toContainText(
      /The operation returned [2-9]\d* candidates/u,
    );
    await expect(dialog.getByTestId("assembly-products-filtered")).toContainText(
      "1 matches the declared parts",
    );
    await expect(dialog.getByTestId("assembly-product-row-0")).toBeVisible();
    await expect(dialog.getByTestId("assembly-product-row-1")).toHaveCount(0);
    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    // The reversed candidate is excluded from the list, so it has no control
    // that could select it.
    await expect(dialog.getByTestId("assembly-product-select-1")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product")).toBeVisible();
    await expect(dialog.getByTestId("assembly-readiness-product")).toHaveAttribute(
      "data-phase",
      "ready",
    );
    await expect(dialog.getByTestId("assembly-product-choice-required")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-assemble-reason")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product-name")).toHaveValue(
      `Gibson Assembly of ${NAME_A} + ${NAME_B}`,
    );
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("refuses a permuted direct declaration by its per-junction minimum", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    // Three parts with a single directional join order: OV3-A-OV1, OV1-B-OV2,
    // OV2-C-OV3 close the circle A then B then C. Declaring C before B asks for
    // A then C then B, a permutation the science cannot return.
    const ov3 = "TTGACCGTATCGGATCCATGC";
    const partA = `${ov3}CTAG${OV1}`;
    const partB = `${OV1}TCAAGG${OV2}`;
    const partC = `${OV2}GGTC${ov3}`;
    await createDnaDocument(page, NAME_A, partA, "linear", 1);
    await createDnaDocument(page, NAME_B, partB, "linear", 2);
    await createDnaDocument(page, "ASM_C", partC, "linear", 3);

    // Two inserts belong to the multi entry, which keeps its two rows.
    const dialog = await openAssembly(page, "Gibson Assembly®", "Insert Multiple Fragments…");
    await dialog.getByTestId("assembly-tab-vector").click();
    const vectorValue = await optionValueFor(dialog, "assembly-vector-source", NAME_A);
    await dialog.getByTestId("assembly-vector-source").selectOption(vectorValue);
    await expect(dialog.getByTestId("assembly-vector-plan")).toContainText(
      "Use the linear vector as it is",
    );
    await dialog.getByTestId("assembly-tab-fragments").click();
    // GP4: two rows are a compact list with only the active row's editor.
    await expect(dialog.getByTestId("assembly-fragment-list-row-0")).toBeVisible();
    await expect(dialog.getByTestId("assembly-fragment-list-row-1")).toBeVisible();
    const declared = ["ASM_C", "ASM_B"] as const;
    for (const [index, name] of declared.entries()) {
      await activateRow(dialog, index);
      const value = await optionValueFor(dialog, `assembly-row-source-${String(index)}`, name);
      await dialog.getByTestId(`assembly-row-source-${String(index)}`).selectOption(value);
    }
    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-tab-product").click();

    // GX4 checks each direct/direct junction first: these parts share 0 bp,
    // so the specific per-junction refusal precedes declarability.
    await expect(dialog.getByTestId("assembly-error-code")).toHaveText(
      "assembly.junction-policy.below-minimum",
    );
    await expect(dialog.getByTestId("assembly-error")).toContainText("junction");
    await expect(dialog.getByTestId("assembly-products")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product")).toHaveCount(0);

    // Nothing is created: the three sources are still the only documents.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("document-tab")).toHaveCount(3);
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("Gibson linearises at a restriction site, designs overlapping primers, and records the PCR History node", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, GIBSON_VECTOR_NAME, GIBSON_VECTOR, "circular", 1);
    await createDnaDocument(page, GIBSON_FRAGMENT_NAME, GIBSON_FRAGMENT, "linear", 2);
    await activateDocument(page, GIBSON_VECTOR_NAME);

    // Select the SmaI recognition site the way a user does: find the motif and
    // take its hit, which sets the core range 60–66. The dialog must read that
    // captured selection and start on the matching restriction site.
    await page.keyboard.press("Control+f");
    await expect(page.getByTestId("find-bar")).toBeVisible();
    await page.getByTestId("find-input").fill("CCCGGG");
    await expect(page.getByTestId("find-count")).not.toHaveText("No matches");
    await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
    await expect(page.getByTestId("info-selection-list")).toContainText("range 60–66");
    await page.getByTestId("find-close").click();
    await expect(page.getByTestId("find-bar")).toHaveCount(0);

    const dialog = await openAssembly(page, "Gibson Assembly®", "Insert Fragment…");
    // A captured range now declares a region replacement. Choose the
    // restriction intent explicitly, then the catalogue match is the plan.
    await dialog.getByTestId("assembly-gibson-linearization-restriction").click();
    await dialog.getByTestId("assembly-gibson-enzyme").selectOption("SmaI");
    await expect(dialog.getByTestId("assembly-vector-plan")).toContainText("Open at SmaI (64)");
    await expect(dialog.getByTestId("assembly-gibson-enzyme")).toHaveValue("SmaI");
    await expect(dialog.getByTestId("assembly-gibson-site")).toHaveValue("SmaI:63");
    await expect(dialog.getByTestId("assembly-gibson-site")).toContainText("SmaI (64)");
    await expect(dialog.getByTestId("assembly-vector-facts")).toContainText("cut at SmaI (64)");
    // Clear the enzyme to prove the site list is a real choice, then select
    // SmaI and the site again as the guide's Vector-tab step.
    await dialog.getByTestId("assembly-gibson-enzyme").selectOption("");
    await expect(dialog.getByTestId("assembly-gibson-site")).toBeDisabled();
    await expect(dialog.getByTestId("assembly-vector-error-code")).toHaveText(
      "assembly.wizard.no-cut-site",
    );
    await dialog.getByTestId("assembly-gibson-enzyme").selectOption("SmaI");
    await expect(dialog.getByTestId("assembly-gibson-site")).toHaveValue("SmaI:63");
    await dialog.getByTestId("assembly-gibson-site").selectOption("SmaI:63");

    // The insert slot: source, whole-molecule region, then the PCR template radio.
    await dialog.getByTestId("assembly-tab-fragments").click();
    await expect(dialog.getByTestId("assembly-insert-slot")).toBeVisible();
    const insertValue = await optionValueFor(dialog, "assembly-row-source-0", GIBSON_FRAGMENT_NAME);
    await dialog.getByTestId("assembly-row-source-0").selectOption(insertValue);
    await dialog.getByTestId("assembly-row-template-0").check();
    await expect(dialog.getByTestId("assembly-row-primers-missing-0")).toBeVisible();

    // Choose Overlapping PCR Primers… from the Product tab.
    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-gibson-choose-primers").click();
    const primerDialog = page.getByTestId("assembly-primer-dialog");
    await expect(primerDialog).toBeVisible();
    await primerDialog.getByTestId("assembly-primer-target-tm").fill("60");
    await primerDialog.getByTestId("assembly-primer-overlap-40").check();
    await expect(primerDialog.getByTestId("assembly-primer-regenerate-upstream")).toBeEnabled();
    await expect(primerDialog.getByTestId("assembly-primer-regenerate-downstream")).toBeEnabled();
    await expect(primerDialog.getByTestId("assembly-primer-regenerate")).toContainText("SmaI (64)");
    await primerDialog.getByTestId("assembly-primer-choose").click();
    await expect(primerDialog).toHaveCount(0);

    // The designed pair and the 140 bp amplicon are shown on the row. The two
    // 40 bp tails are the vector's ends; the binding remainder is the
    // fragment's own prefix/suffix, so both are recomputed here rather than
    // read back from the dialog.
    await dialog.getByTestId("assembly-tab-fragments").click();
    const rotated = `${GIBSON_VECTOR.slice(GIBSON_CUT)}${GIBSON_VECTOR.slice(0, GIBSON_CUT)}`;
    const rowPrimers = dialog.getByTestId("assembly-row-primers-0");
    // The pair editor shows the full sequence, its 5' tail and its annealing
    // region as separate code blocks; read the two sequence fields by their
    // stable ids instead of counting every block.
    const primerSequences = [
      await dialog.getByTestId("assembly-primer-sequence-0").inputValue(),
      await dialog.getByTestId("assembly-primer-sequence-1").inputValue(),
    ];
    const forwardTail = rotated.slice(-40);
    const reverseTail = reverseComplement(rotated.slice(0, 40));
    const forwardPrimer = primerSequences[0] ?? "";
    const reversePrimer = primerSequences[1] ?? "";
    expect(forwardPrimer.startsWith(forwardTail)).toBe(true);
    expect(reversePrimer.startsWith(reverseTail)).toBe(true);
    const forwardBinding = forwardPrimer.slice(forwardTail.length);
    const reverseBinding = reversePrimer.slice(reverseTail.length);
    expect(forwardBinding.length).toBeGreaterThanOrEqual(18);
    expect(GIBSON_FRAGMENT.startsWith(forwardBinding)).toBe(true);
    expect(reverseBinding.length).toBeGreaterThanOrEqual(18);
    expect(GIBSON_FRAGMENT.endsWith(reverseComplement(reverseBinding))).toBe(true);
    await expect(rowPrimers).toContainText(/Tm \d+(\.\d+)? °C/u);
    await expect(dialog.getByTestId("assembly-row-primers-0")).toContainText("fragment_2_forward");
    await expect(dialog.getByTestId("assembly-row-primers-0")).toContainText("fragment_2_reverse");
    await expect(dialog.getByTestId("assembly-row-amplicon-0")).toContainText(
      "Amplified region 1..60",
    );
    await expect(dialog.getByTestId("assembly-row-amplicon-0")).toContainText("140 bp");

    // The Product tab's part blocks and the two designed overlap callouts.
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-gibson-vector-block")).toContainText("200 bp");
    await expect(dialog.getByTestId("assembly-gibson-fragment-block")).toContainText("140 bp");
    await expect(dialog.getByTestId("assembly-gibson-overlap-0")).toContainText("40 bp Tm");
    await expect(dialog.getByTestId("assembly-gibson-overlap-1")).toContainText("40 bp Tm");

    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    await expect(dialog.getByTestId("assembly-product-row-1")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText("260 bp");
    await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
    await expect(dialog.getByTestId("assembly-product-composition-0")).toHaveText(
      `${GIBSON_VECTOR_NAME} (forward) then ${GIBSON_FRAGMENT_NAME} (forward)`,
    );

    const expectedProduct = `${rotated}${GIBSON_FRAGMENT}`;
    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product-length")).toHaveText("260 bp · circular");
    await expect(dialog.getByTestId("assembly-product-sequence")).toHaveText(
      expectedProduct.slice(0, 120),
    );
    await expect(dialog.getByTestId("assembly-product-truncated")).toBeVisible();

    // The product map is the projection the create call submits, not a second
    // approximation: its length and feature count are the ones creation emits.
    const previewCanvas = dialog.getByTestId("assembly-product-preview-canvas");
    await expect(previewCanvas).toHaveAttribute("data-product-length", "260");
    const previewFeatures = Number(await previewCanvas.getAttribute("data-feature-count"));
    // The designed insert pair is recorded on the product; this short fixture
    // carries no source features, so only their equality can be asserted here.
    const previewPrimers = Number(await previewCanvas.getAttribute("data-primer-count"));
    expect(previewPrimers).toBeGreaterThan(0);

    await dialog.getByTestId("assembly-product-create").click();
    await expect(page.getByTestId("status-message")).toContainText("two History nodes");
    await expect(page.getByTestId("status-message")).toContainText("GIBSON ASSEMBLY");

    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(3);
    const created = await facts(page);
    expect(created.length).toBe("260 bp");
    expect(created.topology).toBe("circular");
    const createdAnnotations = await page.evaluate(() => {
      const text = (testId: string): string =>
        document.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ?? "";
      return { features: text("info-document-features"), primers: text("info-document-primers") };
    });
    expect(createdAnnotations.features).toBe(String(previewFeatures));
    expect(createdAnnotations.primers).toBe(String(previewPrimers));
    expect(created.revision).toBe("0");
    expect(created.history).toBe("2");

    await page
      .getByRole("tablist", { name: "Document views" })
      .getByRole("tab", { name: "History", exact: true })
      .click();
    await expect(page.getByTestId("history-event-count")).toContainText("2 recorded events");
    const labels = await page.getByTestId("history-label").allTextContents();
    expect(labels).toHaveLength(2);
    // Root first: the PCR that made the amplicon, then the assembly using it.
    expect(labels[0]).toMatch(/PCR/u);
    expect(labels[1]).toContain("GIBSON ASSEMBLY");
    expect(labels[1]).toContain("Insert at SmaI (64)");
    expect(labels[1]).toContain("Overlap and insert 1..60");
    expect(labels[1]).toContain("PCR Amplify 1..60");
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("keeps both editable primer rows and the pair status inside the schematic quadrant without scrolling at 1280x800", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, GIBSON_VECTOR_NAME, GIBSON_VECTOR, "circular", 1);
    await createDnaDocument(page, GIBSON_FRAGMENT_NAME, GIBSON_FRAGMENT, "linear", 2);
    await activateDocument(page, GIBSON_VECTOR_NAME);

    // The pinned restriction workflow above already proves this fixture reaches
    // the designed pair; the workbench then shows its two editable rows, the
    // pair state and the amplicon on the fragment row.
    const dialog = await openAssembly(page, "Gibson Assembly®", "Insert Fragment…");
    await dialog.getByTestId("assembly-gibson-linearization-restriction").click();
    await dialog.getByTestId("assembly-gibson-enzyme").selectOption("SmaI");
    await dialog.getByTestId("assembly-gibson-site").selectOption("SmaI:63");
    await dialog.getByTestId("assembly-tab-fragments").click();
    const insertValue = await optionValueFor(dialog, "assembly-row-source-0", GIBSON_FRAGMENT_NAME);
    await dialog.getByTestId("assembly-row-source-0").selectOption(insertValue);
    await dialog.getByTestId("assembly-row-template-0").check();
    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-gibson-choose-primers").click();
    const primerDialog = page.getByTestId("assembly-primer-dialog");
    await expect(primerDialog).toBeVisible();
    await primerDialog.getByTestId("assembly-primer-target-tm").fill("60");
    await primerDialog.getByTestId("assembly-primer-overlap-40").check();
    await primerDialog.getByTestId("assembly-primer-choose").click();
    await expect(primerDialog).toHaveCount(0);
    await dialog.getByTestId("assembly-tab-fragments").click();

    // The density gate: at the desktop size both editable rows, the pair
    // status line and the amplicon sit inside the schematic quadrant's visible
    // box with the quadrant unscrolled. A layout change that pushes either row
    // below the fold fails here instead of shipping.
    await app.evaluate(
      ({ BrowserWindow }, size) => {
        BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
      },
      { width: 1280, height: 800 },
    );
    await expect.poll(async () => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(1280);
    await expect.poll(async () => page.evaluate(() => window.innerHeight)).toBeLessThanOrEqual(800);

    const quadrant = dialog.getByTestId("assembly-quad-fragments-schematic");
    await expect(quadrant).toBeVisible();
    const editor = dialog.getByTestId("assembly-row-primers-0");
    const rows = editor.locator(".assembly-primer");
    await expect(rows).toHaveCount(2);
    const bounds = await quadrant.boundingBox();
    expect(bounds).not.toBeNull();
    expect(await quadrant.evaluate((node) => node.scrollTop), "quadrant unscrolled").toBe(0);
    const targets = [...(await rows.all()), dialog.getByTestId("assembly-row-amplicon-0")];
    for (const target of targets) {
      const box = await target.boundingBox();
      expect(box, "the row is laid out").not.toBeNull();
      expect(box!.y).toBeGreaterThanOrEqual(bounds!.y);
      expect(box!.y + box!.height).toBeLessThanOrEqual(bounds!.y + bounds!.height);
      expect(box!.x).toBeGreaterThanOrEqual(bounds!.x);
      expect(box!.x + box!.width).toBeLessThanOrEqual(bounds!.x + bounds!.width);
    }

    // Opt-in capture of the gated state; the assertion above always runs.
    if (process.env.SLAPGENE_CU05_CAPTURE === "1") {
      const dir =
        process.env.SLAPGENE_CU05_CAPTURE_DIR ??
        path.join("/tmp/opencode", "opengene-cu05-captures");
      mkdirSync(dir, { recursive: true });
      await quadrant.screenshot({ path: path.join(dir, "primer-workbench-1280x800.png") });
    }
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("regenerates both SmaI half-sites and grows the product by six bases", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, GIBSON_VECTOR_NAME, GIBSON_VECTOR, "circular", 1);
    await createDnaDocument(page, GIBSON_FRAGMENT_NAME, GIBSON_FRAGMENT, "linear", 2);
    await activateDocument(page, GIBSON_VECTOR_NAME);
    await page.keyboard.press("Control+f");
    await expect(page.getByTestId("find-bar")).toBeVisible();
    await page.getByTestId("find-input").fill("CCCGGG");
    await expect(page.getByTestId("info-selection-list")).toContainText("range 60–66");
    await page.getByTestId("find-close").click();
    await expect(page.getByTestId("find-bar")).toHaveCount(0);

    const dialog = await openAssembly(page, "Gibson Assembly®", "Insert Fragment…");
    // The captured SmaI motif is a range, so the initial intent is a region
    // replacement; declare restriction, then select the enzyme and its nick.
    await dialog.getByTestId("assembly-gibson-linearization-restriction").click();
    await dialog.getByTestId("assembly-gibson-enzyme").selectOption("SmaI");
    await expect(dialog.getByTestId("assembly-vector-plan")).toContainText("Open at SmaI (64)");
    await expect(dialog.getByTestId("assembly-gibson-site")).toHaveValue("SmaI:63");

    await dialog.getByTestId("assembly-tab-fragments").click();
    await expect(dialog.getByTestId("assembly-insert-slot")).toBeVisible();
    const insertValue = await optionValueFor(dialog, "assembly-row-source-0", GIBSON_FRAGMENT_NAME);
    await dialog.getByTestId("assembly-row-source-0").selectOption(insertValue);
    await dialog.getByTestId("assembly-row-template-0").check();

    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-gibson-choose-primers").click();
    const primerDialog = page.getByTestId("assembly-primer-dialog");
    await expect(primerDialog).toBeVisible();
    // The cut splits SmaI's CCC | GGG, so both boxes are available and name the
    // site the science search resolved.
    await primerDialog
      .getByTestId("assembly-primer-advanced")
      .evaluate((element: HTMLDetailsElement) => {
        element.open = true;
      });
    const upstream = primerDialog.getByTestId("assembly-primer-regenerate-upstream");
    const downstream = primerDialog.getByTestId("assembly-primer-regenerate-downstream");
    await expect(upstream).toBeEnabled();
    await expect(downstream).toBeEnabled();
    await expect(upstream.locator("..")).toContainText("SmaI (64)");
    await expect(downstream.locator("..")).toContainText("SmaI (64)");
    await upstream.check();
    await downstream.check();
    await primerDialog.getByTestId("assembly-primer-overlap-40").check();
    await primerDialog.getByTestId("assembly-primer-choose").click();
    await expect(primerDialog).toHaveCount(0);

    // Both primers carry the three missing bases after their 40 bp tails, and
    // the amplicon is six bases longer than the unchecked 140 bp product.
    await dialog.getByTestId("assembly-tab-fragments").click();
    const rowPrimers = dialog.getByTestId("assembly-row-primers-0");
    await expect(rowPrimers).toContainText("site extension +GGG");
    await expect(rowPrimers.getByText("site extension +GGG")).toHaveCount(2);
    await expect(dialog.getByTestId("assembly-row-amplicon-0")).toContainText("146 bp");
    const forwardPrimer = await dialog.getByTestId("assembly-primer-sequence-0").inputValue();
    const reversePrimer = await dialog.getByTestId("assembly-primer-sequence-1").inputValue();
    // The designed sequences are tail (40) + site extension (3) + binding.
    const forwardBindingLength = forwardPrimer.length - 40 - 3;
    const reverseBindingLength = reversePrimer.length - 40 - 3;
    expect(forwardBindingLength).toBeGreaterThanOrEqual(18);
    expect(reverseBindingLength).toBeGreaterThanOrEqual(18);

    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-gibson-fragment-block")).toContainText("146 bp");
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText("266 bp");
    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    const rotated = `${GIBSON_VECTOR.slice(GIBSON_CUT)}${GIBSON_VECTOR.slice(0, GIBSON_CUT)}`;
    await expect(dialog.getByTestId("assembly-product-sequence")).toHaveText(
      `${rotated}GGG${GIBSON_FRAGMENT}`.slice(0, 120),
    );

    await dialog.getByTestId("assembly-product-create").click();
    await expect(page.getByTestId("status-message")).toContainText("two History nodes");
    await expect(dialog).toHaveCount(0);
    const created = await facts(page);
    expect(created.length).toBe("266 bp");

    // The restored forward half-site starts the kept insert, so both primer
    // footprints shift past it; the reverse one ends one reverse-extension
    // before the product edge. Stored (not healed) proves the metadata itself
    // is right rather than repaired by the adapter.
    await page
      .getByRole("tablist", { name: "Document views" })
      .getByRole("tab", { name: "Primers", exact: true })
      .click();
    const forwardRow = page
      .getByTestId("primers-table-row")
      .filter({ hasText: "fragment_2_forward" });
    await expect(forwardRow.getByTestId("primer-binding")).toContainText(
      `203–${String(203 + forwardBindingLength)}`,
    );
    await expect(forwardRow.getByTestId("primer-binding")).toHaveAttribute(
      "data-binding-state",
      "stored",
    );
    const reverseRow = page
      .getByTestId("primers-table-row")
      .filter({ hasText: "fragment_2_reverse" });
    await expect(reverseRow.getByTestId("primer-binding")).toContainText(
      `${String(263 - reverseBindingLength)}–263`,
    );
    await expect(reverseRow.getByTestId("primer-binding")).toHaveAttribute(
      "data-binding-state",
      "stored",
    );

    await page
      .getByRole("tablist", { name: "Document views" })
      .getByRole("tab", { name: "History", exact: true })
      .click();
    await expect(page.getByTestId("history-event-count")).toContainText("2 recorded events");
    const labels = await page.getByTestId("history-label").allTextContents();
    expect(labels[0]).toMatch(/PCR/u);
    await expect(page.getByTestId("history-label").nth(1)).toContainText("Insert at SmaI (64)");
    // The kept insert is the 60 bp region plus the six restored half-site
    // bases, not the 146 bp amplicon with its two trimmed tails.
    await expect(page.getByTestId("history-label").nth(1)).toContainText(
      "Overlap and insert 1..66",
    );
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("moves the PCR junction to the clicked base in the original frame", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, GIBSON_VECTOR_NAME, GIBSON_VECTOR, "circular", 1);
    await createDnaDocument(page, GIBSON_FRAGMENT_NAME, GIBSON_FRAGMENT, "linear", 2);
    await activateDocument(page, GIBSON_VECTOR_NAME);

    const dialog = await openAssembly(page, "Gibson Assembly®", "Insert Fragment…");
    // Clear the default enzyme so the PCR path starts with no resolved cut and
    // therefore no chosen position, which is the documented position-0 case.
    await dialog.getByTestId("assembly-gibson-enzyme").selectOption("");
    await dialog.getByTestId("assembly-gibson-linearization-pcr").click();
    const pcrHint = dialog.getByTestId("assembly-gibson-vector-pcr-hint");
    await expect(pcrHint).toContainText("No PCR position is chosen");
    await expect(pcrHint).toContainText("Planned vector: 200 bp from original position 1");

    // A caret in the wizard's own workspace is the junction source. The
    // sequence view makes the click-to-base mapping deterministic.
    const vectorWorkspace = dialog.getByTestId("assembly-vector-workspace");
    await dialog.getByTestId("assembly-vector-workspace-sequence").click();
    await clickAt(page, dialog.getByTestId("assembly-vector-workspace-canvas"), 0.4);
    await expect(vectorWorkspace).toHaveAttribute("data-selected-kind", "caret");
    const junction = Number(await vectorWorkspace.getAttribute("data-selected-start"));
    expect(Number.isSafeInteger(junction)).toBe(true);
    expect(junction).toBeGreaterThan(0);

    await expect(pcrHint).toContainText(
      `position ${String(junction + 1)} of the original molecule`,
    );
    await expect(pcrHint).toContainText(
      `Planned vector: 200 bp from original position ${String(junction + 1)}`,
    );
    await expect(dialog.getByTestId("assembly-vector-facts")).toContainText(
      `PCR linearisation at ${String(junction + 1)}`,
    );

    // The vector pair is designed on the rotated molecule, but its coordinates
    // are shown in the original molecule's frame.
    await dialog.getByTestId("assembly-gibson-vector-design").click();
    await expect(dialog.getByTestId("assembly-gibson-vector-primers")).toContainText(
      "in the original molecule",
    );

    await dialog.getByTestId("assembly-tab-fragments").click();
    await expect(dialog.getByTestId("assembly-insert-slot")).toBeVisible();
    const insertValue = await optionValueFor(dialog, "assembly-row-source-0", GIBSON_FRAGMENT_NAME);
    await dialog.getByTestId("assembly-row-source-0").selectOption(insertValue);
    await dialog.getByTestId("assembly-row-template-0").check();

    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-gibson-choose-primers").click();
    const primerDialog = page.getByTestId("assembly-primer-dialog");
    // GU6: the PCR-linearised path has no regeneratable restriction site, so
    // the regeneration controls are omitted rather than shown as dead inputs.
    await expect(primerDialog.getByTestId("assembly-primer-regenerate")).toHaveCount(0);
    await primerDialog.getByTestId("assembly-primer-overlap-40").check();
    await primerDialog.getByTestId("assembly-primer-choose").click();
    await expect(primerDialog).toHaveCount(0);

    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText("260 bp");
    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    const rotated = `${GIBSON_VECTOR.slice(junction)}${GIBSON_VECTOR.slice(0, junction)}`;
    await expect(dialog.getByTestId("assembly-product-sequence")).toHaveText(
      `${rotated}${GIBSON_FRAGMENT}`.slice(0, 120),
    );

    await dialog.getByTestId("assembly-product-create").click();
    await expect(page.getByTestId("status-message")).toContainText("two History nodes");
    await expect(dialog).toHaveCount(0);
    const created = await facts(page);
    expect(created.length).toBe("260 bp");
    await page
      .getByRole("tablist", { name: "Document views" })
      .getByRole("tab", { name: "History", exact: true })
      .click();
    await expect(page.getByTestId("history-event-count")).toContainText("2 recorded events");
    const labels = await page.getByTestId("history-label").allTextContents();
    expect(labels[0]).toMatch(/PCR/u);
    await expect(page.getByTestId("history-label").nth(1)).toContainText(
      `Insert into the PCR-linearized vector at ${String(junction + 1)}`,
    );
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("clears the PCR designs when the junction moves", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, GIBSON_VECTOR_NAME, GIBSON_VECTOR, "circular", 1);
    await createDnaDocument(page, GIBSON_FRAGMENT_NAME, GIBSON_FRAGMENT, "linear", 2);
    await activateDocument(page, GIBSON_VECTOR_NAME);

    const dialog = await openAssembly(page, "Gibson Assembly®", "Insert Fragment…");
    await dialog.getByTestId("assembly-gibson-enzyme").selectOption("");
    await dialog.getByTestId("assembly-gibson-linearization-pcr").click();
    await dialog.getByTestId("assembly-vector-workspace-sequence").click();
    const canvas = dialog.getByTestId("assembly-vector-workspace-canvas");
    await clickAt(page, canvas, 0.4);
    const firstJunction = Number(
      await dialog.getByTestId("assembly-vector-workspace").getAttribute("data-selected-start"),
    );
    expect(Number.isSafeInteger(firstJunction)).toBe(true);
    expect(firstJunction).toBeGreaterThan(0);

    // Design the vector pair against this rotation, then the insert pair.
    await dialog.getByTestId("assembly-gibson-vector-design").click();
    await expect(dialog.getByTestId("assembly-gibson-vector-primers")).toBeVisible();
    await dialog.getByTestId("assembly-tab-fragments").click();
    await dialog.getByTestId("assembly-add-document").click();
    const insertValue = await optionValueFor(dialog, "assembly-row-source-0", GIBSON_FRAGMENT_NAME);
    await dialog.getByTestId("assembly-row-source-0").selectOption(insertValue);
    await dialog.getByTestId("assembly-row-template-0").check();
    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-gibson-choose-primers").click();
    const primerDialog = page.getByTestId("assembly-primer-dialog");
    await primerDialog.getByTestId("assembly-primer-overlap-40").check();
    await primerDialog.getByTestId("assembly-primer-choose").click();
    await expect(primerDialog).toHaveCount(0);
    await dialog.getByTestId("assembly-tab-fragments").click();
    await expect(dialog.getByTestId("assembly-row-primers-0")).toBeVisible();

    // Moving the junction rotates the vector and moves every tail; both the
    // vector pair and the insert pair are stale and must disappear.
    await dialog.getByTestId("assembly-tab-vector").click();
    // The workspace keeps its Sequence view across step navigation; choose
    // Map here so the second click selects a new vector junction.
    await dialog.getByTestId("assembly-vector-workspace-map").click();
    await expect(dialog.getByTestId("assembly-vector-workspace")).toHaveAttribute(
      "data-view",
      "map",
    );
    await clickAt(page, canvas, 0.7);
    const secondJunction = Number(
      await dialog.getByTestId("assembly-vector-workspace").getAttribute("data-selected-start"),
    );
    expect(secondJunction).not.toBe(firstJunction);
    await expect(dialog.getByTestId("assembly-gibson-vector-primers")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-gibson-vector-pcr-hint")).toContainText(
      `position ${String(secondJunction + 1)} of the original molecule`,
    );
    await dialog.getByTestId("assembly-tab-fragments").click();
    await expect(dialog.getByTestId("assembly-primer-sequence-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-row-primers-missing-0")).toBeVisible();
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products")).toHaveCount(0);
    // The moved junction needs a new vector pair, so the plan itself is why
    // Assemble is unavailable; nothing stale is offered as runnable.
    await expect(dialog.getByTestId("assembly-assemble-reason-code")).toHaveText(
      "assembly.wizard.vector-primers-required",
    );
    await expect(dialog.getByTestId("assembly-product-create")).toBeDisabled();
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("refuses whole-vector PCR on a linear vector by name, even after a caret", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, GIBSON_VECTOR_NAME, GIBSON_VECTOR, "linear", 1);
    await createDnaDocument(page, GIBSON_FRAGMENT_NAME, GIBSON_FRAGMENT, "linear", 2);
    await activateDocument(page, GIBSON_VECTOR_NAME);

    const dialog = await openAssembly(page, "Gibson Assembly®", "Insert Fragment…");
    await dialog.getByTestId("assembly-gibson-linearization-pcr").click();
    // A linear template has no circle to open: the refusal is named, and no
    // plan (or PCR facts) is invented for it.
    await expect(dialog.getByTestId("assembly-vector-error-code")).toHaveText(
      "assembly.vector.pcr-requires-circular",
    );
    await expect(dialog.getByTestId("assembly-vector-facts")).toHaveCount(0);

    // A caret gesture selects a base but cannot turn the refusal into a
    // planned junction on a linear source.
    await dialog.getByTestId("assembly-vector-workspace-sequence").click();
    await clickAt(page, dialog.getByTestId("assembly-vector-workspace-canvas"), 0.5);
    await expect(dialog.getByTestId("assembly-vector-workspace")).toHaveAttribute(
      "data-selected-kind",
      "caret",
    );
    await expect(dialog.getByTestId("assembly-vector-error-code")).toHaveText(
      "assembly.vector.pcr-requires-circular",
    );
    await expect(dialog.getByTestId("assembly-vector-facts")).toHaveCount(0);
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("drives the overlap target Tm and shows the science's overlap Tm on the primer rows", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, GIBSON_VECTOR_NAME, GIBSON_VECTOR, "circular", 1);
    await createDnaDocument(page, GIBSON_FRAGMENT_NAME, GIBSON_FRAGMENT, "linear", 2);
    await activateDocument(page, GIBSON_VECTOR_NAME);

    // Put the SmaI cut in the captured selection so the vector plan is the
    // rotated molecule the designed tails must match.
    await page.keyboard.press("Control+f");
    await expect(page.getByTestId("find-bar")).toBeVisible();
    await page.getByTestId("find-input").fill("CCCGGG");
    await expect(page.getByTestId("info-selection-list")).toContainText("range 60–66");
    await page.getByTestId("find-close").click();
    await expect(page.getByTestId("find-bar")).toHaveCount(0);

    const dialog = await openAssembly(page, "Gibson Assembly®", "Insert Fragment…");
    // The motif selection is a range: declare the restriction intent so the
    // vector is the rotated molecule the designed tails must match.
    await dialog.getByTestId("assembly-gibson-linearization-restriction").click();
    await dialog.getByTestId("assembly-gibson-enzyme").selectOption("SmaI");
    await expect(dialog.getByTestId("assembly-vector-plan")).toContainText("Open at SmaI (64)");
    await dialog.getByTestId("assembly-tab-fragments").click();
    await dialog.getByTestId("assembly-add-document").click();
    const insertValue = await optionValueFor(dialog, "assembly-row-source-0", GIBSON_FRAGMENT_NAME);
    await dialog.getByTestId("assembly-row-source-0").selectOption(insertValue);
    await dialog.getByTestId("assembly-row-template-0").check();

    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-gibson-choose-primers").click();
    const primerDialog = page.getByTestId("assembly-primer-dialog");
    await expect(primerDialog).toBeVisible();
    const overlapTarget = primerDialog.getByTestId("assembly-primer-overlap-tm-target");
    await expect(overlapTarget).toHaveValue("50");
    // The fixed-40 mode ignores the target, so the field is unavailable there.
    await primerDialog.getByTestId("assembly-primer-overlap-40").check();
    await expect(overlapTarget).toBeDisabled();
    await primerDialog.getByTestId("assembly-primer-overlap-tm").check();
    await expect(overlapTarget).toBeEnabled();

    // GU3: the dialog refuses an out-of-window value before the science call,
    // with its own stable code and one message.
    await overlapTarget.fill("95");
    await expect(primerDialog.getByTestId("assembly-primer-choose")).toBeDisabled();
    await expect(primerDialog.getByTestId("assembly-primer-error-code")).toHaveText(
      "assembly.overlap-policy.invalid-overlap-tm",
    );
    await expect(primerDialog.getByTestId("assembly-primer-error")).toContainText(
      "overlap-duplex target Tm",
    );

    await overlapTarget.fill("50");
    await primerDialog.getByTestId("assembly-primer-choose").click();
    await expect(primerDialog).toHaveCount(0);
    await dialog.getByTestId("assembly-tab-fragments").click();
    const row = dialog.getByTestId("assembly-row-primers-0");
    await expect(row).toContainText("5' tail 15 nt");
    await expect(row).toContainText("overlap Tm 57.6 °C");

    // Reopening keeps the chosen values; a 60 °C target lengthens the arm.
    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-gibson-choose-primers").click();
    await expect(overlapTarget).toHaveValue("50");
    await overlapTarget.fill("60");
    await primerDialog.getByTestId("assembly-primer-choose").click();
    await expect(primerDialog).toHaveCount(0);
    await dialog.getByTestId("assembly-tab-fragments").click();
    await expect(row).toContainText("5' tail 17 nt");
    await expect(row).toContainText("overlap Tm 60.3 °C");

    // Reopening shows the options that generated the current pairs, and an
    // abandoned edit is not committed.
    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-gibson-choose-primers").click();
    await expect(overlapTarget).toHaveValue("60");
    await overlapTarget.fill("55");
    await page.keyboard.press("Escape");
    await expect(primerDialog).toHaveCount(0);
    await dialog.getByTestId("assembly-gibson-choose-primers").click();
    await expect(overlapTarget).toHaveValue("60");
    await page.keyboard.press("Escape");
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("assembles one Golden Gate insert, wires the History node, and refuses PCR-then-digest", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, GG_VECTOR_NAME, GG_VECTOR, "circular", 1);
    await createDnaDocument(page, GG_INSERT_NAME, GG_INSERT, "linear", 2);
    await activateDocument(page, GG_VECTOR_NAME);

    const dialog = await openAssembly(page, GOLDEN_GATE_MENU);
    await expect(
      page.getByRole("heading", { name: "Golden Gate Assembly", exact: true }),
    ).toBeVisible();
    await expect(dialog.getByTestId("assembly-gg-enzyme-select")).toHaveValue("BsaI");
    await expect(dialog.getByTestId("assembly-gg-enzyme-site")).toContainText("GGTCTC(N)↓NNNN");
    await expect(dialog.getByTestId("assembly-gg-digest-digest")).toBeChecked();
    await expect(dialog.getByTestId("assembly-gg-region")).toContainText(
      "Region to replace BsaI (21)—BsaI (41) · 20 bp",
    );

    const vectorValue = await optionValueFor(dialog, "assembly-vector-source", GG_VECTOR_NAME);
    await dialog.getByTestId("assembly-vector-source").selectOption(vectorValue);
    await expect(dialog.getByTestId("assembly-gg-vector-preparation")).toHaveAttribute(
      "data-state",
      "resolved",
    );
    await expect(dialog.getByTestId("assembly-gg-vector-region")).toContainText(
      "Replacement interval 21–41 · 20 bp",
    );
    await expect(dialog.getByTestId("assembly-gg-vector-ends")).toHaveAttribute(
      "data-state",
      "pending",
    );
    await expect(dialog.getByTestId("plasmid-view-controls")).toHaveCount(0);

    // The guide's PCR-then-digest choice is a named refusal in the Vector tab.
    await dialog.getByTestId("assembly-gg-digest-pcr-then-digest").check();
    await expect(dialog.getByTestId("assembly-gg-digest-refusal-code")).toHaveText(
      "science.golden-gate-assembly.pcr-then-digest-unsupported",
    );
    await expect(dialog.getByTestId("assembly-gg-digest-refusal")).toContainText("primer design");

    // The insert row and its overhang blocks.
    await dialog.getByTestId("assembly-tab-fragments").click();
    await dialog.getByTestId("assembly-add-document").click();
    await expect(dialog.getByTestId("assembly-row-0")).toBeVisible();
    const insertValue = await optionValueFor(dialog, "assembly-row-source-0", GG_INSERT_NAME);
    await dialog.getByTestId("assembly-row-source-0").selectOption(insertValue);
    await expect(dialog.getByTestId("assembly-gg-fragment-path")).toContainText(
      "Digest with BsaI only",
    );
    await expect(dialog.getByTestId("assembly-row-overhangs-0")).toContainText(
      "AAGC/GCTT and TTGC/GCAA",
    );
    await expect(dialog.getByTestId("assembly-row-overhangs-0")).toContainText("kept piece 12 bp");
    await expect(dialog.getByTestId("assembly-row-gg-preparation-0")).toHaveAttribute(
      "data-state",
      "resolved",
    );
    await expect(dialog.getByTestId("assembly-row-gg-state-0")).toContainText(
      "kept piece 8–19 · 12 bp",
    );

    // Product tab: no overlap control, no fabricated fidelity, and the PCR
    // choice is refused by the run before the science is called.
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-overlap")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-gg-fidelity")).toContainText("not predicted");
    await expect(dialog.getByTestId("assembly-gg-fidelity")).toContainText("Potapov 2018");
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-refusal-code")).toHaveText(
      "science.golden-gate-assembly.pcr-then-digest-unsupported",
    );
    await expect(dialog.getByTestId("assembly-products")).toHaveCount(0);

    // Back to the supported digest path and run the real operation.
    await dialog.getByTestId("assembly-tab-vector").click();
    await dialog.getByTestId("assembly-gg-digest-digest").check();
    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-tab-product").click();

    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    await expect(dialog.getByTestId("assembly-product-row-1")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText("40 bp");
    await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
    await expect(dialog.getByTestId("assembly-product-composition-0")).toHaveText(
      `${GG_VECTOR_NAME} (forward) then ${GG_INSERT_NAME} (forward)`,
    );

    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product-length")).toHaveText("40 bp · circular");
    await expect(dialog.getByTestId("assembly-product-junctions")).toContainText("+0 TTGC");
    await expect(dialog.getByTestId("assembly-product-junctions")).toContainText("+28 AAGC");
    await expect(dialog.getByTestId("assembly-gg-product-state")).toHaveAttribute(
      "data-state",
      "resolved",
    );
    await expect(dialog.getByTestId("assembly-schematic-join-junction-0")).toBeVisible();
    await expect(dialog.getByTestId("assembly-schematic-join-junction-1")).toBeVisible();
    await expect(dialog.getByTestId("assembly-product-sequence")).toHaveText(GG_PRODUCT);
    await expect(dialog.getByTestId("assembly-product-name")).toHaveValue(
      `Golden Gate Assembly of ${GG_VECTOR_NAME} + ${GG_INSERT_NAME}`,
    );

    await dialog.getByTestId("assembly-product-create").click();
    await expect(page.getByTestId("status-message")).toContainText(
      "one GOLDEN GATE ASSEMBLY History node",
    );
    await expect(page.getByTestId("status-message")).toContainText("40 bp");

    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(3);
    await expect(page.getByTestId("document-tab").nth(2)).toHaveAttribute("aria-selected", "true");

    const created = await facts(page);
    expect(created.length).toBe("40 bp");
    expect(created.topology).toBe("circular");
    expect(created.revision).toBe("0");
    // The creation event is the document's only History node.
    expect(created.history).toBe("1");

    await page
      .getByRole("tablist", { name: "Document views" })
      .getByRole("tab", { name: "History", exact: true })
      .click();
    await expect(page.getByTestId("history-event-count")).toContainText("1 recorded event");
    const labels = await page.getByTestId("history-label").allTextContents();
    expect(labels).toHaveLength(1);
    expect(labels[0]).toContain("GOLDEN GATE ASSEMBLY");
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("opens Golden Gate Settings and clears the product on a stale digest choice", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, GG_VECTOR_NAME, GG_VECTOR, "circular", 1);
    await createDnaDocument(page, GG_INSERT_NAME, GG_INSERT, "linear", 2);
    await activateDocument(page, GG_VECTOR_NAME);
    const before = await facts(page);

    // Golden Gate Settings is an available command in the real Actions menu.
    await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
    const actions = page.getByRole("menu", { name: "Actions menu" });
    const settings = actions.getByRole("menuitem", {
      name: "Golden Gate Assembly — Settings…",
      exact: true,
    });
    await expect(settings).toHaveAttribute("data-availability", "available");
    await settings.click();
    const settingsDialog = page.getByTestId("golden-gate-settings-dialog");
    await expect(settingsDialog).toBeVisible();
    await expect(settingsDialog.getByTestId("golden-gate-settings-enzyme-BsaI")).toBeChecked();
    await expect(settingsDialog.getByTestId("golden-gate-settings-default-enzyme")).toHaveValue(
      "BsaI",
    );
    await settingsDialog.getByTestId("golden-gate-settings-cancel").click();
    await expect(settingsDialog).toHaveCount(0);

    const dialog = await openAssembly(page, GOLDEN_GATE_MENU);
    const vectorValue = await optionValueFor(dialog, "assembly-vector-source", GG_VECTOR_NAME);
    await dialog.getByTestId("assembly-vector-source").selectOption(vectorValue);
    await dialog.getByTestId("assembly-tab-fragments").click();
    await dialog.getByTestId("assembly-add-document").click();
    const insertValue = await optionValueFor(dialog, "assembly-row-source-0", GG_INSERT_NAME);
    await dialog.getByTestId("assembly-row-source-0").selectOption(insertValue);
    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-tab-product").click();

    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText("40 bp");
    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product-junctions")).toContainText("+0 TTGC");
    await expect(dialog.getByTestId("assembly-product-junctions")).toContainText("+28 AAGC");

    // A changed digestion choice invalidates the published answer and shows
    // the operation's own refusal; the old product is not offered for create.
    await dialog.getByTestId("assembly-tab-vector").click();
    await dialog.getByTestId("assembly-gg-digest-pcr-then-digest").check();
    await expect(dialog.getByTestId("assembly-gg-digest-refusal-code")).toHaveText(
      "science.golden-gate-assembly.pcr-then-digest-unsupported",
    );
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-refusal-code")).toHaveText(
      "science.golden-gate-assembly.pcr-then-digest-unsupported",
    );
    await expect(dialog.getByTestId("assembly-products")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product-create")).toBeDisabled();

    await dialog.getByTestId("assembly-tab-vector").click();
    await dialog.getByTestId("assembly-gg-digest-other-enzymes").check();
    await expect(dialog.getByTestId("assembly-gg-digest-refusal-code")).toHaveText(
      "science.golden-gate-assembly.non-type-iis-cut-unsupported",
    );
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-refusal-code")).toHaveText(
      "science.golden-gate-assembly.non-type-iis-cut-unsupported",
    );

    // Returning to the supported digest path computes the same product again.
    await dialog.getByTestId("assembly-tab-vector").click();
    await dialog.getByTestId("assembly-gg-digest-digest").check();
    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText("40 bp");
    await expect(dialog.getByTestId("assembly-product-sequence")).toHaveText(GG_PRODUCT);

    const cancel = dialog.getByTestId("assembly-cancel");
    await cancel.focus();
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    expect(await facts(page)).toEqual(before);
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

/**
 * Add two insert rows, checking they land in the order the document picker
 * offers them (the vector is skipped). The row order is the declared order the
 * request and the product composition use.
 */
async function planGoldenGateTwoInserts(
  dialog: Locator,
  vectorName: string,
  firstInsertName: string,
  secondInsertName: string,
): Promise<void> {
  // The multi entry starts on Fragments, so the vector is declared first.
  await dialog.getByTestId("assembly-tab-vector").click();
  const vectorValue = await optionValueFor(dialog, "assembly-vector-source", vectorName);
  await dialog.getByTestId("assembly-vector-source").selectOption(vectorValue);
  await dialog.getByTestId("assembly-tab-fragments").click();
  // Golden Gate has no terminal homology, so both entries open with zero rows;
  // the multi entry's add path appends both inserts.
  await dialog.getByTestId("assembly-add-document").click();
  await dialog.getByTestId("assembly-add-document").click();
  // GP4: two rows are a compact list with only the active row's editor.
  await expect(dialog.getByTestId("assembly-fragment-list-row-0")).toBeVisible();
  await expect(dialog.getByTestId("assembly-fragment-list-row-1")).toBeVisible();
  await expect(dialog.getByTestId("assembly-fragment-list-row-2")).toHaveCount(0);
  const firstSources: string[] = [];
  for (const [index, name] of [firstInsertName, secondInsertName].entries()) {
    await activateRow(dialog, index);
    const expected = await optionValueFor(dialog, `assembly-row-source-${String(index)}`, name);
    await expect(dialog.getByTestId(`assembly-row-source-${String(index)}`)).toHaveValue(expected);
    firstSources.push(expected);
  }
  expect(firstSources).toHaveLength(2);
  await dialog.getByTestId("assembly-tab-product").click();
}

test("assembles two Golden Gate inserts in declared order and records one History node", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, GG_VECTOR_NAME, GG_VECTOR, "circular", 1);
    await createDnaDocument(page, GG_INSERT_A_NAME, GG_INSERT_A, "linear", 2);
    await createDnaDocument(page, GG_INSERT_B_NAME, GG_INSERT_B, "linear", 3);
    await activateDocument(page, GG_VECTOR_NAME);

    // Two inserts are the multi entry's job; it starts on Fragments.
    const dialog = await openAssembly(page, GOLDEN_GATE_MULTI_MENU);
    await dialog.getByTestId("assembly-tab-vector").click();
    await expect(dialog.getByTestId("assembly-gg-digest-digest")).toBeChecked();
    await planGoldenGateTwoInserts(dialog, GG_VECTOR_NAME, GG_INSERT_A_NAME, GG_INSERT_B_NAME);

    // Every row shows its own two overhang blocks, in declared order; only the
    // active row's editor is mounted, so each row is activated to read them.
    await dialog.getByTestId("assembly-tab-fragments").click();
    await activateRow(dialog, 0);
    await expect(dialog.getByTestId("assembly-row-overhangs-0")).toContainText(
      "AAGC/GCTT and CCAT/ATGG",
    );
    await activateRow(dialog, 1);
    await expect(dialog.getByTestId("assembly-row-overhangs-1")).toContainText(
      "CCAT/ATGG and TTGC/GCAA",
    );

    // The move controls reorder the declared list; moving back restores it.
    await activateRow(dialog, 1);
    await dialog.getByTestId("assembly-row-up-1").click();
    await activateRow(dialog, 0);
    const firstValue = await optionValueFor(dialog, "assembly-row-source-0", GG_INSERT_B_NAME);
    await expect(dialog.getByTestId("assembly-row-source-0")).toHaveValue(firstValue);
    await activateRow(dialog, 1);
    await dialog.getByTestId("assembly-row-up-1").click();
    await activateRow(dialog, 0);
    const restored = await optionValueFor(dialog, "assembly-row-source-0", GG_INSERT_A_NAME);
    await expect(dialog.getByTestId("assembly-row-source-0")).toHaveValue(restored);

    // Reverse flips one row's orientation and flipping again restores it.
    await activateRow(dialog, 1);
    await dialog.getByTestId("assembly-row-reverse-1").click();
    // Fragment contract: assert the selected orientation radio.
    const orientation = dialog.getByTestId("assembly-row-orientation-1");
    await expect(orientation.getByRole("radio", { name: /Reverse complement/ })).toBeChecked();
    await expect(dialog.getByTestId("assembly-row-facts-1")).toContainText("reverse complement");
    await dialog.getByTestId("assembly-row-reverse-1").click();
    await expect(orientation.getByRole("radio", { name: /Forward/ })).toBeChecked();

    // The Product tab lists the linearized vector and every fragment.
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-gg-part-lengths")).toContainText("GG_VECTOR");
    await expect(dialog.getByTestId("assembly-gg-fragment-line-0")).toContainText(GG_INSERT_A_NAME);
    await expect(dialog.getByTestId("assembly-gg-fragment-line-0")).toContainText(
      "AAGC/GCTT and CCAT/ATGG",
    );
    await expect(dialog.getByTestId("assembly-gg-fragment-line-1")).toContainText(GG_INSERT_B_NAME);
    await expect(dialog.getByTestId("assembly-gg-fidelity")).toContainText("not predicted");

    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    await expect(dialog.getByTestId("assembly-product-row-1")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText("52 bp");
    await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
    await expect(dialog.getByTestId("assembly-product-composition-0")).toHaveText(
      `${GG_VECTOR_NAME} (forward) then ${GG_INSERT_A_NAME} (forward) then ${GG_INSERT_B_NAME} (forward)`,
    );

    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product-junctions")).toContainText(
      `+0 TTGC (${GG_INSERT_B_NAME} to ${GG_VECTOR_NAME})`,
    );
    await expect(dialog.getByTestId("assembly-product-junctions")).toContainText(
      `+28 AAGC (${GG_VECTOR_NAME} to ${GG_INSERT_A_NAME})`,
    );
    await expect(dialog.getByTestId("assembly-product-junctions")).toContainText(
      `+40 CCAT (${GG_INSERT_A_NAME} to ${GG_INSERT_B_NAME})`,
    );
    await expect(dialog.getByTestId("assembly-product-sequence")).toHaveText(GG_MULTI_PRODUCT);
    await expect(dialog.getByTestId("assembly-product-name")).toHaveValue(
      `Golden Gate Assembly of ${GG_VECTOR_NAME} + ${GG_INSERT_A_NAME} + ${GG_INSERT_B_NAME}`,
    );

    await dialog.getByTestId("assembly-product-create").click();
    await expect(page.getByTestId("status-message")).toContainText(
      "one GOLDEN GATE ASSEMBLY History node",
    );
    await expect(page.getByTestId("status-message")).toContainText("52 bp");

    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(4);
    await expect(page.getByTestId("document-tab").nth(3)).toHaveAttribute("aria-selected", "true");

    const created = await facts(page);
    expect(created.length).toBe("52 bp");
    expect(created.topology).toBe("circular");
    expect(created.revision).toBe("0");
    expect(created.history).toBe("1");

    await page
      .getByRole("tablist", { name: "Document views" })
      .getByRole("tab", { name: "History", exact: true })
      .click();
    await expect(page.getByTestId("history-event-count")).toContainText("1 recorded event");
    const labels = await page.getByTestId("history-label").allTextContents();
    expect(labels).toHaveLength(1);
    expect(labels[0]).toContain("GOLDEN GATE ASSEMBLY");
    expect(labels[0]).toContain("Insert 2 BsaI");
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("opens the multi-fragment Golden Gate entry on the Fragments tab and adds a second insert", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, GG_VECTOR_NAME, GG_VECTOR, "circular", 1);
    await createDnaDocument(page, GG_INSERT_A_NAME, GG_INSERT_A, "linear", 2);
    await createDnaDocument(page, GG_INSERT_B_NAME, GG_INSERT_B, "linear", 3);
    await activateDocument(page, GG_VECTOR_NAME);

    // The second Actions entry opens the same wizard on Fragments, so a second
    // insert can be added without leaving the tab.
    const dialog = await openAssembly(page, GOLDEN_GATE_MULTI_MENU);
    await expect(
      page.getByRole("heading", { name: "Golden Gate Assembly", exact: true }),
    ).toBeVisible();
    await expect(dialog.getByTestId("assembly-tab-fragments")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-fragments-empty")).toBeVisible();
    await expect(dialog.getByTestId("assembly-vector-source")).toHaveCount(0);

    await dialog.getByTestId("assembly-add-document").click();
    await dialog.getByTestId("assembly-add-document").click();
    await expect(dialog.getByTestId("assembly-fragment-list-row-0")).toBeVisible();
    await expect(dialog.getByTestId("assembly-fragment-list-row-1")).toBeVisible();
    // The active document is the default vector, so the rows are the two inserts.
    // Each row's overhangs are read from its own inspector.
    await activateRow(dialog, 0);
    await expect(dialog.getByTestId("assembly-row-overhangs-0")).toContainText(
      "AAGC/GCTT and CCAT/ATGG",
    );
    await activateRow(dialog, 1);
    await expect(dialog.getByTestId("assembly-row-overhangs-1")).toContainText(
      "CCAT/ATGG and TTGC/GCAA",
    );

    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText("52 bp");
    await expect(dialog.getByTestId("assembly-product-composition-0")).toHaveText(
      `${GG_VECTOR_NAME} (forward) then ${GG_INSERT_A_NAME} (forward) then ${GG_INSERT_B_NAME} (forward)`,
    );
    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product-junctions")).toContainText(
      `+40 CCAT (${GG_INSERT_A_NAME} to ${GG_INSERT_B_NAME})`,
    );

    // Nothing was created: the three sources are still the only documents.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(3);
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("refuses a Golden Gate pair whose junction overhangs do not match", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, GG_VECTOR_NAME, GG_VECTOR, "circular", 1);
    await createDnaDocument(page, GG_INSERT_A_NAME, GG_INSERT_A, "linear", 2);
    await createDnaDocument(page, GG_INSERT_B_NAME, GG_INSERT_B, "linear", 3);
    await activateDocument(page, GG_VECTOR_NAME);

    const dialog = await openAssembly(page, GOLDEN_GATE_MULTI_MENU);
    await planGoldenGateTwoInserts(dialog, GG_VECTOR_NAME, GG_INSERT_A_NAME, GG_INSERT_B_NAME);

    // Declare B before A: the first junction now joins the vector's GCTT end
    // to B's CCAT end, which are not reverse complements.
    await dialog.getByTestId("assembly-tab-fragments").click();
    await activateRow(dialog, 1);
    await dialog.getByTestId("assembly-row-up-1").click();
    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-tab-product").click();

    await expect(dialog.getByTestId("assembly-error-code")).toHaveText(
      "science.golden-gate-assembly.incompatible-junction",
    );
    await expect(dialog.getByTestId("assembly-error")).toContainText("Junction 0");
    await expect(dialog.getByTestId("assembly-error")).toContainText("CCAT");
    await expect(dialog.getByTestId("assembly-products")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product")).toHaveCount(0);

    // Nothing was created: the three sources are still the only documents.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("document-tab")).toHaveCount(3);
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

/**
 * A 120 bp linear insert carrying one 60 bp CDS, written into the test's own
 * workspace and opened through the documented dialog seam. A `New DNA` document
 * has no features, and the in-wizard feature click is exactly what this fixture
 * proves, so the document is written here instead of adding a binary fixture.
 */
const ANNOTATED_INSERT = "ACGT".repeat(30);
const ANNOTATED_INSERT_FEATURE = "residues 21–80";

function genbankInsert(): string {
  const lines: string[] = [];
  for (let index = 0; index < ANNOTATED_INSERT.length; index += 60) {
    const chunk =
      ANNOTATED_INSERT.slice(index, index + 60)
        .toLowerCase()
        .match(/.{1,10}/gu) ?? [];
    lines.push(`${String(index + 1).padStart(9, " ")} ${chunk.join(" ")}`);
  }
  return [
    "LOCUS       ANNOT_INS                120 bp    DNA     linear   UNK 01-JAN-1980",
    "FEATURES             Location/Qualifiers",
    "     misc_feature    21..80",
    '                     /label="INSERT_CDS"',
    "ORIGIN",
    ...lines,
    "//",
    "",
  ].join("\n");
}

interface DialogSeam {
  setNextOpenPath(path: string | null): void;
}

/** Point the main-process open seam at one file, then use the real Open button. */
async function openFileThroughSeam(
  page: Page,
  app: ElectronApplication,
  target: string,
  expectedTabs: number,
): Promise<void> {
  await app.evaluate((_electron, next) => {
    const seam = (globalThis as typeof globalThis & { __slapgeneTestSeam?: DialogSeam })
      .__slapgeneTestSeam;
    if (seam === undefined) throw new Error("dialog seam is not published");
    seam.setNextOpenPath(next);
  }, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

/**
 * Click one fraction of the workspace canvas' width.
 *
 * The pinned view's own `editorClicked` turns a plain click into a caret and a
 * shift-click into a range from that caret, which is the same
 * `selectionLayerUpdate` channel a mouse drag feeds. The spec drives both so the
 * gesture-to-span conversion is proven end to end, not just in the unit test.
 */
async function clickAt(page: Page, canvas: Locator, fraction: number): Promise<void> {
  const box = await canvas.boundingBox();
  if (box === null) throw new Error("the workspace canvas has no box");
  await page.mouse.click(box.x + box.width * fraction, box.y + box.height / 2);
}

/**
 * One paced drag across the workspace canvas. The pinned view treats a gesture
 * shorter than 200 ms as a click (its own `editorClicked` rule), so the hold and
 * the steps are real time; the row area is 25 % down the measured canvas.
 */
async function dragAcross(page: Page, canvas: Locator, from: number, to: number): Promise<void> {
  const box = await canvas.boundingBox();
  if (box === null) throw new Error("the workspace canvas has no box");
  const y = box.y + box.height * 0.25;
  const steps = 8;
  await page.mouse.move(box.x + box.width * from, y);
  await page.mouse.down();
  await page.waitForTimeout(300);
  for (let step = 1; step <= steps; step += 1) {
    await page.mouse.move(box.x + box.width * (from + ((to - from) * step) / steps), y);
    await page.waitForTimeout(30);
  }
  await page.waitForTimeout(120);
  await page.mouse.up();
}

test("selects a cut and a feature inside the wizard map and re-plans on each gesture", async () => {
  const root = createWorkspaceRoot();
  const annotated = path.join(root, "annotated-insert.gb");
  writeFileSync(annotated, genbankInsert(), "utf8");
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, GIBSON_VECTOR_NAME, GIBSON_VECTOR, "circular", 1);
    await openFileThroughSeam(page, app, annotated, 2);
    await activateDocument(page, GIBSON_VECTOR_NAME);

    const dialog = await openAssembly(page, "Gibson Assembly®", "Insert Fragment…");
    // The four-quadrant workspace: the DNA pane is a live map, not a thumbnail.
    await expect(dialog.getByTestId("assembly-quad-vector-dna")).toBeVisible();
    await expect(dialog.getByTestId("assembly-quad-vector-config")).toBeVisible();
    await expect(dialog.getByTestId("assembly-quad-vector-validation")).toBeVisible();
    const vectorWorkspace = dialog.getByTestId("assembly-vector-workspace");
    await expect(vectorWorkspace).toHaveAttribute("data-view", "map");
    await expect(dialog.getByTestId("assembly-vector-workspace-canvas")).toBeVisible();

    // Declare the restriction intent first: without it a map gesture declares
    // a replacement instead of matching a catalogue site.
    await dialog.getByTestId("assembly-gibson-linearization-restriction").click();
    // Choose the enzyme, then pick the cut in the wizard's own Enzymes list. The
    // row is the science site search, not a renderer digest.
    await dialog.getByTestId("assembly-gibson-enzyme").selectOption("SmaI");
    await dialog.getByTestId("assembly-vector-workspace-enzymes").click();
    const siteRow = dialog.getByTestId("assembly-vector-workspace-enzyme-SmaI:63");
    await expect(siteRow).toContainText("SmaI (64)");
    await expect(siteRow).toContainText("cut 64");
    await siteRow.click();
    await expect(vectorWorkspace).toHaveAttribute("data-selected-text", "residues 61–61");
    await expect(dialog.getByTestId("assembly-vector-plan")).toContainText("Open at SmaI (64)");
    await expect(dialog.getByTestId("assembly-gibson-site")).toHaveValue("SmaI:63");
    await expect(dialog.getByTestId("assembly-vector-facts")).toContainText("cut at SmaI (64)");
    await expect(dialog.getByTestId("assembly-vector-source")).toBeVisible();

    // The Fragment step: pick the annotated insert, drag a region, then click its
    // CDS so the row's span comes from the map.
    await dialog.getByTestId("assembly-tab-fragments").click();
    await dialog.getByTestId("assembly-add-document").click();
    await expect(dialog.getByTestId("assembly-row-0")).toBeVisible();
    const fragmentWorkspace = dialog.getByTestId("assembly-fragment-workspace");
    await expect(fragmentWorkspace).toHaveAttribute("data-document-id", /.+/u);
    const fragmentCanvas = dialog.getByTestId("assembly-fragment-workspace-canvas");
    // A plain click is a caret, which is an insertion point, not a region.
    await clickAt(page, fragmentCanvas, 0.3);
    await expect(fragmentWorkspace).toHaveAttribute("data-selected-kind", "caret");
    await expect(dialog.getByTestId("assembly-active-row")).toContainText("insertion point");
    await expect(dialog.getByTestId("assembly-row-region-0")).toHaveValue("whole");
    // A drag is a range, and the row adopts it as the region it inserts.
    await dragAcross(page, fragmentCanvas, 0.4, 0.7);
    await expect(fragmentWorkspace).toHaveAttribute("data-selected-kind", "range");
    await expect(dialog.getByTestId("assembly-active-row")).toContainText("residues ");
    await expect(dialog.getByTestId("assembly-row-region-0")).toHaveValue("selection");

    // A feature click replaces that span with the annotated feature's own.
    await fragmentWorkspace.getByText("INSERT_CDS").filter({ visible: true }).first().click();
    await expect(fragmentWorkspace).toHaveAttribute("data-selected-text", ANNOTATED_INSERT_FEATURE);
    await expect(dialog.getByTestId("assembly-active-row")).toContainText(ANNOTATED_INSERT_FEATURE);
    await expect(dialog.getByTestId("assembly-row-facts-0")).toContainText(
      ANNOTATED_INSERT_FEATURE,
    );

    // A source change clears the row selection: the map's span belonged to the
    // document that was shown.
    await dialog.getByTestId("assembly-row-remove-0").click();
    await expect(dialog.getByTestId("assembly-row-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-fragment-workspace-empty")).toBeVisible();
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("edits a primer in the wizard, inspects both junctions, and assembles the product", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, GIBSON_VECTOR_NAME, GIBSON_VECTOR, "circular", 1);
    await createDnaDocument(page, GIBSON_FRAGMENT_NAME, GIBSON_FRAGMENT, "linear", 2);
    await activateDocument(page, GIBSON_VECTOR_NAME);

    const dialog = await openAssembly(page, "Gibson Assembly®", "Insert Fragment…");
    await dialog.getByTestId("assembly-gibson-enzyme").selectOption("SmaI");
    await expect(dialog.getByTestId("assembly-gibson-site")).toHaveValue("SmaI:63");

    await dialog.getByTestId("assembly-tab-fragments").click();
    await expect(dialog.getByTestId("assembly-insert-slot")).toBeVisible();
    const insertValue = await optionValueFor(dialog, "assembly-row-source-0", GIBSON_FRAGMENT_NAME);
    await dialog.getByTestId("assembly-row-source-0").selectOption(insertValue);
    await dialog.getByTestId("assembly-row-template-0").check();

    // Design the pair through the real operation.
    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-gibson-choose-primers").click();
    const primerDialog = page.getByTestId("assembly-primer-dialog");
    await expect(primerDialog).toBeVisible();
    await primerDialog.getByTestId("assembly-primer-overlap-40").check();
    await primerDialog.getByTestId("assembly-primer-choose").click();
    await expect(primerDialog).toHaveCount(0);

    // The editable rows live in the lower-left quadrant of the Fragment step.
    await dialog.getByTestId("assembly-tab-fragments").click();
    const primerRows = dialog.getByTestId("assembly-row-primers-0");
    await expect(primerRows).toBeVisible();
    const designedSequence = await dialog.getByTestId("assembly-primer-sequence-0").inputValue();
    await expect(dialog.getByTestId("assembly-primer-name-0")).toHaveValue("fragment_2_forward");
    await expect(primerRows).toContainText("binding ");
    await expect(primerRows).toContainText("5' tail 40 nt");

    // A name edit is local: the amplified product and its Tm survive.
    await dialog.getByTestId("assembly-primer-name-0").fill("custom_fwd");
    await expect(primerRows).toContainText("custom_fwd");
    await expect(dialog.getByTestId("assembly-row-amplicon-0")).toContainText("140 bp");

    // A sequence edit is revalidated by the science: a broken 3' end is its own
    // named refusal and drops the amplicon; nothing falls back silently.
    await dialog
      .getByTestId("assembly-primer-sequence-0")
      .fill(`${designedSequence.slice(0, -4)}AAAA`);
    await expect(dialog.getByTestId("assembly-primer-edit-error-0")).toContainText("science.pcr.");
    await expect(dialog.getByTestId("assembly-row-amplicon-0")).toHaveCount(0);

    // Restoring the designed sequence brings the amplicon back.
    await dialog.getByTestId("assembly-primer-sequence-0").fill(designedSequence);
    await expect(dialog.getByTestId("assembly-primer-edit-error-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-row-amplicon-0")).toContainText("140 bp");
    await expect(dialog.getByTestId("assembly-primer-origin-0")).toContainText("edited by hand");

    // The product's two fusion points, with their map and sequence windows.
    // The answer follows the restored plan by itself: no Run click is needed
    // before the Product tab shows it.
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-assemble-reason")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-new-document")).toContainText("two History nodes");

    await expect(dialog.getByTestId("assembly-junction-0")).toContainText(
      "Junction 1 at 201 (circular offset +200)",
    );
    await expect(dialog.getByTestId("assembly-junction-0")).toContainText(
      `${GIBSON_VECTOR_NAME} (forward) → ${GIBSON_FRAGMENT_NAME} (forward)`,
    );
    await expect(dialog.getByTestId("assembly-junction-overlap-0")).toContainText("40 bp homology");
    await expect(dialog.getByTestId("assembly-junction-overlap-0")).toContainText("Tm ");
    await expect(dialog.getByTestId("assembly-junction-1")).toContainText(
      "Junction 2 at 1 (circular offset +0)",
    );
    await expect(dialog.getByTestId("assembly-junction-1")).toContainText(
      `${GIBSON_FRAGMENT_NAME} (forward) → ${GIBSON_VECTOR_NAME} (forward)`,
    );
    const rotated = `${GIBSON_VECTOR.slice(GIBSON_CUT)}${GIBSON_VECTOR.slice(0, GIBSON_CUT)}`;
    const expectedProduct = `${rotated}${GIBSON_FRAGMENT}`;
    const expectedWindowBases = (windowFactsText: string): string => {
      const interval = windowFactsText.split(" · ")[0]?.replace(/^Window product /u, "") ?? "";
      return interval
        .split(" + ")
        .map((part) => {
          const [start, end] = part.split("–").map(Number);
          return expectedProduct.slice((start ?? 1) - 1, end);
        })
        .join("");
    };
    const forwardWindowBases = async (index: number): Promise<string> =>
      dialog
        .locator(
          `[data-testid="assembly-junction-sequence-${String(index)}-canvas"] .ve-row-item-sequence`,
        )
        .evaluateAll((nodes) =>
          nodes
            .filter((node) => node.querySelector(".ve-sequence-reverse") === null)
            .map((node) => node.textContent ?? "")
            .join("")
            .replace(/\s+/gu, ""),
        );

    // The overview draws no window until a row or marker opens the detail in
    // place. Open junction 1's window from its summary row's button, then Next
    // to junction 2 to inspect its window too.
    await expect(dialog.getByTestId("assembly-junction-detail")).toHaveCount(0);
    await dialog.getByTestId("assembly-junction-select-0").click();
    await expect(dialog.getByTestId("assembly-junction-detail")).toBeVisible();
    // Host facts first: one junction marker rides each window's selection
    // channel, and the map canvas draws beside it.
    await expect(dialog.getByTestId("assembly-junction-sequence-0")).toHaveAttribute(
      "data-marker-count",
      "1",
    );
    await expect(dialog.getByTestId("assembly-junction-preview-0-canvas")).toBeVisible();
    // The window really mounts and draws the exact compact product interval
    // stated by its product strip, assembled from the forward row text across
    // the wrapped row(s). The row container's text alone also carries the drawn
    // annotations' own label text (the fork's SVG <title> strings and name
    // labels), which would split a contiguous residue run, so the bases are
    // read from the rows' `.ve-row-item-sequence` elements alone.
    const junctionWindowRows = dialog.locator(
      '[data-testid="assembly-junction-sequence-0-canvas"] .veRowView',
    );
    await expect(junctionWindowRows).toBeVisible();
    const firstWindowFacts = await dialog.getByTestId("assembly-junction-window-0").innerText();
    expect(
      await forwardWindowBases(0),
      "the junction window draws the compact product interval's own bases",
    ).toBe(expectedWindowBases(firstWindowFacts));
    expect(
      await dialog.locator(".gibson-preview--junction").count(),
      "the boundary marker draws through the fork's selection channel",
    ).toBeGreaterThanOrEqual(1);
    // Next moves the same selected ID to junction 2 and draws its window.
    await dialog.getByTestId("assembly-junction-next").click();
    await expect(dialog.getByTestId("assembly-junction-sequence-1")).toHaveAttribute(
      "data-marker-count",
      "1",
    );
    await expect(dialog.getByTestId("assembly-junction-preview-1-canvas")).toBeVisible();
    const secondWindowRows = dialog.locator(
      '[data-testid="assembly-junction-sequence-1-canvas"] .veRowView',
    );
    await expect(secondWindowRows).toBeVisible();
    const secondWindowFacts = await dialog.getByTestId("assembly-junction-window-1").innerText();
    expect(
      await forwardWindowBases(1),
      "the second window draws its compact product interval's own bases",
    ).toBe(expectedWindowBases(secondWindowFacts));
    expect(
      await dialog.locator(".gibson-preview--junction").count(),
      "the second window's boundary marker draws too",
    ).toBeGreaterThanOrEqual(1);

    await expect(dialog.getByTestId("assembly-product-length")).toHaveText("260 bp · circular");
    await expect(dialog.getByTestId("assembly-product-sequence")).toHaveText(
      expectedProduct.slice(0, 120),
    );

    await dialog.getByTestId("assembly-product-create").click();
    await expect(page.getByTestId("status-message")).toContainText("two History nodes");
    await expect(page.getByTestId("status-message")).toContainText("GIBSON ASSEMBLY");

    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(3);
    const created = await facts(page);
    expect(created.length).toBe("260 bp");
    expect(created.topology).toBe("circular");
    expect(created.revision).toBe("0");
    expect(created.history).toBe("2");

    await page
      .getByRole("tablist", { name: "Document views" })
      .getByRole("tab", { name: "History", exact: true })
      .click();
    const labels = await page.getByTestId("history-label").allTextContents();
    expect(labels).toHaveLength(2);
    expect(labels[0]).toMatch(/PCR/u);
    expect(labels[1]).toContain("GIBSON ASSEMBLY");
    expect(labels[1]).toContain("Insert at SmaI (64)");
    // The kept insert is the selected region, not the 140 bp amplicon.
    expect(labels[1]).toContain("Overlap and insert 1..60");
    expect(labels[1]).toContain("PCR Amplify 1..60");
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

/** A second 60 bp linear insert, distinct from the Gibson PCR fixture. */
const GIBSON_INSERT_B = "TTTGGGCCCAAATTTGGGCCCAAATTTGGGCCCAAATTTGGGCCCAAATTTGGGCCCAAA";

test("clears the wizard selection when a vector or fragment source changes", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, GIBSON_VECTOR_NAME, GIBSON_VECTOR, "circular", 1);
    await createDnaDocument(page, "INS_A", GIBSON_FRAGMENT, "linear", 2);
    await createDnaDocument(page, "INS_B", GIBSON_INSERT_B, "linear", 3);
    await activateDocument(page, GIBSON_VECTOR_NAME);

    const dialog = await openAssembly(page, "Gibson Assembly®", "Insert Fragment…");
    await dialog.getByTestId("assembly-gibson-enzyme").selectOption("SmaI");
    await dialog.getByTestId("assembly-vector-workspace-enzymes").click();
    await dialog.getByTestId("assembly-vector-workspace-enzyme-SmaI:63").click();
    const vectorWorkspace = dialog.getByTestId("assembly-vector-workspace");
    await expect(vectorWorkspace).toHaveAttribute("data-selected-text", "residues 61–61");

    // A vector source change reseeds from the new document, so the old
    // document's 61–61 span is not painted on INS_A's 60 bp map.
    const insertAValue = await optionValueFor(dialog, "assembly-vector-source", "INS_A");
    await dialog.getByTestId("assembly-vector-source").selectOption(insertAValue);
    await expect(vectorWorkspace).toHaveAttribute("data-document-id", /.+/u);
    await expect(vectorWorkspace).toHaveAttribute("data-selected-text", "no selection");
    const vectorValue = await optionValueFor(dialog, "assembly-vector-source", GIBSON_VECTOR_NAME);
    await dialog.getByTestId("assembly-vector-source").selectOption(vectorValue);
    await expect(vectorWorkspace).toHaveAttribute("data-selected-text", "no selection");

    // The Fragment row follows the same rule: a new source starts with no
    // selection, not the span dragged out on the previous document.
    await dialog.getByTestId("assembly-tab-fragments").click();
    await dialog.getByTestId("assembly-add-document").click();
    const rowWorkspace = dialog.getByTestId("assembly-fragment-workspace");
    const canvas = dialog.getByTestId("assembly-fragment-workspace-canvas");
    await dragAcross(page, canvas, 0.2, 0.6);
    await expect(rowWorkspace).toHaveAttribute("data-selected-kind", "range");
    await expect(dialog.getByTestId("assembly-row-region-0")).toHaveValue("selection");
    const insertBValue = await optionValueFor(dialog, "assembly-row-source-0", "INS_B");
    await dialog.getByTestId("assembly-row-source-0").selectOption(insertBValue);
    await expect(rowWorkspace).toHaveAttribute("data-selected-text", "no selection");
    await expect(dialog.getByTestId("assembly-row-region-0")).toHaveValue("whole");
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("a fragment source change clears the designed pair and the product", async () => {
  const root = createWorkspaceRoot();
  const { app, page } = await launch(root);
  try {
    await createDnaDocument(page, GIBSON_VECTOR_NAME, GIBSON_VECTOR, "circular", 1);
    await createDnaDocument(page, "INS_A", GIBSON_FRAGMENT, "linear", 2);
    await createDnaDocument(page, "INS_B", GIBSON_INSERT_B, "linear", 3);
    await activateDocument(page, GIBSON_VECTOR_NAME);

    const dialog = await openAssembly(page, "Gibson Assembly®", "Insert Fragment…");
    await dialog.getByTestId("assembly-gibson-enzyme").selectOption("SmaI");
    await dialog.getByTestId("assembly-tab-fragments").click();
    await dialog.getByTestId("assembly-add-document").click();
    await dialog.getByTestId("assembly-row-template-0").check();
    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-gibson-choose-primers").click();
    const primerDialog = page.getByTestId("assembly-primer-dialog");
    await primerDialog.getByTestId("assembly-primer-overlap-40").check();
    await primerDialog.getByTestId("assembly-primer-choose").click();
    await expect(primerDialog).toHaveCount(0);

    // Design first, assemble, then move the insert to a different source: the
    // designed pair and the product are both stale and must disappear.
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product")).toBeVisible();
    await dialog.getByTestId("assembly-tab-fragments").click();
    await expect(dialog.getByTestId("assembly-row-primers-0")).toBeVisible();
    const insertBValue = await optionValueFor(dialog, "assembly-row-source-0", "INS_B");
    await dialog.getByTestId("assembly-row-source-0").selectOption(insertBValue);
    await expect(dialog.getByTestId("assembly-primer-name-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-primer-sequence-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-row-amplicon-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-row-primers-missing-0")).toBeVisible();
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products")).toHaveCount(0);
    // The pair was cleared with the source, so the plan itself is why Assemble
    // is unavailable; nothing stale is offered as runnable.
    await expect(dialog.getByTestId("assembly-assemble-reason-code")).toHaveText(
      "assembly.wizard.primers-required",
    );
    await expect(dialog.getByTestId("assembly-product-create")).toBeDisabled();
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});
