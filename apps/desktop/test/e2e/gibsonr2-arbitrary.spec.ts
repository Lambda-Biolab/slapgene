/**
 * Independent acceptance E2E: an arbitrary circular replacement whose vector
 * region, insert region and both PCR pairs are chosen by the user.
 *
 * The synthetic vector is a 3,000 bp circle with an interior 600 bp range
 * (901..1500) that is not a restriction site and does not touch the origin.
 * The synthetic insert is a 2,000 bp linear molecule whose kept interior
 * region is 601..1400. The vector pair is an inverse PCR on the original
 * circle, and the insert pair is a PCR on the original linear source carrying
 * the vector's two kept ends as 40 bp tails.
 *
 * The contract asserted here:
 *  - the Vector tab resolves the selected range as `replace-region`, retains
 *    exactly 2,400 bp, and designs its pair from the original circle;
 *  - the vector amplicon is the retained backbone byte for byte;
 *  - the insert amplicon is the retained backbone's ends around exactly the
 *    selected region;
 *  - the single circular product is 3,200 bp, with each junction counted once;
 *  - the created document carries the clipped partials (VEC_EDGE and INS_EDGE)
 *    with qualified, clipped spans, the four exact features, and excludes the
 *    two features with no surviving base;
 *  - save and reopen keep the residues, features, primers, History and the
 *    `partialFeatures` parameters.
 *
 * Every expected number comes from `test/fixtures/gibsonr2/experiment.ts`,
 * which uses plain slices and string arithmetic. No production planner,
 * primer designer, amplifier or remapper is imported for an expectation.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";
import path from "node:path";

import {
  AMPLICON_SOURCE_TEXT,
  BACKBONE,
  HOMOLOGY_LENGTH,
  INSERT_AMPLICON,
  INSERT_AMPLICON_LENGTH,
  INSERT_NAME,
  INSERT_REGION,
  INSERT_LENGTH,
  INS_EDGE_SPAN,
  INS_INSIDE_SPAN,
  INS_SELECTED_SPAN,
  ORACLE_JUNCTIONS,
  PRODUCT_LENGTH,
  PRODUCT_NAME,
  PRODUCT_RESIDUES,
  RETAINED_LENGTH,
  REMOVED_FEATURE,
  REMOVED_LENGTH,
  REMOVED_SPAN,
  SELECTED_SPAN,
  VEC_EDGE_SPAN,
  VEC_MID_SPAN,
  VEC_TAIL_SPAN,
  VECTOR_NAME,
  VECTOR_LENGTH,
  VECTOR_RESIDUES,
  WINDOW_FEATURE,
  amplifyCircular,
  fixtureConflicts,
  grouped,
  insertProductSpan,
  oracleInsertAmplicon,
  oracleInsertForward,
  oracleInsertReverse,
  oracleVectorForward,
  oracleVectorReverse,
  reverseComplement,
  spanText,
  vectorEndOverlap,
  vectorProductSpan,
  vectorStartOverlap,
  writeArbitraryFixtures,
} from "../fixtures/gibsonr2/experiment";
import {
  activateDocument,
  assembleAttempt,
  captureDocument,
  closeAndCleanup,
  createWorkspaceRoot,
  facts,
  featureQualifierText,
  featureRow,
  launchApp,
  openGibsonAssembly,
  openThroughSeam,
  openView,
  optionValueFor,
  readInsertDesign,
  readVectorDesign,
  renderedSequence,
  saveAs,
  selectFeatureThroughFind,
  selectHistoryNode,
  waitForScience,
} from "../fixtures/gibsonr2/harness";

test.describe.configure({ timeout: 300_000 });

test.beforeAll(() => {
  expect(fixtureConflicts()).toEqual([]);
});

/** Thousands-grouped, hyphen-free text, so the plan sentence can be compared. */
function ungrouped(text: string): string {
  return text.replaceAll(",", "").replaceAll(/\s+/gu, " ");
}

/** The Vector step resolves the selected range and designs the inverse PCR pair. */
async function expectVectorPreparation(dialog: Locator): Promise<void> {
  await expect(dialog.getByTestId("assembly-gibson-linearization")).toHaveAttribute(
    "data-gibson-mode",
    "replace-region",
  );
  const plan = ungrouped((await dialog.getByTestId("assembly-vector-plan").textContent()) ?? "");
  expect(plan, "the Vector tab names the arbitrary removed range").toContain(
    `Replace ${String(REMOVED_SPAN.start + 1)}-${String(REMOVED_SPAN.end)} (${String(
      REMOVED_LENGTH,
    )} bp)`,
  );
  expect(plan, "the retained backbone is the complement, both arcs named").toContain(
    `keep ${String(REMOVED_SPAN.end + 1)}-${String(VECTOR_LENGTH)} + 1-${String(
      REMOVED_SPAN.start,
    )} (${String(RETAINED_LENGTH)} bp)`,
  );
  expect(plan, "the inverse PCR opens at the removed range's edge").toContain(
    `open at ${String(REMOVED_SPAN.end + 1)}`,
  );
  await expect(dialog.getByTestId("assembly-vector-preview-canvas")).toHaveAttribute(
    "data-planned-length",
    String(RETAINED_LENGTH),
  );

  // A replace-region preparation is PCR: the Vector tab must offer the pair.
  await expect(dialog.getByTestId("assembly-gibson-vector-pcr")).toHaveCount(1);
  const design = dialog.getByTestId("assembly-gibson-vector-design");
  await expect(design).toBeEnabled();
  await design.click();

  const pair = await readVectorDesign(dialog);
  test.info().annotations.push({
    type: "vector-pair",
    description: JSON.stringify({
      forward: pair.forward,
      reverse: pair.reverse,
      amplicon: pair.amplicon,
    }),
  });
  // Neither primer carries a synthetic tail: both are template annealers.
  expect(pair.forward.sequence).toHaveLength(pair.forward.binding.length);
  expect(pair.reverse.sequence).toHaveLength(pair.reverse.binding.length);
  // The pair binds the two edges of the replaced range on the original circle.
  expect(pair.forward.binding.start).toBe(REMOVED_SPAN.end + 1);
  expect(pair.forward.binding.strand).toBe("forward");
  expect(pair.reverse.binding.end).toBe(REMOVED_SPAN.start);
  expect(pair.reverse.binding.strand).toBe("reverse");
  // The sequences are the original template's own bases.
  expect(pair.forward.sequence).toBe(oracleVectorForward(pair.forward.binding.length).sequence);
  expect(pair.reverse.sequence).toBe(oracleVectorReverse(pair.reverse.binding.length).sequence);
  // Amplified with plain arithmetic, that exact pair reproduces the planned
  // backbone byte for byte.
  expect(
    amplifyCircular(
      VECTOR_RESIDUES,
      oracleVectorForward(pair.forward.binding.length),
      oracleVectorReverse(pair.reverse.binding.length),
    ),
  ).toBe(BACKBONE);
  expect(pair.amplicon).toContain(`Amplified vector: ${grouped(RETAINED_LENGTH)} bp`);
  await expect(dialog.getByTestId("assembly-vector-preparation-amplicon")).toContainText(
    `${grouped(RETAINED_LENGTH)} bp across the origin (${grouped(REMOVED_SPAN.end + 1)}\u2013${String(
      REMOVED_SPAN.start,
    )})`,
  );
  // The preparation panel states the identity the science enforces: the pair's
  // amplicon is the retained backbone.
  await expect(dialog.getByTestId("assembly-vector-preparation-amplicon")).toContainText(
    "Matches the retained backbone",
  );
}

/** Choose the insert source, its arbitrary region, and design its PCR pair. */
async function expectInsertPreparation(
  page: Page,
  dialog: Locator,
): Promise<{ readonly forward: string; readonly reverse: string }> {
  await dialog.getByTestId("assembly-tab-fragments").click();
  await expect(dialog.getByTestId("assembly-row-0")).toBeVisible();
  const insertValue = await optionValueFor(dialog, "assembly-row-source-0", INSERT_NAME);
  await dialog.getByTestId("assembly-row-source-0").selectOption(insertValue);

  const workspace = dialog.getByTestId("assembly-fragment-workspace");
  await expect(workspace).toHaveAttribute("data-document-id", /.+/u);
  await workspace.getByText(WINDOW_FEATURE, { exact: true }).first().click();
  await expect(dialog.getByTestId("assembly-row-region-0")).toHaveValue("selection");
  await expect(workspace).toHaveAttribute(
    "data-selected-text",
    `residues ${String(SELECTED_SPAN.start + 1)}\u2013${String(SELECTED_SPAN.end)}`,
  );
  // A selected region with no vector homology of its own is a PCR template.
  await expect(dialog.getByTestId("assembly-row-template-0")).toBeChecked();

  // The primer gesture is reachable directly from the Product step.
  await dialog.getByTestId("assembly-tab-product").click();
  const choose = dialog.getByTestId("assembly-gibson-choose-primers");
  await expect(choose).toBeEnabled();
  await choose.click();
  const primerDialog = page.getByTestId("assembly-primer-dialog");
  await expect(primerDialog).toBeVisible();
  await expect(primerDialog.getByTestId("assembly-gibson-regions")).toContainText(
    `residues ${String(SELECTED_SPAN.start + 1)}\u2013${String(SELECTED_SPAN.end)}`,
  );
  await primerDialog.getByTestId("assembly-primer-target-tm").fill("60");
  await primerDialog.getByTestId("assembly-primer-overlap-40").check();
  await primerDialog.getByTestId("assembly-primer-choose").click();
  await expect(primerDialog).toHaveCount(0);

  await dialog.getByTestId("assembly-tab-fragments").click();
  await expect(dialog.getByTestId("assembly-row-amplicon-0")).toContainText(
    `${grouped(INSERT_AMPLICON_LENGTH)} bp`,
    { timeout: 60_000 },
  );
  const design = await readInsertDesign(dialog);
  test.info().annotations.push({
    type: "insert-pair",
    description: JSON.stringify(design),
  });
  expect(design.amplicon).toContain(`Amplified region ${AMPLICON_SOURCE_TEXT}`);

  // The two 40-base tails are the retained backbone's own ends.
  expect(design.forward.slice(0, HOMOLOGY_LENGTH)).toBe(vectorEndOverlap());
  expect(design.reverse.slice(0, HOMOLOGY_LENGTH)).toBe(reverseComplement(vectorStartOverlap()));
  const forwardBinding = design.forward.slice(HOMOLOGY_LENGTH);
  const reverseBinding = design.reverse.slice(HOMOLOGY_LENGTH);
  expect(forwardBinding.length).toBeGreaterThanOrEqual(18);
  expect(reverseBinding.length).toBeGreaterThanOrEqual(18);
  // The annealers are the selected region's own first and last bases.
  expect(INSERT_REGION.startsWith(forwardBinding)).toBe(true);
  expect(INSERT_REGION.endsWith(reverseComplement(reverseBinding))).toBe(true);
  expect(design.forward).toBe(oracleInsertForward(forwardBinding.length).sequence);
  expect(design.reverse).toBe(oracleInsertReverse(reverseBinding.length).sequence);
  expect(oracleInsertAmplicon(forwardBinding.length)).toBe(INSERT_AMPLICON);
  expect(INSERT_AMPLICON).toHaveLength(INSERT_AMPLICON_LENGTH);
  return { forward: forwardBinding, reverse: reverseBinding };
}

/** The Product step's answer, before and after the candidate is chosen. */
async function expectProductAnswer(dialog: Locator): Promise<void> {
  await dialog.getByTestId("assembly-tab-product").click();
  const science = await waitForScience(dialog);
  test.info().annotations.push({ type: "science", description: science.text });
  expect(
    science.outcome,
    `two PCR-prepared parts with ${String(HOMOLOGY_LENGTH)} bp terminal homology must yield a product; observed: ${science.text}`,
  ).toBe("product");
  if (science.outcome !== "product") throw new Error(science.text);

  await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
  await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText(
    `${grouped(PRODUCT_LENGTH)} bp`,
  );
  await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
  await expect(dialog.getByTestId("assembly-product-composition-0")).toHaveText(
    `${VECTOR_NAME} (forward) then ${INSERT_NAME} (forward)`,
  );
  await expect(dialog.getByTestId("assembly-product-sequence")).toHaveText(
    PRODUCT_RESIDUES.slice(0, 120),
  );
  // The two fusion points are the insert opening at +2,400 and the closure at
  // +0, each carrying one 40 bp overlap.
  await expect(dialog.getByTestId("assembly-junction-0")).toContainText(
    `Junction 1 at ${(ORACLE_JUNCTIONS[0]!.position + 1).toLocaleString("en-US")} (circular offset +${ORACLE_JUNCTIONS[0]!.position.toLocaleString("en-US")})`,
  );
  await expect(dialog.getByTestId("assembly-junction-0")).toContainText(
    `${VECTOR_NAME} (forward) \u2192 ${INSERT_NAME} (forward)`,
  );
  await expect(dialog.getByTestId("assembly-junction-overlap-0")).toContainText(
    `${String(HOMOLOGY_LENGTH)} bp homology`,
  );
  await expect(dialog.getByTestId("assembly-junction-1")).toContainText(
    "Junction 2 at 1 (circular offset +0)",
  );
  await expect(dialog.getByTestId("assembly-junction-1")).toContainText(
    `${INSERT_NAME} (forward) \u2192 ${VECTOR_NAME} (forward)`,
  );
  await expect(dialog.getByTestId("assembly-junction-overlap-1")).toContainText(
    `${String(HOMOLOGY_LENGTH)} bp homology`,
  );

  // Product contract: a sole candidate is selected without a radio.
  await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
    "data-selected",
    "true",
  );
  await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
  await expect(dialog.getByTestId("assembly-product-length")).toHaveText(
    `${grouped(PRODUCT_LENGTH)} bp \u00b7 circular`,
  );
  const readiness = dialog.locator('[aria-label="Assembly readiness"]');
  await expect(readiness).toHaveCount(1);
  await expect(readiness).toHaveAttribute("data-phase", "ready");
  await expect(dialog.getByTestId("assembly-product-preview-canvas")).toBeVisible();
  await expect(dialog.getByTestId("assembly-product-preview-empty")).toHaveCount(0);
  await expect(dialog.getByTestId("assembly-product-create")).toBeEnabled();

  // The clipped annotations are named beside the map before creation.
  const notice = dialog.getByTestId("assembly-product-annotation-notice");
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("VEC_EDGE");
  await expect(notice).toContainText("INS_EDGE");
}

/** Create the product and assert the created document's clipped annotations. */
async function createAndInspectProduct(
  page: Page,
  dialog: Locator,
  bindings: { readonly forward: string; readonly reverse: string },
): Promise<void> {
  const attempt = await assembleAttempt(dialog);
  test.info().annotations.push({
    type: attempt.outcome === "refused" ? "observed-refusal" : "created",
    description: attempt.text,
  });
  expect(attempt.outcome, `the arbitrary replacement must create: ${attempt.text}`).toBe("created");
  if (attempt.outcome !== "created") return;

  await expect(page.getByTestId("status-message")).toContainText(PRODUCT_NAME);
  const createdText = ((await page.getByTestId("status-message").textContent()) ?? "").trim();
  expect(createdText, "the creation note names the clipped partials").toMatch(/partial/iu);
  expect(createdText).toContain("VEC_EDGE");
  expect(createdText).toContain("INS_EDGE");
  expect(createdText, "the creation note names the excluded features").toContain("VEC_DROPPED");
  expect(createdText).toContain("INS_OUTSIDE");
  expect(createdText).toContain(`${grouped(PRODUCT_LENGTH)} bp`);

  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("document-tab")).toHaveCount(3);
  await activateDocument(page, PRODUCT_NAME);

  const created = await facts(page);
  test.info().annotations.push({ type: "created-facts", description: JSON.stringify(created) });
  expect(created.length, "the product keeps the oracle length").toBe(`${PRODUCT_LENGTH} bp`);
  expect(created.topology, "the product closes the circle").toBe("circular");
  expect(created.revision, "creation starts a fresh revision").toBe("0");
  // Four exact features and two clipped partials; the two features with no
  // surviving base are excluded, not carried.
  expect(created.features, "six features survive on the product").toBe("6");
  expect(created.primers, "the designed insert pair is carried").toBe("2");
  expect(created.history, "one PCR root and one GIBSON node are recorded").toBe("2");

  await openView(page, "Sequence");
  expect(await renderedSequence(page), "the created residues are the oracle product").toBe(
    PRODUCT_RESIDUES,
  );

  await openView(page, "Features");
  const rows = page.getByTestId("features-table").getByTestId("features-table-row");
  await expect(rows).toHaveCount(6);
  // Exact features keep their source length at the product offset.
  await expect(featureRow(page, "VEC_MID").getByTestId("feature-location")).toHaveText(
    spanText(vectorProductSpan(VEC_MID_SPAN)),
  );
  await expect(featureRow(page, "VEC_TAIL").getByTestId("feature-location")).toHaveText(
    spanText(vectorProductSpan(VEC_TAIL_SPAN)),
  );
  await expect(featureRow(page, "INS_SELECTED").getByTestId("feature-location")).toHaveText(
    spanText(insertProductSpan(INS_SELECTED_SPAN)),
  );
  await expect(featureRow(page, "INS_INSIDE").getByTestId("feature-location")).toHaveText(
    spanText(insertProductSpan(INS_INSIDE_SPAN)),
  );
  // The clipped partials keep only their surviving bases, and both are
  // qualified as partial.
  await expect(featureRow(page, "VEC_EDGE").getByTestId("feature-location")).toHaveText(
    spanText(vectorProductSpan(VEC_EDGE_SPAN)),
  );
  await expect(featureRow(page, "INS_EDGE").getByTestId("feature-location")).toHaveText(
    spanText(insertProductSpan(INS_EDGE_SPAN)),
  );
  expect
    .soft(await featureQualifierText(page, "VEC_EDGE"), "VEC_EDGE is marked partial")
    .toMatch(/partial/iu);
  expect
    .soft(await featureQualifierText(page, "INS_EDGE"), "INS_EDGE is marked partial")
    .toMatch(/partial/iu);
  expect
    .soft(await featureQualifierText(page, "VEC_MID"), "an exact feature is not marked partial")
    .not.toMatch(/partial/iu);
  // Excluded features stay out of the product entirely.
  await expect(featureRow(page, "VEC_DROPPED")).toHaveCount(0);
  await expect(featureRow(page, "INS_OUTSIDE")).toHaveCount(0);

  await openView(page, "Primers");
  const primerRows = page.getByTestId("primers-table").getByTestId("primers-table-row");
  await expect(primerRows).toHaveCount(2);
  await expect(primerRows.nth(0)).toContainText(bindings.forward);
  await expect(primerRows.nth(0).getByTestId("primer-binding")).toContainText(
    spanText({ start: RETAINED_LENGTH, end: RETAINED_LENGTH + bindings.forward.length }),
  );
  await expect(primerRows.nth(0).getByTestId("primer-strand")).toHaveText("forward strand");
  await expect(primerRows.nth(1)).toContainText(bindings.reverse);
  await expect(primerRows.nth(1).getByTestId("primer-binding")).toContainText(
    spanText({ start: PRODUCT_LENGTH - bindings.reverse.length, end: PRODUCT_LENGTH }),
  );
  await expect(primerRows.nth(1).getByTestId("primer-strand")).toHaveText("reverse strand");

  await openView(page, "History");
  await expect(page.getByTestId("history-event-count")).toContainText("2 recorded events");
  const labels = await page.getByTestId("history-label").allTextContents();
  expect(labels.some((label) => /PCR/u.test(label))).toBe(true);
  expect(labels.some((label) => /GIBSON ASSEMBLY/u.test(label))).toBe(true);
  await expectHistoryParameters(page);
}

/** The GIBSON event's parameters name both clipped and both excluded features. */
async function expectHistoryParameters(page: Page): Promise<void> {
  await openView(page, "History");
  await selectHistoryNode(page, /GIBSON ASSEMBLY/u);
  const parameters = (await page.getByTestId("inspector-history-parameters").textContent()) ?? "";
  expect(parameters, "the History parameters record the clipped annotations").toContain(
    "partialFeatures",
  );
  expect(parameters, "the History parameters name VEC_EDGE").toContain("VEC_EDGE");
  expect(parameters, "the History parameters name INS_EDGE").toContain("INS_EDGE");
  expect(parameters, "the History parameters record the excluded annotations").toContain(
    "excludedFeatures",
  );
  expect(parameters, "the History parameters name VEC_DROPPED").toContain("VEC_DROPPED");
  expect(parameters, "the History parameters name INS_OUTSIDE").toContain("INS_OUTSIDE");
}

test("an arbitrary circular replacement with both regions PCR-prepared assembles exactly and keeps its clipped partials through save and reopen", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeArbitraryFixtures(root);
  const { app, page } = await launchApp(root);
  try {
    // ------------------------------------------------------ Source documents
    await openThroughSeam(page, app, fixtures.vector, 1);
    const vectorFacts = await facts(page);
    expect(vectorFacts.length).toBe(`${VECTOR_LENGTH} bp`);
    expect(vectorFacts.topology).toBe("circular");
    await openThroughSeam(page, app, fixtures.insert, 2);
    const insertFacts = await facts(page);
    expect(insertFacts.length).toBe(`${INSERT_LENGTH} bp`);
    expect(insertFacts.topology).toBe("linear");
    await activateDocument(page, VECTOR_NAME);

    // The user's arbitrary removed range: selected through its own feature, so
    // the gesture is a real span selection, not a typed coordinate.
    await selectFeatureThroughFind(page, REMOVED_FEATURE);
    await expect(page.getByTestId("info-selection-length")).toHaveText(String(REMOVED_LENGTH));

    const dialog = await openGibsonAssembly(page);
    await expectVectorPreparation(dialog);
    const bindings = await expectInsertPreparation(page, dialog);
    await expectProductAnswer(dialog);
    await createAndInspectProduct(page, dialog, bindings);

    // ------------------------------------------------------- Save and reopen
    const before = await captureDocument(page);
    expect(before.residues, "the saved residues are the oracle product").toBe(PRODUCT_RESIDUES);
    expect(before.facts.features).toBe("6");
    const saved = path.join(root, "gibson-arbitrary-replacement.sdna");
    await saveAs(page, app, saved);
    await page.getByRole("button", { name: `Close ${PRODUCT_NAME}` }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await openThroughSeam(page, app, saved, 3);
    await activateDocument(page, PRODUCT_NAME);

    const after = await captureDocument(page);
    test.info().annotations.push({
      type: "reopen",
      description: JSON.stringify({
        residues: after.residues.length,
        features: after.features,
        primers: after.primers.map((primer) => primer.binding),
        history: after.history,
      }),
    });
    expect(after.residues, "reopen keeps the exact residues").toBe(PRODUCT_RESIDUES);
    expect(after.facts, "reopen keeps the document facts").toEqual(before.facts);
    expect(after.features, "reopen keeps the clipped and exact features").toEqual(before.features);
    expect(after.primers, "reopen keeps the primer set").toEqual(before.primers);
    expect(after.history, "reopen keeps the History nodes").toEqual(before.history);

    // The persisted annotations are still partial at their clipped spans, and
    // the History event still records them by name.
    await openView(page, "Features");
    await expect(featureRow(page, "VEC_EDGE").getByTestId("feature-location")).toHaveText(
      spanText(vectorProductSpan(VEC_EDGE_SPAN)),
    );
    await expect(featureRow(page, "INS_EDGE").getByTestId("feature-location")).toHaveText(
      spanText(insertProductSpan(INS_EDGE_SPAN)),
    );
    expect
      .soft(await featureQualifierText(page, "VEC_EDGE"), "reopen keeps VEC_EDGE partial")
      .toMatch(/partial/iu);
    expect
      .soft(await featureQualifierText(page, "INS_EDGE"), "reopen keeps INS_EDGE partial")
      .toMatch(/partial/iu);
    expect(
      await featureQualifierText(page, "INS_INSIDE"),
      "an exact feature stays exact",
    ).not.toMatch(/partial/iu);
    await expectHistoryParameters(page);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});
