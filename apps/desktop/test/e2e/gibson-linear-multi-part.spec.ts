/**
 * Independent Electron acceptance: a THREE-PART linear Gibson assembly.
 *
 * The declared order is vector, middle insert, last insert. The vector is the
 * whole linear molecule, amplified once; the middle and last fragments are
 * interior PCR regions. Each downstream forward primer carries the upstream
 * fragment's 3' 40 bases, every reverse primer is a pure template annealer, and
 * the last reverse primer carries NO closing tail.
 *
 * The product is linear: V + middle kept + last kept, two internal junctions
 * whose left parts end at 1,800 and 2,340 (the second is the actual 80 bp
 * shared homology, not the designed 40 bp tail), two free ends and no closing
 * junction. History records each source's planned product span (0..1,800,
 * 1,800..2,300, 2,300..2,900); the observed junction positions are the Product
 * tab's own readout. The oracle uses plain slices, concatenation and reverse
 * complements only.
 */
import { expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import path from "node:path";

import {
  HOMOLOGY_LENGTH,
  MULTI_B_FEATURE_SPAN,
  MULTI_B_INSIDE_SPAN,
  MULTI_B_KEPT_LENGTH,
  MULTI_B_NAME,
  MULTI_B_WINDOW_FEATURE,
  MULTI_C_FEATURE_SPAN,
  MULTI_C_INSIDE_SPAN,
  MULTI_C_KEPT_LENGTH,
  MULTI_C_NAME,
  MULTI_C_WINDOW_FEATURE,
  MULTI_JUNCTIONS,
  MULTI_PRODUCT_LENGTH,
  MULTI_PRODUCT_NAME,
  MULTI_PRODUCT_RESIDUES,
  MULTI_VECTOR_LENGTH,
  MULTI_VECTOR_NAME,
  fixtureConflicts,
  grouped,
  multiBAmplicon,
  multiBForward,
  multiBPrimerProductSpan,
  multiBProductSpan,
  multiBReverse,
  multiCAmplicon,
  multiCForward,
  multiCPrimerProductSpan,
  multiCProductSpan,
  multiCReverse,
  sourceSpanText,
  spanText,
  writeMultiFixtures,
} from "../fixtures/gibson-linear/experiment";
import {
  activateDocument,
  assembleAttempt,
  captureDocument,
  choosePrimers,
  chooseRowSource,
  chooseTopology,
  closeAndCleanup,
  createWorkspaceRoot,
  expectDirectLinearVector,
  facts,
  featureRow,
  freeEndLabels,
  junctionCount,
  launchApp,
  openGibsonAssembly,
  openThroughSeam,
  openView,
  readRowDesign,
  readiness,
  renderedSequence,
  saveAs,
  selectHistoryNode,
  showRow,
  waitForScience,
} from "../fixtures/gibson-linear/harness";

test.describe.configure({ timeout: 600_000 });

test.beforeAll(() => {
  expect(fixtureConflicts()).toEqual([]);
});

interface NamedLengths {
  readonly middle: { readonly forward: number; readonly reverse: number };
  readonly last: { readonly forward: number; readonly reverse: number };
}

async function openSources(
  page: Page,
  app: ElectronApplication,
  fixtures: { readonly vector: string; readonly insertB: string; readonly insertC: string },
): Promise<void> {
  await openThroughSeam(page, app, fixtures.vector, 1);
  await openThroughSeam(page, app, fixtures.insertB, 2);
  await openThroughSeam(page, app, fixtures.insertC, 3);
  await activateDocument(page, MULTI_VECTOR_NAME);
  const sourceFacts = await facts(page);
  expect(sourceFacts.topology).toBe("linear");
  expect(sourceFacts.length).toBe(`${MULTI_VECTOR_LENGTH} bp`);
}

/** Declare Linear and design the whole-linear-vector pair. */
async function declareLinearDirectVector(dialog: Locator): Promise<void> {
  await chooseTopology(dialog, "linear");
  await expectDirectLinearVector(dialog, {
    name: MULTI_VECTOR_NAME,
    length: MULTI_VECTOR_LENGTH,
  });
}

/**
 * Choose a source, select its kept-region feature, mark it a PCR template.
 *
 * The multi entry mounts only the active row's editor, so the row is activated
 * before its source select is read.
 */
async function configureRow(
  dialog: Locator,
  index: number,
  name: string,
  feature: string,
  selectedText: string,
): Promise<void> {
  await showRow(dialog, index);
  await chooseRowSource(dialog, index, name);
  const workspace = dialog.getByTestId("assembly-fragment-workspace");
  await expect(workspace).toHaveAttribute("data-document-id", /.+/u);
  await workspace.getByText(feature, { exact: true }).first().click();
  await expect(dialog.getByTestId(`assembly-row-region-${String(index)}`)).toHaveValue("selection");
  await expect(workspace).toHaveAttribute("data-selected-text", selectedText);
  await dialog.getByTestId(`assembly-row-template-${String(index)}`).check();
}

/** Configure the two ordered rows and design both pairs. */
async function configureRowsAndDesign(page: Page, dialog: Locator): Promise<NamedLengths> {
  await dialog.getByTestId("assembly-tab-fragments").click();
  // The multi entry lists both rows compactly and mounts only the active one's
  // editor, so the row count is read from the list.
  await expect(dialog.getByTestId("assembly-fragment-list-row-0")).toBeVisible();
  await expect(dialog.getByTestId("assembly-fragment-list-row-1")).toBeVisible();
  await expect(dialog.getByTestId("assembly-fragments-count")).toContainText(
    "2 fragments, in product order",
  );
  await configureRow(dialog, 0, MULTI_B_NAME, MULTI_B_WINDOW_FEATURE, "residues 201\u2013700");
  await configureRow(dialog, 1, MULTI_C_NAME, MULTI_C_WINDOW_FEATURE, "residues 301\u2013900");
  const primerOutcome = await choosePrimers(page, dialog);
  test.info().annotations.push({
    type: "primer-design",
    description: primerOutcome.ok ? "designed" : `${primerOutcome.code}: ${primerOutcome.text}`,
  });
  expect(primerOutcome.ok, "both insert pairs must design").toBe(true);
  if (!primerOutcome.ok) {
    return { middle: { forward: 0, reverse: 0 }, last: { forward: 0, reverse: 0 } };
  }
  return readPairs(dialog);
}

/** Read both rows' pairs, annotate them, and assert their exact expectations. */
async function readPairs(dialog: Locator): Promise<NamedLengths> {
  const middle = await readRowDesign(dialog, 0);
  const last = await readRowDesign(dialog, 1);
  test.info().annotations.push({
    type: "pairs",
    description: JSON.stringify({
      middle: { forward: middle.forward, reverse: middle.reverse, amplicon: middle.amplicon },
      last: { forward: last.forward, reverse: last.reverse, amplicon: last.amplicon },
    }),
  });
  const lengths: NamedLengths = {
    middle: {
      forward: middle.forward.binding?.length ?? 0,
      reverse: middle.reverse.binding?.length ?? 0,
    },
    last: {
      forward: last.forward.binding?.length ?? 0,
      reverse: last.reverse.binding?.length ?? 0,
    },
  };
  const values = [
    lengths.middle.forward,
    lengths.middle.reverse,
    lengths.last.forward,
    lengths.last.reverse,
  ];
  for (const value of values) expect(value).toBeGreaterThanOrEqual(18);
  await expectMiddlePair(middle, lengths.middle);
  await expectLastPair(last, lengths.last);
  return lengths;
}

/** Exact middle pair: forward tail = vector 3' arm, reverse untailed. */
async function expectMiddlePair(
  design: Awaited<ReturnType<typeof readRowDesign>>,
  lengths: NamedLengths["middle"],
): Promise<void> {
  expect(design.forward.tail).toBe(multiBForward(lengths.forward).tail);
  expect(design.forward.tail).toHaveLength(HOMOLOGY_LENGTH);
  expect(design.forward.sequence).toBe(multiBForward(lengths.forward).sequence);
  // The middle fragment carries both junction arms: its reverse 5' tail is the
  // reverse complement of the last fragment's 5' arm.
  expect(design.reverse.tail).toBe(multiBReverse(lengths.reverse).tail);
  expect(design.reverse.tail).toHaveLength(HOMOLOGY_LENGTH);
  expect(design.reverse.sequence).toBe(multiBReverse(lengths.reverse).sequence);
  expect(design.forward.sourceSpan).toBe(
    sourceSpanText({ start: 200, end: 200 + lengths.forward }),
  );
  expect(design.reverse.sourceSpan).toBe(
    sourceSpanText({ start: 700 - lengths.reverse, end: 700 }),
  );
  expect(design.amplicon).toContain("Amplified region 201..700");
  expect(design.amplicon).toContain(`${grouped(2 * HOMOLOGY_LENGTH + MULTI_B_KEPT_LENGTH)} bp`);
  expect(multiBAmplicon(lengths.forward)).toHaveLength(2 * HOMOLOGY_LENGTH + MULTI_B_KEPT_LENGTH);
}

/** Exact last pair: forward tail = middle 3' arm, reverse NO closing tail. */
async function expectLastPair(
  design: Awaited<ReturnType<typeof readRowDesign>>,
  lengths: NamedLengths["last"],
): Promise<void> {
  expect(design.forward.tail).toBe(multiCForward(lengths.forward).tail);
  expect(design.forward.tail).toHaveLength(HOMOLOGY_LENGTH);
  expect(design.forward.sequence).toBe(multiCForward(lengths.forward).sequence);
  expect(design.reverse.tail, "the terminal reverse primer has no closing tail").toBe("");
  expect(design.reverse.sequence).toBe(multiCReverse(lengths.reverse).sequence);
  expect(design.reverse.sequence).toHaveLength(lengths.reverse);
  expect(design.forward.sourceSpan).toBe(
    sourceSpanText({ start: 300, end: 300 + lengths.forward }),
  );
  expect(design.reverse.sourceSpan).toBe(
    sourceSpanText({ start: 900 - lengths.reverse, end: 900 }),
  );
  expect(design.amplicon).toContain("Amplified region 301..900");
  expect(design.amplicon).toContain(`${grouped(HOMOLOGY_LENGTH + MULTI_C_KEPT_LENGTH)} bp`);
  expect(multiCAmplicon(lengths.forward)).toHaveLength(HOMOLOGY_LENGTH + MULTI_C_KEPT_LENGTH);
}

/** Assert the product: declared order, two junctions, no closing one. */
async function expectProduct(dialog: Locator): Promise<void> {
  await dialog.getByTestId("assembly-tab-product").click();
  const science = await waitForScience(dialog);
  test.info().annotations.push({ type: "science", description: science.text });
  expect(
    science.outcome,
    `three ordered linear parts must yield a linear product; observed: ${science.text}`,
  ).toBe("product");
  if (science.outcome !== "product") return;
  await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
  await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText(
    `${grouped(MULTI_PRODUCT_LENGTH)} bp`,
  );
  await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("linear");
  await expect(dialog.getByTestId("assembly-product-composition-0")).toHaveText(
    `${MULTI_VECTOR_NAME} (forward) then ${MULTI_B_NAME} (forward) then ${MULTI_C_NAME} (forward)`,
  );
  await expect(dialog.getByTestId("assembly-product-sequence")).toHaveText(
    MULTI_PRODUCT_RESIDUES.slice(0, 120),
  );
  expect(await junctionCount(dialog)).toBe(2);
  await expect(dialog.getByTestId("assembly-junction-0")).toContainText(
    `Junction 1 at ${String(MULTI_JUNCTIONS[0]!.position + 1)}`,
  );
  await expect(dialog.getByTestId("assembly-junction-0")).toContainText(
    `${MULTI_VECTOR_NAME} (forward) \u2192 ${MULTI_B_NAME} (forward)`,
  );
  await expect(dialog.getByTestId("assembly-junction-1")).toContainText(
    `Junction 2 at ${String(MULTI_JUNCTIONS[1]!.position + 1)}`,
  );
  await expect(dialog.getByTestId("assembly-junction-1")).toContainText(
    `${MULTI_B_NAME} (forward) \u2192 ${MULTI_C_NAME} (forward)`,
  );
  await expect(dialog.getByTestId("assembly-junction-2")).toHaveCount(0);
  const freeEnds = await freeEndLabels(dialog);
  test.info().annotations.push({ type: "free-ends", description: JSON.stringify(freeEnds) });
  expect(
    freeEnds,
    `a linear product paints exactly two free ends: ${JSON.stringify(freeEnds)}`,
  ).toHaveLength(2);
  // Product contract: a sole candidate is selected without a radio.
  await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
    "data-selected",
    "true",
  );
  await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
  const ready = await readiness(dialog);
  test.info().annotations.push({ type: "readiness", description: JSON.stringify(ready) });
  expect(ready.phase).toBe("ready");
  await expect(dialog.getByTestId("assembly-product-create")).toBeEnabled();
}

/** Create and assert residues, provenance features, primers and History. */
async function createAndInspect(page: Page, dialog: Locator, lengths: NamedLengths): Promise<void> {
  const attempt = await assembleAttempt(dialog);
  test.info().annotations.push({
    type: attempt.outcome === "refused" ? "create-refusal" : "created",
    description: attempt.text,
  });
  expect(attempt.outcome, `the three-part product must create: ${attempt.text}`).toBe("created");
  if (attempt.outcome !== "created") return;
  await expect(page.getByTestId("status-message")).toContainText(MULTI_PRODUCT_NAME);
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("document-tab")).toHaveCount(4);
  await activateDocument(page, MULTI_PRODUCT_NAME);

  const created = await facts(page);
  test.info().annotations.push({ type: "created-facts", description: JSON.stringify(created) });
  expect(created.length).toBe(`${MULTI_PRODUCT_LENGTH} bp`);
  expect(created.topology).toBe("linear");
  expect(created.features, "vector plus two surviving features per insert").toBe("5");
  expect(created.primers, "both insert pairs are carried").toBe("4");
  expect(created.history, "two PCR roots and the GIBSON node").toBe("3");

  await openView(page, "Sequence");
  expect(await renderedSequence(page), "the created residues are the oracle product").toBe(
    MULTI_PRODUCT_RESIDUES,
  );
  await expectFeatures(page);
  await expectPrimers(page, lengths);
  await expectHistory(page);
}

async function expectFeatures(page: Page): Promise<void> {
  await openView(page, "Features");
  const featureRows = page.getByTestId("features-table").getByTestId("features-table-row");
  await expect(featureRows).toHaveCount(5);
  await expect(featureRow(page, "M3_VEC_MARK").getByTestId("feature-location")).toHaveText(
    spanText({ start: 100, end: 220 }),
  );
  await expect(featureRow(page, "M3_B_CORE").getByTestId("feature-location")).toHaveText(
    spanText(multiBProductSpan(MULTI_B_FEATURE_SPAN)[0]!),
  );
  await expect(featureRow(page, "M3_B_INSIDE").getByTestId("feature-location")).toHaveText(
    spanText(multiBProductSpan(MULTI_B_INSIDE_SPAN)[0]!),
  );
  await expect(featureRow(page, "M3_C_CORE").getByTestId("feature-location")).toHaveText(
    spanText(multiCProductSpan(MULTI_C_FEATURE_SPAN)[0]!),
  );
  await expect(featureRow(page, "M3_C_INSIDE").getByTestId("feature-location")).toHaveText(
    spanText(multiCProductSpan(MULTI_C_INSIDE_SPAN)[0]!),
  );
  await expect(featureRow(page, "M3_B_OUTSIDE")).toHaveCount(0);
}

/** Four carried primers, in product order, at their exact footprints. */
async function expectPrimers(page: Page, lengths: NamedLengths): Promise<void> {
  await openView(page, "Primers");
  const primerRows = page.getByTestId("primers-table").getByTestId("primers-table-row");
  await expect(primerRows).toHaveCount(4);
  const expected = [
    {
      primer: multiBForward(lengths.middle.forward),
      span: multiBPrimerProductSpan(multiBForward(lengths.middle.forward)),
      strand: "forward strand",
    },
    {
      primer: multiBReverse(lengths.middle.reverse),
      span: multiBPrimerProductSpan(multiBReverse(lengths.middle.reverse)),
      strand: "reverse strand",
    },
    {
      primer: multiCForward(lengths.last.forward),
      span: multiCPrimerProductSpan(multiCForward(lengths.last.forward)),
      strand: "forward strand",
    },
    {
      primer: multiCReverse(lengths.last.reverse),
      span: multiCPrimerProductSpan(multiCReverse(lengths.last.reverse)),
      strand: "reverse strand",
    },
  ];
  for (const [index, entry] of expected.entries()) {
    const row = primerRows.nth(index);
    expect(await row.textContent()).toContain(entry.primer.sequence);
    await expect(row.getByTestId("primer-binding")).toContainText(spanText(entry.span));
    await expect(row.getByTestId("primer-strand")).toHaveText(entry.strand);
  }
}

/** History has two PCR roots in row order and the GIBSON node with both joins. */
async function expectHistory(page: Page): Promise<void> {
  await openView(page, "History");
  await expect(page.getByTestId("history-event-count")).toContainText("3 recorded events");
  const labels = await page.getByTestId("history-label").allTextContents();
  expect(labels[0]).toMatch(/PCR/u);
  expect(labels[0]).toContain(MULTI_B_NAME);
  expect(labels[1]).toMatch(/PCR/u);
  expect(labels[1]).toContain(MULTI_C_NAME);
  expect(labels[2]).toMatch(/GIBSON ASSEMBLY/u);
  await selectHistoryNode(page, /GIBSON ASSEMBLY/u);
  const parameters = (await page.getByTestId("inspector-history-parameters").textContent()) ?? "";
  expect(parameters).toMatch(/linear/iu);
  // The History parameters record each source's planned product span in declared
  // order: the vector ends at 1,800 and the middle's 500 bp kept region ends at
  // 2,300. GP5 measured the actual second join as the 80 bp shared run, which
  // ends at 2,340 (2,300 plus the middle's 40 bp 3' arm); that observed position
  // is the Product tab's Junction 2 readout, asserted in expectProduct.
  expect(parameters, "the first internal boundary is recorded at 1,800").toMatch(
    /"start": 0,\s*"end": 1800/u,
  );
  expect(parameters, "the recorded middle contribution is 1,800..2,300").toMatch(
    /"start": 1800,\s*"end": 2300/u,
  );
  expect(parameters, "the last contribution closes the 2,900 bp product").toMatch(
    /"start": 2300,\s*"end": 2900/u,
  );
}

/** Save, close, reopen, and compare every capture. */
async function saveAndReopen(page: Page, app: ElectronApplication, root: string): Promise<void> {
  const before = await captureDocument(page);
  expect(before.residues).toBe(MULTI_PRODUCT_RESIDUES);
  const saved = path.join(root, "gibson-linear-multi-part.sdna");
  await saveAs(page, app, saved);
  await page.getByRole("button", { name: `Close ${MULTI_PRODUCT_NAME}` }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(3);
  await openThroughSeam(page, app, saved, 4);
  await activateDocument(page, MULTI_PRODUCT_NAME);

  const after = await captureDocument(page);
  expect(after.residues, "reopen keeps the exact residues").toBe(MULTI_PRODUCT_RESIDUES);
  expect(after.facts).toEqual(before.facts);
  expect(after.features).toEqual(before.features);
  expect(after.primers).toEqual(before.primers);
  expect(after.history).toEqual(before.history);
  expect(after.facts.topology).toBe("linear");
}

test("a three-part linear assembly keeps the declared order, middle tails and two internal junctions, then saves and reopens", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeMultiFixtures(root);
  const { app, page } = await launchApp(root);
  try {
    await openSources(page, app, fixtures);
    const dialog = await openGibsonAssembly(page, "Insert Multiple Fragments…");
    await declareLinearDirectVector(dialog);
    const lengths = await configureRowsAndDesign(page, dialog);
    await expectProduct(dialog);
    await createAndInspect(page, dialog, lengths);
    await saveAndReopen(page, app, root);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});
