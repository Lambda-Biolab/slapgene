/**
 * Gibson remediation QA: the reported vector-selection and primer-targeting
 * defects on the real 7,235 bp plasmid.
 *
 * The fixture is built at test time (see `gibson-remediation-fixture.ts`): a
 * circular, annotated 7,235 bp molecule with EcoRI's nick at 2,846, BamHI
 * elsewhere, a feature exactly covering 2,759–3,347 and one crossing each
 * boundary. Every expected number and primer string below is derived from the
 * raw residues in the test, never from the planning module under test.
 *
 * These journeys are deliberately red where the report describes a defect; a
 * failing assertion is the pinned evidence, so the failure messages carry the
 * observed value.
 */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  BAMHI_CUT,
  ECORI_CUT_LABEL,
  FEATURES,
  JUNCTION_A,
  KEPT_ARCS,
  PLASMID_LENGTH,
  PLASMID_NAME,
  RANGE_END,
  RANGE_LENGTH,
  RANGE_START,
  RETAINED_LENGTH,
  BIG_VECTOR_NAME,
  NO_SITE_VECTOR_NAME,
  RELAY_VECTOR_NAME,
  bigVectorResidues,
  noSiteVectorResidues,
  plasmidResidues,
  relayInsertResidues,
  relayVectorResidues,
  reverseComplement,
  rotated,
  writeGenbank,
  writePlasmid,
} from "./gibson-remediation-fixture";
import {
  activateDocument,
  clickSearchHit,
  clickWorkspaceFeature,
  clickWorkspaceLinear,
  createDnaDocument,
  createWorkspaceRoot,
  designVectorPrimers,
  launchApp,
  normalise,
  openFileThroughSeam,
  openGibsonAssembly,
  placeDocumentCaret,
  plannedVectorLength,
  vectorFacts,
  vectorPrimerPanel,
  plannedVectorSequence,
  workspaceSelection,
} from "./gibson-remediation-e2e";
import { forceExit } from "./force-exit";

const RESIDUES = plasmidResidues();
const ROTATION_A = rotated(RESIDUES, JUNCTION_A);

/** The multi-fragment entry: more than one insert is that entry's job. */
async function openGibsonMultiAssembly(page: Page): Promise<Locator> {
  await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
  await page
    .getByRole("menu", { name: "Actions menu" })
    .getByRole("menuitem", { name: "Gibson Assembly®", exact: true })
    .click();
  await page
    .getByRole("menu", { name: "Gibson Assembly®" })
    .getByRole("menuitem", { name: "Insert Multiple Fragments…", exact: true })
    .click();
  const dialog = page.getByTestId("assembly-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

/**
 * Make one listed row the active one: the multi entry mounts only that row's
 * inspector, which owns the source, template and primer-summary fields.
 */
async function activateRow(dialog: Locator, index: number): Promise<void> {
  const activate = dialog.getByTestId(`assembly-row-activate-${String(index)}`);
  await expect(activate).toBeVisible();
  if ((await activate.getAttribute("aria-pressed")) !== "true") await activate.click();
  await expect(activate).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByTestId("assembly-fragment-inspector")).toBeVisible();
}

/** Assert the replacement plan the range must produce, with both arcs named. */
async function expectReplacementPlan(dialog: Locator): Promise<void> {
  const planned = await plannedVectorLength(dialog);
  const facts = normalise(await vectorFacts(dialog));
  expect(
    planned,
    `selecting residues 2,759–3,347 must plan a ${String(RETAINED_LENGTH)} bp replacement; observed planned vector ${String(planned)} bp and Vector sentence "${facts}"`,
  ).toBe(RETAINED_LENGTH);
  const missing = ["2759-3347", "589 bp", "6646 bp", "1-2758", "3348-7235"].filter(
    (fragment) => !facts.includes(fragment),
  );
  expect(
    missing,
    `the Vector sentence must name the removed range, its length, the retained length and both kept arcs; missing ${JSON.stringify(missing)} from "${facts}"`,
  ).toEqual([]);
}

/** Assert the insertion-point plan the caret must produce. */
async function expectInsertionPlan(dialog: Locator, position: number): Promise<void> {
  const planned = await plannedVectorLength(dialog);
  const facts = normalise(await vectorFacts(dialog));
  expect(
    planned,
    `a caret at UI position ${String(position + 1)} is an insertion point: no bases leave the molecule; observed planned vector ${String(planned)} bp and Vector sentence "${facts}"`,
  ).toBe(PLASMID_LENGTH);
  expect(
    facts,
    `the Vector sentence must name the insertion point ${String(position + 1)}; observed "${facts}"`,
  ).toContain(`insertion point ${String(position + 1)}`);
  expect(
    facts,
    `a caret must not be resolved to a restriction cut (the reported defect); observed "${facts}"`,
  ).not.toContain("cut at");
}

test("the selected 2,759–3,347 region is planned as a 6,646 bp replacement, not a single cut", async () => {
  const root = createWorkspaceRoot();
  const fixture = writePlasmid(path.join(root, "fixtures"));
  const { app, page } = await launchApp(root);
  try {
    await openFileThroughSeam(page, app, fixture, 1);
    expect(await page.getByTestId("info-document-length").textContent()).toContain(
      String(PLASMID_LENGTH),
    );

    // Select the region through the app's own feature navigation: the hit's
    // span is the exact 589 bp the mission names, not a pixel approximation.
    await clickSearchHit(page, FEATURES[0].label);
    expect(await page.getByTestId("info-selection-spans").textContent()).toContain("1");
    expect((await page.getByTestId("info-selection-length").textContent())?.trim()).toBe(
      String(RANGE_LENGTH),
    );
    expect((await page.getByTestId("info-selection-list").textContent())?.trim()).toBe(
      `range ${String(RANGE_START)}\u2013${String(RANGE_END)}`,
    );

    const dialog = await openGibsonAssembly(page);
    const selection = await workspaceSelection(dialog);
    expect(selection, "the wizard must read the captured 589 bp range").toMatchObject({
      kind: "range",
      start: RANGE_START,
      end: RANGE_END,
    });
    await expectReplacementPlan(dialog);
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("a caret at 2,846 is an insertion point, not a restriction cut", async () => {
  const root = createWorkspaceRoot();
  const fixture = writePlasmid(path.join(root, "fixtures"));
  const { app, page } = await launchApp(root);
  try {
    await openFileThroughSeam(page, app, fixture, 1);
    // The motif search scrolls the EcoRI row into view; the caret is then a
    // real click on that row, verified against the document's own caret.
    await clickSearchHit(page, "GAATTC");
    await placeDocumentCaret(page, JUNCTION_A, JUNCTION_A + 67);
    expect((await page.getByTestId("info-selection-spans").textContent())?.trim()).toBe("0");

    const dialog = await openGibsonAssembly(page);
    const selection = await workspaceSelection(dialog);
    expect(
      { ...selection },
      `the wizard must read the captured caret (UI position ${String(JUNCTION_A + 1)}) as a caret, not as no selection or a ${ECORI_CUT_LABEL} range; observed ${JSON.stringify(selection)}`,
    ).toMatchObject({ kind: "caret", start: JUNCTION_A });
    await expectInsertionPlan(dialog, JUNCTION_A);
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("the same two selections made inside the wizard produce the two plans", async () => {
  const root = createWorkspaceRoot();
  const fixture = writePlasmid(path.join(root, "fixtures"));
  const { app, page } = await launchApp(root);
  try {
    await openFileThroughSeam(page, app, fixture, 1);
    const dialog = await openGibsonAssembly(page);

    // 1. The 589 bp region, selected by clicking its own feature in the
    //    wizard's map. The workspace readout is the app's exact span.
    await clickWorkspaceFeature(dialog, FEATURES[0].label);
    const range = await workspaceSelection(dialog);
    const rangePlanned = await plannedVectorLength(dialog);
    const rangeFacts = normalise(await vectorFacts(dialog));

    // 2. A caret in the wizard's linear view. The view draws the whole 7,235 bp
    //    molecule in one row, so the click is a user gesture whose base the app
    //    reports back; the plan is asserted at that reported base. The reported
    //    UI affordance gap: there is no exact-position entry for the caret.
    await clickWorkspaceLinear(page, dialog, 5010, PLASMID_LENGTH);
    const caret = await workspaceSelection(dialog);
    const caretPlanned = await plannedVectorLength(dialog);
    const caretFacts = normalise(await vectorFacts(dialog));

    expect(
      range,
      `the feature click must select the exact 589 bp range; observed ${JSON.stringify(range)}`,
    ).toMatchObject({ kind: "range", start: RANGE_START, end: RANGE_END });
    expect(
      caret.kind,
      `the linear-view click must be a caret; observed ${JSON.stringify(caret)}`,
    ).toBe("caret");

    // The range plan must be the replacement; the caret plan must be an
    // insertion point at the app's own reported base; and the two must differ.
    const observed = `range plan ${String(rangePlanned)} bp "${rangeFacts}" | caret plan ${String(caretPlanned)} bp "${caretFacts}"`;
    expect(
      rangePlanned,
      `inside the wizard, selecting 2,759–3,347 must plan a ${String(RETAINED_LENGTH)} bp replacement; observed ${observed}`,
    ).toBe(RETAINED_LENGTH);
    expect(
      (["2759-3347", "589 bp", "6646 bp", "1-2758", "3348-7235"] as const).filter(
        (fragment) => !rangeFacts.includes(fragment),
      ),
      `the range plan must name the range, its length, the retained length and both kept arcs; observed ${observed}`,
    ).toEqual([]);
    expect(
      caretPlanned,
      `a caret is an insertion point and removes no bases; observed ${observed}`,
    ).toBe(PLASMID_LENGTH);
    if (caret.start !== null) {
      expect(
        caretFacts,
        `the caret plan must name insertion point ${String(caret.start + 1)}; observed ${observed}`,
      ).toContain(`insertion point ${String(caret.start + 1)}`);
    }
    expect(
      caretFacts,
      `a caret must not be resolved to a restriction cut; observed ${observed}`,
    ).not.toContain("cut at");
    expect(
      caretPlanned,
      `the range plan and the caret plan must differ; observed ${observed}`,
    ).not.toBe(rangePlanned);
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("vector-PCR primers target the declared junction, map to the source, and amplify the expected arc", async () => {
  const root = createWorkspaceRoot();
  const fixture = writePlasmid(path.join(root, "fixtures"));
  const { app, page } = await launchApp(root);
  try {
    await openFileThroughSeam(page, app, fixture, 1);
    await clickSearchHit(page, "GAATTC");
    await placeDocumentCaret(page, JUNCTION_A, JUNCTION_A + 67);
    const dialog = await openGibsonAssembly(page);
    await dialog.getByTestId("assembly-gibson-linearization-pcr").click();
    await expect(dialog.getByTestId("assembly-gibson-vector-pcr-hint")).toContainText(
      `position ${String(JUNCTION_A + 1)}`,
    );

    const first = await designVectorPrimers(dialog);
    // (c) Each primer is the exact edge of the fixture at this junction.
    expect(
      first.forward,
      `the forward primer must be the first bases of the junction-side edge ${ROTATION_A.slice(0, first.forward.length)}`,
    ).toBe(ROTATION_A.slice(0, first.forward.length));
    expect(
      first.reverse,
      `the reverse primer must be the reverse complement of the other edge ${reverseComplement(ROTATION_A.slice(-first.reverse.length))}`,
    ).toBe(reverseComplement(ROTATION_A.slice(-first.reverse.length)));
    expect(first.forward.length).toBeGreaterThanOrEqual(18);
    expect(first.forward.length).toBeLessThanOrEqual(30);
    expect(first.reverse.length).toBeGreaterThanOrEqual(18);
    expect(first.reverse.length).toBeLessThanOrEqual(30);
    // (d) The reported footprints are the source molecule's coordinates.
    expect(
      first.forwardBinding,
      "the forward footprint must be the source span of the junction edge",
    ).toBe(`${String(JUNCTION_A + 1)}\u2013${String(JUNCTION_A + first.forward.length)}`);
    expect(
      first.reverseBinding,
      "the reverse footprint must be the source span of the other edge",
    ).toBe(`${String(JUNCTION_A - first.reverse.length + 1)}\u2013${String(JUNCTION_A)}`);
    // (e) The full circle is the amplicon, and its residues are the rotation.
    expect(first.ampliconLength).toBe(PLASMID_LENGTH);
    expect(
      await plannedVectorSequence(page, dialog),
      "the planned PCR product must be the exact expected arc",
    ).toBe(ROTATION_A);

    // Junction B: a caret in a different sequence context. The design must be
    // invalidated, then redesigned against the new edge.
    await clickWorkspaceLinear(page, dialog, 5010, PLASMID_LENGTH);
    const second = await workspaceSelection(dialog);
    expect(second.kind).toBe("caret");
    expect(second.start).not.toBeNull();
    const junctionB = second.start!;
    expect(junctionB).not.toBe(JUNCTION_A);
    expect(
      Math.abs(junctionB - JUNCTION_A),
      "the second junction must be in a different sequence context",
    ).toBeGreaterThan(1000);
    await expect(
      dialog.getByTestId("assembly-gibson-vector-primers"),
      `moving the PCR junction to ${String(junctionB + 1)} must invalidate the ${String(JUNCTION_A + 1)} design`,
    ).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-gibson-vector-pcr-hint")).toContainText(
      `position ${String(junctionB + 1)}`,
    );

    const rotationB = rotated(RESIDUES, junctionB);
    const redesigned = await designVectorPrimers(dialog);
    expect(
      redesigned.forward,
      "the redesigned forward primer must be the new junction's edge",
    ).toBe(rotationB.slice(0, redesigned.forward.length));
    expect(
      redesigned.reverse,
      "the redesigned reverse primer must be the new junction's other edge",
    ).toBe(reverseComplement(rotationB.slice(-redesigned.reverse.length)));
    expect(
      redesigned.forward,
      "the redesign must differ where the flanking sequence differs",
    ).not.toBe(first.forward);
    expect(redesigned.forwardBinding).toBe(
      `${String(junctionB + 1)}\u2013${String(junctionB + redesigned.forward.length)}`,
    );
    expect(redesigned.reverseBinding).toBe(
      `${String(junctionB - redesigned.reverse.length + 1)}\u2013${String(junctionB)}`,
    );
    expect(redesigned.ampliconLength).toBe(PLASMID_LENGTH);
    expect(await plannedVectorSequence(page, dialog)).toBe(rotationB);
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("the pinned readiness cell designs the vector pair without scrolling at 1280x800", async () => {
  const root = createWorkspaceRoot();
  const fixture = writePlasmid(path.join(root, "fixtures"));
  const { app, page } = await launchApp(root);
  try {
    await openFileThroughSeam(page, app, fixture, 1);
    const dialog = await openGibsonAssembly(page);

    // Whole-vector PCR on the circular source: the pair is required and none
    // has been requested. This is the reported blocked state.
    await dialog.getByTestId("assembly-gibson-linearization-pcr").click();
    await expect(dialog.getByTestId("assembly-readiness-vector-code")).toHaveText(
      "assembly.wizard.vector-primers-required",
    );
    await expect(dialog.getByTestId("assembly-readiness-vector-amplicon")).toHaveText(
      "Not designed yet",
    );
    // The unified action sentence stays on the Vector tab without appending a
    // redundant navigation instruction.
    const next = dialog.getByTestId("assembly-readiness-vector-next");
    await expect(next).toContainText("Design the required vector and template PCR primers");
    await expect(next).not.toContainText("Open the Vector step");

    // The remedy lives in the cell that stays visible; a layout change that
    // pushes it below the fold must fail here, not ship. The full ratio matters:
    // `toBeInViewport()` alone accepts a one-pixel sliver and the click below
    // would scroll the rest into view, hiding the defect this test guards.
    // Shell contract: the one design action keeps the Vector focus anchor.
    const action = dialog
      .getByTestId("assembly-readiness-vector")
      .getByRole("button", { name: "Design PCR primers" });
    await expect(action).toBeVisible();
    await expect(action).toBeEnabled();
    await expect(action).toBeInViewport({ ratio: 1 });
    await action.click();

    await expect(dialog.getByTestId("assembly-readiness-vector-amplicon")).not.toHaveText(
      "Not designed yet",
      { timeout: 30_000 },
    );
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("the workspace Sequence view draws the actual bases, not only a line", async () => {
  const root = createWorkspaceRoot();
  const fixture = writePlasmid(path.join(root, "fixtures"));
  const { app, page } = await launchApp(root);
  try {
    await openFileThroughSeam(page, app, fixture, 1);
    const dialog = await openGibsonAssembly(page);
    const workspace = dialog.getByTestId("assembly-vector-workspace");
    const fit = workspace.getByRole("button", { name: "Fit", exact: true });
    await fit.press("Enter");
    await expect(workspace).toHaveAttribute("data-fit-count", "1");
    const map = workspace.getByRole("tab", { name: "Map", exact: true });
    await map.press("ArrowRight");
    await expect(workspace.getByRole("tab", { name: "Sequence" })).toBeFocused();
    await expect(workspace.getByRole("button", { name: "Circular map" })).toHaveCount(0);
    const canvas = dialog.getByTestId("assembly-vector-workspace-canvas");
    await expect(canvas).toHaveAttribute("data-workspace-view", "sequence");
    await expect(canvas.locator(".veRowView")).toBeVisible();

    // The first wrapped row starts at residue 1; the drawn text must begin
    // with the fixture's own bases, which the one-row linear map never showed.
    const drawn = await canvas.evaluate((node) => node.textContent ?? "");
    expect(drawn).toContain(RESIDUES.slice(0, 24));
    await workspace.getByRole("tab", { name: "Sequence" }).press("Home");
    await expect(map).toBeFocused();
    await expect(map).toHaveAttribute("aria-selected", "true");
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("the workspace Sequence view keeps the caret and drag gestures", async () => {
  const root = createWorkspaceRoot();
  const fixture = writePlasmid(path.join(root, "fixtures"));
  const { app, page } = await launchApp(root);
  try {
    await openFileThroughSeam(page, app, fixture, 1);
    const dialog = await openGibsonAssembly(page);
    await dialog.getByTestId("assembly-vector-workspace-sequence").click();
    const canvas = dialog.getByTestId("assembly-vector-workspace-canvas");
    const workspace = dialog.getByTestId("assembly-vector-workspace");
    const band = canvas.locator("svg.rowViewTextContainer").first();
    await expect(band).toBeVisible();
    const box = await band.boundingBox();
    expect(box, "the sequence view has no base band").not.toBeNull();

    // A plain click is a caret.
    await page.mouse.click(box!.x + box!.width * 0.2, box!.y + box!.height / 2);
    await expect(workspace).toHaveAttribute("data-selected-kind", "caret");

    // A paced drag is a range, and the click that ends it must not overwrite
    // the span with a caret. The hold clears the fork's 200 ms click threshold.
    await page.mouse.move(box!.x + box!.width * 0.2, box!.y + box!.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(300);
    await page.mouse.move(box!.x + box!.width * 0.6, box!.y + box!.height / 2, { steps: 8 });
    await page.waitForTimeout(120);
    await page.mouse.up();
    await expect(workspace).toHaveAttribute("data-selected-kind", "range");
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("the workspace Sequence view keeps a feature click as its range", async () => {
  const root = createWorkspaceRoot();
  const fixture = writePlasmid(path.join(root, "fixtures"));
  const { app, page } = await launchApp(root);
  try {
    await openFileThroughSeam(page, app, fixture, 1);
    const dialog = await openGibsonAssembly(page);
    const workspace = dialog.getByTestId("assembly-vector-workspace");
    await clickWorkspaceFeature(dialog, FEATURES[0].label);
    await expect(workspace).toHaveAttribute("data-selected-kind", "range");

    // The selected feature mounts the sequence view on its row, where its lane
    // is drawn. Clicking that lane must keep the feature's range instead of
    // falling through to the row's click-to-caret.
    await dialog.getByTestId("assembly-vector-workspace-sequence").click();
    const canvas = dialog.getByTestId("assembly-vector-workspace-canvas");
    await expect(canvas.locator(".veRowView")).toBeVisible();
    await page.waitForTimeout(300);
    const lane = canvas.locator("g.ann-forward").first();
    await expect(lane).toBeVisible();
    const title = await lane.locator("title").textContent();
    const bounds = title?.match(/Start: (\d+) End: (\d+)/u);
    expect(bounds, `the feature lane has no coordinates: ${String(title)}`).not.toBeNull();
    await lane.click();
    await expect(workspace).toHaveAttribute("data-selected-kind", "range");
    await expect(workspace).toHaveAttribute(
      "data-selected-text",
      `residues ${bounds![1]}–${bounds![2]}`,
    );
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("a range gesture in PCR mode must not leave the old junction's design standing", async () => {
  const root = createWorkspaceRoot();
  const fixture = writePlasmid(path.join(root, "fixtures"));
  const { app, page } = await launchApp(root);
  try {
    await openFileThroughSeam(page, app, fixture, 1);
    await clickSearchHit(page, "GAATTC");
    await placeDocumentCaret(page, JUNCTION_A, JUNCTION_A + 67);
    const dialog = await openGibsonAssembly(page);
    await dialog.getByTestId("assembly-gibson-linearization-pcr").click();
    const first = await designVectorPrimers(dialog);
    expect(first.ampliconLength).toBe(PLASMID_LENGTH);

    // A range over a different sequence context: the second crossing marker.
    await clickWorkspaceFeature(dialog, FEATURES[2].label);
    const after = await workspaceSelection(dialog);
    expect(after, "the feature click must change the vector selection").toMatchObject({
      kind: "range",
      start: 3299,
      end: 3400,
    });

    const stillDesigned =
      (await dialog.getByTestId("assembly-gibson-vector-primers").count()) === 1;
    const observed = stillDesigned ? await vectorPrimerPanel(dialog) : null;
    expect(
      observed,
      `a gesture that selects residues 3,300–3,400 must not leave the ${String(JUNCTION_A + 1)} design published unchanged; observed ${JSON.stringify(observed)}`,
    ).toBeNull();

    // The declared junction must follow the selection, not the stale cut.
    const hint = normalise(
      (await dialog.getByTestId("assembly-gibson-vector-pcr-hint").textContent()) ?? "",
    );
    expect(
      hint,
      `the PCR junction must not silently stay at ${String(JUNCTION_A + 1)} after the selection moved to 3,300–3,400; observed "${hint}"`,
    ).not.toContain(`junction is at position ${String(JUNCTION_A + 1)}`);
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("the fixture's own sites and markers are the ones the journeys assume", async () => {
  // A cheap self-check of the generated molecule, independent of the app: the
  // two intended nicks exist, the region boundaries fall inside the two
  // crossing features, and the sequence is not a repeat.
  expect(RESIDUES.length).toBe(PLASMID_LENGTH);
  expect(RESIDUES.slice(2844, 2850)).toBe("GAATTC");
  expect(RESIDUES.slice(700, 706)).toBe("GGATCC");
  expect(RESIDUES.slice(0, 40)).not.toBe(RESIDUES.slice(40, 80));
  expect(FEATURES[1]).toMatchObject({ start: 2700, end: 2800 });
  expect(FEATURES[2]).toMatchObject({ start: 3300, end: 3400 });
  expect(RANGE_START).toBe(2758);
  expect(RANGE_END).toBe(3347);
  expect(KEPT_ARCS).toEqual([
    { start: 3347, end: 7235 },
    { start: 0, end: 2758 },
  ]);
  expect(BAMHI_CUT).toBe(701);
  expect(RANGE_LENGTH).toBe(589);
  expect(RETAINED_LENGTH).toBe(6646);
  expect(ROTATION_A.length).toBe(PLASMID_LENGTH);
  expect(ROTATION_A.slice(0, 6)).toBe("AATTCA");
  expect(PLASMID_NAME).toBe("GIBSON_PLASMID_7235");
  // The fixture is motif-free apart from the intended sites, so no accidental
  // catalogue site can win the wizard's first-match rule.
  const catalogued = [
    "GAATTC",
    "GGATCC",
    "AAGCTT",
    "GCGGCCGC",
    "CTCGAG",
    "GTCGAC",
    "TCTAGA",
    "CCATGG",
    "CATATG",
    "CTGCAG",
    "GGTACC",
    "GAGCTC",
    "CCCGGG",
    "GATATC",
    "GATC",
  ];
  const hits: string[] = [];
  for (const motif of catalogued) {
    const patterns = new Set([motif, reverseComplement(motif)]);
    for (const pattern of patterns) {
      let at = RESIDUES.indexOf(pattern);
      while (at >= 0) {
        hits.push(`${pattern}@${String(at)}`);
        at = RESIDUES.indexOf(pattern, at + 1);
      }
    }
  }
  expect(
    hits
      .filter(
        (hit) =>
          !hit.startsWith("GAATTC@2844") &&
          !hit.startsWith("GGATCC@700") &&
          !hit.startsWith("GATC@701"),
      )
      .sort(),
    "the fixture must contain only the two intended catalogue sites",
  ).toEqual([]);
});

/** The option value (the document id) a select uses for one name. */
async function optionValueFor(dialog: Locator, testId: string, name: string): Promise<string> {
  const value = await dialog
    .getByTestId(testId)
    .locator("option", { hasText: name })
    .first()
    .getAttribute("value");
  expect(value, `${testId} has no option named ${name}`).not.toBeNull();
  return value!;
}

test("a source change while a vector design is in flight must not publish the old design", async () => {
  const root = createWorkspaceRoot();
  const fixture = writePlasmid(path.join(root, "fixtures"));
  const { app, page } = await launchApp(root);
  try {
    await openFileThroughSeam(page, app, fixture, 1);
    // A real 40 kb no-site molecule keeps the science call in flight long
    // enough for the two user actions below; no stubbed delay and no
    // production hook. Both molecules default to the PCR preparation.
    await createDnaDocument(page, BIG_VECTOR_NAME, bigVectorResidues(), "circular", 2);
    await createDnaDocument(page, NO_SITE_VECTOR_NAME, noSiteVectorResidues(), "circular", 3);
    await activateDocument(page, BIG_VECTOR_NAME);
    const dialog = await openGibsonAssembly(page);
    const replacement = await optionValueFor(dialog, "assembly-vector-source", NO_SITE_VECTOR_NAME);
    await expect(dialog.getByTestId("assembly-gibson-linearization-pcr")).toBeChecked();
    await expect(dialog.getByTestId("assembly-gibson-vector-pcr-hint")).toContainText("position 1");

    // Record whether the busy state was ever painted between the click and the
    // source change. The in-flight window is a real code hazard (the publish is
    // unconditional) but it is only observable through the UI if the science
    // call outlives two user actions; the trace is the evidence either way.
    await page.evaluate(() => {
      interface Step {
        readonly button: string;
        readonly title: string;
      }
      const trace: Step[] = [];
      (window as unknown as { __gibsonDesignTrace?: Step[] }).__gibsonDesignTrace = trace;
      const read = (): Step => ({
        button:
          document
            .querySelector('[data-testid="assembly-gibson-vector-design"]')
            ?.textContent?.trim() ?? "",
        title:
          document
            .querySelector('[data-testid="assembly-vector-workspace-title"]')
            ?.textContent?.trim() ?? "",
      });
      trace.push(read());
      new MutationObserver(() => {
        const next = read();
        const last = trace[trace.length - 1];
        if (last === undefined || next.button !== last.button || next.title !== last.title) {
          trace.push(next);
        }
      }).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      });
    });
    const started = Date.now();
    await page.evaluate((sourceId) => {
      const design = document.querySelector<HTMLButtonElement>(
        '[data-testid="assembly-gibson-vector-design"]',
      );
      const select = document.querySelector<HTMLSelectElement>(
        '[data-testid="assembly-vector-source"]',
      );
      if (design === null || select === null) {
        throw new Error("the design button or source select is not mounted");
      }
      design.click();
      select.value = sourceId;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }, replacement);
    await expect(dialog.getByTestId("assembly-vector-workspace-title")).toContainText(
      NO_SITE_VECTOR_NAME,
    );
    await expect
      .poll(
        async () =>
          (await dialog.getByTestId("assembly-gibson-vector-design").textContent())?.trim() ?? "",
        { timeout: 60_000 },
      )
      .toBe("Design PCR primers");
    const elapsed = Date.now() - started;
    const trace = await page.evaluate(
      () =>
        (
          window as unknown as {
            __gibsonDesignTrace?: { button: string; title: string }[];
          }
        ).__gibsonDesignTrace ?? [],
    );
    test.info().annotations.push({
      type: "in-flight-design",
      description: `states ${JSON.stringify(trace)} over ${String(elapsed)} ms`,
    });

    const currentPlan = await plannedVectorSequence(page, dialog);
    const stale =
      (await dialog.getByTestId("assembly-gibson-vector-primers").count()) === 1
        ? await vectorPrimerPanel(dialog)
        : null;
    expect(
      stale === null || currentPlan.startsWith(stale.forward),
      `after the source changed to ${NO_SITE_VECTOR_NAME}, a published vector design must belong to the new plan; observed ${JSON.stringify(stale)} against the plan beginning ${currentPlan.slice(0, 60)}`,
    ).toBe(true);
    // The stale publication must also not make the new plan runnable: the
    // vector pair was cleared with the source, so Assemble stays refused with
    // the plan's own reason.
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-assemble-reason-code")).toHaveText(
      "assembly.wizard.vector-primers-required",
    );
    await expect(dialog.getByTestId("assembly-product-create")).toBeDisabled();
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("changing the middle fragment's source invalidates every pair that touches it", async () => {
  const root = createWorkspaceRoot();
  const fixture = writePlasmid(path.join(root, "fixtures"));
  const { app, page } = await launchApp(root);
  try {
    await openFileThroughSeam(page, app, fixture, 1);
    const inserts = ["RELAY_A", "RELAY_B", "RELAY_C"] as const;
    await createDnaDocument(page, RELAY_VECTOR_NAME, relayVectorResidues(), "circular", 2);
    for (const [index, name] of inserts.entries()) {
      await createDnaDocument(page, name, relayInsertResidues(index), "linear", 3 + index);
    }
    await createDnaDocument(page, "RELAY_SPARE", relayInsertResidues(9), "linear", 6);
    await activateDocument(page, RELAY_VECTOR_NAME);

    // Three inserts open in the multi entry, which starts with two rows and
    // appends the third through its add path.
    const dialog = await openGibsonMultiAssembly(page);
    // GP4: three rows are a compact list with only the active row's editor.
    await expect(dialog.getByTestId("assembly-fragment-list-row-0")).toBeVisible();
    await expect(dialog.getByTestId("assembly-fragment-list-row-1")).toBeVisible();
    await dialog.getByTestId("assembly-add-document").click();
    await expect(dialog.getByTestId("assembly-fragment-list-row-2")).toBeVisible();
    for (const [index, name] of inserts.entries()) {
      await activateRow(dialog, index);
      const value = await optionValueFor(dialog, `assembly-row-source-${String(index)}`, name);
      await dialog.getByTestId(`assembly-row-source-${String(index)}`).selectOption(value);
      await dialog.getByTestId(`assembly-row-template-${String(index)}`).check();
    }

    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-gibson-choose-primers").click();
    const primerDialog = page.getByTestId("assembly-primer-dialog");
    await expect(primerDialog).toBeVisible();
    await primerDialog.getByTestId("assembly-primer-overlap-40").check();
    await primerDialog.getByTestId("assembly-primer-choose").click();
    await expect(primerDialog).toHaveCount(0);
    await dialog.getByTestId("assembly-tab-fragments").click();
    for (const index of [0, 1, 2]) {
      await activateRow(dialog, index);
      // D10: secondary facts are reachable without duplicating the workbench.
      const summary = dialog.getByTestId(`assembly-row-primers-summary-${String(index)}`);
      const disclosure = dialog.getByTestId(`assembly-row-details-summary-${String(index)}`);
      await expect(summary).toHaveCount(1);
      await expect(summary).toBeHidden();
      await disclosure.press("Enter");
      await expect(summary).toBeVisible();
      await disclosure.press("Enter");
      await expect(summary).toBeHidden();
    }

    await dialog.getByTestId("assembly-tab-product").click();
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    await expect(dialog.getByTestId("assembly-product-composition-0")).toHaveText(
      `${RELAY_VECTOR_NAME} (forward) then RELAY_A (forward) then RELAY_B (forward) then RELAY_C (forward)`,
    );

    // Change the middle row's source. Rows A and C carry the tails that anneal
    // to B's two ends, so their pairs are stale; row C's reverse primer is the
    // only untouched edge (the circular closure back to the vector), but a
    // pair is one design and must be revalidated as a whole.
    await dialog.getByTestId("assembly-tab-fragments").click();
    await activateRow(dialog, 1);
    const spare = await optionValueFor(dialog, "assembly-row-source-1", "RELAY_SPARE");
    await dialog.getByTestId("assembly-row-source-1").selectOption(spare);

    expect(
      await dialog.getByTestId("assembly-products").count(),
      "the product built for the old middle fragment must be gone",
    ).toBe(0);
    const surviving: string[] = [];
    for (const index of [0, 1, 2]) {
      await activateRow(dialog, index);
      if (
        (await dialog.getByTestId(`assembly-row-primers-summary-${String(index)}`).count()) === 1
      ) {
        surviving.push(`row ${String(index)} (${inserts[index]})`);
      }
    }
    expect(
      surviving,
      `changing RELAY_B's source must invalidate row 0 (RELAY_A), row 1 (RELAY_B) and row 2 (RELAY_C); these pairs survived: ${JSON.stringify(surviving)}`,
    ).toEqual([]);
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("a complete one-insert plan is ready to assemble without a Run click", async () => {
  const root = createWorkspaceRoot();
  const fixture = writePlasmid(path.join(root, "fixtures"));
  const { app, page } = await launchApp(root);
  try {
    await openFileThroughSeam(page, app, fixture, 1);
    await createDnaDocument(page, RELAY_VECTOR_NAME, relayVectorResidues(), "circular", 2);
    await createDnaDocument(page, "RELAY_A", relayInsertResidues(0), "linear", 3);
    await activateDocument(page, RELAY_VECTOR_NAME);

    const dialog = await openGibsonAssembly(page);
    await dialog.getByTestId("assembly-tab-fragments").click();
    // The single slot is already present; name the insert so the plan is the
    // 600 bp vector and RELAY_A, never the opened plasmid.
    await expect(dialog.getByTestId("assembly-insert-slot")).toBeVisible();
    await dialog
      .getByTestId("assembly-row-source-0")
      .selectOption(await optionValueFor(dialog, "assembly-row-source-0", "RELAY_A"));
    await expect(dialog.getByTestId("assembly-row-facts-0")).toContainText("180 bp");
    await dialog.getByTestId("assembly-row-template-0").check();

    // Before the pair exists the plan cannot be expressed, so the footer names
    // its own reason instead of asking for a run that could not answer.
    await dialog.getByTestId("assembly-tab-product").click();
    await expect(dialog.getByTestId("assembly-assemble-reason-code")).toHaveText(
      "assembly.wizard.primers-required",
    );
    await expect(dialog.getByTestId("assembly-product-create")).toBeDisabled();

    // Designing the pair completes the plan, and the product follows it: the
    // Product tab has an answer and an enabled Assemble without a Run click.
    await dialog.getByTestId("assembly-gibson-choose-primers").click();
    const primerDialog = page.getByTestId("assembly-primer-dialog");
    await primerDialog.getByTestId("assembly-primer-overlap-40").check();
    await primerDialog.getByTestId("assembly-primer-choose").click();
    await expect(primerDialog).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-assemble-reason")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product-create")).toBeEnabled();
    await expect(dialog.getByTestId("assembly-product-preview-canvas")).toBeVisible();

    // Reading the planned vector is a tab switch, not a plan change: the
    // answer and its chosen product stay published across it.
    await dialog.getByTestId("assembly-tab-vector").click();
    const plannedLength = await plannedVectorLength(dialog);
    await dialog.getByTestId("assembly-tab-product").click();
    // Product contract: a sole candidate is selected without a radio.
    await expect(dialog.getByTestId("assembly-product-row-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(dialog.getByTestId("assembly-product-select-0")).toHaveCount(0);
    const productLength = Number(
      ((await dialog.getByTestId("assembly-product-length-0").textContent()) ?? "").replace(
        /[^0-9]/gu,
        "",
      ),
    );
    // The join shares the 40 bp homology at each junction instead of
    // duplicating it, so the product is the vector plus the insert's own 180 bp.
    expect(
      productLength,
      "the answer must be the plan's own: the vector plus the 180 bp insert",
    ).toBe(plannedLength + 180);

    // GU1: a designed policy supplies the minimum, so the optional detection
    // threshold is subordinate and cannot invalidate the plan. An edit and its
    // undo still leave one plan and one answer.
    await expect(dialog.getByTestId("assembly-overlap-derived-minimum")).toContainText(
      "Derived minimum from the designed overlaps",
    );
    await expect(dialog.getByTestId("assembly-overlap")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    await expect(dialog.getByTestId("assembly-products-summary")).toContainText("1 product");
    await expect(dialog.getByTestId("assembly-assemble-reason")).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-product-create")).toBeEnabled();

    // The same plan assembles in one pass, without a run of its own.
    await dialog.getByTestId("assembly-product-create").click();
    await expect(page.getByTestId("status-message")).toContainText("History nodes");
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("the mode's model and limits live in the step's technical disclosure", async () => {
  const root = createWorkspaceRoot();
  const fixture = writePlasmid(path.join(root, "fixtures"));
  const { app, page } = await launchApp(root);
  try {
    await openFileThroughSeam(page, app, fixture, 1);
    const dialog = await openGibsonAssembly(page);
    await dialog.getByTestId("assembly-tab-fragments").click();
    // Fragment contract: expand the secondary paste method.
    await dialog.getByTestId("assembly-paste-summary").click();
    await dialog.getByTestId("assembly-paste-text").fill(RESIDUES.slice(0, 120));
    await dialog.getByTestId("assembly-add-paste").click();
    await dialog.getByTestId("assembly-tab-product").click();

    // The disclosure is closed by default, and the limits are inside it, not
    // beside the plan.
    const disclosure = dialog.getByTestId("assembly-operation");
    expect(await disclosure.getAttribute("open")).toBeNull();
    const panel = dialog.getByRole("tabpanel");
    await expect(panel.getByTestId("assembly-limits")).toHaveCount(0);
    await expect(disclosure.getByTestId("assembly-limits")).toHaveCount(1);

    // The disclosure owns the model's limits; the primary panel keeps only
    // the rule and the controls.
    await disclosure.locator("summary").click();
    await expect(disclosure).toContainText("Model and limits");
    await expect(disclosure).toContainText("Also save each PCR product");
    await expect(disclosure).toContainText("intermediate linear DNA document");
    await expect(disclosure).toContainText("assembly.product.choice-required");
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("the wizard's Recent and Browse ports open a real source", async () => {
  const root = createWorkspaceRoot();
  const fixture = writePlasmid(path.join(root, "fixtures"));
  const second = writeGenbank(
    path.join(root, "fixtures"),
    NO_SITE_VECTOR_NAME,
    noSiteVectorResidues(),
  );
  const { app, page } = await launchApp(root);
  try {
    await openFileThroughSeam(page, app, fixture, 1);
    const dialog = await openGibsonAssembly(page);

    // Browse the vector: the shell's picker opens the second file and the
    // opened document becomes the vector through the selector's own path.
    await app.evaluate((_electron, next) => {
      const seam = (
        globalThis as typeof globalThis & {
          __slapgeneTestSeam?: { setNextOpenPath(path: string | null): void };
        }
      ).__slapgeneTestSeam;
      if (seam === undefined) throw new Error("dialog seam is not published");
      seam.setNextOpenPath(next);
    }, second);
    await dialog.getByTestId("assembly-source-browse-vector").click();
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await expect(dialog.getByTestId("assembly-vector-workspace-title")).toContainText(
      NO_SITE_VECTOR_NAME,
    );
    // The facts line reports the planned part, which the wizard linearises for
    // the assembly; its length is the opened file's own 2,000 bp.
    await expect(dialog.getByTestId("assembly-vector-facts")).toContainText("2,000 bp");

    // A cancelled picker changes nothing: no row, no notice, no new document.
    await app.evaluate((_electron) => {
      const seam = (
        globalThis as typeof globalThis & {
          __slapgeneTestSeam?: { setNextOpenPath(path: string | null): void };
        }
      ).__slapgeneTestSeam;
      seam?.setNextOpenPath(null);
    });
    await dialog.getByTestId("assembly-tab-fragments").click();
    await dialog.getByTestId("assembly-source-browse-fragments").click();
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    // A cancelled picker leaves the single slot present and still empty.
    await expect(dialog.getByTestId("assembly-insert-slot")).toBeVisible();
    await expect(dialog.getByTestId("assembly-row-source-0")).toHaveValue("");

    // Recent lists the session's files in store order and adds the chosen one
    // as a fragment row.
    await dialog.getByTestId("assembly-source-recent-fragments").click();
    const entries = dialog.getByTestId(/^assembly-source-recent-fragments-\d+$/u);
    await expect(entries).toHaveCount(2);
    await entries.filter({ hasText: PLASMID_NAME }).click();
    await expect(dialog.getByTestId("assembly-row-facts-0")).toContainText("7,235 bp");
    await expect(dialog.getByTestId("assembly-row-source-0")).not.toHaveValue("");
    // Choosing from the list hands focus back to the port that owned it.
    await expect(dialog.getByTestId("assembly-source-recent-fragments")).toBeFocused();

    // Escape closes the open list before the dialog. The second Escape is the
    // dialog's own close, proving the first one did not leak through.
    await dialog.getByTestId("assembly-tab-vector").click();
    await dialog.getByTestId("assembly-source-recent-vector").click();
    const recentVectorList = dialog.getByRole("list", {
      name: "Recent files for the vector",
    });
    await expect(recentVectorList).toBeVisible();
    await expect(dialog.getByTestId("assembly-source-recent-vector")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await expect(recentVectorList).toHaveCount(0);
    await expect(dialog.getByTestId("assembly-source-recent-vector")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await expect(dialog.getByTestId("assembly-source-recent-vector")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // The old refusal code is gone from the dialog entirely.
    expect(await dialog.locator("text=assembly.source.recent-browse-unsupported").count()).toBe(0);
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("a multi-record Browse pick keeps the shell's record chooser above the wizard", async () => {
  const root = createWorkspaceRoot();
  const fixtures = path.join(root, "fixtures");
  const fixture = writePlasmid(fixtures);
  const firstRecord = writeGenbank(fixtures, "MULTI_RECORD_A", noSiteVectorResidues());
  const secondRecord = writeGenbank(fixtures, "MULTI_RECORD_B", noSiteVectorResidues());
  const multi = path.join(fixtures, "TWO_RECORDS.gb");
  writeFileSync(
    multi,
    `${readFileSync(firstRecord, "utf8")}${readFileSync(secondRecord, "utf8")}`,
    "utf8",
  );
  const { app, page } = await launchApp(root);
  try {
    await openFileThroughSeam(page, app, fixture, 1);
    const dialog = await openGibsonAssembly(page);
    await dialog.getByTestId("assembly-tab-fragments").click();
    await app.evaluate((_electron, next) => {
      const seam = (
        globalThis as typeof globalThis & {
          __slapgeneTestSeam?: { setNextOpenPath(path: string | null): void };
        }
      ).__slapgeneTestSeam;
      if (seam === undefined) throw new Error("dialog seam is not published");
      seam.setNextOpenPath(next);
    }, multi);
    await dialog.getByTestId("assembly-source-browse-fragments").click();

    // The shell's record chooser owns the screen; the wizard keeps its state
    // behind it instead of painting over it.
    const chooser = page.getByTestId("record-chooser");
    await expect(chooser).toBeVisible();
    await expect(page.getByTestId("assembly-dialog")).toBeHidden();

    // Closing the chooser is a cancelled picker: no record opens, no source is
    // filled, and the wizard returns with the plan untouched.
    await chooser.getByTestId("record-chooser-cancel").click();
    await expect(page.getByTestId("assembly-dialog")).toBeVisible();
    // A cancelled picker leaves the single slot present and still empty.
    await expect(dialog.getByTestId("assembly-insert-slot")).toBeVisible();
    await expect(dialog.getByTestId("assembly-row-source-0")).toHaveValue("");
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("an open source list does not swallow Escape from a nested dialog", async () => {
  const root = createWorkspaceRoot();
  const fixture = writePlasmid(path.join(root, "fixtures"));
  const { app, page } = await launchApp(root);
  try {
    await openFileThroughSeam(page, app, fixture, 1);
    await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
    await page
      .getByRole("menu", { name: "Actions menu" })
      .getByRole("menuitem", { name: "Gibson Assembly®", exact: true })
      .click();
    await page
      .getByRole("menu", { name: "Gibson Assembly®" })
      .getByRole("menuitem", { name: "Insert Multiple Fragments…", exact: true })
      .click();
    const dialog = page.getByTestId("assembly-dialog");
    await expect(dialog).toBeVisible();

    // Leave the Recent… list open, then stack the fragment-count dialog on top.
    await dialog.getByTestId("assembly-source-recent-fragments").click();
    await expect(
      dialog.getByRole("list", { name: "Recent files for the fragment rows" }),
    ).toBeVisible();
    await dialog.getByTestId("assembly-fragments-count-open").click();
    const countDialog = page.getByTestId("assembly-fragments-count-dialog");
    await expect(countDialog).toBeVisible();

    // The count dialog owns Escape: the first key closes it, not the list and
    // not the wizard behind it.
    await page.keyboard.press("Escape");
    await expect(countDialog).toHaveCount(0);
    await expect(page.getByTestId("assembly-dialog")).toBeVisible();
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});
