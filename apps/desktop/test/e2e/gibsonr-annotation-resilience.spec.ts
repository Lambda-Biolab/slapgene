/**
 * Independent acceptance E2E for annotation resilience across a Gibson join.
 *
 * Two molecules with 40-base terminal homology assemble one circular product.
 * In the first case a large, KanR-like CDS and a second large annotation each
 * cross one edge of the insert's retained window: the contract is that their
 * surviving pieces are carried as partial annotations at the clipped product
 * spans, the product map is still shown, readiness is the single `ready`
 * status, creation is allowed, and save/reopen keeps the same residues,
 * features, qualifiers and History.
 *
 * The reviewed base refuses the whole create projection with
 * `assembly.gibson.feature-partial`, because `annotation-remap.ts` still maps
 * under core's `refuse` policy and reports the crossing by name. Every
 * assertion after the product answer is the contract that must hold once the
 * remap clips; the observed refusal is recorded as an annotation and carried
 * into the failure message, never asserted as the desired result.
 *
 * The second case uses the same vector and an insert whose non-window
 * annotations lie wholly inside the trimmed flanks. They must be excluded
 * without blocking creation (that path already passes at the reviewed base).
 */
import { expect, test, type Locator, type Page } from "@playwright/test";
import path from "node:path";

import {
  AMP_SIGNAL_PRODUCT_SPAN,
  AMPLICON_SOURCE_TEXT,
  FLANK_PRODUCT_NAME,
  FLANK_PRODUCT_RESIDUES,
  HOMOLOGY_LENGTH,
  INSERT_CROSS_NAME,
  INSERT_FLANK_NAME,
  INS_CORE_PRODUCT_SPAN,
  KANR_PRODUCT_SPAN,
  PRODUCT_LENGTH,
  PRODUCT_NAME,
  PRODUCT_RESIDUES,
  VECTOR_CUT,
  VECTOR_NAME,
  VEC_MARK_PRODUCT_SPAN,
  fixtureConflicts,
  grouped,
  spanText,
  writeCrossingFixtures,
  writeExclusionFixtures,
} from "../fixtures/gibsonr/fixtures";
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
  openThroughSeam,
  openView,
  planDesignedSingleInsert,
  renderedSequence,
  saveAs,
  waitForScience,
} from "../fixtures/gibsonr/harness";

test.describe.configure({ timeout: 300_000 });

test.beforeAll(() => {
  expect(fixtureConflicts()).toEqual([]);
});

const CROSSING_PLAN = {
  vectorName: VECTOR_NAME,
  insertName: INSERT_CROSS_NAME,
  windowFeature: "INS_CORE",
  ampliconText: AMPLICON_SOURCE_TEXT,
  siteValue: `SmaI:${String(VECTOR_CUT)}`,
} as const;

const EXCLUSION_PLAN = {
  vectorName: VECTOR_NAME,
  insertName: INSERT_FLANK_NAME,
  windowFeature: "INS_CORE",
  ampliconText: AMPLICON_SOURCE_TEXT,
  siteValue: `SmaI:${String(VECTOR_CUT)}`,
} as const;

/** The canonical panel is the only readiness status the Product tab may show. */
async function expectSingleReadyStatus(dialog: Locator): Promise<void> {
  const canonical = dialog.locator('[aria-label="Assembly readiness"]');
  await expect(canonical).toHaveCount(1);
  await expect.soft(canonical).toHaveAttribute("data-phase", "ready");
  await expect
    .soft(canonical.getByTestId("assembly-readiness-product-phase"))
    .toContainText("Ready");
  const legacy = await dialog.getByTestId("assembly-product-readiness").count();
  const footerReason = await dialog.getByTestId("assembly-assemble-reason").count();
  expect
    .soft(
      legacy + footerReason,
      "the Product tab must show exactly one readiness status; the canonical Assembly readiness panel is it, and neither the legacy product-readiness line nor a footer reason may repeat a state",
    )
    .toBe(0);
}

/** The science answer: one circular product of the independently derived length. */
async function expectProductAnswer(dialog: Locator): Promise<void> {
  await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
  await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText(
    `${grouped(PRODUCT_LENGTH)} bp`,
  );
  await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("circular");
  await expect(dialog.getByTestId("assembly-product-composition-0")).toHaveText(
    `${VECTOR_NAME} (forward) then ${INSERT_CROSS_NAME} (forward)`,
  );
  await expect(dialog.getByTestId("assembly-product-sequence")).toHaveText(
    PRODUCT_RESIDUES.slice(0, 120),
  );
  for (const index of [0, 1]) {
    await expect(dialog.getByTestId(`assembly-junction-overlap-${String(index)}`)).toContainText(
      `${String(HOMOLOGY_LENGTH)} bp homology`,
    );
  }
  // Product contract: a sole candidate is selected without a radio.
  await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
    "data-selected",
    "true",
  );
  await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
  await expect(dialog.getByTestId("assembly-product-length")).toHaveText(
    `${grouped(PRODUCT_LENGTH)} bp · circular`,
  );
}

/** The created product: residues, exact/clipped features, qualifiers and History. */
async function expectCreatedCrossingAnnotations(page: Page): Promise<void> {
  const created = await facts(page);
  expect(created.length, "the product keeps the oracle length").toBe(`${PRODUCT_LENGTH} bp`);
  expect(created.topology, "the product closes the circle").toBe("circular");
  expect(created.revision, "creation starts a fresh revision").toBe("0");
  expect(created.features, "two clipped and two exact source features are carried").toBe("4");
  expect(created.primers, "the designed pair is carried as primers").toBe("2");
  expect(created.history, "one PCR root and one GIBSON node are recorded").toBe("2");

  await openView(page, "Sequence");
  expect(await renderedSequence(page), "the created residues are the oracle product").toBe(
    PRODUCT_RESIDUES,
  );

  await openView(page, "Features");
  const rows = page.getByTestId("features-table").getByTestId("features-table-row");
  await expect(rows).toHaveCount(4);
  await expect(featureRow(page, "VEC_MARK").getByTestId("feature-location")).toHaveText(
    spanText(VEC_MARK_PRODUCT_SPAN),
  );
  await expect(featureRow(page, "INS_CORE").getByTestId("feature-location")).toHaveText(
    spanText(INS_CORE_PRODUCT_SPAN),
  );

  // KANR is never dropped and never silently intact: it is present at the
  // clipped span, one surviving piece, with a partial qualification.
  const kanr = featureRow(page, "KANR");
  await expect(kanr, "KANR is never dropped").toHaveCount(1);
  await expect(
    kanr.getByTestId("feature-location"),
    "KANR keeps its surviving 300..1100 piece",
  ).toHaveText(spanText(KANR_PRODUCT_SPAN));
  expect
    .soft(await featureQualifierText(page, "KANR"), "KANR is marked partial")
    .toMatch(/partial/iu);

  const amp = featureRow(page, "AMP_SIGNAL");
  await expect(amp, "AMP_SIGNAL is never dropped").toHaveCount(1);
  await expect(
    amp.getByTestId("feature-location"),
    "AMP_SIGNAL keeps its surviving 900..1200 piece",
  ).toHaveText(spanText(AMP_SIGNAL_PRODUCT_SPAN));
  expect
    .soft(await featureQualifierText(page, "AMP_SIGNAL"), "AMP_SIGNAL is marked partial")
    .toMatch(/partial/iu);

  await openView(page, "Primers");
  await expect(page.getByTestId("primers-table").getByTestId("primers-table-row")).toHaveCount(2);

  await openView(page, "History");
  await expect(page.getByTestId("history-event-count")).toContainText("2 recorded events");
  const labels = await page.getByTestId("history-label").allTextContents();
  expect(labels.some((label) => /GIBSON ASSEMBLY/u.test(label))).toBe(true);
  expect(labels.some((label) => /PCR/u.test(label))).toBe(true);
  await expectHistoryPartialParameters(page);
}

/** The GIBSON event's parameters name the clipped annotations. */
async function expectHistoryPartialParameters(page: Page): Promise<void> {
  await openView(page, "History");
  const gibsonEvent = page
    .getByTestId("history-table")
    .getByTestId("history-event")
    .filter({ hasText: /GIBSON ASSEMBLY/u });
  await gibsonEvent.click();
  const parameters = (await page.getByTestId("inspector-history-parameters").textContent()) ?? "";
  expect(parameters, "the History parameters record the partial features").toContain(
    "partialFeatures",
  );
  expect(parameters, "the History parameters name KANR").toContain("KANR");
  expect(parameters, "the History parameters name AMP_SIGNAL").toContain("AMP_SIGNAL");
}

/** Click Assemble once the product is valid and report whether it created. */
async function attemptCrossingCreate(dialog: Locator): Promise<boolean> {
  const create = dialog.getByTestId("assembly-product-create");
  const enabled = await create.isEnabled();
  const blockedTitle = (await create.getAttribute("title")) ?? "";
  test.info().annotations.push({
    type: enabled ? "create-enabled" : "observed-blocked",
    description: enabled ? "Assemble is enabled" : blockedTitle,
  });
  expect
    .soft(
      enabled,
      `an annotation crossing the retained window must not block creation; Assemble was disabled with: ${blockedTitle}`,
    )
    .toBe(true);
  if (!enabled) return false;

  const attempt = await assembleAttempt(dialog);
  test.info().annotations.push({
    type: attempt.outcome === "refused" ? "observed-refusal" : "created",
    description: attempt.text,
  });
  expect
    .soft(
      attempt.outcome,
      `an annotation crossing the retained window must not block creation; observed refusal: ${attempt.text}`,
    )
    .toBe("created");
  return attempt.outcome === "created";
}

/** Readiness, map, create and the created document for the crossing case. */
async function createCrossingProduct(dialog: Locator, page: Page): Promise<boolean> {
  // Record the observed state first, so the red failure names it even when the
  // canonical panel is in its error phase.
  const readiness = dialog.locator('[aria-label="Assembly readiness"]');
  const phase = (await readiness.getAttribute("data-phase").catch(() => null)) ?? "absent";
  const code =
    (await dialog
      .getByTestId("assembly-readiness-product-code")
      .textContent()
      .catch(() => null)) ?? "";
  test.info().annotations.push({
    type: "readiness",
    description: code === "" ? phase : `${phase} ${code.trim()}`,
  });

  await expectSingleReadyStatus(dialog);
  await expect.soft(dialog.getByTestId("assembly-product-preview-canvas")).toBeVisible();
  await expect.soft(dialog.getByTestId("assembly-product-preview-empty")).toHaveCount(0);
  const notice = dialog.getByTestId("assembly-product-annotation-notice");
  await expect.soft(notice, "the clipped annotations are named beside the map").toBeVisible();
  await expect.soft(notice).toContainText("KANR");
  await expect.soft(notice).toContainText("AMP_SIGNAL");

  if (!(await attemptCrossingCreate(dialog))) return false;

  await expect(page.getByTestId("status-message")).toContainText(PRODUCT_NAME);
  const createdText = ((await page.getByTestId("status-message").textContent()) ?? "").trim();
  expect
    .soft(createdText, "the creation note names the clipped annotations as partial")
    .toMatch(/partial/iu);
  expect.soft(createdText, "the creation note names KANR").toContain("KANR");
  expect.soft(createdText, "the creation note names AMP_SIGNAL").toContain("AMP_SIGNAL");

  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("document-tab")).toHaveCount(3);
  await activateDocument(page, PRODUCT_NAME);
  await expectCreatedCrossingAnnotations(page);
  return true;
}

test("a KanR-like annotation crossing the retained window survives as clipped partial pieces and keeps them through save and reopen", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeCrossingFixtures(root);
  const { app, page } = await launchApp(root);
  try {
    const dialog = await planDesignedSingleInsert(page, app, fixtures, CROSSING_PLAN);
    const science = await waitForScience(dialog);
    test.info().annotations.push({ type: "science", description: science.text });
    expect(
      science.outcome,
      `a vector and one insert with ${String(HOMOLOGY_LENGTH)} bp terminal homology must yield a product; observed: ${science.text}`,
    ).toBe("product");
    if (science.outcome !== "product") return;

    await expectProductAnswer(dialog);
    if (!(await createCrossingProduct(dialog, page))) return;

    const before = await captureDocument(page);
    expect(before.residues, "the saved residues are the oracle product").toBe(PRODUCT_RESIDUES);
    const saved = path.join(root, "annotation-resilience-product.sdna");
    await saveAs(page, app, saved);
    await page.getByRole("button", { name: `Close ${PRODUCT_NAME}` }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await openThroughSeam(page, app, saved, 3);
    await activateDocument(page, PRODUCT_NAME);
    const after = await captureDocument(page);
    expect(after.residues, "reopen keeps the residues").toBe(PRODUCT_RESIDUES);
    expect(after.facts, "reopen keeps the document facts").toEqual(before.facts);
    expect(after.features, "reopen keeps the clipped and exact features").toEqual(before.features);
    expect(after.primers, "reopen keeps the primer set").toEqual(before.primers);
    expect(after.history, "reopen keeps the History nodes").toEqual(before.history);
    await expectHistoryPartialParameters(page);
    expect
      .soft(await featureQualifierText(page, "KANR"), "reopen keeps KANR partial")
      .toMatch(/partial/iu);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

/** The created document for the exclusion case: only in-window features survive. */
async function expectCreatedExclusionDocument(page: Page): Promise<void> {
  const created = await facts(page);
  expect(created.length).toBe(`${PRODUCT_LENGTH} bp`);
  expect(created.features, "only the two in-window features are carried").toBe("2");
  expect(created.primers).toBe("2");
  expect(created.history).toBe("2");

  await openView(page, "Sequence");
  expect(await renderedSequence(page)).toBe(FLANK_PRODUCT_RESIDUES);

  await openView(page, "Features");
  const rows = page.getByTestId("features-table").getByTestId("features-table-row");
  await expect(rows).toHaveCount(2);
  await expect(featureRow(page, "VEC_MARK").getByTestId("feature-location")).toHaveText(
    spanText(VEC_MARK_PRODUCT_SPAN),
  );
  await expect(featureRow(page, "INS_CORE").getByTestId("feature-location")).toHaveText(
    spanText(INS_CORE_PRODUCT_SPAN),
  );
  await expect(featureRow(page, "LEFT_REMOVED"), "a trimmed flank feature is excluded").toHaveCount(
    0,
  );
  await expect(
    featureRow(page, "RIGHT_REMOVED"),
    "a trimmed flank feature is excluded",
  ).toHaveCount(0);
  // The inspector path the crossing case uses for partial qualification is
  // readable on an annotation that is already carried.
  expect(
    await featureQualifierText(page, "INS_CORE"),
    "the inspector exposes the carried source qualifiers",
  ).toContain("INS_CORE");
}

test("an annotated feature wholly in a trimmed flank is excluded without blocking creation", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeExclusionFixtures(root);
  const { app, page } = await launchApp(root);
  try {
    const dialog = await planDesignedSingleInsert(page, app, fixtures, EXCLUSION_PLAN);
    const science = await waitForScience(dialog);
    test.info().annotations.push({ type: "science", description: science.text });
    expect(
      science.outcome,
      `the flank-only insert must still assemble; observed: ${science.text}`,
    ).toBe("product");
    if (science.outcome !== "product") return;

    await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText(
      `${grouped(PRODUCT_LENGTH)} bp`,
    );
    await expect(dialog.getByTestId("assembly-product-sequence")).toHaveText(
      FLANK_PRODUCT_RESIDUES.slice(0, 120),
    );
    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);

    const canonical = dialog.locator('[aria-label="Assembly readiness"]');
    await expect.soft(canonical).toHaveAttribute("data-phase", "ready");
    await expect.soft(dialog.getByTestId("assembly-assemble-reason")).toHaveCount(0);
    await expect.soft(dialog.getByTestId("assembly-product-preview-canvas")).toBeVisible();
    await expect(dialog.getByTestId("assembly-product-create")).toBeEnabled();

    const attempt = await assembleAttempt(dialog);
    test.info().annotations.push({
      type: attempt.outcome === "refused" ? "observed-refusal" : "created",
      description: attempt.text,
    });
    expect(
      attempt.outcome,
      `excluded flank features must not block creation: ${attempt.text}`,
    ).toBe("created");
    if (attempt.outcome === "refused") return;

    await expect(page.getByTestId("status-message")).toContainText(FLANK_PRODUCT_NAME);
    const createdText = ((await page.getByTestId("status-message").textContent()) ?? "").trim();
    expect
      .soft(createdText, "the creation note names LEFT_REMOVED as excluded")
      .toContain("LEFT_REMOVED");
    expect
      .soft(createdText, "the creation note names RIGHT_REMOVED as excluded")
      .toContain("RIGHT_REMOVED");
    expect
      .soft(createdText, "the creation note says the features were excluded")
      .toMatch(/excluded/iu);

    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(3);
    await activateDocument(page, FLANK_PRODUCT_NAME);
    await expectCreatedExclusionDocument(page);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});
