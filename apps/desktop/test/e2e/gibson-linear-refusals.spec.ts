/**
 * Independent Electron acceptance: LINEAR Gibson refusals.
 *
 * Each test drives one named refusal through the real wizard. Every scenario
 * declares a Linear product first, so the refusal belongs to the declared
 * topology and not to the legacy "Circular products only" checkbox.
 *
 * Named refusals covered:
 *  - no terminal homology;
 *  - insufficient terminal homology (25 bp against a 40 bp minimum);
 *  - incompatible orientation, and the product after reversing the row;
 *  - an unprepared circular source used as a terminal row;
 *  - ambiguous terminal homology (two unranked linear products);
 *  - an ambiguous PCR annealing site;
 *  - invalid edited PCR binding, with the attempted text and the retained
 *    read-only last-valid pair on screen until the designed sequence returns;
 *  - stale primers after a source-region change, with the explicit stale notice
 *    and the retained read-only last-valid pair.
 */
import { expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";

import {
  AMBIGUOUS_INSERT_NAME,
  AMBIGUOUS_SPAN,
  AMBIG_HOMOLOGY_INSERT_NAME,
  AMBIG_HOMOLOGY_VECTOR_NAME,
  CIRCULAR_ROW_NAME,
  HOMOLOGY_LENGTH,
  INSUFFICIENT_INSERT_NAME,
  INSUFFICIENT_VECTOR_NAME,
  INSERT_NAME,
  NO_HOMOLOGY_INSERT_NAME,
  NO_HOMOLOGY_VECTOR_NAME,
  ORIENTATION_INSERT_NAME,
  ORIENTATION_VECTOR_NAME,
  VECTOR_LENGTH,
  VECTOR_NAME,
  WINDOW_FEATURE,
  fixtureConflicts,
  writeRefusalFixtures,
  writeTwoPartFixtures,
} from "../fixtures/gibson-linear/experiment";
import {
  activateDocument,
  assemblyMessages,
  choosePrimers,
  chooseRowSource,
  chooseTopology,
  closeAndCleanup,
  createWorkspaceRoot,
  expectAssembleDisabled,
  expectDirectLinearVector,
  launchApp,
  openGibsonAssembly,
  openThroughSeam,
  readiness,
  settleReadiness,
  showRow,
  waitForScience,
} from "../fixtures/gibson-linear/harness";

test.describe.configure({ timeout: 360_000 });

test.beforeAll(() => {
  expect(fixtureConflicts()).toEqual([]);
});

/** Open one direct whole-molecule row and settle the contract's answer. */
async function settleDirectPair(
  page: Page,
  app: ElectronApplication,
  fixtures: { readonly vector: string; readonly insert: string },
  vectorName: string,
  insertName: string,
): Promise<{ readonly dialog: Locator; readonly messages: string }> {
  await openThroughSeam(page, app, fixtures.vector, 1);
  await openThroughSeam(page, app, fixtures.insert, 2);
  await activateDocument(page, vectorName);
  const dialog = await openGibsonAssembly(page);
  await chooseTopology(dialog, "linear");
  await dialog.getByTestId("assembly-tab-fragments").click();
  await chooseRowSource(dialog, 0, insertName);
  await expect(dialog.getByTestId("assembly-row-template-0")).not.toBeChecked();
  await dialog.getByTestId("assembly-tab-product").click();
  await settleReadiness(dialog);
  return { dialog, messages: await assemblyMessages(dialog) };
}

test("refuses a linear assembly with no terminal homology", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeRefusalFixtures(root);
  const { app, page } = await launchApp(root);
  try {
    const { dialog, messages } = await settleDirectPair(
      page,
      app,
      { vector: fixtures.vector, insert: fixtures.insert },
      NO_HOMOLOGY_VECTOR_NAME,
      NO_HOMOLOGY_INSERT_NAME,
    );
    expect(messages, "the refusal names the missing homology").toMatch(
      /no[ -]?product|homology|overlap/iu,
    );
    await expectAssembleDisabled(dialog);
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveCount(0);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

test("refuses terminal homology below the chosen 40 bp minimum", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeRefusalFixtures(root);
  const { app, page } = await launchApp(root);
  try {
    const { dialog, messages } = await settleDirectPair(
      page,
      app,
      { vector: fixtures.insufficientVector, insert: fixtures.insufficientInsert },
      INSUFFICIENT_VECTOR_NAME,
      INSUFFICIENT_INSERT_NAME,
    );
    // The fixture shares exactly 25 bp; raise the minimum to 40 to make it
    // insufficient, as a user would.
    await dialog.getByTestId("assembly-overlap").fill(String(HOMOLOGY_LENGTH));
    await settleReadiness(dialog);
    const after = await assemblyMessages(dialog);
    expect(`${messages} ${after}`).toMatch(/no[ -]?product|insufficient|overlap|homology/iu);
    await expectAssembleDisabled(dialog);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

test("refuses an incompatible orientation and assembles after reversing the row", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeRefusalFixtures(root);
  const { app, page } = await launchApp(root);
  try {
    await openThroughSeam(page, app, fixtures.orientationVector, 1);
    await openThroughSeam(page, app, fixtures.orientationInsert, 2);
    await activateDocument(page, ORIENTATION_VECTOR_NAME);
    const dialog = await openGibsonAssembly(page);
    await chooseTopology(dialog, "linear");
    await dialog.getByTestId("assembly-tab-fragments").click();
    await chooseRowSource(dialog, 0, ORIENTATION_INSERT_NAME);
    await dialog.getByTestId("assembly-tab-product").click();
    await settleReadiness(dialog);
    const refused = await assemblyMessages(dialog);
    expect(refused, "the forward placement cannot be expressed as declared").toMatch(
      /reverse strand|not-declarable|no[ -]?product|homology|overlap/iu,
    );
    await expectAssembleDisabled(dialog);

    // Reverse-complementing the row makes its 5' end the vector's 3' arm.
    await showRow(dialog, 0);
    await dialog.getByTestId("assembly-row-reverse-0").click();
    await dialog.getByTestId("assembly-tab-product").click();
    const science = await waitForScience(dialog);
    expect(science.outcome, `the reversed row must assemble: ${science.text}`).toBe("product");
    // The plan already applied the row's orientation, so the science places the
    // oriented draft forward. The measurable proof is the trimmed length:
    // 800 + 600 - 40.
    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText("1,360 bp");
    await expect(dialog.getByTestId("assembly-product-composition-0")).toContainText(
      "GLIN_ORI_VEC_ann (forward) then GLIN_ORI_INS_ann (forward)",
    );
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

test("refuses an unprepared circular source as a terminal row of a linear product", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeRefusalFixtures(root);
  const { app, page } = await launchApp(root);
  try {
    await openThroughSeam(page, app, fixtures.vector, 1);
    await openThroughSeam(page, app, fixtures.circularRow, 2);
    await activateDocument(page, NO_HOMOLOGY_VECTOR_NAME);
    const dialog = await openGibsonAssembly(page);
    await chooseTopology(dialog, "linear");
    await dialog.getByTestId("assembly-tab-fragments").click();
    await chooseRowSource(dialog, 0, CIRCULAR_ROW_NAME);
    await dialog.getByTestId("assembly-tab-product").click();
    await settleReadiness(dialog);
    const messages = await assemblyMessages(dialog);
    const observation = await readiness(dialog);
    expect(
      messages,
      "a circular molecule is not a free end without an explicit preparation",
    ).toMatch(/circular/iu);
    expect(observation.code, "the wizard names the circular row before the science is asked").toBe(
      "assembly.wizard.circular-terminal-row",
    );
    expect(messages).toContain("not a free end");
    // The block is shown on the step that owns it, so the cell must not append
    // a navigation sentence to another step. The previous generic /open/ match
    // was satisfied by that appended sentence, not by a preparation sentence.
    expect(messages).not.toContain("Open the Product step");
    await expectAssembleDisabled(dialog);
    // The readiness error names the row's real preparation control and the
    // remedy moves focus there instead of only switching tabs.
    await expect(dialog.getByTestId("assembly-readiness-product")).toHaveAttribute(
      "data-phase",
      "error",
    );
    const remedy = dialog.getByTestId("assembly-readiness-product-action");
    await expect(remedy).toHaveText("Prepare the fragment row");
    await expect(remedy).toHaveAttribute("data-remedy-target", "action");
    await remedy.click();
    await expect(dialog.getByTestId("assembly-tab-fragments")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-row-template-0")).toBeFocused();
    await expect(dialog.getByTestId("assembly-product-create")).toBeDisabled();
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

test("surfaces ambiguous terminal homology as two unranked linear products and requires a choice", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeRefusalFixtures(root);
  const { app, page } = await launchApp(root);
  try {
    await openThroughSeam(page, app, fixtures.ambiguousHomologyVector, 1);
    await openThroughSeam(page, app, fixtures.ambiguousHomologyInsert, 2);
    await activateDocument(page, AMBIG_HOMOLOGY_VECTOR_NAME);
    const dialog = await openGibsonAssembly(page);
    await chooseTopology(dialog, "linear");
    await dialog.getByTestId("assembly-tab-fragments").click();
    await chooseRowSource(dialog, 0, AMBIG_HOMOLOGY_INSERT_NAME);
    await dialog.getByTestId("assembly-tab-product").click();
    const science = await waitForScience(dialog);
    test.info().annotations.push({ type: "ambiguous-homology", description: science.text });
    expect(science.outcome, "two reciprocal joins are both valid").toBe("product");
    // The default minimum is 20 bp, which also admits a 20 bp overlap; raise it
    // to 40 so the only ambiguity is the intended 40/60 choice.
    await dialog.getByTestId("assembly-overlap").fill("40");
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("2 products");
    await expect(dialog.getByTestId("assembly-products-summary")).toHaveClass(/visually-hidden/u);
    await expect(dialog.getByTestId("assembly-products-summary")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-choice-required")).toBeVisible();
    // Both candidates are the same two parts joined at a 40 bp or a 60 bp
    // overlap; neither is ranked, and no circle exists.
    const lengths = [
      await dialog.getByTestId("assembly-product-length-0").textContent(),
      await dialog.getByTestId("assembly-product-length-1").textContent(),
    ].sort();
    expect(lengths).toEqual(["1,300 bp", "1,320 bp"]);
    await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("linear");
    await expect(dialog.getByTestId("assembly-product-topology-1")).toHaveText("linear");
    await expect(dialog.getByTestId("assembly-product-topology-2")).toHaveCount(0);
    await expectAssembleDisabled(dialog);
    await expect(dialog.getByTestId("assembly-product-choice-required")).toContainText(
      "nothing is selected by default",
    );
    // Choosing one is the user's ambiguity resolution.
    await dialog.getByTestId("assembly-product-select-1").check();
    await expect(dialog.getByTestId("assembly-product-create")).toBeEnabled();
    expect((await readiness(dialog)).phase).toBe("ready");
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

test("discards a stale junction selection when the chosen candidate changes", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeRefusalFixtures(root);
  const { app, page } = await launchApp(root);
  try {
    await openThroughSeam(page, app, fixtures.ambiguousHomologyVector, 1);
    await openThroughSeam(page, app, fixtures.ambiguousHomologyInsert, 2);
    await activateDocument(page, AMBIG_HOMOLOGY_VECTOR_NAME);
    const dialog = await openGibsonAssembly(page);
    await chooseTopology(dialog, "linear");
    await dialog.getByTestId("assembly-tab-fragments").click();
    await chooseRowSource(dialog, 0, AMBIG_HOMOLOGY_INSERT_NAME);
    await dialog.getByTestId("assembly-tab-product").click();
    const science = await waitForScience(dialog);
    test.info().annotations.push({ type: "ambiguous-homology", description: science.text });
    expect(science.outcome, "two reciprocal joins are both valid").toBe("product");
    await dialog.getByTestId("assembly-overlap").fill("40");
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("2 products");

    // Choose the first candidate: the junction overview lists its join and no
    // detail is open yet.
    await dialog.getByTestId("assembly-product-select-0").check();
    await expect(dialog.getByTestId("assembly-junction-0")).toBeVisible();
    await expect(dialog.getByTestId("assembly-junction-detail")).toHaveCount(0);

    // A schematic marker is a native control that opens that join's detail in
    // place; Back returns to the overview and restores focus to the very
    // marker that opened it.
    await dialog.locator('[data-testid^="assembly-schematic-join-"]').first().click();
    await expect(dialog.getByTestId("assembly-junction-detail")).toBeVisible();
    await dialog.getByTestId("assembly-junction-back").click();
    await expect(dialog.getByTestId("assembly-junction-detail")).toHaveCount(0);
    await expect(dialog.locator('[data-testid^="assembly-schematic-join-"]').first()).toBeFocused();

    // Open the detail from the summary row's button and focus it on the
    // Sequence view, then choose the other candidate. The replacement product
    // reuses the same local junction id, but the stale selected join is
    // discarded: the detail closes and the overview returns with nothing
    // selected. The keyed focus request is discarded with it (CU08), so no
    // stale junction marker or current-junction highlight survives the switch.
    await dialog.getByTestId("assembly-junction-select-0").click();
    await expect(dialog.getByTestId("assembly-junction-detail")).toBeVisible();
    await expect(dialog.getByTestId("assembly-junction-detail")).toHaveAttribute(
      "data-junction-view",
      "product-sequence",
    );
    await dialog.getByTestId("assembly-junction-view-join-evidence").click();
    await expect(dialog.getByTestId("assembly-junction-detail")).toHaveAttribute(
      "data-junction-view",
      "join-evidence",
    );
    const evidenceRoot = dialog.getByTestId("assembly-junction-join-evidence");
    await expect(evidenceRoot).toHaveAttribute("data-evidence-kind", "homology");
    await expect(evidenceRoot).toHaveAttribute("data-compatible", "true");
    const firstEvidenceSummary = (
      await dialog.getByTestId("assembly-junction-join-evidence-summary").innerText()
    ).trim();
    expect(firstEvidenceSummary).toMatch(/^\d+ bp shared · Tm \d+ °C$/u);
    const focusButton = dialog.getByTestId("assembly-junction-focus-sequence");
    await expect(focusButton).toBeEnabled();
    await focusButton.click();
    await expect(dialog.getByTestId("assembly-product-inspector-sequence")).toBeVisible();
    await expect(dialog.getByTestId("assembly-junction-detail")).toHaveAttribute(
      "data-junction-view",
      "join-evidence",
    );
    await dialog.getByTestId("assembly-product-select-1").check();
    await expect(dialog.getByTestId("assembly-junction-detail")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-junction-0")).toBeVisible();
    await expect(dialog.getByTestId("assembly-junction-0")).toHaveAttribute(
      "data-selected",
      "false",
    );
    await expect(dialog.getByTestId("assembly-junction-select-0")).not.toHaveAttribute(
      "aria-current",
      "true",
    );
    // The replaced candidate's junction leaves nothing behind: the Sequence
    // view draws no junction marker and the Map tab no current-junction
    // highlight.
    await expect(dialog.getByTestId("assembly-product-inspector-residues")).toHaveAttribute(
      "data-marker-count",
      "0",
    );
    await dialog.getByTestId("assembly-product-inspector-tab-map").click();
    await expect(dialog.locator(".assembly-product-preview__current-junction")).toHaveCount(0);

    // Reopening the detail for the new candidate starts on Product sequence:
    // the previous candidate's Join evidence mode and facts are not carried
    // over even though the local junction id is reused.
    await dialog.getByTestId("assembly-junction-select-0").click();
    const replacementDetail = dialog.getByTestId("assembly-junction-detail");
    await expect(replacementDetail).toHaveAttribute("data-junction-view", "product-sequence");
    await expect(dialog.getByTestId("assembly-junction-join-evidence")).toHaveCount(0);
    await dialog.getByTestId("assembly-junction-view-join-evidence").click();
    await expect(replacementDetail).toHaveAttribute("data-junction-view", "join-evidence");
    const replacementSummary = (
      await dialog.getByTestId("assembly-junction-join-evidence-summary").innerText()
    ).trim();
    expect(replacementSummary).toMatch(/^\d+ bp shared · Tm \d+ °C$/u);
    expect(replacementSummary).not.toBe(firstEvidenceSummary);
    await expect(dialog.getByTestId("assembly-junction-join-evidence")).toHaveAttribute(
      "data-evidence-kind",
      "homology",
    );
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

test("refuses an ambiguous PCR annealing site on the declared linear topology", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeRefusalFixtures(root);
  const twoPart = writeTwoPartFixtures(root);
  const { app, page } = await launchApp(root);
  try {
    await openThroughSeam(page, app, twoPart.vector, 1);
    await openThroughSeam(page, app, fixtures.ambiguousInsert, 2);
    await activateDocument(page, VECTOR_NAME);
    const dialog = await openGibsonAssembly(page);
    await chooseTopology(dialog, "linear");
    await dialog.getByTestId("assembly-tab-vector").click();
    await expectDirectLinearVector(dialog, { name: VECTOR_NAME, length: VECTOR_LENGTH });
    await dialog.getByTestId("assembly-tab-fragments").click();
    await chooseRowSource(dialog, 0, AMBIGUOUS_INSERT_NAME);
    await showRow(dialog, 0);
    const workspace = dialog.getByTestId("assembly-fragment-workspace");
    await expect(workspace).toHaveAttribute("data-document-id", /.+/u);
    await workspace.getByText("AMB_REGION", { exact: true }).first().click();
    await expect(dialog.getByTestId("assembly-row-region-0")).toHaveValue("selection");
    await expect(workspace).toHaveAttribute(
      "data-selected-text",
      `residues ${String(AMBIGUOUS_SPAN.start + 1)}\u2013${String(AMBIGUOUS_SPAN.end)}`,
    );
    await dialog.getByTestId("assembly-row-template-0").check();
    const outcome = await choosePrimers(page, dialog);
    test.info().annotations.push({ type: "ambiguous-pcr", description: JSON.stringify(outcome) });
    expect(outcome.ok, "the repeated annealing site must be refused").toBe(false);
    if (outcome.ok) return;
    // The named refusal: one primer anneals twice, so no unique PCR product.
    expect(outcome.code).toBe("science.gibson-pcr.primer-not-unique");
    expect(outcome.text).toMatch(/anneals at 2 sites|not-unique|one specific product/iu);
    await expectAssembleDisabled(dialog);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

test("refuses an edited PCR primer that no longer binds, and restores the designed pair", async () => {
  const root = createWorkspaceRoot();
  const twoPart = writeTwoPartFixtures(root);
  const { app, page } = await launchApp(root);
  try {
    await openThroughSeam(page, app, twoPart.vector, 1);
    await openThroughSeam(page, app, twoPart.insert, 2);
    await activateDocument(page, VECTOR_NAME);
    const dialog = await openGibsonAssembly(page);
    await chooseTopology(dialog, "linear");
    await dialog.getByTestId("assembly-tab-vector").click();
    await expectDirectLinearVector(dialog, { name: VECTOR_NAME, length: VECTOR_LENGTH });
    await dialog.getByTestId("assembly-tab-fragments").click();
    await chooseRowSource(dialog, 0, INSERT_NAME);
    await showRow(dialog, 0);
    const workspace = dialog.getByTestId("assembly-fragment-workspace");
    await workspace.getByText(WINDOW_FEATURE, { exact: true }).first().click();
    await expect(dialog.getByTestId("assembly-row-region-0")).toHaveValue("selection");
    await dialog.getByTestId("assembly-row-template-0").check();
    const designed = await choosePrimers(page, dialog);
    expect(designed.ok, designed.ok ? "" : `${designed.code}: ${designed.text}`).toBe(true);
    if (!designed.ok) return;

    await showRow(dialog, 0);
    const sequence = await dialog.getByTestId("assembly-primer-sequence-0").inputValue();
    // Break the 3' annealing end: the science must refuse by name.
    const attempted = `${sequence.slice(0, -4)}AAAA`;
    await dialog.getByTestId("assembly-primer-sequence-0").fill(attempted);
    await expect(dialog.getByTestId("assembly-primer-edit-error-0")).toContainText("science.pcr.");
    await expect(dialog.getByTestId("assembly-row-amplicon-0")).toHaveCount(0);
    // GP7: the attempted edit stays in the live field, and the previously valid
    // pair is retained read-only beside it. A refusal is not a silent revert,
    // and the retained copy is display-only: it cannot be edited or assembled.
    const refusedField = dialog.getByTestId("assembly-primer-sequence-0");
    await expect(refusedField).toBeEditable();
    expect(await refusedField.inputValue()).toBe(attempted);
    const retained = dialog.getByTestId("assembly-primer-0-last-valid");
    await expect(retained).toBeVisible();
    await expect(retained).toContainText("Last valid design");
    const retainedSequence = retained.getByTestId("0-last-valid-assembly-primer-sequence-0");
    await expect(retainedSequence).toHaveValue(sequence);
    await expect(retainedSequence).not.toBeEditable();
    await expect(retained.getByTestId("assembly-primer-0-last-valid-amplicon")).toContainText(
      "840 bp",
    );
    // A refused edit is not a stale design: no stale notice is borrowed for it.
    await expect(dialog.getByTestId("assembly-primer-0-stale")).toHaveCount(0);
    await dialog.getByTestId("assembly-tab-product").click();
    const blocked = await settleReadiness(dialog);
    expect(blocked?.phase).not.toBe("ready");
    await expectAssembleDisabled(dialog);

    // Restoring the designed sequence restores the pair and the answer, and the
    // retained read-only block is no longer shown.
    await showRow(dialog, 0);
    await dialog.getByTestId("assembly-primer-sequence-0").fill(sequence);
    await expect(dialog.getByTestId("assembly-primer-edit-error-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-row-amplicon-0")).toContainText("840 bp");
    await expect(dialog.getByTestId("assembly-primer-0-last-valid")).toHaveCount(0);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

test("clears designed primers and blocks on a source-region change, naming the redesign", async () => {
  const root = createWorkspaceRoot();
  const twoPart = writeTwoPartFixtures(root);
  const { app, page } = await launchApp(root);
  try {
    await openThroughSeam(page, app, twoPart.vector, 1);
    await openThroughSeam(page, app, twoPart.insert, 2);
    await activateDocument(page, VECTOR_NAME);
    const dialog = await openGibsonAssembly(page);
    await chooseTopology(dialog, "linear");
    await dialog.getByTestId("assembly-tab-vector").click();
    await expectDirectLinearVector(dialog, { name: VECTOR_NAME, length: VECTOR_LENGTH });
    await dialog.getByTestId("assembly-tab-fragments").click();
    await chooseRowSource(dialog, 0, INSERT_NAME);
    await showRow(dialog, 0);
    const workspace = dialog.getByTestId("assembly-fragment-workspace");
    await workspace.getByText(WINDOW_FEATURE, { exact: true }).first().click();
    await dialog.getByTestId("assembly-row-template-0").check();
    const designed = await choosePrimers(page, dialog);
    expect(designed.ok, designed.ok ? "" : `${designed.code}: ${designed.text}`).toBe(true);
    if (!designed.ok) return;
    // The pair summary lives on the Fragments step; the primer dialog returned
    // to Product.
    await showRow(dialog, 0);
    // D10: the secondary pair summary lives inside preparation details.
    await dialog.getByTestId("assembly-row-details-summary-0").click();
    await expect(dialog.getByTestId("assembly-row-primers-summary-0")).toBeVisible();
    const designedSequence = await dialog.getByTestId("assembly-primer-sequence-0").inputValue();

    // Change the selected region: the pair measured on the old region is
    // stale. The whole-molecule choice is the second real region in the same
    // source document.
    await dialog.getByTestId("assembly-row-region-0").selectOption("whole");
    await expect(dialog.getByTestId("assembly-row-region-0")).toHaveValue("whole");
    await expect
      .poll(async () => dialog.getByTestId("assembly-row-primers-summary-0").count(), {
        timeout: 30_000,
      })
      .toBe(0);
    await expect(dialog.getByTestId("assembly-primer-sequence-0")).toHaveCount(0);
    // GP7 retained state: the row names the change as a stale design and keeps
    // the old pair read-only. The retained copy is display-only, so it cannot
    // stand in for the pair the run would need.
    const stale = dialog.getByTestId("assembly-primer-0-stale");
    await expect(stale).toBeVisible();
    await expect(stale).toContainText("Stale design");
    await expect(stale).toContainText("assembly inputs changed");
    const lastValid = dialog.getByTestId("assembly-primer-0-last-valid");
    await expect(lastValid).toBeVisible();
    await expect(lastValid).toContainText("Last valid design");
    const retainedSequence = lastValid.getByTestId("0-last-valid-assembly-primer-sequence-0");
    await expect(retainedSequence).toHaveValue(designedSequence);
    await expect(retainedSequence).not.toBeEditable();
    // No live pair is mounted for the cleared row, so the retained block is the
    // only pair on screen and it offers no editable field.
    await expect(lastValid.getByTestId("assembly-primer-0-last-valid-amplicon")).toContainText(
      "840 bp",
    );
    await dialog.getByTestId("assembly-tab-product").click();
    const blocked = await settleReadiness(dialog);
    expect(blocked?.phase).not.toBe("ready");
    await expectAssembleDisabled(dialog);
    const messages = await assemblyMessages(dialog);
    expect(messages, "the dialog names why redesign is required").toMatch(
      /redesign|redesigning|stale|invalidat|region/iu,
    );
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});
