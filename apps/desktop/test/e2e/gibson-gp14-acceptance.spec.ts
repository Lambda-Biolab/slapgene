/**
 * GP14 acceptance: the optional PCR product document and the primer-order export.
 *
 * Two deliverables are pinned here on the real Electron renderer:
 *
 *  1. A PCR-sourced one-insert Gibson assembly that also saves the insert's
 *     amplicon as its own document. The product stays active, the PCR document
 *     carries the amplicon residues, one source feature, its designed pair and
 *     its own PCR History node, and all of that survives `.sdna` save,
 *     close and reopen.
 *  2. `Primers ▸ Export Primer Data…` on the assembled product, through the
 *     main-process save seam. The written file is compared byte for byte with
 *     rows built from independently derived values (fixture oracle sequence
 *     slices, fixed arithmetic on spans), and the export is shown to be a read:
 *     revision, History and the open document tabs do not move.
 *
 * Every expected number comes from the synthetic fixture in
 * `test/fixtures/gibson-parity/experiment.ts` or fixed arithmetic. Nothing here
 * imports a production planner or the export model; the export's own bytes are
 * the code under test.
 *
 * The light/dark capture and axe case is conditioned on
 * `SLAPGENE_E2E_VISUAL=1` so normal runs neither spend the extra launches nor
 * write artifacts. Its images and metadata land under the temporary directory,
 * never in `docs/qa`, and are labelled structural UI captures, not parity
 * against SnapGene.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";

import {
  HOMOLOGY_LENGTH,
  INSERT_AMPLICON_LENGTH,
  INSERT_NAME,
  LUC2_LENGTH,
  PRODUCT_LENGTH,
  RETAINED_LENGTH,
  VECTOR_NAME,
  fixtureConflicts,
  luc2Region,
  oracleInsertAmplicon,
  reverseComplement,
  vectorEndOverlap,
  vectorStartOverlap,
} from "../fixtures/gibson-parity/experiment";
import { writeParityFixtures, type ParityWorkspace } from "../fixtures/gibson-parity/workspace";
import {
  audit,
  axeSource,
  expectNoSeriousViolations,
  type AxeSummary,
} from "../fixtures/gibson2/harness";
import {
  activateDocument,
  captureProduct,
  closeAndCleanup,
  createWorkspaceRoot,
  facts,
  launchParityApp,
  openGibsonAssembly,
  openThroughSeam,
  openView,
  optionValueFor,
  saveAs,
  selectFeatureThroughFind,
  setNextSavePath,
  spanText,
} from "./gibson-parity-e2e";
import { setPreference, themeState } from "./theme-qa-harness";

test.describe.configure({ timeout: 360_000 });

const PRODUCT_NAME = `Gibson Assembly of ${VECTOR_NAME} + ${INSERT_NAME}`;
/** `pcrIntermediateName()`'s contract: the row name plus this suffix. */
const PCR_NAME = `${INSERT_NAME} PCR product`;
/** R5: the replace-region vector is amplified too, so it gets its own document. */
const VECTOR_PCR_NAME = `${VECTOR_NAME} PCR product`;
const VISUAL = process.env.SLAPGENE_E2E_VISUAL === "1";
/** Structural captures and their metadata; never a committed `docs/qa` artifact. */
const VISUAL_DIR = path.join(tmpdir(), "opengene-gp14-visual");

/** The UI groups thousands in lengths; keep the expectations honest. */
function grouped(value: number): string {
  return value.toLocaleString("en-US");
}

test.beforeAll(() => {
  expect(fixtureConflicts()).toEqual([]);
});

interface PrimerDesign {
  readonly name: string;
  readonly sequence: string;
  /** The recorded annealing Tm exactly as the export formats it: `60.3 °C`. */
  readonly tm: string;
  /** The recorded GC percent exactly as the export formats it: `52.4%`. */
  readonly gc: string;
}

/**
 * Read the edited row's designed pair from the wizard.
 *
 * The name and sequence are the fields the user can edit; the Tm/GC cells come
 * from the two readouts the row already paints (`Tm 60.3 °C` in the facts line,
 * `GC 52.4%` in the inspection line). Both are the recorded preparation facts
 * the export must serialise unchanged, so reading them here proves the file is
 * a faithful copy of the document rather than a recomputation.
 */
async function readDesignedPair(dialog: Locator): Promise<{
  readonly forward: PrimerDesign;
  readonly reverse: PrimerDesign;
}> {
  await dialog.getByTestId("assembly-tab-fragments").click();
  await expect(dialog.getByTestId("assembly-primer-sequence-0")).toBeVisible();
  const read = async (position: 0 | 1): Promise<PrimerDesign> => {
    const name = await dialog.getByTestId(`assembly-primer-name-${position}`).inputValue();
    const sequence = await dialog.getByTestId(`assembly-primer-sequence-${position}`).inputValue();
    // The facts line prints the annealing Tm first and the overlap Tm later, so
    // the first match in each primer's own row is the recorded annealing Tm.
    const factsLine = (await dialog.locator(".assembly-primer").nth(position).textContent()) ?? "";
    const tm = /Tm (\d+\.\d) °C/u.exec(factsLine)?.[1];
    const inspection =
      (await dialog.getByTestId(`assembly-primer-inspection-0-${position}`).textContent()) ?? "";
    const gc = /GC (\d+\.\d)%/u.exec(inspection)?.[1];
    expect(tm, `primer ${position} must print its annealing Tm`).toBeTruthy();
    expect(gc, `primer ${position} must print its GC percent`).toBeTruthy();
    return { name, sequence, tm: `${tm} °C`, gc: `${gc}%` };
  };
  return { forward: await read(0), reverse: await read(1) };
}

/**
 * Open the reported replacement, select `luc2`, and design the PCR pair.
 *
 * This is the reviewed journey from `gibson-parity.spec.ts` up to the moment
 * the wizard owns a designed pair: the vector pair from the Vector tab, the
 * insert row as a PCR template, and the 40-base overlap / 60 °C request.
 */
async function designPcrJourney(
  page: Page,
  app: ElectronApplication,
  fixture: ParityWorkspace,
): Promise<{
  readonly dialog: Locator;
  readonly pair: Awaited<ReturnType<typeof readDesignedPair>>;
}> {
  await openThroughSeam(page, app, fixture.vector, 1);
  await openThroughSeam(page, app, fixture.insert, 2);
  await activateDocument(page, VECTOR_NAME);
  await selectFeatureThroughFind(page, "REMOVED_SPAN");
  expect((await page.getByTestId("info-selection-length").textContent())?.trim()).toBe("708");

  const dialog = await openGibsonAssembly(page);

  // A replace-region preparation requires the vector pair; design it first.
  await dialog.getByTestId("assembly-gibson-vector-design").click();
  await expect(dialog.getByTestId("assembly-gibson-vector-primers-forward")).toBeVisible();

  await dialog.getByTestId("assembly-tab-fragments").click();
  const insertValue = await optionValueFor(dialog, "assembly-row-source-0", INSERT_NAME);
  await dialog.getByTestId("assembly-row-source-0").selectOption(insertValue);
  const workspace = dialog.getByTestId("assembly-fragment-workspace");
  await expect(workspace).toHaveAttribute("data-document-id", /.+/u);
  await workspace
    .getByTestId("assembly-fragment-workspace-canvas")
    .getByText("luc2", { exact: true })
    .first()
    .click();
  await expect(dialog.getByTestId("assembly-row-template-0")).toBeChecked();

  await dialog.getByTestId("assembly-tab-product").click();
  const choose = dialog.getByTestId("assembly-gibson-choose-primers");
  await expect(choose).toBeEnabled();
  await choose.click();
  const primerDialog = page.getByTestId("assembly-primer-dialog");
  await expect(primerDialog).toBeVisible();
  await primerDialog.getByTestId("assembly-primer-target-tm").fill("60");
  await primerDialog.getByTestId("assembly-primer-overlap-40").check();
  await primerDialog.getByTestId("assembly-primer-choose").click();
  await expect(primerDialog).toHaveCount(0);

  return { dialog, pair: await readDesignedPair(dialog) };
}

/** The designed pair must sit on the fixture's own ends, by fixture arithmetic. */
function expectPairOnOracleEnds(pair: {
  readonly forward: PrimerDesign;
  readonly reverse: PrimerDesign;
}): { readonly forwardBinding: string; readonly reverseBinding: string } {
  const region = luc2Region();
  const forwardBinding = pair.forward.sequence.slice(HOMOLOGY_LENGTH);
  const reverseBinding = pair.reverse.sequence.slice(HOMOLOGY_LENGTH);
  expect(
    pair.forward.sequence.slice(0, HOMOLOGY_LENGTH),
    "the forward 5' tail is the retained backbone's last 40 bases",
  ).toBe(vectorEndOverlap());
  expect(
    pair.reverse.sequence.slice(0, HOMOLOGY_LENGTH),
    "the reverse 5' tail is the reverse complement of the backbone's first 40 bases",
  ).toBe(reverseComplement(vectorStartOverlap()));
  expect(forwardBinding, "the forward annealer starts at the selected region's first base").toBe(
    region.slice(0, forwardBinding.length),
  );
  expect(reverseBinding, "the reverse annealer ends at the selected region's last base").toBe(
    reverseComplement(region.slice(region.length - reverseBinding.length)),
  );
  return { forwardBinding, reverseBinding };
}

test("saves the PCR product as its own document, preserves it across reopen, and exports the product's primers verbatim", async () => {
  const root = createWorkspaceRoot();
  const fixture = writeParityFixtures(root);
  const { app, page } = await launchParityApp(root);
  try {
    const { dialog, pair } = await designPcrJourney(page, app, fixture);
    const { forwardBinding, reverseBinding } = expectPairOnOracleEnds(pair);

    // ---------------------------------------------------- Create with the PCR doc
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText(
      `${grouped(PRODUCT_LENGTH)} bp`,
    );
    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);

    const savePcr = dialog.getByTestId("assembly-save-pcr-documents");
    await expect(savePcr).toBeEnabled();
    await expect(savePcr).not.toBeChecked();
    await expect(dialog.getByTestId("assembly-pcr-documents-reason")).toHaveCount(0);
    await savePcr.check();
    await expect(savePcr).toBeChecked();
    await expect(dialog.getByTestId("assembly-readiness-product")).toHaveAttribute(
      "data-phase",
      "ready",
    );
    await dialog.getByTestId("assembly-product-create").click();
    // The product is created last, so its summary is the final status sentence
    // and it stays the active document; the two History nodes are the PCR
    // amplification that made the insert and the assembly that used it.
    await expect(page.getByTestId("status-message")).toContainText(PRODUCT_NAME);
    await expect(page.getByTestId("status-message")).toContainText("two History nodes");
    await expect(dialog).toHaveCount(0);
    // R5: the two source documents, the insert PCR product, the vector PCR
    // product (replace-region = inverse PCR) and the assembled product.
    await expect(page.getByTestId("document-tab")).toHaveCount(5);
    await expect(
      page.getByTestId("document-tab").filter({ hasText: PRODUCT_NAME }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("document-tab").filter({ hasText: PCR_NAME })).toHaveCount(1);
    await expect(page.getByTestId("document-tab").filter({ hasText: VECTOR_PCR_NAME })).toHaveCount(
      1,
    );

    const productFacts = await facts(page);
    expect(productFacts.length).toBe(`${String(PRODUCT_LENGTH)} bp`);
    expect(productFacts.topology).toBe("circular");
    expect(productFacts.features).toBe("3");
    expect(productFacts.primers).toBe("2");
    expect(productFacts.history).toBe("2");

    // ---------------------------------------------------- The PCR product itself
    await activateDocument(page, PCR_NAME);
    const pcrBefore = await captureProduct(page);
    expect(
      pcrBefore.residues,
      "the PCR document's residues are the fixture's independent amplicon",
    ).toBe(oracleInsertAmplicon());
    expect(pcrBefore.facts.length).toBe(`${String(INSERT_AMPLICON_LENGTH)} bp`);
    expect(pcrBefore.facts.topology).toBe("linear");
    // The selected region is the only source feature that lands on the amplicon;
    // its span moves past the forward primer's 40-base tail.
    expect(pcrBefore.facts.features).toBe("1");
    expect(pcrBefore.features).toEqual([
      {
        name: "luc2",
        location: spanText({ start: HOMOLOGY_LENGTH, end: HOMOLOGY_LENGTH + LUC2_LENGTH }),
      },
    ]);
    expect(pcrBefore.facts.primers).toBe("2");
    // On the amplicon document both annealers sit inside its own residues: the
    // forward one after the 40-base tail, the reverse one before the closing
    // 40-base extension.
    await openView(page, "Primers");
    const pcrPrimerRows = page.getByTestId("primers-table").getByTestId("primers-table-row");
    await expect(pcrPrimerRows).toHaveCount(2);
    await expect(pcrPrimerRows.nth(0)).toContainText(pair.forward.name);
    await expect(pcrPrimerRows.nth(0).getByTestId("primer-binding")).toContainText(
      spanText({ start: HOMOLOGY_LENGTH, end: HOMOLOGY_LENGTH + forwardBinding.length }),
    );
    await expect(pcrPrimerRows.nth(0).getByTestId("primer-strand")).toHaveText("forward strand");
    await expect(pcrPrimerRows.nth(1)).toContainText(pair.reverse.name);
    await expect(pcrPrimerRows.nth(1).getByTestId("primer-binding")).toContainText(
      spanText({
        start: INSERT_AMPLICON_LENGTH - HOMOLOGY_LENGTH - reverseBinding.length,
        end: INSERT_AMPLICON_LENGTH - HOMOLOGY_LENGTH,
      }),
    );
    await expect(pcrPrimerRows.nth(1).getByTestId("primer-strand")).toHaveText("reverse strand");
    expect(pcrBefore.facts.history).toBe("1");
    expect(pcrBefore.history).toEqual([
      `PCR amplification: ${INSERT_NAME} · ${pair.forward.name} / ${pair.reverse.name} · ${String(
        INSERT_AMPLICON_LENGTH,
      )} bp`,
    ]);

    // ------------------------------------------- Save, close and reopen the PCR doc
    const pcrSaved = path.join(root, "gp14-insert-pcr.sdna");
    await saveAs(page, app, pcrSaved);
    expect(existsSync(pcrSaved)).toBe(true);
    await page.getByRole("button", { name: `Close ${PCR_NAME}` }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(4);
    await openThroughSeam(page, app, pcrSaved, 5);
    await activateDocument(page, PCR_NAME);
    const pcrAfter = await captureProduct(page);
    expect(pcrAfter.residues).toBe(pcrBefore.residues);
    expect(pcrAfter.facts).toEqual(pcrBefore.facts);
    expect(pcrAfter.features).toEqual(pcrBefore.features);
    expect(pcrAfter.primers).toEqual(pcrBefore.primers);
    expect(pcrAfter.history).toEqual(pcrBefore.history);

    // ------------------------------------------------------ Export the product pair
    await activateDocument(page, PRODUCT_NAME);
    await openView(page, "Sequence");
    const exportBefore = await facts(page);
    const tabsBefore = await page.getByTestId("document-tab").count();
    const product = await captureProduct(page);
    expect(product.primers.map((row) => row.name)).toEqual([pair.forward.name, pair.reverse.name]);
    expect(product.primers.map((row) => row.strand)).toEqual(["forward strand", "reverse strand"]);
    // The Primers table draws the same 0-based half-open spans the export writes
    // as 1-based inclusive cells; both come from the product's own primers.
    await openView(page, "Primers");
    const productPrimerRows = page.getByTestId("primers-table").getByTestId("primers-table-row");
    await expect(productPrimerRows.nth(0).getByTestId("primer-binding")).toContainText(
      spanText({ start: RETAINED_LENGTH, end: RETAINED_LENGTH + forwardBinding.length }),
    );
    await expect(productPrimerRows.nth(1).getByTestId("primer-binding")).toContainText(
      spanText({ start: PRODUCT_LENGTH - reverseBinding.length, end: PRODUCT_LENGTH }),
    );

    const exported = path.join(root, "gp14-product-primers.txt");
    await setNextSavePath(app, exported);
    await page.getByRole("menuitem", { name: "Primers", exact: true }).click();
    const exportItem = page
      .getByRole("menu", { name: "Primers menu" })
      .getByRole("menuitem", { name: "Export Primer Data…" });
    await expect(exportItem).toHaveAttribute("data-availability", "available");
    await exportItem.click();
    await expect.poll(() => existsSync(exported)).toBe(true);

    // The seven columns, in the documented order, with the product's own
    // 0-based half-open binding spans printed as 1-based inclusive cells.
    const forwardCell = `${String(RETAINED_LENGTH + 1)}-${String(
      RETAINED_LENGTH + forwardBinding.length,
    )}`;
    const reverseCell = `${String(PRODUCT_LENGTH - reverseBinding.length + 1)}-${String(
      PRODUCT_LENGTH,
    )}`;
    const expected = [
      [
        pair.forward.name,
        pair.forward.sequence,
        "Forward",
        String(pair.forward.sequence.length),
        pair.forward.tm,
        pair.forward.gc,
        forwardCell,
      ].join("\t"),
      [
        pair.reverse.name,
        pair.reverse.sequence,
        "Reverse",
        String(pair.reverse.sequence.length),
        pair.reverse.tm,
        pair.reverse.gc,
        reverseCell,
      ].join("\t"),
    ].join("\n");
    expect(`${expected}\n`).toBe(readFileSync(exported, "utf8"));
    // No header, exactly two rows, exactly one final newline.
    const written = readFileSync(exported, "utf8");
    expect(written.split("\n")).toHaveLength(3);
    expect(written.endsWith("\n\n")).toBe(false);
    expect(written.split("\n")[0]?.split("\t")).toHaveLength(7);
    // The orderable reverse oligo is written as designed, never the template
    // strand it anneals to.
    expect(written.split("\n")[1]?.split("\t")[1]).toBe(pair.reverse.sequence);

    await expect(page.getByTestId("status-message")).toContainText(
      `Exported 2 primers to ${path.basename(exported)}`,
    );
    // A primer export is a read: no revision advance, no History node, no tab.
    const exportAfter = await facts(page);
    expect(exportAfter).toEqual(exportBefore);
    expect(await page.getByTestId("document-tab").count()).toBe(tabsBefore);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

/**
 * The vector-free closure fixture, spelled here rather than imported.
 *
 * `P` is the fragment's own 20 bp terminal repeat and `M` the 6 bp middle, so
 * the 46 bp linear fragment closes through `P` and the 26 bp circle is `P + M`.
 * The expected product is plain concatenation, never a planner result.
 */
const CLOSURE_P = "TTGGCCAATTGGCCGTAACC";
const CLOSURE_M = "CCGCGG";
const CLOSURE_FRAGMENT = `${CLOSURE_P}${CLOSURE_M}${CLOSURE_P}`;
const CLOSURE_PRODUCT = `${CLOSURE_P}${CLOSURE_M}`;
const CLOSURE_ROW_NAME = "PMP closure";
const CLOSURE_PRODUCT_NAME = "Vector-free PMP closure";

/** Open the vector-free `Assemble Multiple Fragments…` entry from Actions. */
async function openVectorFreeAssembly(page: Page): Promise<Locator> {
  await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Actions menu" });
  const gibson = menu.getByRole("menuitem", { name: "Gibson Assembly®", exact: true });
  await expect(gibson).toHaveAttribute("data-availability", "available");
  await gibson.click();
  const entry = page
    .getByRole("menu", { name: "Gibson Assembly®" })
    .getByRole("menuitem", { name: "Assemble Multiple Fragments…", exact: true });
  await expect(entry).toHaveAttribute("data-availability", "available");
  await entry.click();
  const dialog = page.getByTestId("assembly-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

test("closes one pasted fragment into the vector-free 26 bp circle and preserves it across reopen", async () => {
  const root = createWorkspaceRoot();
  const fixture = writeParityFixtures(root);
  const { app, page } = await launchParityApp(root);
  try {
    // The vector document only satisfies the Actions menu's DNA gate; it is
    // never offered as a part by the vector-free entry.
    await openThroughSeam(page, app, fixture.vector, 1);
    await activateDocument(page, VECTOR_NAME);

    const dialog = await openVectorFreeAssembly(page);
    await expect(dialog.getByTestId("assembly-tab-vector")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-tab-fragments")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    // The multi-fragment entry seeds two empty rows; reduce them to none so the
    // pasted fragment is the only part. Only the active row renders its editor.
    await expect(dialog.getByTestId("assembly-tab-fragments")).toHaveText("Fragments (2)");
    await expect(dialog.getByTestId("assembly-row-name-0")).toBeVisible();
    await dialog.getByTestId("assembly-row-remove-0").click();
    await expect(dialog.getByTestId("assembly-tab-fragments")).toHaveText("Fragments (1)");
    await dialog.getByTestId("assembly-row-remove-0").click();
    await expect(dialog.getByTestId("assembly-tab-fragments")).toHaveText("Fragments (0)");
    await expect(dialog.getByTestId("assembly-row-name-0")).toHaveCount(0);

    // Fragment contract: expand the secondary paste method.
    await dialog.getByTestId("assembly-paste-summary").click();
    await dialog.getByTestId("assembly-paste-text").fill(CLOSURE_FRAGMENT);
    await dialog.getByTestId("assembly-add-paste").click();
    await expect(dialog.getByTestId("assembly-row-name-0")).toBeVisible();
    await dialog.getByTestId("assembly-row-name-0").fill(CLOSURE_ROW_NAME);

    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    await expect(dialog.getByTestId("assembly-product-row-0")).toBeVisible();
    await expect(dialog.getByTestId("assembly-product-row-1")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText(
      `${String(CLOSURE_PRODUCT.length)} bp`,
    );
    await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    await dialog.getByTestId("assembly-product-name").fill(CLOSURE_PRODUCT_NAME);
    await expect(dialog.getByTestId("assembly-readiness-product")).toHaveAttribute(
      "data-phase",
      "ready",
    );
    await dialog.getByTestId("assembly-product-create").click();

    // The product is the only new document and stays active; the vector row is
    // reported untouched.
    await expect(page.getByTestId("status-message")).toContainText(CLOSURE_PRODUCT_NAME);
    await expect(page.getByTestId("status-message")).toContainText("The fragments are unchanged.");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await expect(
      page.getByTestId("document-tab").filter({ hasText: CLOSURE_PRODUCT_NAME }),
    ).toHaveAttribute("aria-selected", "true");

    const created = await captureProduct(page);
    expect(created.residues, "the circle is P + M; the terminal P appears once").toBe(
      CLOSURE_PRODUCT,
    );
    expect(created.facts.length).toBe(`${String(CLOSURE_PRODUCT.length)} bp`);
    expect(created.facts.topology).toBe("circular");
    expect(created.facts.features).toBe("0");
    expect(created.facts.primers).toBe("0");
    expect(created.facts.history).toBe("1");
    expect(created.features).toEqual([]);
    expect(created.primers).toEqual([]);
    expect(created.history).toHaveLength(1);
    expect(created.history[0]).toContain("GIBSON ASSEMBLY:");
    expect(created.history[0]).toContain(`${String(CLOSURE_PRODUCT.length)} bp`);
    expect(created.history[0]).not.toContain("vector");

    // -------------------------------------------------- Save, close and reopen
    const saved = path.join(root, "gp14-vector-free-pmp.sdna");
    await saveAs(page, app, saved);
    expect(existsSync(saved)).toBe(true);
    await page.getByRole("button", { name: `Close ${CLOSURE_PRODUCT_NAME}` }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await openThroughSeam(page, app, saved, 2);
    await activateDocument(page, CLOSURE_PRODUCT_NAME);
    const reopened = await captureProduct(page);
    expect(reopened).toEqual(created);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

interface StructuralCapture {
  readonly theme: "light" | "dark";
  readonly surface: string;
  readonly file: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly devicePixelRatio: number;
  readonly themeAttribute: string | null;
  readonly darkClass: boolean;
  readonly capturedAt: string;
}

/**
 * Conditioned light/dark structural evidence for the designed-pair inspector.
 *
 * This is not a second accessibility suite: `gibson2-accessibility.spec.ts` owns
 * the full two-theme axe sweep of the wizard. This case only proves the GP7
 * primer workbench and the product step paint under both resolved themes at the
 * documented viewport, gated on an explicit environment flag because it costs
 * two extra Electron launches and writes images.
 */
test("structural light/dark captures and axe sweep for the designed-pair inspector", async () => {
  test.skip(
    !VISUAL,
    "Set SLAPGENE_E2E_VISUAL=1 to write the structural captures and run the axe sweep.",
  );
  mkdirSync(VISUAL_DIR, { recursive: true });
  const captures: StructuralCapture[] = [];
  try {
    for (const theme of ["light", "dark"] as const) {
      const root = createWorkspaceRoot();
      const fixture = writeParityFixtures(root);
      const { app, page } = await launchParityApp(root);
      try {
        await page.evaluate(axeSource());
        // Drive the real preference path, then prove the resolved contract.
        await setPreference(page, app, theme);
        await app.evaluate(({ BrowserWindow }) => {
          const window = BrowserWindow.getAllWindows()[0];
          window?.show();
          window?.setSize(1280, 800);
        });
        await expect
          .poll(async () => page.evaluate(() => window.innerWidth))
          .toBeLessThanOrEqual(1280);
        const viewport = await page.evaluate(() => ({
          width: window.innerWidth,
          height: window.innerHeight,
        }));
        const devicePixelRatio = await page.evaluate(() => window.devicePixelRatio);
        // The app's own minimum window is 960x640; assert the capture sits between
        // that floor and the requested 1280x800 (a smaller display clamps it).
        expect(viewport.width).toBeGreaterThanOrEqual(960);
        expect(viewport.width).toBeLessThanOrEqual(1280);
        expect(viewport.height).toBeGreaterThanOrEqual(640);
        expect(viewport.height).toBeLessThanOrEqual(800);

        const state = await themeState(page);
        expect(state.attribute, "the resolved theme is the requested one").toBe(theme);
        expect(state.darkClass).toBe(theme === "dark");

        const { dialog } = await designPcrJourney(page, app, fixture);
        // The plan is computed after the design changes, so a capture taken
        // during the debounce shows the transient product-missing block
        // instead of the settled inspector.
        await expect(dialog.getByTestId("assembly-readiness-fragments")).toHaveAttribute(
          "data-phase",
          "ready",
        );
        const audits: AxeSummary[] = [];
        audits.push(await audit(page, `${theme}:fragments-primer-inspector`));
        const inspectorFile = `gp14-primer-inspector-${theme}.png`;
        await page.screenshot({ path: path.join(VISUAL_DIR, inspectorFile) });
        captures.push({
          theme,
          surface: "assembly wizard, Fragments step, designed-pair inspector",
          file: inspectorFile,
          viewport,
          devicePixelRatio,
          themeAttribute: state.attribute,
          darkClass: state.darkClass,
          capturedAt: new Date().toISOString(),
        });

        await dialog.getByTestId("assembly-tab-product").click();
        await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product", {
          timeout: 90_000,
        });
        audits.push(await audit(page, `${theme}:product`));
        const productFile = `gp14-product-${theme}.png`;
        await page.screenshot({ path: path.join(VISUAL_DIR, productFile) });
        captures.push({
          theme,
          surface: "assembly wizard, Product step",
          file: productFile,
          viewport,
          devicePixelRatio,
          themeAttribute: state.attribute,
          darkClass: state.darkClass,
          capturedAt: new Date().toISOString(),
        });

        for (const summary of audits) expectNoSeriousViolations(summary);
        expect(
          audits.flatMap((summary) =>
            summary.violations.filter(
              (violation) => violation.includes("(critical)") || violation.includes("(serious)"),
            ),
          ),
          "no critical or serious axe violations on the primer inspector or product step",
        ).toEqual([]);
        test.info().annotations.push({
          type: `gp14-structural-${theme}`,
          description: audits
            .map(
              (summary) =>
                `${summary.surface} critical=${String(summary.critical)} serious=${String(
                  summary.serious,
                )} moderate=${String(summary.moderate)} minor=${String(summary.minor)}`,
            )
            .join(" | "),
        });
      } finally {
        await closeAndCleanup({ app, page, root });
      }
    }
  } finally {
    writeFileSync(
      path.join(VISUAL_DIR, "gp14-structural-captures.json"),
      `${JSON.stringify({ kind: "structural-ui-capture", captures }, null, 2)}\n`,
      "utf8",
    );
  }
  expect(captures).toHaveLength(4);
});
