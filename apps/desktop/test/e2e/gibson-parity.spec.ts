/**
 * Gibson parity E2E: the reported one-insert journey on the synthetic
 * pIDMv5K 89–796 replacement.
 *
 * REAL-OR-SYNTHETIC: the real `.dna` files are absent (see
 * `docs/qa/gibson-parity/discrepancy-ledger.md`), so this spec runs the
 * synthetic molecules from `test/fixtures/gibson-parity/experiment.ts`. Every
 * number below is computed there by plain sequence arithmetic; the production
 * planners are the code under test, never the oracle.
 *
 * The reported defects at branch base `1f8a8316` are fixed and pinned here as
 * hard assertions:
 *
 *  - a `replace-region` preparation shows the vector-PCR control and designs
 *    its pair from the original circular template;
 *  - the one-insert row defaults to the PCR template when its region is
 *    selected, so the primer workflow is reachable without a manual mode switch;
 *  - the product preview and Assemble follow the plan as soon as it is valid.
 *
 * The walk uses no template/amplify workaround: the vector pair comes from the
 * Vector tab, the insert pair from `Choose Overlapping PCR Primers`, and the
 * assembled document is verified through save and reopen.
 */
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";

import {
  HOMOLOGY_LENGTH,
  INSERT_AMPLICON_LENGTH,
  INSERT_NAME,
  LUC2_END_ONE_BASED,
  LUC2_START_ONE_BASED,
  PRODUCT_LENGTH,
  RETAINED_LENGTH,
  VECTOR_NAME,
  fixtureConflicts,
  oracleProduct,
  oracleVectorAmplicon,
  productInsertSpan,
  productVectorSpan,
  VECTOR_FEATURES,
} from "../fixtures/gibson-parity/experiment";
import { writeParityFixtures } from "../fixtures/gibson-parity/workspace";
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
  spanText,
} from "./gibson-parity-e2e";

const PRODUCT_NAME = `Gibson Assembly of ${VECTOR_NAME} + ${INSERT_NAME}`;
/** Screens captured from this synthetic run, for the discrepancy ledger. */
const CAPTURE_DIR = path.resolve(__dirname, "../../../../docs/qa/gibson-parity/captures");

/** The UI groups thousands in lengths; keep the expectations honest. */
function grouped(value: number): string {
  return value.toLocaleString("en-US");
}

/** The synthetic fixture refuses to run if its own arithmetic is inconsistent. */
test.beforeAll(() => {
  expect(fixtureConflicts()).toEqual([]);
  mkdirSync(CAPTURE_DIR, { recursive: true });
});

test("the reported 89–796 replacement completes the one-insert journey and survives save and reopen", async () => {
  const root = createWorkspaceRoot();
  const fixture = writeParityFixtures(root);
  const { app, page } = await launchParityApp(root);
  const backbone = oracleVectorAmplicon();
  const product = oracleProduct();
  const insertSpan = productInsertSpan();
  try {
    await openThroughSeam(page, app, fixture.vector, 1);
    expect((await facts(page)).length).toBe("2445 bp");
    await openThroughSeam(page, app, fixture.insert, 2);
    expect((await facts(page)).length).toBe("2151 bp");
    await activateDocument(page, VECTOR_NAME);

    // Select the reported removed region exactly, through the app's own Find.
    await selectFeatureThroughFind(page, "REMOVED_SPAN");
    expect((await page.getByTestId("info-selection-length").textContent())?.trim()).toBe("708");

    const dialog = await openGibsonAssembly(page);

    // ---------------------------------------------------------------- Vector
    const linearization = dialog.getByTestId("assembly-gibson-linearization");
    await expect(linearization).toHaveAttribute("data-gibson-mode", "replace-region");
    const vectorFacts = ((await dialog.getByTestId("assembly-vector-plan").textContent()) ?? "")
      .replaceAll(",", "")
      .replaceAll(/\s+/gu, " ");
    expect(vectorFacts).toContain("Replace 89-796 (708 bp)");
    expect(vectorFacts).toContain(`(${String(RETAINED_LENGTH)} bp)`);
    expect(vectorFacts).toContain("keep 797-2445 + 1-88");
    expect(vectorFacts).toContain("open at 797");
    await expect(dialog.getByTestId("assembly-vector-preview-canvas")).toHaveAttribute(
      "data-planned-length",
      String(RETAINED_LENGTH),
    );

    await page.screenshot({
      path: path.join(CAPTURE_DIR, "synthetic-01-vector-replace-region.png"),
    });

    // A replace-region preparation requires PCR, so the Vector tab must offer
    // the vector pair and its amplicon.
    await expect(dialog.getByTestId("assembly-gibson-vector-pcr")).toHaveCount(1);
    const designVector = dialog.getByTestId("assembly-gibson-vector-design");
    await expect(designVector).toHaveCount(1);
    await designVector.click();
    const panel = dialog.getByTestId("assembly-gibson-vector-primers");
    await expect(panel).toBeVisible();
    await expect(dialog.getByTestId("assembly-gibson-vector-primers-forward")).toBeVisible();
    await expect(dialog.getByTestId("assembly-gibson-vector-primers-reverse")).toBeVisible();
    await expect(dialog.getByTestId("assembly-gibson-vector-primers-amplicon")).toContainText(
      `${grouped(RETAINED_LENGTH)} bp`,
    );
    // The amplicon covers the kept complement of 89-796: 797-2445 + 1-88.
    await expect(dialog.getByTestId("assembly-vector-preparation-amplicon")).toContainText(
      `${grouped(RETAINED_LENGTH)} bp across the origin (797–88)`,
    );
    // The panel and the map draw the same footprints. Both are source
    // coordinates; a second rotation by the junction would move the map's
    // labels to the wrong arc.
    const forwardPanelText =
      (await dialog.getByTestId("assembly-gibson-vector-primers-forward").textContent()) ?? "";
    const forwardFootprint = /binding ([0-9]+–[0-9]+(?: \+ [0-9]+–[0-9]+)?)/u.exec(
      forwardPanelText,
    )?.[1];
    expect(
      forwardFootprint,
      "the forward primer panel must name its source footprint",
    ).toBeTruthy();
    await expect(dialog.getByTestId("assembly-vector-preview-caption")).toContainText(
      `vector_forward ${String(forwardFootprint)}`,
    );

    // ------------------------------------------------------------- Fragments
    await dialog.getByTestId("assembly-tab-fragments").click();
    await expect(dialog.getByTestId("assembly-insert-slot")).toBeVisible();
    await expect(dialog.getByTestId("assembly-row-0")).toBeVisible();
    const insertValue = await optionValueFor(dialog, "assembly-row-source-0", INSERT_NAME);
    await dialog.getByTestId("assembly-row-source-0").selectOption(insertValue);
    const workspace = dialog.getByTestId("assembly-fragment-workspace");
    await expect(workspace).toHaveAttribute("data-document-id", /.+/u);
    // The workspace title carries the document name ("..._Luc2_syn"), so match
    // the feature label exactly instead of its case-insensitive substring.
    await workspace
      .getByTestId("assembly-fragment-workspace-canvas")
      .getByText("luc2", { exact: true })
      .first()
      .click();
    await expect(workspace).toHaveAttribute(
      "data-selected-text",
      `residues ${String(LUC2_START_ONE_BASED)}–${String(LUC2_END_ONE_BASED)}`,
    );
    await expect(dialog.getByTestId("assembly-row-region-0")).toHaveValue("selection");
    await page.screenshot({
      path: path.join(CAPTURE_DIR, "synthetic-02-fragment-luc2.png"),
    });

    // Selecting the region narrows the row to a PCR template: that region has
    // no vector homology of its own, so the direct mode would be refused.
    await expect(dialog.getByTestId("assembly-row-template-0")).toBeChecked();

    // ---------------------------------------------------------------- Product
    // The template default makes the primer workflow reachable directly.
    await dialog.getByTestId("assembly-tab-product").click();
    const primerNotice = dialog.getByTestId("assembly-gibson-primer-notice-code");
    const choose = dialog.getByTestId("assembly-gibson-choose-primers");
    await expect(choose).toBeEnabled();
    await expect(primerNotice).toHaveCount(0);

    // An explicit direct row is still refused by name; the mode is a user
    // choice, not a silent default that hides the missing homology.
    await dialog.getByTestId("assembly-tab-fragments").click();
    await dialog.getByTestId("assembly-row-direct-0").check();
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(choose).toBeDisabled();
    await expect(primerNotice).toHaveText("assembly.wizard.direct-fragment");
    await dialog.getByTestId("assembly-tab-fragments").click();
    await dialog.getByTestId("assembly-row-template-0").check();
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(choose).toBeEnabled();
    await choose.click();
    const primerDialog = page.getByTestId("assembly-primer-dialog");
    await expect(primerDialog).toBeVisible();
    await page.screenshot({
      path: path.join(CAPTURE_DIR, "synthetic-03-primer-dialog.png"),
    });
    await expect(primerDialog.getByTestId("assembly-gibson-regions")).toContainText(
      `residues ${String(LUC2_START_ONE_BASED)}–${String(LUC2_END_ONE_BASED)}`,
    );
    await primerDialog.getByTestId("assembly-primer-target-tm").fill("60");
    await primerDialog.getByTestId("assembly-primer-overlap-40").check();
    // The vector pair already came from the Vector tab, so the strict path does
    // not need the optional amplify-vector workaround.
    await primerDialog.getByTestId("assembly-primer-choose").click();
    await expect(primerDialog).toHaveCount(0);

    // Insert pair: 40 + 1,353 + 40 bases, binding at the region's own ends.
    await dialog.getByTestId("assembly-tab-fragments").click();
    await expect(dialog.getByTestId("assembly-row-primers-0")).toBeVisible();
    await expect(dialog.getByTestId("assembly-row-amplicon-0")).toContainText(
      `${grouped(INSERT_AMPLICON_LENGTH)} bp`,
    );
    await expect(dialog.getByTestId("assembly-row-amplicon-0")).toContainText(
      `Amplified region ${String(LUC2_START_ONE_BASED)}..${String(LUC2_END_ONE_BASED)}`,
    );
    const forwardPrimer = await dialog.getByTestId("assembly-primer-sequence-0").inputValue();
    const reversePrimer = await dialog.getByTestId("assembly-primer-sequence-1").inputValue();
    const vectorEnd = backbone.slice(-HOMOLOGY_LENGTH);
    const vectorStart = backbone.slice(0, HOMOLOGY_LENGTH);
    expect(
      forwardPrimer.startsWith(vectorEnd),
      "forward primer must start with the vector end",
    ).toBe(true);
    expect(
      reversePrimer.startsWith(
        [...vectorStart]
          .reverse()
          .map((base) => ({ A: "T", C: "G", G: "C", T: "A" })[base] ?? base)
          .join(""),
      ),
      "reverse primer must start with the reverse complement of the vector start",
    ).toBe(true);

    // Vector amplicon: the plan requires it and the header reports it.
    await dialog.getByTestId("assembly-tab-vector").click();
    await expect(dialog.getByTestId("assembly-gibson-vector-primers")).toBeVisible();
    await expect(dialog.getByTestId("assembly-gibson-vector-primers-amplicon")).toContainText(
      `${grouped(RETAINED_LENGTH)} bp`,
    );

    // Product: one 3,090 bp circle, two 40 bp junctions.
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText(
      `${grouped(PRODUCT_LENGTH)} bp`,
    );
    await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product-length")).toHaveText(
      `${grouped(PRODUCT_LENGTH)} bp · circular`,
    );
    await expect(dialog.getByTestId("assembly-junction-0")).toContainText(
      `Junction 1 at ${(RETAINED_LENGTH + 1).toLocaleString("en-US")} (circular offset +${RETAINED_LENGTH.toLocaleString("en-US")})`,
    );
    await expect(dialog.getByTestId("assembly-junction-0")).toContainText(
      `${VECTOR_NAME} (forward) → ${INSERT_NAME} (forward)`,
    );
    await expect(dialog.getByTestId("assembly-junction-1")).toContainText(
      "Junction 2 at 1 (circular offset +0)",
    );
    await expect(dialog.getByTestId("assembly-product-sequence")).toHaveText(product.slice(0, 120));
    await page.screenshot({
      path: path.join(CAPTURE_DIR, "synthetic-04-product.png"),
    });
    await expect(dialog.getByTestId("assembly-readiness-product")).toHaveAttribute(
      "data-phase",
      "ready",
    );
    await dialog.getByTestId("assembly-product-create").click();
    await expect(page.getByTestId("status-message")).toContainText(PRODUCT_NAME);
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(3);

    // ------------------------------------------------- Created document facts
    await activateDocument(page, PRODUCT_NAME);
    const created = await facts(page);
    expect(created.length).toBe(`${String(PRODUCT_LENGTH)} bp`);
    expect(created.topology).toBe("circular");
    expect(created.features).toBe("3");
    expect(created.primers).toBe("2");
    expect(created.history).toBe("2");

    // The product's own annotations: kept features remapped, removed dropped,
    // luc2 sits at the insert junction.
    await openView(page, "Features");
    const featureRows = page.getByTestId("features-table").getByTestId("features-table-row");
    await expect(featureRows).toHaveCount(3);
    for (const feature of VECTOR_FEATURES) {
      const row = featureRows.filter({ hasText: feature.label });
      if (feature.label.startsWith("REMOVED_")) {
        await expect(row).toHaveCount(0);
        continue;
      }
      await expect(row.getByTestId("feature-location")).toHaveText(
        spanText(productVectorSpan(feature)),
      );
    }
    await expect(
      featureRows.filter({ hasText: "luc2" }).getByTestId("feature-location"),
    ).toHaveText(spanText(insertSpan));

    await openView(page, "Primers");
    const primerRows = page.getByTestId("primers-table").getByTestId("primers-table-row");
    await expect(primerRows).toHaveCount(2);
    // The binding footprint is the primer minus its synthetic 40-base tail;
    // its length is the science's Tm choice, its coordinates are the contract.
    const forwardBinding = forwardPrimer.slice(HOMOLOGY_LENGTH);
    const reverseBinding = reversePrimer.slice(HOMOLOGY_LENGTH);
    const forwardSpan = {
      start: RETAINED_LENGTH,
      end: RETAINED_LENGTH + forwardBinding.length,
    };
    const reverseSpan = {
      start: PRODUCT_LENGTH - reverseBinding.length,
      end: PRODUCT_LENGTH,
    };
    const forwardRow = primerRows.nth(0);
    await expect(forwardRow).toContainText(forwardBinding);
    await expect(forwardRow.getByTestId("primer-binding")).toContainText(spanText(forwardSpan));
    await expect(forwardRow.getByTestId("primer-strand")).toHaveText("forward strand");
    const reverseRow = primerRows.nth(1);
    await expect(reverseRow).toContainText(reverseBinding);
    await expect(reverseRow.getByTestId("primer-binding")).toContainText(spanText(reverseSpan));
    await expect(reverseRow.getByTestId("primer-strand")).toHaveText("reverse strand");

    await openView(page, "History");
    const labels = await page.getByTestId("history-label").allTextContents();
    expect(labels).toHaveLength(2);
    expect(labels[0]).toMatch(/PCR/u);
    expect(labels[1]).toContain("GIBSON ASSEMBLY");

    // ------------------------------------------------------- Save and reopen
    await openView(page, "Sequence");
    const before = await captureProduct(page);
    expect(before.residues).toBe(product);
    const saved = path.join(root, "gibson-parity-product.sdna");
    await saveAs(page, app, saved);
    expect(existsSync(saved)).toBe(true);
    await page.getByRole("button", { name: `Close ${PRODUCT_NAME}` }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await openThroughSeam(page, app, saved, 3);
    await activateDocument(page, PRODUCT_NAME);
    const after = await captureProduct(page);
    expect(after.residues).toBe(product);
    expect(after.facts).toEqual(before.facts);
    expect(after.features).toEqual(before.features);
    expect(after.primers).toEqual(before.primers);
    expect(after.history).toEqual(before.history);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});
