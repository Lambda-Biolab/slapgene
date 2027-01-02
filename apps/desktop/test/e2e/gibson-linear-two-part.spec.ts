/**
 * Independent Electron acceptance: the two-part LINEAR Gibson journey.
 *
 * A linear, annotated 2,600 bp vector and a linear 2,000 bp insert are opened
 * as documents. The user declares a Linear product, amplifies the whole linear
 * vector by PCR, selects the insert's interior 601..1400 range through the
 * source map, and designs both pairs from the original molecules. The product
 * is then chosen, created, inspected, saved and reopened.
 *
 * Every expected residue, coordinate, length and junction comes from
 * `test/fixtures/gibson-linear/experiment.ts`, which uses plain slices,
 * concatenation and reverse complements. No production planner, primer
 * designer, amplifier or remapper is imported for an expectation.
 *
 * The frozen contract asserted here:
 *  - the topology is declared before primer design;
 *  - the vector pair is a pure template pair on the original linear molecule;
 *  - the insert forward primer carries the vector's 3' 40 bases and the insert
 *    reverse primer carries NO closing tail;
 *  - the insert amplicon is exactly tail + kept region;
 *  - the product is linear, V then insert, with one internal junction and two
 *    free ends, no closing junction;
 *  - Ready, Assemble, inspect, save and reopen keep residues, features,
 *    primers and History.
 */
import { expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import path from "node:path";

import {
  HOMOLOGY_LENGTH,
  INSERT_AMPLICON,
  INSERT_KEPT_LENGTH,
  INSERT_NAME,
  INSERT_RESIDUES,
  INSERT_SPAN,
  INS_EDGE_SPAN,
  INS_INSIDE_SPAN,
  INS_REGION_SPAN,
  LINEAR_JUNCTIONS,
  PRODUCT_LENGTH,
  PRODUCT_NAME,
  PRODUCT_RESIDUES,
  VECTOR_LENGTH,
  VECTOR_NAME,
  WINDOW_FEATURE,
  amplifyLinear,
  fixtureConflicts,
  grouped,
  insertPrimerProductSpan,
  insertProductSpan,
  oracleInsertAmplicon,
  oracleInsertForward,
  oracleInsertReverse,
  sourceSpanText,
  spanText,
  vectorEndArm,
  writeTwoPartFixtures,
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
  expectLinearVectorPcrRefused,
  facts,
  featureRow,
  featureQualifierText,
  freeEndLabels,
  junctionCount,
  launchApp,
  openGibsonAssembly,
  openThroughSeam,
  openView,
  readRowDesign,
  readTopology,
  readiness,
  renderedSequence,
  saveAs,
  selectHistoryNode,
  showRow,
  waitForScience,
} from "../fixtures/gibson-linear/harness";

test.describe.configure({ timeout: 480_000 });

test.beforeAll(() => {
  expect(fixtureConflicts()).toEqual([]);
});

interface PairLengths {
  readonly forward: number;
  readonly reverse: number;
}

/** Open both sources and leave the vector active. */
async function openSources(
  page: Page,
  app: ElectronApplication,
  fixtures: { readonly vector: string; readonly insert: string },
): Promise<void> {
  await openThroughSeam(page, app, fixtures.vector, 1);
  const vectorFacts = await facts(page);
  expect(vectorFacts.length).toBe(`${String(VECTOR_LENGTH)} bp`);
  expect(vectorFacts.topology, "the vector source stays linear").toBe("linear");
  await openThroughSeam(page, app, fixtures.insert, 2);
  const insertFacts = await facts(page);
  expect(insertFacts.length).toBe("2000 bp");
  expect(insertFacts.topology, "the insert source stays linear").toBe("linear");
  await activateDocument(page, VECTOR_NAME);
}

/** Declare Linear and design the whole-linear-vector pair from its template. */
async function declareLinearDirectVector(dialog: Locator): Promise<void> {
  await chooseTopology(dialog, "linear");
  expect(await readTopology(dialog), "the linear choice is the declared one").toBe("linear");
  await expect(dialog.getByTestId("assembly-circular")).toHaveCount(0);
  await expectDirectLinearVector(dialog, { name: VECTOR_NAME, length: VECTOR_LENGTH });
  await expectLinearVectorPcrRefused(dialog);
  await expectDirectLinearVector(dialog, { name: VECTOR_NAME, length: VECTOR_LENGTH });
}

/** Select the insert's arbitrary kept interval and design its pair. */
async function prepareInsert(page: Page, dialog: Locator): Promise<PairLengths> {
  await dialog.getByTestId("assembly-tab-fragments").click();
  await expect(dialog.getByTestId("assembly-row-0")).toBeVisible();
  await chooseRowSource(dialog, 0, INSERT_NAME);
  await showRow(dialog, 0);
  const workspace = dialog.getByTestId("assembly-fragment-workspace");
  await expect(workspace).toHaveAttribute("data-document-id", /.+/u);
  await workspace.getByText(WINDOW_FEATURE, { exact: true }).first().click();
  await expect(dialog.getByTestId("assembly-row-region-0")).toHaveValue("selection");
  await expect(workspace).toHaveAttribute(
    "data-selected-text",
    `residues ${String(INSERT_SPAN.start + 1)}\u2013${String(INSERT_SPAN.end)}`,
  );
  await dialog.getByTestId("assembly-row-template-0").check();
  // Fragment contract: the prepared inspection is opt-in, not a default
  // second map underneath the workbench.
  await dialog.getByTestId("assembly-fragment-prepared-details-summary").click();
  // The fragment schematic is the OVE linear view of the planned part with
  // the source annotations mapped onto it, not a bare ruler.
  const partPreview = dialog.getByTestId("assembly-row-preview-0");
  await expect(partPreview).toHaveAttribute("data-preview-features", /^[1-9][0-9]*$/u);
  await expect(partPreview.locator("canvas, svg").first()).toBeVisible();

  const primerOutcome = await choosePrimers(page, dialog);
  test.info().annotations.push({
    type: "primer-design",
    description: primerOutcome.ok ? "designed" : `${primerOutcome.code}: ${primerOutcome.text}`,
  });
  expect(primerOutcome.ok, "the insert pair must design").toBe(true);
  if (!primerOutcome.ok) return { forward: 0, reverse: 0 };

  const design = await readRowDesign(dialog, 0);
  test.info().annotations.push({
    type: "insert-pair",
    description: JSON.stringify({
      forward: design.forward.sequence,
      reverse: design.reverse.sequence,
      summary: design.summary,
      amplicon: design.amplicon,
    }),
  });
  const forward = design.forward.binding?.length ?? 0;
  const reverse = design.reverse.binding?.length ?? 0;
  expect(forward).toBeGreaterThanOrEqual(18);
  expect(reverse).toBeGreaterThanOrEqual(18);
  // The forward 5' arm is the vector's own 3' 40 bases.
  expect(design.forward.tail).toBe(vectorEndArm());
  expect(design.forward.tail).toHaveLength(HOMOLOGY_LENGTH);
  expect(design.forward.sequence).toBe(oracleInsertForward(forward).sequence);
  // THE TERMINAL REVERSE PRIMER HAS NO CLOSING TAIL.
  expect(design.reverse.tail, "the terminal reverse primer is untailed").toBe("");
  expect(design.reverse.sequence).toBe(oracleInsertReverse(reverse).sequence);
  expect(design.reverse.sequence).toHaveLength(reverse);
  // Both bind the original source at the selected edges.
  expect(design.forward.sourceSpan).toBe(
    sourceSpanText({ start: INSERT_SPAN.start, end: INSERT_SPAN.start + forward }),
  );
  expect(design.reverse.sourceSpan).toBe(
    sourceSpanText({ start: INSERT_SPAN.end - reverse, end: INSERT_SPAN.end }),
  );
  expect(design.forward.binding?.strand).toBe("forward");
  expect(design.reverse.binding?.strand).toBe("reverse");
  // The exact amplicon, from the original molecule, with no closing tail.
  expect(oracleInsertAmplicon(forward, "linear")).toBe(INSERT_AMPLICON);
  expect(
    amplifyLinear(INSERT_RESIDUES, oracleInsertForward(forward), oracleInsertReverse(reverse)),
  ).toBe(INSERT_AMPLICON);
  expect(INSERT_AMPLICON).toHaveLength(HOMOLOGY_LENGTH + INSERT_KEPT_LENGTH);
  expect(design.amplicon).toContain("Amplified region 601..1400");
  expect(design.amplicon).toContain(`${grouped(HOMOLOGY_LENGTH + INSERT_KEPT_LENGTH)} bp`);
  return { forward, reverse };
}

/** Assert the single linear candidate, its one junction and two free ends. */
async function expectLinearCandidate(dialog: Locator): Promise<void> {
  await dialog.getByTestId("assembly-tab-product").click();
  const science = await waitForScience(dialog);
  test.info().annotations.push({ type: "science", description: science.text });
  expect(
    science.outcome,
    `two linear PCR-prepared parts must yield a linear product; observed: ${science.text}`,
  ).toBe("product");
  if (science.outcome !== "product") return;

  await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
  await expect(dialog.getByTestId("assembly-product-length-0")).toHaveText(
    `${grouped(PRODUCT_LENGTH)} bp`,
  );
  await expect(dialog.getByTestId("assembly-product-topology-0")).toHaveText("linear");
  await expect(dialog.getByTestId("assembly-product-composition-0")).toHaveText(
    `${VECTOR_NAME} (forward) then ${INSERT_NAME} (forward)`,
  );
  await expect(dialog.getByTestId("assembly-product-sequence")).toHaveText(
    PRODUCT_RESIDUES.slice(0, 120),
  );

  // One internal junction at the vector's end; no closing junction.
  expect(await junctionCount(dialog)).toBe(1);
  await expect(dialog.getByTestId("assembly-junction-0")).toContainText(
    `Junction 1 at ${String(LINEAR_JUNCTIONS[0]!.position + 1)}`,
  );
  await expect(dialog.getByTestId("assembly-junction-0")).toContainText(
    `${VECTOR_NAME} (forward) \u2192 ${INSERT_NAME} (forward)`,
  );
  await expect(dialog.getByTestId("assembly-junction-overlap-0")).toContainText(
    `${String(HOMOLOGY_LENGTH)} bp homology`,
  );
  await expect(dialog.getByTestId("assembly-junction-1")).toHaveCount(0);

  // Two free ends and no fabricated closure.
  const freeEnds = await freeEndLabels(dialog);
  test.info().annotations.push({ type: "free-ends", description: JSON.stringify(freeEnds) });
  expect(
    freeEnds,
    `a linear product paints exactly two free ends: ${JSON.stringify(freeEnds)}`,
  ).toHaveLength(2);
  expect(freeEnds.join(" ").toLowerCase(), "the free ends name their termini").toMatch(
    /5|3|left|right|start|end/u,
  );

  // Product contract: a sole candidate is selected without a radio.
  await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
    "data-selected",
    "true",
  );
  await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
  await expect(dialog.getByTestId("assembly-product-length")).toHaveText(
    `${grouped(PRODUCT_LENGTH)} bp \u00b7 linear`,
  );
  const ready = await readiness(dialog);
  test.info().annotations.push({ type: "readiness", description: JSON.stringify(ready) });
  expect(ready.phase).toBe("ready");
  await expect(dialog.getByTestId("assembly-product-preview-canvas")).toBeVisible();
  await expect(dialog.getByTestId("assembly-product-preview-empty")).toHaveCount(0);
  await expect(dialog.getByTestId("assembly-product-create")).toBeEnabled();
  await expect(dialog.getByTestId("assembly-product-annotation-notice")).toContainText("INS_EDGE");
}

/** Create the product and assert its residues, features, primers and History. */
async function createAndInspect(page: Page, dialog: Locator, lengths: PairLengths): Promise<void> {
  const attempt = await assembleAttempt(dialog);
  test.info().annotations.push({
    type: attempt.outcome === "refused" ? "create-refusal" : "created",
    description: attempt.text,
  });
  expect(attempt.outcome, `the linear product must create: ${attempt.text}`).toBe("created");
  if (attempt.outcome !== "created") return;
  await expect(page.getByTestId("status-message")).toContainText(PRODUCT_NAME);
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("document-tab")).toHaveCount(3);
  await activateDocument(page, PRODUCT_NAME);

  const created = await facts(page);
  test.info().annotations.push({ type: "created-facts", description: JSON.stringify(created) });
  expect(created.length, "the product keeps the oracle length").toBe(
    `${String(PRODUCT_LENGTH)} bp`,
  );
  expect(created.topology, "the declared topology reaches the document").toBe("linear");
  expect(created.revision).toBe("0");
  // Three vector features and three surviving insert features; INS_OUTSIDE has
  // no surviving base and is excluded.
  expect(created.features).toBe("6");
  expect(created.primers, "the insert pair is carried").toBe("2");
  expect(created.history, "one PCR root and one GIBSON node").toBe("2");

  await openView(page, "Sequence");
  expect(await renderedSequence(page), "the created residues are the oracle product").toBe(
    PRODUCT_RESIDUES,
  );

  await openView(page, "Features");
  const featureRows = page.getByTestId("features-table").getByTestId("features-table-row");
  await expect(featureRows).toHaveCount(6);
  await expect(featureRow(page, "VEC_HEAD").getByTestId("feature-location")).toHaveText(
    spanText({ start: 0, end: 120 }),
  );
  await expect(featureRow(page, "VEC_CORE").getByTestId("feature-location")).toHaveText(
    spanText({ start: 1200, end: 1400 }),
  );
  await expect(featureRow(page, "VEC_TAIL").getByTestId("feature-location")).toHaveText(
    spanText({ start: 2400, end: 2600 }),
  );
  await expect(featureRow(page, "INS_REGION").getByTestId("feature-location")).toHaveText(
    spanText(insertProductSpan(INS_REGION_SPAN)),
  );
  await expect(featureRow(page, "INS_INSIDE").getByTestId("feature-location")).toHaveText(
    spanText(insertProductSpan(INS_INSIDE_SPAN)),
  );
  await expect(featureRow(page, "INS_EDGE").getByTestId("feature-location")).toHaveText(
    spanText(insertProductSpan(INS_EDGE_SPAN)),
  );
  expect(await featureQualifierText(page, "INS_EDGE")).toMatch(/partial/iu);
  await expect(featureRow(page, "INS_OUTSIDE")).toHaveCount(0);

  await expectProductPrimers(page, lengths);
  await expectHistory(page);
}

/** The carried insert pair at its product footprints. */
async function expectProductPrimers(page: Page, lengths: PairLengths): Promise<void> {
  await openView(page, "Primers");
  const primerRows = page.getByTestId("primers-table").getByTestId("primers-table-row");
  await expect(primerRows).toHaveCount(2);
  const forward = oracleInsertForward(lengths.forward);
  const reverse = oracleInsertReverse(lengths.reverse);
  expect(await primerRows.nth(0).textContent()).toContain(forward.sequence);
  await expect(primerRows.nth(0).getByTestId("primer-binding")).toContainText(
    spanText(insertPrimerProductSpan(forward)),
  );
  await expect(primerRows.nth(0).getByTestId("primer-strand")).toHaveText("forward strand");
  expect(await primerRows.nth(1).textContent()).toContain(reverse.sequence);
  await expect(primerRows.nth(1).getByTestId("primer-binding")).toContainText(
    spanText(insertPrimerProductSpan(reverse)),
  );
  await expect(primerRows.nth(1).getByTestId("primer-strand")).toHaveText("reverse strand");
}

/** The product History names the internal junction and no closing one. */
async function expectHistory(page: Page): Promise<void> {
  await openView(page, "History");
  await expect(page.getByTestId("history-event-count")).toContainText("2 recorded events");
  const labels = await page.getByTestId("history-label").allTextContents();
  expect(labels.some((label) => /PCR/u.test(label))).toBe(true);
  expect(labels.some((label) => /GIBSON ASSEMBLY/u.test(label))).toBe(true);
  await selectHistoryNode(page, /GIBSON ASSEMBLY/u);
  const parameters = (await page.getByTestId("inspector-history-parameters").textContent()) ?? "";
  expect(parameters, "the History parameters record the linear topology").toMatch(/linear/iu);
  expect(parameters, "the History parameters name the internal junction").toMatch(/2600|2,600/u);
}

/** Save, close, reopen, and prove every capture is unchanged. */
async function saveAndReopen(page: Page, app: ElectronApplication, root: string): Promise<void> {
  const before = await captureDocument(page);
  expect(before.residues).toBe(PRODUCT_RESIDUES);
  const saved = path.join(root, "gibson-linear-two-part.sdna");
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
  expect(after.facts).toEqual(before.facts);
  expect(after.features).toEqual(before.features);
  expect(after.primers).toEqual(before.primers);
  expect(after.history).toEqual(before.history);
  expect(after.facts.topology).toBe("linear");
}

test("a two-part linear assembly is declared, primed from both sources, created, inspected, saved and reopened", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeTwoPartFixtures(root);
  const { app, page } = await launchApp(root);
  try {
    await openSources(page, app, fixtures);
    const dialog = await openGibsonAssembly(page);
    await declareLinearDirectVector(dialog);
    const lengths = await prepareInsert(page, dialog);
    await expectLinearCandidate(dialog);
    await createAndInspect(page, dialog, lengths);
    await saveAndReopen(page, app, root);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});

interface LinearJunctionDetail {
  readonly index: string | null;
  readonly heading: string;
  readonly window: string;
  readonly shared: string;
}

/** The open junction detail's user-visible facts, for opener comparison. */
async function linearJunctionDetail(dialog: Locator): Promise<LinearJunctionDetail> {
  const detail = dialog.getByTestId("assembly-junction-detail");
  await expect(detail).toBeVisible();
  return {
    index: await detail.getAttribute("data-junction-index"),
    heading: (await dialog.getByTestId("assembly-junction-detail-heading").innerText()).trim(),
    window: (await dialog.getByTestId("assembly-junction-window-0").innerText())
      .replace(/\s+/gu, " ")
      .trim(),
    shared: (await dialog.getByTestId("assembly-junction-shared-0").innerText())
      .replace(/\s+/gu, " ")
      .trim(),
  };
}

interface LinearMarkerHit {
  readonly x: number;
  readonly y: number;
  readonly token: string;
  readonly tag: string;
  readonly className: string;
}

/**
 * Find the drawn linear map marker's token-bearing element and a point inside
 * it where the browser hit-tests that exact element. The click this test sends
 * is a real pointer gesture at those viewport coordinates, not an event
 * dispatched in JavaScript.
 */
async function linearMarkerHit(mapCanvas: Locator): Promise<LinearMarkerHit> {
  const hit = await mapCanvas.locator('[class*="og-map-marker--"]').evaluateAll((nodes) => {
    const tokenShape = /^og-map-marker--[0-9a-f]{8}-\d+$/u;
    const arrowClasses = (node: Element): string[] =>
      String(node.getAttribute("class") ?? "")
        .split(/\s+/u)
        .filter((entry) => entry.length > 0);
    const tokenOf = (classes: readonly string[]): string | undefined =>
      classes.find((entry) => tokenShape.test(entry));
    const clickableCenter = (node: Element): { readonly x: number; readonly y: number } | null => {
      const rect = node.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const inside = x > 0 && y > 0 && x < window.innerWidth && y < window.innerHeight;
      if (!inside || document.elementFromPoint(x, y) !== node) return null;
      return { x, y };
    };
    for (const node of nodes) {
      const classes = arrowClasses(node);
      const token = tokenOf(classes);
      if (token === undefined) continue;
      const center = clickableCenter(node);
      if (center === null) continue;
      return {
        x: center.x,
        y: center.y,
        token,
        tag: node.tagName.toLowerCase(),
        className: classes.join(" "),
      };
    }
    return null;
  });
  expect(
    hit,
    "the linear map draws a token-bearing marker element the pointer hit-tests",
  ).not.toBeNull();
  return hit as LinearMarkerHit;
}

test("a linear product map marker opens the current junction detail and returns focus to its legend", async () => {
  const root = createWorkspaceRoot();
  const fixtures = writeTwoPartFixtures(root);
  const { app, page } = await launchApp(root);
  try {
    await openSources(page, app, fixtures);
    const dialog = await openGibsonAssembly(page);
    await declareLinearDirectVector(dialog);
    await prepareInsert(page, dialog);
    await expectLinearCandidate(dialog);

    // The summary row is the reference opener for the same candidate-scoped
    // junction; its detail is what every other opener must reproduce.
    await dialog.getByTestId("assembly-junction-select-0").click();
    const reference = await linearJunctionDetail(dialog);
    expect(reference.index, "the linear product has one internal junction").toBe("0");
    expect(reference.heading).toContain("Junction 1");
    await expect(dialog.getByTestId("assembly-junction-detail-heading")).toBeFocused();
    await dialog.getByTestId("assembly-junction-back").click();
    await expect(dialog.getByTestId("assembly-junction-detail")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-junction-select-0")).toBeFocused();

    // The visible junction row opens the same detail and restores focus.
    const legendOpen = dialog.getByTestId("assembly-junction-select-0");
    await expect(legendOpen).toBeVisible();
    await legendOpen.click();
    expect(await linearJunctionDetail(dialog)).toEqual(reference);
    await expect(dialog.getByTestId("assembly-junction-detail-heading")).toBeFocused();
    await dialog.getByTestId("assembly-junction-back").click();
    await expect(dialog.getByTestId("assembly-junction-detail")).toHaveCount(0);
    await expect(legendOpen).toBeFocused();

    // The linear product map is the pinned OVE LinearView inside the shared
    // workspace; its drawn point marker carries the adapter's current opaque
    // token and stays a hit target on the passive LinearView artwork.
    const mapCanvas = dialog.getByTestId("assembly-product-preview-canvas");
    await expect(mapCanvas.locator(".veLinearView")).toBeVisible();
    const productWorkspace = dialog.getByTestId("assembly-product-preview");
    await expect(productWorkspace).toHaveClass(/assembly-workspace/u);
    await expect(productWorkspace.locator(".assembly-workspace__host--markers")).toHaveCount(1);
    await expect(mapCanvas.locator(".veLinearView")).toHaveCSS("pointer-events", "none");
    const marker = await linearMarkerHit(mapCanvas);
    await expect(mapCanvas.locator(`.${marker.token}`)).not.toHaveCount(0);
    test.info().annotations.push({
      type: "linear-marker-opener",
      description: JSON.stringify({
        opener: "map-marker",
        tag: marker.tag,
        className: marker.className,
        token: marker.token,
      }),
    });

    await page.mouse.click(marker.x, marker.y);
    expect(await linearJunctionDetail(dialog), "the map marker opens the same junction").toEqual(
      reference,
    );
    await expect(dialog.getByTestId("assembly-junction-detail-heading")).toBeFocused();
    await dialog.getByTestId("assembly-junction-back").click();
    await expect(dialog.getByTestId("assembly-junction-detail")).toHaveCount(0);
    await expect(legendOpen, "Back restores focus to the junction opener").toBeFocused();

    // A canvas hit outside the token-bearing marker subtree is inert.
    const canvasBox = await mapCanvas.boundingBox();
    expect(canvasBox, "the linear map canvas has a measurable box").not.toBeNull();
    await page.mouse.click(canvasBox!.x + 6, canvasBox!.y + 6);
    await expect(dialog.getByTestId("assembly-junction-detail")).toHaveCount(0);
  } finally {
    await closeAndCleanup({ app, page, root });
  }
});
