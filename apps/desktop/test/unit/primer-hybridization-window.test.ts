import type { Feature, MoleculeDocument, Primer } from "@slapgene/core";
import { reverseComplement } from "@slapgene/science";
import type { PrimerHybridizationOutput, PrimerHybridizationSite } from "@slapgene/science";
import { describe, expect, it } from "vitest";

import { projectDocument } from "../../../../packages/ove-adapter/src/projection";
import {
  PRIMER_GOLDEN_HYBRIDIZATION,
  PRIMER_GOLDEN_SEQUENCE,
  PRIMER_GOLDEN_TEMPLATE,
} from "../fixtures/primer-hybridization-golden";
import {
  planPrimerHybridizationPreview,
  type PrimerHybridizationPreviewPlan,
  type PrimerHybridizationPreviewWindowState,
} from "../../src/renderer/src/primer-preview-model";
import {
  HYBRIDIZATION_PREVIEW_PRIMER_ID,
  hybridizationPreviewAriaLabel,
  hybridizationPreviewNotices,
  hybridizationPrimerDetail,
  hybridizationWindowRulerRows,
  previewHybridizationWindow,
  windowEnzymeSites,
} from "../../src/renderer/src/components/primer/primer-hybridization-window";

/** The measured panel width the dialog reports at both test window sizes. */
const PANEL_WIDTH = 812;
/** A panel narrow enough that the 19-base annealed region cannot fit one row. */
const NARROW_PANEL_WIDTH = 200;

function dnaDocument(
  residues: string = PRIMER_GOLDEN_TEMPLATE,
  topology: MoleculeDocument["topology"] = "linear",
  features: readonly Feature[] = [],
  primers: readonly Primer[] = [],
): MoleculeDocument {
  return {
    schemaVersion: 1,
    documentId: "doc-hybridization-preview",
    revision: 7,
    name: "pGolden",
    molecule: "dna",
    topology,
    strandedness: "double",
    residues,
    features,
    primers,
    translations: [],
    editMarkers: [],
    methylation: { dam: false, dcm: false, ecoki: false },
    metadata: {},
    provenance: [],
  };
}

/** A neighbouring primer whose stored span is the given 0-based inclusive one. */
function neighbour(
  id: string,
  sequence: string,
  location: string,
  boundStrand: "0" | "1" = "0",
  name: string = id,
): Primer {
  return {
    id,
    name,
    sequence,
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata: { snapgene: { bindingSite: { location, boundStrand } } },
  };
}

/** The throwaway window document, with neighbour notices discarded. */
function windowDocumentOf(
  state: PrimerHybridizationPreviewWindowState,
  color: string | null,
  primerName: string,
  document?: MoleculeDocument | null,
  excludePrimerId?: string | null,
  options?: Parameters<typeof previewHybridizationWindow>[5],
): MoleculeDocument {
  return previewHybridizationWindow(state, color, primerName, document, excludePrimerId, options)
    .document;
}

function feature(id: string, location: Feature["location"]): Feature {
  return {
    id,
    name: id,
    type: "misc_feature",
    strand: "forward",
    location,
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

function goldenSite(overrides: Partial<PrimerHybridizationSite> = {}): PrimerHybridizationSite {
  const base = PRIMER_GOLDEN_HYBRIDIZATION.sites[0];
  if (base === undefined) throw new Error("the golden fixture lost its site");
  return { ...base, ...overrides };
}

function outputFor(
  primer: string,
  sites: readonly PrimerHybridizationSite[],
): PrimerHybridizationOutput {
  return {
    primer,
    length: primer.length,
    gcPercent: 50,
    sites,
    preferredSiteMatched: true,
  };
}

/** A top-strand footprint that crosses the origin of the 60-base template. */
function wrappedSite(): PrimerHybridizationSite {
  const footprint = PRIMER_GOLDEN_TEMPLATE.slice(55) + PRIMER_GOLDEN_TEMPLATE.slice(0, 4);
  const extension = "CAGTCAGAATT";
  return {
    start: 55,
    end: 4,
    strand: 1,
    annealedSequence: footprint,
    annealedLength: footprint.length,
    extensionSequence: extension,
    extensionLength: extension.length,
    footprint,
    tmCelsius: null,
    tmStatus: "unknown",
    mismatches: [],
    preferred: false,
  };
}

/** The same wrapped footprint seen by a reverse primer on the bottom strand. */
function wrappedReverseSite(): PrimerHybridizationSite {
  const forward = wrappedSite();
  const annealedSequence = reverseComplement(forward.footprint);
  return { ...forward, strand: -1, annealedSequence };
}

/**
 * A 400 bp template whose 10-mers are all distinct, so a neighbour's exact
 * sequence resolves to one place and the healed/refused cases stay unambiguous.
 */
const DENSE_TEMPLATE =
  "CGGCTTATCAGATAATGGCTTGAGACGGCAGGTCTGGGGTCTCAGCCGTAGCCATATCCA" +
  "AAGATTGAATACTTTATTGCCTTAAAGATACCACTATACCGCCGCAGTCCACTTTATCTT" + // pragma: allowlist secret
  "GTATCCCCCACAGAGCGCTCAACAACGATGCATTGGGACGCATCAATAGTAGGACTTCAT" +
  "CGGTGCCGTGCCGGACTGGAAGACCAGGGGGACTGCCGAGATTGAAAGGATGAACGACCA" + // pragma: allowlist secret
  "TGACCGTGCCAGGAGTGCATAGACTCGCGCTCAAATTAACGTTCAGGACTTAATGTGCCT" +
  "GAGGGCTAAACATTAGCCCTATATTTATCATTTTCGGCCTTGCAGTGACTGCCCGGTTTT" +
  "TTGAGCCAGACCCTAGTATTAGTGGAGCGAGAGGGTCGTG";

/** The 30 bp site the dense fixture chooses, at 0-based 188. */
function denseSite(): PrimerHybridizationSite {
  const footprint = DENSE_TEMPLATE.slice(188, 218);
  return {
    start: 188,
    end: 218,
    strand: 1,
    annealedSequence: footprint,
    annealedLength: footprint.length,
    extensionSequence: "",
    extensionLength: 0,
    footprint,
    tmCelsius: null,
    tmStatus: "unknown",
    mismatches: [],
    preferred: true,
  };
}

/** One-base features stacked over every position of the given window. */
function denseFeatures(
  windowStart: number,
  windowLength: number,
  count: number,
): readonly Feature[] {
  return Array.from({ length: count }, (_entry, index) => {
    const start = windowStart + (index % windowLength);
    return feature(`dense-${String(index).padStart(3, "0")}`, {
      kind: "single",
      segments: [{ start, end: start + 1 }],
    });
  });
}

function plan(
  document: MoleculeDocument | null,
  hybridization: PrimerHybridizationOutput | null,
  siteIndex: number | null = 0,
  availableWidth: number = PANEL_WIDTH,
): PrimerHybridizationPreviewPlan {
  return planPrimerHybridizationPreview({ document, hybridization, siteIndex, availableWidth });
}

function windowPlan(value: PrimerHybridizationPreviewPlan): PrimerHybridizationPreviewWindowState {
  if (value.kind !== "window") throw new Error(`${value.kind}: ${value.reason}`);
  return value;
}

/** A plan state that draws nothing, for reading its named reason. */
function nonWindowPlan(
  value: PrimerHybridizationPreviewPlan,
): Exclude<PrimerHybridizationPreviewPlan, { kind: "window" }> {
  if (value.kind === "window") throw new Error("expected a state that draws nothing");
  return value;
}

function goldenWindow(availableWidth: number = PANEL_WIDTH): PrimerHybridizationPreviewWindowState {
  return windowPlan(plan(dnaDocument(), PRIMER_GOLDEN_HYBRIDIZATION, 0, availableWidth));
}

describe("hybridization window projection: document", () => {
  it("builds a linear window document with the full primer at the annealed footprint", () => {
    const state = goldenWindow();
    const document = windowDocumentOf(state, "#123456", "Test primer");

    expect(document.documentId).toBe("primer-hybridization-preview-window");
    expect(document.revision).toBe(0);
    expect(document.molecule).toBe("dna");
    expect(document.topology).toBe("linear");
    expect(document.strandedness).toBe("double");
    expect(document.residues).toBe(PRIMER_GOLDEN_TEMPLATE);
    expect(document.features).toEqual([]);
    expect(document.translations).toEqual([]);
    expect(document.editMarkers).toEqual([]);
    expect(document.name).toContain("window 1–60");
    expect(document.primers).toEqual([
      {
        id: HYBRIDIZATION_PREVIEW_PRIMER_ID,
        name: "Test primer",
        sequence: PRIMER_GOLDEN_SEQUENCE,
        notes: "",
        color: "#123456",
        phosphorylated5Prime: false,
        dateAdded: null,
        metadata: {
          snapgene: {
            bindingSite: { location: "21-39", boundStrand: "0" },
          },
        },
      },
    ]);
  });

  it("projects the window primer as a 5' tail through the adapter by default", () => {
    const state = goldenWindow();
    const projected = projectDocument(windowDocumentOf(state, null, "Test primer"), {
      surfaceId: "hybridization-window",
    });

    expect(projected.diagnostics).toEqual([]);
    expect(projected.sequenceData.primers).toHaveLength(1);
    expect(projected.sequenceData.primers[0]).toMatchObject({
      id: HYBRIDIZATION_PREVIEW_PRIMER_ID,
      bases: PRIMER_GOLDEN_SEQUENCE,
      type: "primer_bind",
      start: 21,
      end: 39,
      strand: 1,
      // The 11-base 5' extension is a tail, not an annealing claim.
      primerBindsOn: "3prime",
    });
  });

  it("projects only the annealed footprint when the extension tail is disabled", () => {
    const state = goldenWindow();
    const document = windowDocumentOf(state, "#123456", "Test primer", null, null, {
      showExtensionTail: false,
    });
    const projected = projectDocument(document, { surfaceId: "hybridization-window" });

    expect(document.primers[0]?.sequence).toBe(goldenSite().annealedSequence);
    expect(projected.diagnostics).toEqual([]);
    expect(projected.sequenceData.primers).toHaveLength(1);
    expect(projected.sequenceData.primers[0]).toMatchObject({
      id: HYBRIDIZATION_PREVIEW_PRIMER_ID,
      bases: goldenSite().annealedSequence,
      type: "primer_bind",
      start: 21,
      end: 39,
      strand: 1,
    });
    // The unpaired 5' extension has no template coordinate, so the adapter
    // must not be asked to draw a primer tail over the template window.
    expect(projected.sequenceData.primers[0]).not.toHaveProperty("primerBindsOn");
    expect(state.site.primer.extension.sequence).toBe("CAGTCAGAATT");
    expect(state.site.primer.fullLength).toBe(PRIMER_GOLDEN_SEQUENCE.length);
  });

  it("draws a bottom-strand site on the bottom strand with boundStrand 1", () => {
    const reverse = goldenSite({
      strand: -1,
      annealedSequence: "CTCGCCCTTGCTCACCATG",
    });
    // A bottom-strand primer reads 5'->3' as the reverse complement of the
    // top-strand footprint, so its 5' extension precedes that suffix.
    const reversePrimer = `${reverse.extensionSequence}${reverse.annealedSequence}`;
    const state = windowPlan(plan(dnaDocument(), outputFor(reversePrimer, [reverse])));
    const document = windowDocumentOf(state, null, "Test primer");
    const projected = projectDocument(document, { surfaceId: "hybridization-window" });

    expect(document.primers[0]?.metadata["snapgene"]).toEqual({
      bindingSite: { location: "21-39", boundStrand: "1" },
    });
    expect(projected.diagnostics).toEqual([]);
    expect(projected.sequenceData.primers[0]).toMatchObject({
      start: 21,
      end: 39,
      strand: -1,
      bases: reversePrimer,
      primerBindsOn: "3prime",
    });
    expect(state.site.primer.extension.sequence).toBe(reverse.extensionSequence);
  });

  it("places forward and reverse edge footprints on the exact template bases with no extension geometry", () => {
    const template = "ACGT".repeat(20);
    const forwardFootprint = template.slice(0, 18);
    const forwardExtension = "G".repeat(40);
    const forwardSite = goldenSite({
      start: 0,
      end: 18,
      strand: 1,
      annealedSequence: forwardFootprint,
      annealedLength: 18,
      extensionSequence: forwardExtension,
      extensionLength: 40,
      footprint: forwardFootprint,
      preferred: true,
    });
    const forwardState = windowPlan(
      plan(
        dnaDocument(template),
        outputFor(`${forwardExtension}${forwardFootprint}`, [forwardSite]),
      ),
    );
    const forwardProjected = projectDocument(
      windowDocumentOf(forwardState, null, "Forward", null, null, { showExtensionTail: false }),
      { surfaceId: "hybridization-window" },
    );
    expect(forwardState.site.localFootprint).toEqual({
      start: 0,
      end: 18,
      label: "1–18",
      wraps: false,
    });
    expect(forwardProjected.sequenceData.primers[0]).toMatchObject({
      start: 0,
      end: 17,
      strand: 1,
      bases: forwardFootprint,
    });
    expect(forwardProjected.sequenceData.primers[0]).not.toHaveProperty("primerBindsOn");
    expect(forwardState.site.primer.extension.sequence).toBe(forwardExtension);

    const reverseFootprint = template.slice(template.length - 27);
    const reverseAnnealed = reverseComplement(reverseFootprint);
    const reverseExtension = "C".repeat(40);
    const reverseSite = goldenSite({
      start: template.length - 27,
      end: template.length,
      strand: -1,
      annealedSequence: reverseAnnealed,
      annealedLength: 27,
      extensionSequence: reverseExtension,
      extensionLength: 40,
      footprint: reverseFootprint,
      preferred: true,
    });
    const reverseState = windowPlan(
      plan(
        dnaDocument(template),
        outputFor(`${reverseExtension}${reverseAnnealed}`, [reverseSite]),
      ),
    );
    const reverseProjected = projectDocument(
      windowDocumentOf(reverseState, null, "Reverse", null, null, { showExtensionTail: false }),
      { surfaceId: "hybridization-window" },
    );
    expect(reverseState.site.localFootprint).toEqual({
      start: 48,
      end: 75,
      label: "49–75",
      wraps: false,
    });
    expect(reverseState.site.localFootprint.end).toBe(reverseState.window.length);
    expect(reverseProjected.sequenceData.primers[0]).toMatchObject({
      start: 48,
      end: 74,
      strand: -1,
      bases: reverseAnnealed,
    });
    expect(reverseProjected.sequenceData.primers[0]).not.toHaveProperty("primerBindsOn");
    expect(reverseState.site.primer.extension.sequence).toBe(reverseExtension);
    expect(reverseState.site.primer.extensionEnd).toBe("5-prime");
    expect(reverseState.site.primer.footprintSequence).toBe(reverseFootprint);
  });

  it("draws the primer over a wrapped footprint's normalized window", () => {
    const wrapped = wrappedSite();
    const document = dnaDocument(PRIMER_GOLDEN_TEMPLATE, "circular");
    const state = windowPlan(
      plan(document, outputFor(wrapped.extensionSequence + wrapped.footprint, [wrapped])),
    );

    expect(state.drawable).toBe(true);
    expect(state.limitations).toEqual([]);
    expect(state.window.originLocalIndex).toBe(30);
    const windowDocument = windowDocumentOf(state, null, "Test primer");
    expect(windowDocument.residues).toBe(state.window.residues);
    expect(windowDocument.primers[0]?.metadata["snapgene"]).toEqual({
      bindingSite: { location: "25-33", boundStrand: "0" },
    });

    const projected = projectDocument(windowDocument, { surfaceId: "hybridization-window" });
    expect(projected.diagnostics).toEqual([]);
    expect(projected.sequenceData.primers).toHaveLength(1);
    expect(projected.sequenceData.primers[0]).toMatchObject({ start: 25, end: 33, strand: 1 });
    expect(projected.sequenceData.sequence).toBe(state.window.residues);
  });

  it("remaps features to window bases and never copies document coordinates", () => {
    const document = dnaDocument(PRIMER_GOLDEN_TEMPLATE, "linear", [
      feature("straddle", { kind: "single", segments: [{ start: 15, end: 35 }] }),
      feature("before", { kind: "single", segments: [{ start: 0, end: 10 }] }),
      feature("after", { kind: "single", segments: [{ start: 55, end: 60 }] }),
    ]);
    const state = windowPlan(plan(document, PRIMER_GOLDEN_HYBRIDIZATION, 0, NARROW_PANEL_WIDTH));
    expect(state.window.start).toBe(21);

    const windowDocument = windowDocumentOf(state, null, "Test primer");
    expect(windowDocument.features).toEqual([
      {
        id: "straddle",
        name: "straddle",
        type: "misc_feature",
        strand: "forward",
        location: { kind: "single", segments: [{ start: 0, end: 14 }] },
        color: null,
        qualifiers: [],
        originNodeId: null,
        metadata: {},
      },
    ]);

    const projected = projectDocument(windowDocument, { surfaceId: "hybridization-window" });
    expect(projected.sequenceData.features).toEqual([
      {
        id: "straddle",
        name: "straddle",
        type: "misc_feature",
        start: 0,
        end: 13,
        strand: 1,
        forward: true,
        annotationTypePlural: "features",
      },
    ]);
  });

  it("merges touching pieces and keeps disjoint ones a joined feature", () => {
    const document = dnaDocument(PRIMER_GOLDEN_TEMPLATE, "linear", [
      feature("touch", {
        kind: "joined",
        segments: [
          { start: 5, end: 10 },
          { start: 10, end: 15 },
        ],
      }),
      feature("split", {
        kind: "joined",
        segments: [
          { start: 10, end: 15 },
          { start: 45, end: 50 },
        ],
      }),
    ]);
    const windowDocument = windowDocumentOf(
      windowPlan(plan(document, PRIMER_GOLDEN_HYBRIDIZATION)),
      null,
      "Test primer",
    );
    // The golden window covers the whole 60-base template, so the plan's spans
    // are the document's own and no clipping is involved.
    const byId = new Map(windowDocument.features.map((entry) => [entry.id, entry]));

    expect(byId.get("touch")?.location).toEqual({
      kind: "single",
      segments: [{ start: 5, end: 15 }],
    });
    expect(byId.get("split")?.location).toEqual({
      kind: "joined",
      segments: [
        { start: 10, end: 15 },
        { start: 45, end: 50 },
      ],
    });
    expect(document.features).toHaveLength(2);
  });

  it("does not mutate the open document it reads the plan from", () => {
    const document = dnaDocument(PRIMER_GOLDEN_TEMPLATE, "linear", [
      feature("straddle", { kind: "single", segments: [{ start: 15, end: 35 }] }),
    ]);
    const state = windowPlan(plan(document, PRIMER_GOLDEN_HYBRIDIZATION));
    windowDocumentOf(state, null, "Test primer");

    expect(document.revision).toBe(7);
    expect(document.residues).toBe(PRIMER_GOLDEN_TEMPLATE);
    expect(document.primers).toHaveLength(0);
    expect(document.features[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 15, end: 35 }],
    });
  });
});

describe("hybridization window projection: document ruler", () => {
  it("labels every row with its real document span, never the local axis", () => {
    const state = windowPlan(
      plan(dnaDocument(), PRIMER_GOLDEN_HYBRIDIZATION, 0, NARROW_PANEL_WIDTH),
    );
    const rows = hybridizationWindowRulerRows(state.window);

    expect(rows).toEqual([
      { row: 1, documentStart: 21, documentEnd: 36, wraps: false, label: "22–37" },
      { row: 2, documentStart: 37, documentEnd: 39, wraps: false, label: "38–40" },
    ]);
    // The first row starts at document base 22, not at window base 1.
    expect(rows[0]?.label.startsWith("1–")).toBe(false);
  });

  it("names both ranges of a row that crosses the circular origin", () => {
    const wrapped = wrappedSite();
    const state = windowPlan(
      plan(
        dnaDocument(PRIMER_GOLDEN_TEMPLATE, "circular"),
        outputFor(wrapped.extensionSequence + wrapped.footprint, [wrapped]),
      ),
    );
    const rows = hybridizationWindowRulerRows(state.window);

    expect(state.window.wraps).toBe(true);
    expect(rows).toEqual([
      { row: 1, documentStart: 30, documentEnd: 29, wraps: true, label: "31–60 + 1–30" },
    ]);
  });

  it("keeps the same document numbering for a bottom-strand site", () => {
    const forward = windowPlan(
      plan(dnaDocument(), PRIMER_GOLDEN_HYBRIDIZATION, 0, NARROW_PANEL_WIDTH),
    );
    const reverse = goldenSite({
      strand: -1,
      annealedSequence: "CTCGCCCTTGCTCACCATG",
    });
    const reversePrimer = `${reverse.extensionSequence}${reverse.annealedSequence}`;
    const reverseState = windowPlan(
      plan(dnaDocument(), outputFor(reversePrimer, [reverse]), 0, NARROW_PANEL_WIDTH),
    );

    expect(hybridizationWindowRulerRows(reverseState.window)).toEqual(
      hybridizationWindowRulerRows(forward.window),
    );
  });

  it("never decreases a row label without naming the origin wrap", () => {
    const wrapped = wrappedSite();
    const state = windowPlan(
      plan(
        dnaDocument(PRIMER_GOLDEN_TEMPLATE, "circular"),
        outputFor(wrapped.extensionSequence + wrapped.footprint, [wrapped]),
      ),
    );

    for (const row of hybridizationWindowRulerRows(state.window)) {
      const decreases = row.documentEnd < row.documentStart;
      expect(decreases).toBe(row.wraps);
      if (row.wraps) expect(row.label).toContain(" + ");
    }
  });
});

describe("hybridization window projection: neighbour primers", () => {
  const validNeighbour = neighbour("primer-valid", PRIMER_GOLDEN_TEMPLATE.slice(0, 10), "0-9");
  const editedPrimer = neighbour("primer-edited", PRIMER_GOLDEN_TEMPLATE.slice(45, 55), "45-54");
  const staleNeighbour = neighbour("primer-stale", "TTTTTTTTTT", "5-14");

  it("draws resolved neighbours, honours the excluded id and names a refusal", () => {
    const document = dnaDocument(
      PRIMER_GOLDEN_TEMPLATE,
      "linear",
      [],
      [validNeighbour, editedPrimer, staleNeighbour],
    );
    const state = windowPlan(plan(document, PRIMER_GOLDEN_HYBRIDIZATION));
    const projection = previewHybridizationWindow(
      state,
      null,
      "Test primer",
      document,
      "primer-edited",
    );

    expect(projection.document.primers.map((primer) => primer.id)).toEqual([
      "primer-valid",
      HYBRIDIZATION_PREVIEW_PRIMER_ID,
    ]);
    expect(projection.document.primers.some((primer) => primer.id === "primer-edited")).toBe(false);
    expect(projection.document.primers[0]?.metadata["snapgene"]).toEqual({
      bindingSite: { location: "0-9", boundStrand: "0" },
    });

    expect(projection.notices).toHaveLength(1);
    expect(projection.notices[0]?.code).toBe("adapter.primer-binding-stale");
    expect(projection.notices[0]?.title).toBe("Neighbour primer not drawn");
    expect(projection.notices[0]?.detail).toContain("primer-stale");

    const projected = projectDocument(projection.document, { surfaceId: "hybridization-window" });
    const drawnValid = projected.sequenceData.primers.find(
      (primer) => primer.id === "primer-valid",
    );
    expect(drawnValid).toMatchObject({ start: 0, end: 9, strand: 1 });
  });

  it("draws a bottom-strand neighbour on the bottom strand at its resolved span", () => {
    // The primer anneals to the bottom strand, so its 5'->3' sequence is the
    // reverse complement of the top-strand span it covers.
    const reverseNeighbour = neighbour("primer-reverse", "CCCGGTGAAC", "45-54", "1");
    const document = dnaDocument(PRIMER_GOLDEN_TEMPLATE, "linear", [], [reverseNeighbour]);
    const state = windowPlan(plan(document, PRIMER_GOLDEN_HYBRIDIZATION));
    const projection = previewHybridizationWindow(state, null, "Test primer", document);

    expect(projection.document.primers[0]?.metadata["snapgene"]).toEqual({
      bindingSite: { location: "45-54", boundStrand: "1" },
    });
    expect(projection.notices).toEqual([]);

    const projected = projectDocument(projection.document, { surfaceId: "hybridization-window" });
    expect(
      projected.sequenceData.primers.find((primer) => primer.id === "primer-reverse"),
    ).toMatchObject({ start: 45, end: 54, strand: -1 });
  });

  it("keeps notices in document primer order", () => {
    const firstStale = neighbour("primer-stale-a", "AAAAAAAAAA", "5-14");
    const secondStale = neighbour("primer-stale-b", "CCCCCCCCCC", "20-29");
    const document = dnaDocument(
      PRIMER_GOLDEN_TEMPLATE,
      "linear",
      [],
      [firstStale, validNeighbour, secondStale],
    );
    const state = windowPlan(plan(document, PRIMER_GOLDEN_HYBRIDIZATION));
    const projection = previewHybridizationWindow(state, null, "Test primer", document);

    const details = projection.notices.map((notice) => notice.detail);
    expect(details).toHaveLength(2);
    expect(details[0]).toContain("primer-stale-a");
    expect(details[1]).toContain("primer-stale-b");
  });

  it("draws a healed binding at its resolved span and names the healing", () => {
    // Stored at 30-39, but only 5-14 still carries the primer's exact sequence.
    const healedNeighbour = neighbour(
      "primer-healed",
      PRIMER_GOLDEN_TEMPLATE.slice(5, 15),
      "30-39",
    );
    const document = dnaDocument(PRIMER_GOLDEN_TEMPLATE, "linear", [], [healedNeighbour]);
    const state = windowPlan(plan(document, PRIMER_GOLDEN_HYBRIDIZATION));
    const projection = previewHybridizationWindow(state, null, "Test primer", document);

    expect(projection.document.primers[0]?.metadata["snapgene"]).toEqual({
      bindingSite: { location: "5-14", boundStrand: "0" },
    });
    expect(projection.notices).toHaveLength(1);
    expect(projection.notices[0]?.code).toBe("preview.neighbour-healed");
    expect(projection.notices[0]?.detail).toContain("primer-healed");
    expect(projection.notices[0]?.detail).toContain("5-14");

    const projected = projectDocument(projection.document, { surfaceId: "hybridization-window" });
    expect(
      projected.sequenceData.primers.find((primer) => primer.id === "primer-healed"),
    ).toMatchObject({ start: 5, end: 14 });
  });

  it("names a neighbour that only clips the window edge instead of shortening it", () => {
    const clipped = neighbour("primer-clipped", PRIMER_GOLDEN_TEMPLATE.slice(15, 31), "15-30");
    const document = dnaDocument(PRIMER_GOLDEN_TEMPLATE, "linear", [], [clipped]);
    const state = windowPlan(plan(document, PRIMER_GOLDEN_HYBRIDIZATION, 0, NARROW_PANEL_WIDTH));

    expect(state.window.start).toBe(21);
    const projection = previewHybridizationWindow(state, null, "Test primer", document);

    expect(projection.document.primers.map((primer) => primer.id)).toEqual([
      HYBRIDIZATION_PREVIEW_PRIMER_ID,
    ]);
    expect(projection.notices).toEqual([
      {
        code: "preview.neighbour-clipped",
        title: "Neighbour primer not drawn",
        detail: expect.stringContaining("primer-clipped"),
      },
    ]);
  });

  it("omits a neighbour that lies wholly outside the window without a notice", () => {
    const outside = neighbour("primer-outside", PRIMER_GOLDEN_TEMPLATE.slice(0, 10), "0-9");
    const document = dnaDocument(PRIMER_GOLDEN_TEMPLATE, "linear", [], [outside]);
    const state = windowPlan(plan(document, PRIMER_GOLDEN_HYBRIDIZATION, 0, NARROW_PANEL_WIDTH));

    const projection = previewHybridizationWindow(state, null, "Test primer", document);

    expect(projection.notices).toEqual([]);
    expect(projection.document.primers.map((primer) => primer.id)).toEqual([
      HYBRIDIZATION_PREVIEW_PRIMER_ID,
    ]);
  });
});

describe("hybridization window projection: restriction sites", () => {
  it("annotates the default set's sites inside the window with their local span", () => {
    const state = goldenWindow();
    const sites = windowEnzymeSites(state.window);
    const bamHi = sites.find((site) => site.enzyme === "BamHI");

    expect(bamHi).toBeDefined();
    expect(bamHi).toMatchObject({ start: 3, end: 9, label: "4–9", strand: 1 });
    expect(bamHi?.title).toContain("BamHI");
    expect(bamHi?.title).toContain("top strand at window bases 4–9");
    for (const site of sites) {
      expect(site.start).toBeGreaterThanOrEqual(0);
      expect(site.end).toBeLessThanOrEqual(state.window.length);
    }
  });

  it("finds no site the window bases do not contain", () => {
    const state = goldenWindow(NARROW_PANEL_WIDTH);
    expect(state.window.start).toBe(21);

    const sites = windowEnzymeSites(state.window);
    // BamHI sits at document bases 4–9, outside the 21–39 window.
    expect(sites.some((site) => site.enzyme === "BamHI")).toBe(false);
  });
});

describe("hybridization window projection: display text", () => {
  it("states the primer split, binding span, strand and Tm on hover", () => {
    const detail = hybridizationPrimerDetail(goldenWindow(), "mEGFP Forward");

    expect(detail).toContain("mEGFP Forward: 30 bases");
    expect(detail).toContain("19 annealed");
    expect(detail).toContain("11-base 5' extension");
    expect(detail).toContain("binds the top strand (+)");
    expect(detail).toContain("document bases 22–40");
    expect(detail).toContain("window bases 22–40");
    expect(detail).toContain("Tm 59.6 °C");
  });

  it("says an untailed primer has no extension and reports a missing Tm", () => {
    const site = goldenSite({
      start: 45,
      end: 59,
      annealedLength: 14,
      annealedSequence: PRIMER_GOLDEN_TEMPLATE.slice(45, 59),
      extensionSequence: "",
      extensionLength: 0,
      footprint: PRIMER_GOLDEN_TEMPLATE.slice(45, 59),
      tmCelsius: null,
      preferred: false,
    });
    const state = windowPlan(
      plan(dnaDocument(), outputFor(PRIMER_GOLDEN_TEMPLATE.slice(45, 59), [site])),
    );
    const detail = hybridizationPrimerDetail(state, "Reverse primer");

    expect(detail).toContain("14 bases");
    expect(detail).toContain("no extension");
    expect(detail).toContain("Tm not reported");
  });

  it("names a 3' extension on hover for a 5'-anchored site", () => {
    const annealed = PRIMER_GOLDEN_TEMPLATE.slice(21, 40);
    const extension = "GGGG";
    const site = goldenSite({
      start: 21,
      end: 40,
      strand: 1,
      anchoring: "5-prime",
      annealedSequence: annealed,
      annealedLength: annealed.length,
      extensionSequence: extension,
      extensionLength: extension.length,
      footprint: annealed,
      preferred: false,
    });
    const state = windowPlan(plan(dnaDocument(), outputFor(`${annealed}${extension}`, [site])));
    const primer = state.site.primer;

    expect(primer.extensionEnd).toBe("3-prime");
    expect(primer.annealing).toEqual({ start: 0, end: annealed.length, sequence: annealed });
    expect(primer.extension).toEqual({
      start: annealed.length,
      end: annealed.length + extension.length,
      sequence: extension,
    });
    expect(hybridizationPrimerDetail(state, "Five-prime primer")).toContain("4-base 3' extension");
  });

  it("keeps window-local numbers out of the document-coordinate claim in the aria label", () => {
    const label = hybridizationPreviewAriaLabel(goldenWindow(), "mEGFP Forward");

    expect(label).toContain("60 bp sequence window covering document bases 1–60");
    expect(label).toContain("window bases 22–40");
    expect(label).toContain("Selected site 1 of 1.");
    expect(label).not.toContain("arc is not drawn");
  });

  it("names which of how many sites the drawing shows at many sites", () => {
    const sites = [0, 1, 2].map((index) =>
      goldenSite({
        start: 10 + index * 15,
        end: 25 + index * 15,
        annealedLength: 15,
        annealedSequence: PRIMER_GOLDEN_TEMPLATE.slice(10 + index * 15, 25 + index * 15),
        extensionSequence: "",
        extensionLength: 0,
        footprint: PRIMER_GOLDEN_TEMPLATE.slice(10 + index * 15, 25 + index * 15),
        preferred: index === 2,
      }),
    );
    const second = sites[1];
    if (second === undefined) throw new Error("the fixture lost its second site");
    const state = windowPlan(plan(dnaDocument(), outputFor(second.footprint, sites), 1));
    const label = hybridizationPreviewAriaLabel(state, "Many sites");

    expect(state.site.ordinal).toBe(2);
    expect(state.site.total).toBe(3);
    expect(label).toContain("Selected site 2 of 3.");
  });
});

describe("hybridization window projection: named states", () => {
  it("names the reason for every plan state that draws nothing", () => {
    const empty = nonWindowPlan(plan(null, PRIMER_GOLDEN_HYBRIDIZATION));
    expect(hybridizationPreviewNotices(empty)).toEqual([
      { code: "preview.no-document", title: "No binding preview", detail: empty.reason },
    ]);

    const loading = nonWindowPlan(plan(dnaDocument(), null));
    expect(hybridizationPreviewNotices(loading)).toEqual([
      { code: "preview.analysis-running", title: "Checking the primer", detail: loading.reason },
    ]);

    const unsupported = nonWindowPlan(
      plan({ ...dnaDocument(), molecule: "rna" }, PRIMER_GOLDEN_HYBRIDIZATION),
    );
    expect(hybridizationPreviewNotices(unsupported)).toEqual([
      {
        code: "preview.unsupported-molecule",
        title: "Document not previewable",
        detail: unsupported.reason,
      },
    ]);

    const refused = nonWindowPlan(
      plan(dnaDocument(), outputFor(PRIMER_GOLDEN_SEQUENCE, [goldenSite({ start: 10, end: 10 })])),
    );
    expect(hybridizationPreviewNotices(refused)).toEqual([
      { code: "preview.site-zero-length", title: "Site not drawn", detail: refused.reason },
    ]);
  });

  it("draws a wrapped footprint and reports no limitation notice", () => {
    const wrapped = wrappedSite();
    const state = windowPlan(
      plan(
        dnaDocument(PRIMER_GOLDEN_TEMPLATE, "circular"),
        outputFor(wrapped.extensionSequence + wrapped.footprint, [wrapped]),
      ),
    );
    const notices = hybridizationPreviewNotices(state);

    expect(notices).toEqual([]);
    expect(hybridizationPreviewAriaLabel(state, "Primer")).toContain(
      "The circular origin is marked at window base 31.",
    );
    expect(hybridizationPreviewAriaLabel(state, "Primer")).not.toContain("arc is not drawn");
  });

  it("reports no notice for a drawable window", () => {
    expect(hybridizationPreviewNotices(goldenWindow())).toEqual([]);
  });
});

describe("hybridization window projection: origin wrap on both strands", () => {
  function wrappedState(site: PrimerHybridizationSite): PrimerHybridizationPreviewWindowState {
    const primer = `${site.extensionSequence}${site.annealedSequence}`;
    return windowPlan(
      plan(dnaDocument(PRIMER_GOLDEN_TEMPLATE, "circular"), outputFor(primer, [site])),
    );
  }

  it("draws a bottom-strand wrap with its document labels and no notice", () => {
    const state = wrappedState(wrappedReverseSite());

    expect(state.drawable).toBe(true);
    expect(state.limitations).toEqual([]);
    expect(state.window.originLocalIndex).toBe(30);
    expect(state.site.primer.strandLabel).toBe("bottom strand (−)");
    // The hover text names the wrapped document span and the contiguous window
    // span, and never prints a shifted document number.
    const detail = hybridizationPrimerDetail(state, "Reverse wrap");
    expect(detail).toContain("binds the bottom strand (−) at document bases 56–60 + 1–4");
    expect(detail).toContain("(window bases 26–34)");
    expect(detail).not.toContain("document bases 26–34");

    expect(hybridizationPreviewNotices(state)).toEqual([]);

    // The synthetic window primer is handed to the projection at its local span.
    const windowDocument = windowDocumentOf(state, null, "Reverse wrap");
    expect(windowDocument.primers).toHaveLength(1);
    expect(windowDocument.residues).toBe(state.window.residues);
  });

  it("keeps the forward and reverse wrap on the same contiguous window footprint", () => {
    const forward = wrappedState(wrappedSite());
    const reverse = wrappedState(wrappedReverseSite());

    expect(reverse.window).toEqual(forward.window);
    expect(reverse.site.footprint).toEqual(forward.site.footprint);
    expect(reverse.site.localFootprint).toEqual(forward.site.localFootprint);
    expect(reverse.site.primer.annealing.sequence).toBe(
      reverseComplement(forward.site.primer.annealing.sequence),
    );
  });
});

describe("hybridization window projection: dense windows", () => {
  const DENSE_FEATURE_COUNT = 200;

  it("projects 200 in-window features once and keeps every primer label distinct", () => {
    const site = denseSite();
    const hybridization = outputFor(site.annealedSequence, [site]);
    const geometry = windowPlan(plan(dnaDocument(DENSE_TEMPLATE), hybridization));
    const windowStart = geometry.window.start;
    const windowLength = geometry.window.length;
    expect(windowLength).toBeGreaterThanOrEqual(30);

    const candidateName = "Dense candidate";
    const neighbours = [
      neighbour("primer-valid", DENSE_TEMPLATE.slice(170, 180), "170-179"),
      // Stored at 300-309, but the exact sequence is only at 180-189.
      neighbour("primer-healed", DENSE_TEMPLATE.slice(180, 190), "300-309"),
      neighbour("primer-refused", "TTTTTTTTTT", "5-14"),
      // Same label as the candidate, so the drawing must separate them.
      neighbour("primer-dup", DENSE_TEMPLATE.slice(230, 240), "230-239", "0", candidateName),
    ];
    const document = dnaDocument(
      DENSE_TEMPLATE,
      "linear",
      denseFeatures(windowStart, windowLength, DENSE_FEATURE_COUNT),
      neighbours,
    );
    const state = windowPlan(plan(document, hybridization));

    const projectionStartedAt = performance.now();
    const projection = previewHybridizationWindow(state, null, candidateName, document);
    const projected = projectDocument(projection.document, { surfaceId: "hybridization-window" });
    const projectionMs = performance.now() - projectionStartedAt;
    console.info(
      `dense window projection: ${String(DENSE_FEATURE_COUNT)} features and ` +
        `${String(projection.document.primers.length)} primers projected in ` +
        `${projectionMs.toFixed(3)} ms`,
    );
    expect(projectionMs).toBeLessThan(1000);

    // Every feature once, by id, all inside the window.
    expect(projection.document.features).toHaveLength(DENSE_FEATURE_COUNT);
    const featureIds = projection.document.features.map((entry) => entry.id);
    expect(new Set(featureIds).size).toBe(DENSE_FEATURE_COUNT);
    for (const entry of projection.document.features) {
      expect(entry.location.kind).toBe("single");
      const segment = entry.location.segments[0];
      expect(segment?.start).toBeGreaterThanOrEqual(0);
      expect(segment?.end).toBeLessThanOrEqual(windowLength);
    }

    // The candidate keeps its own label; a colliding neighbour is separated.
    const names = projection.document.primers.map((primer) => primer.name);
    expect(projection.document.primers).toHaveLength(4);
    expect(new Set(names).size).toBe(names.length);
    expect(names.filter((name) => name === candidateName)).toHaveLength(1);
    expect(names).toContain("Dense candidate (primer-dup)");

    // C1's neighbour notices are unchanged: one healed, one refused, in order.
    expect(projection.notices.map((notice) => notice.code)).toEqual([
      "preview.neighbour-healed",
      "adapter.primer-binding-stale",
    ]);

    expect(projected.sequenceData.features).toHaveLength(DENSE_FEATURE_COUNT);
    expect(new Set(projected.sequenceData.features.map((entry) => entry.id)).size).toBe(
      DENSE_FEATURE_COUNT,
    );
    expect(projected.sequenceData.primers).toHaveLength(4);
    expect(new Set(projected.sequenceData.primers.map((entry) => entry.name)).size).toBe(4);
  });

  it("draws every restriction site the window contains, with no truncation", () => {
    // The dense template with a BamHI site inside the window the plan cuts.
    const templated = `${DENSE_TEMPLATE.slice(0, 220)}GGATCC${DENSE_TEMPLATE.slice(226)}`;
    const site = denseSite();
    const state = windowPlan(
      plan(dnaDocument(templated), outputFor(site.annealedSequence, [site])),
    );
    const sites = windowEnzymeSites(state.window);

    expect(sites.length).toBeGreaterThan(0);
    expect(sites.some((entry) => entry.enzyme === "BamHI")).toBe(true);
    expect(new Set(sites.map((entry) => entry.id)).size).toBe(sites.length);
    for (const entry of sites) {
      expect(entry.start).toBeGreaterThanOrEqual(0);
      expect(entry.end).toBeLessThanOrEqual(state.window.length);
      expect(entry.label).not.toBe("");
    }
  });
});
