/**
 * VR04b: Golden Gate preparation graphics over authoritative science facts.
 *
 * The fixture is a realistic annotated 2,400 bp vector and 464 bp insert with
 * hand-computed BsaI sites, replacement interval, cut-delimited retained and
 * excluded arcs, kept insert piece, overhangs, product and History/create
 * payload. Nothing here calls the helper under test to derive an expected
 * value: the expected numbers are written independently in the fixture.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { moleculeDocumentFromDraft } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import { goldenGateSiteSummary } from "@slapgene/science";
import {
  goldenGateCreation,
  goldenGateFragmentReports,
  goldenGateJunctionReadouts,
  runAssembly,
  assemblyScienceEngine,
  draftFromDocument,
} from "../../src/renderer/src/assembly-model";
import type { AssemblySuccess } from "../../src/renderer/src/components/assembly/assembly-helpers";
import {
  createPayload,
  goldenGateCreationInput,
} from "../../src/renderer/src/components/assembly/assembly-creation";
import {
  goldenGateInsertOverlay,
  goldenGateInsertPreparationFor,
  goldenGateProductSchematicView,
  goldenGateSitesReasonFor,
  goldenGateVectorOverlay,
  goldenGateVectorPreparationFor,
  goldenGateVectorSiteRows,
  selectedGoldenGateProductJunctionsFor,
} from "../../src/renderer/src/components/assembly/assembly-derivations";
import { GoldenGateVectorPreparationFigure } from "../../src/renderer/src/components/assembly/golden-gate-vector-preparation";
import { FragmentsPartPreview } from "../../src/renderer/src/components/assembly/fragments-part-preview";
import { GoldenGateProductSummary } from "../../src/renderer/src/components/assembly/product-previews";
import { junctionEmptyReason } from "../../src/renderer/src/components/assembly/product-step";
import { sequenceFocusAvailability } from "../../src/renderer/src/components/assembly/product-inspector";
import { JunctionPanel } from "../../src/renderer/src/components/wizard/JunctionPanel";
import { JunctionEvidenceView } from "../../src/renderer/src/components/wizard/JunctionEvidenceView";
import type { PlannedPart } from "../../src/renderer/src/assembly-wizard-model";
import {
  VR04_GG_EXPECTED,
  VR04_GG_EXPECTED_PRODUCT,
  VR04_GG_INSERT,
  VR04_GG_INSERT_FEATURES,
  VR04_GG_INSERT_NAME,
  VR04_GG_VECTOR,
  VR04_GG_VECTOR_FEATURES,
  VR04_GG_VECTOR_NAME,
} from "../fixtures/vr04-golden-gate";

function sourceModel(sequence: string, features = VR04_GG_VECTOR_FEATURES) {
  return moleculeDocumentFromDraft({
    documentId: "vr04-doc",
    name: VR04_GG_VECTOR_NAME,
    molecule: "dna",
    topology: "circular",
    residues: sequence,
    features,
  });
}

function vectorSummary() {
  const summary = goldenGateSiteSummary(VR04_GG_VECTOR, "circular", "BsaI");
  if (!summary.ok) throw new Error(summary.message);
  return summary;
}

async function resolvedProduct(): Promise<AssemblySuccess["products"][number]> {
  const vector = draftFromDocument(sourceModel(VR04_GG_VECTOR));
  const insertDoc = moleculeDocumentFromDraft({
    documentId: "vr04-insert-doc",
    name: VR04_GG_INSERT_NAME,
    molecule: "dna",
    topology: "linear",
    residues: VR04_GG_INSERT,
    features: VR04_GG_INSERT_FEATURES,
  });
  const insert = draftFromDocument(insertDoc);
  const outcome = await runAssembly(assemblyScienceEngine(), "golden-gate", [vector, insert]);
  if (!outcome.ok) throw new Error(outcome.message);
  const product = outcome.products[0];
  if (product === undefined) throw new Error("no product returned");
  return product;
}

describe("VR04 realistic Golden Gate fixture and authoritative facts", () => {
  it("matches the independently computed sites, region, piece, overhangs and product", async () => {
    const summary = vectorSummary();
    expect(summary.sites).toEqual(VR04_GG_EXPECTED.vectorSites);
    expect(summary.region).toEqual(VR04_GG_EXPECTED.vectorRegion);

    const reports = goldenGateFragmentReports(
      [
        {
          rowKey: "insert-0",
          name: VR04_GG_INSERT_NAME,
          residues: VR04_GG_INSERT,
          topology: "linear",
          orientation: "+",
        },
      ],
      "BsaI",
    );
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      rowKey: "insert-0",
      name: VR04_GG_INSERT_NAME,
      orientation: "+",
      length: VR04_GG_EXPECTED.insertLength,
      left: VR04_GG_EXPECTED.insertOverhangs.left,
      right: VR04_GG_EXPECTED.insertOverhangs.right,
      pieceStart: VR04_GG_EXPECTED.insertPiece.pieceStart,
      pieceEnd: VR04_GG_EXPECTED.insertPiece.pieceEnd,
      pieceLength: VR04_GG_EXPECTED.insertPiece.pieceLength,
      error: null,
    });

    const vectorBefore = JSON.stringify(VR04_GG_VECTOR);
    const insertBefore = JSON.stringify(VR04_GG_INSERT);
    const product = await resolvedProduct();
    expect(product.residues).toBe(VR04_GG_EXPECTED_PRODUCT);
    expect(product.length).toBe(VR04_GG_EXPECTED.productLength);
    expect(product.topology).toBe("circular");
    expect(product.composition).toEqual([
      { part: 0, name: VR04_GG_VECTOR_NAME, orientation: "+" },
      { part: 1, name: VR04_GG_INSERT_NAME, orientation: "+" },
    ]);
    expect(product.junctions).toEqual(VR04_GG_EXPECTED.productJunctions);
    // The source sequences were not mutated by planning or assembly.
    expect(JSON.stringify(VR04_GG_VECTOR)).toBe(vectorBefore);
    expect(JSON.stringify(VR04_GG_INSERT)).toBe(insertBefore);

    expect(goldenGateJunctionReadouts(product.junctions, product.composition)).toEqual([
      {
        position: 0,
        overhang: "TTGC",
        leftName: VR04_GG_INSERT_NAME,
        rightName: VR04_GG_VECTOR_NAME,
      },
      {
        position: 1588,
        overhang: "AAGC",
        leftName: VR04_GG_VECTOR_NAME,
        rightName: VR04_GG_INSERT_NAME,
      },
    ]);
  });

  it("projects the vector preparation, its selected cuts and the separate overlay layer", () => {
    const summary = vectorSummary();
    expect(goldenGateSiteSummary(VR04_GG_VECTOR, "circular", "BsaI")).toEqual({
      ok: true,
      sites: VR04_GG_EXPECTED.vectorSites,
      region: VR04_GG_EXPECTED.vectorRegion,
    });
    const prep = goldenGateVectorPreparationFor(summary, "BsaI", VR04_GG_EXPECTED.vectorLength);
    expect(prep).toMatchObject({
      state: "resolved",
      enzyme: "BsaI",
      sourceLength: VR04_GG_EXPECTED.vectorLength,
      sites: [
        { position: 20, strand: -1, cut: 15, label: "BsaI · cut 16" },
        { position: 820, strand: 1, cut: 827, label: "BsaI · cut 828" },
      ],
      region: VR04_GG_EXPECTED.vectorRegion,
      retained: VR04_GG_EXPECTED.vectorRetained,
      excluded: VR04_GG_EXPECTED.vectorExcluded,
      description: VR04_GG_EXPECTED.vectorRegionText,
      pendingReason: null,
      refusal: null,
    });
    expect(goldenGateSitesReasonFor("BsaI", prep)).toBeNull();
    const rows = goldenGateVectorSiteRows(prep);
    expect(rows.map((row) => row.key)).toEqual([
      "goldengate:BsaI:15:20",
      "goldengate:BsaI:827:820",
    ]);

    const overlay = goldenGateVectorOverlay(prep);
    expect(overlay.markers.map((marker) => [marker.position, marker.label, marker.id])).toEqual([
      [15, "BsaI · cut 16", "goldengate-cut-0"],
      [827, "BsaI · cut 828", "goldengate-cut-1"],
    ]);
    expect(overlay.markers.every((marker) => marker.selected && marker.priority)).toBe(true);
    expect(overlay.highlightGroups).toEqual([
      {
        spans: [{ start: 827, end: 2415 }],
        token: "--og-color-accent",
        className: "golden-gate-preview--retained",
      },
      {
        spans: [{ start: 15, end: 827 }],
        token: "--og-color-danger",
        className: "golden-gate-preview--excluded",
      },
    ]);
  });

  it("distinguishes vector pending, refused and resolved preparation states", () => {
    const pending = goldenGateVectorPreparationFor(null, "BsaI", null);
    expect(pending.state).toBe("pending");
    expect(pending.pendingReason).toContain("vector source");

    const noSites = goldenGateSiteSummary("A".repeat(120), "circular", "BsaI");
    expect(noSites.ok).toBe(true);
    const notTwo = goldenGateVectorPreparationFor(noSites, "BsaI", 120);
    expect(notTwo.state).toBe("pending");
    expect(notTwo.region).toBeNull();
    expect(notTwo.retained).toBeNull();
    expect(notTwo.excluded).toBeNull();
    expect(notTwo.pendingReason).toContain("needs exactly two");

    const invalidSequence = goldenGateSiteSummary("", "circular", "BsaI");
    expect(invalidSequence.ok).toBe(false);
    const refusedPrep = goldenGateVectorPreparationFor(invalidSequence, "BsaI", 0);
    expect(refusedPrep.state).toBe("refused");
    expect(refusedPrep.refusal?.code).toBe("science.golden-gate-assembly.empty-sequence");
    expect(goldenGateSitesReasonFor("BsaI", refusedPrep)).toContain("no residues");
    expect(goldenGateVectorOverlay(refusedPrep)).toEqual({ markers: [], highlightGroups: [] });
  });

  it("projects the insert preparation and distinguishes refused reports", () => {
    const report = goldenGateFragmentReports(
      [
        {
          rowKey: "insert-0",
          name: VR04_GG_INSERT_NAME,
          residues: VR04_GG_INSERT,
          topology: "linear",
          orientation: "+",
        },
      ],
      "BsaI",
    )[0]!;
    const prep = goldenGateInsertPreparationFor(report);
    expect(prep).toMatchObject({
      state: "resolved",
      kept: [{ start: 19, end: 439 }],
      excluded: VR04_GG_EXPECTED.insertExcluded,
      pieceStart: 19,
      pieceEnd: 439,
      pieceLength: 420,
      left: "AAGC",
      right: "TTGC",
      refusal: null,
    });
    const overlay = goldenGateInsertOverlay(prep, "BsaI");
    expect(overlay.markers.map((marker) => [marker.position, marker.label])).toEqual([
      [19, "BsaI · cut 20"],
      [439, "BsaI · cut 440"],
    ]);
    expect(overlay.highlightGroups.map((group) => [group.className, group.spans])).toEqual([
      ["golden-gate-preview--retained", [{ start: 19, end: 439 }]],
      [
        "golden-gate-preview--excluded",
        [
          { start: 0, end: 19 },
          { start: 439, end: 464 },
        ],
      ],
    ]);

    const refusedReport = goldenGateFragmentReports(
      [
        {
          rowKey: "bad",
          name: "No sites",
          residues: "A".repeat(30),
          topology: "linear",
          orientation: "+",
        },
      ],
      "BsaI",
    )[0]!;
    const refused = goldenGateInsertPreparationFor(refusedReport);
    expect(refused.state).toBe("refused");
    expect(refused.refusal?.code).toBe("science.golden-gate-assembly.pcr-then-digest-unsupported");
    expect(goldenGateInsertOverlay(refused, "BsaI")).toEqual({
      markers: [],
      highlightGroups: [],
    });
    expect(goldenGateInsertPreparationFor(null).state).toBe("pending");
  });

  it("projects the product junctions, windows, evidence and proportional schematic", async () => {
    const product = await resolvedProduct();
    const reports = goldenGateFragmentReports(
      [
        {
          rowKey: "insert-0",
          name: VR04_GG_INSERT_NAME,
          residues: VR04_GG_INSERT,
          topology: "linear",
          orientation: "+",
        },
      ],
      "BsaI",
    );
    const junctions = selectedGoldenGateProductJunctionsFor({
      product,
      candidateKey: "product-choice-0",
    });
    expect(junctions).toHaveLength(2);
    expect(junctions.map((junction) => junction.id)).toEqual(["junction-0", "junction-1"]);
    expect(junctions.map((junction) => [junction.position, junction.evidence?.closure])).toEqual([
      [0, true],
      [1588, false],
    ]);
    expect(junctions[0]).toMatchObject({
      positionLabel: "+0",
      overlapLength: null,
      tmCelsius: null,
      leftLabel: VR04_GG_INSERT_NAME,
      rightLabel: VR04_GG_VECTOR_NAME,
      windows: [
        { start: 1978, end: 2008 },
        { start: 0, end: 30 },
      ],
      evidence: {
        candidateKey: "product-choice-0",
        junctionKey: "junction-0",
        status: "resolved",
        fusionBoundary: 0,
        closure: true,
        compatible: true,
        evidence: {
          kind: "physical-ends",
          left: { kind: "5'", sequence: "GCAA" },
          right: { kind: "5'", sequence: "TTGC" },
        },
      },
    });
    expect(junctions[1]).toMatchObject({
      positionLabel: "+1588",
      overlapLength: null,
      tmCelsius: null,
      leftLabel: VR04_GG_VECTOR_NAME,
      rightLabel: VR04_GG_INSERT_NAME,
      windows: [{ start: 1558, end: 1618 }],
      evidence: {
        junctionKey: "junction-1",
        closure: false,
        fusionBoundary: 1588,
        evidence: {
          kind: "physical-ends",
          left: { kind: "5'", sequence: "GCTT" },
          right: { kind: "5'", sequence: "AAGC" },
        },
      },
    });
    expect(junctions[1]?.sequence).toContain("|");

    const view = goldenGateProductSchematicView({
      product,
      junctions,
      reports,
    });
    expect(view).toMatchObject({ state: "ready", topology: "circular", productLength: 2008 });
    expect(view?.contributions).toEqual([
      {
        key: "part-0",
        name: VR04_GG_VECTOR_NAME,
        length: 1588,
        orientation: "+",
        placement: { start: 0, end: 1588 },
      },
      {
        key: "part-1",
        name: VR04_GG_INSERT_NAME,
        length: 420,
        orientation: "+",
        placement: { start: 1588, end: 2008 },
      },
    ]);
    expect(view?.joins.map((join) => [join.key, join.afterKey, join.closure])).toEqual([
      ["junction-0", "part-1", true],
      ["junction-1", "part-0", false],
    ]);

    const direct = sequenceFocusAvailability({
      productValid: true,
      junction: junctions[1] ?? null,
      payload: {
        name: "VR04 assembled vector",
        molecule: "dna",
        topology: "circular",
        residues: product.residues,
      },
      selection: null,
    });
    expect(direct).toEqual({ enabled: true, target: { kind: "point", position: 1588 } });
    const closing = sequenceFocusAvailability({
      productValid: true,
      junction: junctions[0] ?? null,
      payload: {
        name: "VR04 assembled vector",
        molecule: "dna",
        topology: "circular",
        residues: product.residues,
      },
      selection: null,
    });
    // The published origin position 0 is exact, not a missing-position fallback.
    expect(closing).toEqual({ enabled: true, target: { kind: "point", position: 0 } });
  });

  it("records the exact create payload and one GOLDEN GATE ASSEMBLY History node", async () => {
    const summary = vectorSummary();
    const product = await resolvedProduct();
    const reports = goldenGateFragmentReports(
      [
        {
          rowKey: "insert-0",
          name: VR04_GG_INSERT_NAME,
          residues: VR04_GG_INSERT,
          topology: "linear",
          orientation: "+",
        },
      ],
      "BsaI",
    );
    const creationInput = goldenGateCreationInput({
      enzyme: "BsaI",
      vectorName: VR04_GG_VECTOR_NAME,
      vectorSiteSummary: summary,
      reports,
      productLength: product.length,
      productSelection: { index: 0, count: 1 },
    });
    const creation = goldenGateCreation(creationInput);
    expect(creation.label).toBe(VR04_GG_EXPECTED.creationLabel);
    expect(creation.parameters).toEqual({
      operation: "golden-gate-assembly",
      enzyme: "BsaI",
      vector: {
        name: VR04_GG_VECTOR_NAME,
        replace: { start: 20, end: 820, length: 800 },
      },
      insert: {
        name: VR04_GG_INSERT_NAME,
        orientation: "forward",
        start: 19,
        end: 439,
        length: 420,
      },
      overhangs: { left: "AAGC", right: "TTGC" },
      length: 2008,
      fidelity: "not-predicted",
    });
    const payload = createPayload({
      product: product.residues,
      topology: product.topology,
      productName: "VR04 assembled vector",
      mode: "golden-gate",
      runPartNames: [VR04_GG_VECTOR_NAME, VR04_GG_INSERT_NAME],
      features: undefined,
      primers: undefined,
      provenance: undefined,
      creation,
    });
    expect(payload).toEqual({
      name: "VR04 assembled vector",
      molecule: "dna",
      topology: "circular",
      residues: VR04_GG_EXPECTED_PRODUCT,
      creation,
    });
  });
});

describe("VR04 Golden Gate preparation graphics", () => {
  const summary = vectorSummary();
  const preparation = goldenGateVectorPreparationFor(
    summary,
    "BsaI",
    VR04_GG_EXPECTED.vectorLength,
  );
  const insertReport = goldenGateFragmentReports(
    [
      {
        rowKey: "insert-0",
        name: VR04_GG_INSERT_NAME,
        residues: VR04_GG_INSERT,
        topology: "linear",
        orientation: "+",
      },
    ],
    "BsaI",
  )[0]!;
  const insertPreparation = goldenGateInsertPreparationFor(insertReport);
  const insertOverlay = goldenGateInsertOverlay(insertPreparation, "BsaI");

  it("renders resolved vector preparation evidence with cuts, interval, arcs and resolved ends", async () => {
    const product = await resolvedProduct();
    const junctions = selectedGoldenGateProductJunctionsFor({ product });
    const html = renderToStaticMarkup(
      createElement(GoldenGateVectorPreparationFigure, {
        preparation,
        enzyme: "BsaI",
        resolvedJunctions: junctions,
      }),
    );
    expect(html).toContain('data-testid="assembly-gg-vector-preparation"');
    expect(html).toContain('data-state="resolved"');
    expect(html).toContain('data-replacement-start="20"');
    expect(html).toContain('data-replacement-end="820"');
    expect(html).toContain('data-replacement-length="800"');
    expect(html).toContain('data-retained-length="1588"');
    expect(html).toContain('data-excluded-length="812"');
    expect(html).toContain("Selected cuts: BsaI · cut 16 · BsaI · cut 828");
    expect(html).toContain("Replacement interval 21–821 · 800 bp");
    expect(html).toContain("Retained backbone 1,588 bp · source 828–2400 + 1–15");
    expect(html).toContain("Excluded region 812 bp · source 16–827");
    expect(html).toContain('data-testid="assembly-gg-vector-ends"');
    expect(html).toContain('data-state="resolved"');
    expect(html).toContain("left end: 5&#x27; TTGC");
    expect(html).toContain("right end: 5&#x27; GCTT");
    // No second source map or duplicate same-view controls in the planned graphic.
    expect(html).not.toContain("plasmid-view-controls");
    expect(html).not.toContain('data-testid="assembly-gg-vector-workspace-canvas"');
  });

  // eslint-disable-next-line complexity -- one rendered Golden Gate figure and legend contract check
  it("keys retained and excluded roles with map tokens, a visible legend and true proportions", async () => {
    const product = await resolvedProduct();
    const junctions = selectedGoldenGateProductJunctionsFor({ product });
    const html = renderToStaticMarkup(
      createElement(GoldenGateVectorPreparationFigure, {
        preparation,
        enzyme: "BsaI",
        resolvedJunctions: junctions,
      }),
    );
    const legend = /data-testid="assembly-gg-vector-composition-legend"[\s\S]*?<\/ol>/u.exec(html);
    expect(legend, "the two-contribution preparation figure renders a visible key").not.toBeNull();
    expect(legend?.[0]).toContain("Retained backbone");
    expect(legend?.[0]).toContain("Excluded region");
    expect(legend?.[0]).toContain("1,588 bp");
    expect(legend?.[0]).toContain("812 bp");
    expect(legend?.[0]).toContain('data-role="retained"');
    expect(legend?.[0]).toContain('data-role="excluded"');
    expect(legend?.[0]).toContain("reaction-schematic__role--retained");
    expect(legend?.[0]).toContain("reaction-schematic__role--excluded");
    // The preparation arcs are source-vector regions, not product coordinates.
    expect(html).not.toContain("product 0–1588");
    expect(html).not.toContain("product 1588–2400");
    expect(html).toContain('data-placement="lengths"');
    const segments = [
      ...html.matchAll(
        /<(?:line|path|circle) class="([^"]*reaction-schematic__product-segment[^"]*)"[^>]*data-contribution-key="(retained|excluded)"/gu,
      ),
    ];
    expect(segments).toHaveLength(2);
    expect(segments[0]?.[2]).toBe("retained");
    expect(segments[0]?.[1]).toContain("reaction-schematic__role--retained");
    expect(segments[1]?.[2]).toBe("excluded");
    expect(segments[1]?.[1]).toContain("reaction-schematic__role--excluded");
  });

  it("renders pending and refused vector preparation without fabricated arcs or ends", () => {
    const pending = renderToStaticMarkup(
      createElement(GoldenGateVectorPreparationFigure, {
        preparation: goldenGateVectorPreparationFor(null, "BsaI", null),
        enzyme: "BsaI",
      }),
    );
    expect(pending).toContain('data-state="pending"');
    expect(pending).toContain("Choose a vector source");
    expect(pending).not.toContain("assembly-gg-vector-facts");
    expect(pending).not.toContain("assembly-gg-vector-ends");

    const refused = renderToStaticMarkup(
      createElement(GoldenGateVectorPreparationFigure, {
        preparation: goldenGateVectorPreparationFor(
          goldenGateSiteSummary("", "circular", "BsaI"),
          "BsaI",
          0,
        ),
        enzyme: "BsaI",
      }),
    );
    expect(refused).toContain('data-state="refused"');
    expect(refused).toContain("science.golden-gate-assembly.empty-sequence");
    expect(refused).not.toContain("assembly-gg-vector-facts");
    expect(refused).not.toContain("assembly-gg-vector-ends");
  });

  it("annotates the fragment prepared preview with cuts, kept piece and excluded flanks", () => {
    const document = moleculeDocumentFromDraft({
      documentId: "vr04-insert",
      name: VR04_GG_INSERT_NAME,
      molecule: "dna",
      topology: "linear",
      residues: VR04_GG_INSERT,
      features: VR04_GG_INSERT_FEATURES,
    });
    const part: PlannedPart = {
      rowKey: "row-1",
      name: VR04_GG_INSERT_NAME,
      residues: VR04_GG_INSERT,
      topology: "linear",
      orientation: "+",
      origin: 0,
      length: VR04_GG_INSERT.length,
      source: {
        documentId: document.documentId,
        span: { kind: "range", start: 0, end: VR04_GG_INSERT.length },
        preparation: null,
      },
    };
    const html = renderToStaticMarkup(
      createElement(FragmentsPartPreview, {
        part,
        error: null,
        design: null,
        source: document,
        sectionId: "0",
        isGoldenGate: true,
        enzyme: "BsaI",
        goldenGatePreparation: insertPreparation,
        goldenGateOverlay: insertOverlay,
      }),
    );
    expect(html).toContain('data-testid="assembly-row-gg-preparation-0"');
    expect(html).toContain('data-state="resolved"');
    expect(html).toContain("Resolved BsaI insert preparation");
    expect(html).toContain("kept piece 20–439 · 420 bp");
    expect(html).toContain("Selected cuts: BsaI · cut 20 · BsaI · cut 440");
    expect(html).toContain("Excluded flanks: 1–19 (19 bp) + 440–464 (25 bp)");
    expect(html).toContain('data-marker-count="2"');
    expect(html).toContain('data-gg-piece-start="19"');
    expect(html).toContain('data-gg-piece-end="439"');
    expect(html).toContain('data-group-count="2"');
    // The fragment workspace above owns the one map toolbar; the prepared
    // preview never repeats the same-view shape/Display controls.
    expect(html).not.toContain("plasmid-view-controls");
  });

  it("states refused and pending fragment preparation distinctly", () => {
    const refused = renderToStaticMarkup(
      createElement(GoldenGateVectorPreparationFigure, {
        preparation: goldenGateVectorPreparationFor(
          goldenGateSiteSummary("", "circular", "BsaI"),
          "BsaI",
          0,
        ),
        enzyme: "BsaI",
      }),
    );
    expect(refused).toContain('data-state="refused"');
    expect(
      renderToStaticMarkup(
        createElement(GoldenGateProductSummary, {
          enzyme: "BsaI",
          vectorPlan: { ok: false, code: "x", message: "unavailable" },
          vectorSiteSummary: null,
          reports: [],
          state: "refused",
          refusal: {
            code: "science.golden-gate-assembly.incompatible-junction",
            message: "mismatch",
          },
        }),
      ),
    ).toContain('data-state="refused"');
    expect(junctionEmptyReason(false, true)).toContain("Golden Gate");
  });

  it("links the resolved Golden Gate junction to the schematic, rows, Join evidence and legend", async () => {
    const product = await resolvedProduct();
    const junctions = selectedGoldenGateProductJunctionsFor({
      product,
      candidateKey: "product-choice-0",
    });
    const schematic = goldenGateProductSchematicView({
      product,
      junctions,
      reports: [insertReport],
    });
    const overview = renderToStaticMarkup(
      createElement(JunctionPanel, {
        junctions,
        productDocument: moleculeDocumentFromDraft({
          documentId: "vr04-product",
          name: "VR04 product",
          molecule: "dna",
          topology: "circular",
          residues: product.residues,
        }),
        emptyReason: null,
        testIdPrefix: "assembly",
        topology: "circular",
        productLength: product.length,
        schematic,
        selectedId: "junction-1",
        detailOpen: false,
        selectedItem: null,
        onOpenJunction: () => {},
        onBack: () => {},
        onStep: () => {},
        onSelectItem: () => {},
      }),
    );
    const selectedMarker =
      /<button[^>]*data-testid="assembly-schematic-join-junction-1"[^>]*>/u.exec(overview)?.[0];
    expect(selectedMarker).toBeDefined();
    expect(selectedMarker).toContain('aria-current="true"');
    expect(selectedMarker).toContain('data-selected="true"');
    expect(selectedMarker).toContain("prepared ends 5&#x27; GCTT → 5&#x27; AAGC");
    expect(overview).not.toContain('data-testid="assembly-junction-detail"');
    expect(overview).toContain('data-testid="assembly-junction-select-1"');
    expect(overview).toContain('aria-current="true"');
    expect(overview).not.toContain("aria-pressed");

    const evidence = renderToStaticMarkup(
      createElement(JunctionEvidenceView, {
        evidence: junctions[0]?.evidence,
        testIdPrefix: "assembly",
      }),
    );
    expect(evidence).toContain('data-evidence-kind="physical-ends"');
    expect(evidence).toContain('data-compatible="true"');
    expect(evidence).toContain("5′ cohesive ends");
    expect(evidence).toContain("Overhang length: 4 nt");
    expect(evidence).toContain("Complementary 5′ overhangs · 4 nt");
    expect(evidence).toContain("5′ overhang GCAA");
    expect(evidence).toContain("5′ overhang TTGC");
    expect(evidence).not.toContain("homology");
    expect(evidence).not.toContain("Tm");
    expect(evidence).not.toContain("°C");
  });
});
