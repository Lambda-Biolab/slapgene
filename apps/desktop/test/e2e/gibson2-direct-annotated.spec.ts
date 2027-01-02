/**
 * Independent acceptance E2E: a direct, pre-overlapped insert that carries
 * source annotations.
 *
 * The vector and insert share their 40-base terminal arms exactly, so no PCR
 * preparation is needed: `Use directly as the Fragment` is the correct mode.
 * The acceptance review records that this documented path refuses with
 * `assembly.gibson.provenance-unsupported` because a direct insert's kept
 * length is not published; the product itself is correct.
 *
 * Every assertion after the create click is the contract that must hold once
 * the science publishes kept/trimmed contribution spans and the dialog remaps
 * valid source features. At the reviewed base those assertions are
 * expected-to-flip red; the observed refusal is recorded as an annotation and
 * carried into the failure message, never asserted as the desired result.
 */
import { expect, test, type Locator } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";

import {
  DIRECT_INSERT_FEATURES,
  DIRECT_INSERT_NAME,
  DIRECT_PRODUCT_LENGTH,
  DIRECT_PRODUCT_NAME,
  DIRECT_PRODUCT_RESIDUES,
  DIRECT_VECTOR_FEATURES,
  DIRECT_VECTOR_LENGTH,
  DIRECT_VECTOR_NAME,
  INS_CORE_PRODUCT_SPAN,
  VEC_MARK_PRODUCT_SPAN,
  fixtureConflicts,
  grouped,
  spanText,
  writeDirectFixtures,
} from "../fixtures/gibson2/fixtures";
import {
  activateDocument,
  captureDocument,
  closeAndCleanup,
  createWorkspaceRoot,
  facts,
  launchApp,
  openGibsonAssembly,
  openThroughSeam,
  openView,
  optionValueFor,
  renderedSequence,
  saveAs,
  selectHistoryNode,
  CAPTURE_DIR,
} from "../fixtures/gibson2/harness";

test.describe.configure({ timeout: 240_000 });

test.beforeAll(() => {
  expect(fixtureConflicts()).toEqual([]);
});

/**
 * Click Assemble and wait for the dialog to close (created) or stay open with a
 * named refusal. The created summary is the shell's status line, because the
 * dialog closes on success so the created product is the visible document.
 * The caller asserts which outcome the contract requires.
 */
async function assembleAttempt(
  dialog: Locator,
): Promise<{ readonly outcome: "created" | "refused"; readonly text: string }> {
  const page = dialog.page();
  await dialog.getByTestId("assembly-product-create").click();
  await expect
    .poll(
      async () =>
        (await dialog.count()) === 0 ||
        (await dialog.getByTestId("assembly-create-error").count()) > 0,
      { timeout: 60_000 },
    )
    .toBe(true);
  if ((await dialog.getByTestId("assembly-create-error").count()) === 1) {
    return {
      outcome: "refused",
      text: ((await dialog.getByTestId("assembly-create-error").textContent()) ?? "").trim(),
    };
  }
  const status = page.getByTestId("status-message");
  await expect(status).toContainText("Created");
  return { outcome: "created", text: ((await status.textContent()) ?? "").trim() };
}

test("an annotated direct fragment assembles, remaps its features and survives save and reopen", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeDirectFixtures(root);
  const { app, page } = await launchApp(root);
  try {
    await openThroughSeam(page, app, fixtures.vector, 1);
    await openThroughSeam(page, app, fixtures.insert, 2);
    await activateDocument(page, DIRECT_VECTOR_NAME);

    const dialog = await openGibsonAssembly(page);

    // A linear vector with whole-molecule preparation takes the direct path.
    await expect(dialog.getByTestId("assembly-gibson-direct-refusal")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-vector-preview-canvas")).toHaveAttribute(
      "data-planned-length",
      String(DIRECT_VECTOR_LENGTH),
    );

    await dialog.getByTestId("assembly-tab-fragments").click();
    // Add Document offers the first unused open document, the insert.
    await dialog.getByTestId("assembly-add-document").click();
    await expect(dialog.getByTestId("assembly-row-0")).toBeVisible();
    const insertValue = await optionValueFor(dialog, "assembly-row-source-0", DIRECT_INSERT_NAME);
    await dialog.getByTestId("assembly-row-source-0").selectOption(insertValue);
    await expect(dialog.getByTestId("assembly-row-direct-0")).toBeChecked();

    // The science product is right at the base: the defect is provenance, so
    // these assertions are hard and independent of the expected flip.
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product", {
      timeout: 60_000,
    });
    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText(
      `${grouped(DIRECT_PRODUCT_LENGTH)} bp`,
    );
    await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
    await expect(dialog.getByTestId("assembly-product-sequence")).toHaveText(
      DIRECT_PRODUCT_RESIDUES.slice(0, 120),
    );
    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    const create = dialog.getByTestId("assembly-product-create");
    const enabled = await create.isEnabled();
    const blockedTitle = (await create.getAttribute("title")) ?? "";
    test.info().annotations.push({
      type: enabled ? "create-enabled" : "observed-blocked",
      description: enabled ? "Assemble is enabled" : blockedTitle,
    });
    if (!enabled) {
      mkdirSync(CAPTURE_DIR, { recursive: true });
      await page.screenshot({
        path: path.join(CAPTURE_DIR, "expected-red-annotated-direct-blocked.png"),
      });
    }
    expect
      .soft(
        enabled,
        `an annotated direct insert with 40-base terminal homology must be assemblable; the Assemble button was disabled with: ${blockedTitle}`,
      )
      .toBe(true);
    if (!enabled) return;

    const attempt = await assembleAttempt(dialog);
    test.info().annotations.push({
      type: attempt.outcome === "refused" ? "observed-refusal" : "created",
      description: attempt.text,
    });
    if (attempt.outcome === "refused") {
      mkdirSync(CAPTURE_DIR, { recursive: true });
      await page.screenshot({
        path: path.join(CAPTURE_DIR, "expected-red-annotated-direct-refusal.png"),
      });
    }
    expect
      .soft(
        attempt.outcome,
        `an annotated direct insert with 40-base terminal homology must assemble; observed refusal: ${attempt.text}`,
      )
      .toBe("created");
    if (attempt.outcome === "refused") return;

    await expect(page.getByTestId("status-message")).toContainText(DIRECT_PRODUCT_NAME);
    // The wizard closes itself; the created product is the visible document.
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(3);

    // ------------------------------------------------------------- Product
    await activateDocument(page, DIRECT_PRODUCT_NAME);
    const created = await facts(page);
    expect
      .soft(created.length, "the product keeps the planned 2,520 bp")
      .toBe(`${String(DIRECT_PRODUCT_LENGTH)} bp`);
    expect.soft(created.topology, "the product closes the circle").toBe("circular");
    expect
      .soft(
        created.features,
        `only the two placeable source features survive (${DIRECT_VECTOR_FEATURES.map((feature) => feature.label).join(", ")} and ${DIRECT_INSERT_FEATURES.filter(
          (feature) => feature.label === "INS_CORE",
        )
          .map((feature) => feature.label)
          .join(", ")}); the trimmed-arm feature is excluded, not remapped`,
      )
      .toBe("2");
    expect.soft(created.primers, "a direct insert has no designed primer pair").toBe("0");
    expect.soft(created.history, "one GIBSON ASSEMBLY node records the join").toBe("1");

    await openView(page, "Sequence");
    expect
      .soft(await renderedSequence(page), "the product residues are the oracle")
      .toBe(DIRECT_PRODUCT_RESIDUES);

    await openView(page, "Features");
    const featureRows = page.getByTestId("features-table").getByTestId("features-table-row");
    await expect(featureRows).toHaveCount(2);
    await expect(featureRows.filter({ hasText: DIRECT_VECTOR_FEATURES[0]!.label })).toHaveCount(1);
    await expect(
      featureRows
        .filter({ hasText: DIRECT_VECTOR_FEATURES[0]!.label })
        .getByTestId("feature-location"),
    ).toHaveText(spanText(VEC_MARK_PRODUCT_SPAN));
    await expect(featureRows.filter({ hasText: "INS_CORE" })).toHaveCount(1);
    await expect(
      featureRows.filter({ hasText: "INS_CORE" }).getByTestId("feature-location"),
    ).toHaveText(spanText(INS_CORE_PRODUCT_SPAN));
    await expect(
      featureRows.filter({ hasText: "INS_TRIMMED_END" }),
      "a feature wholly inside a consumed homology arm must not be projected onto the product",
    ).toHaveCount(0);

    await openView(page, "Primers");
    await expect(page.getByTestId("primers-table").getByTestId("primers-table-row")).toHaveCount(0);

    // Provenance: the join records both stable source identities.
    await openView(page, "History");
    const labels = await page.getByTestId("history-label").allTextContents();
    expect.soft(labels, "the product has exactly one History node").toHaveLength(1);
    expect.soft(labels[0] ?? "", "the node names the Gibson join").toContain("GIBSON ASSEMBLY");
    await selectHistoryNode(page, /GIBSON ASSEMBLY/u);
    const inputs = page.getByTestId("inspector-history-inputs").locator("li");
    await expect(inputs).toHaveCount(2);
    const inputText = (await inputs.allTextContents()).join(" ");
    expect.soft(inputText, "the vector is a recorded source").toContain(DIRECT_VECTOR_NAME);
    expect.soft(inputText, "the insert is a recorded source").toContain(DIRECT_INSERT_NAME);

    // ------------------------------------------------------- Save and reopen
    await openView(page, "Sequence");
    const before = await captureDocument(page);
    expect
      .soft(before.residues, "the saved residues are the oracle product")
      .toBe(DIRECT_PRODUCT_RESIDUES);
    const saved = `${root}/annotated-direct-product.sdna`;
    await saveAs(page, app, saved);
    await page.getByRole("button", { name: `Close ${DIRECT_PRODUCT_NAME}` }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await openThroughSeam(page, app, saved, 3);
    await activateDocument(page, DIRECT_PRODUCT_NAME);
    const after = await captureDocument(page);
    expect.soft(after.residues, "reopen keeps the residues").toBe(before.residues);
    expect.soft(after.facts, "reopen keeps the document facts").toEqual(before.facts);
    expect.soft(after.features, "reopen keeps the remapped features").toEqual(before.features);
    expect.soft(after.primers, "reopen keeps the primer set").toEqual(before.primers);
    expect.soft(after.history, "reopen keeps the History node").toEqual(before.history);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});
