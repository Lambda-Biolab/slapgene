import {
  editInsert,
  editReplace,
  moleculeDocumentFromDraft,
  type Feature,
  type MoleculeDocument,
  type MutationOperation,
  type Primer,
  type Span,
} from "@slapgene/core";
import { parseSnapGeneDna, writeSnapGeneDna } from "@slapgene/formats";
import { describe, expect, it } from "vitest";

import {
  capturePasteAnnotations,
  copiedAnnotationsFor,
  normalizePastedResidues,
  pasteAnnotationEdits,
  planPaste,
  rememberCopiedAnnotations,
  selectedPrimer,
  selectedResidues,
  selectionDeleteOperation,
  detachFeatureEditsForPaste,
} from "../../src/renderer/src/clipboard";

const RESIDUES = "ACGTACGTACGT";

function dnaDocument(): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: "doc-clipboard",
    name: "Clipboard test plasmid",
    molecule: "dna",
    topology: "linear",
    residues: RESIDUES,
    features: [],
    primers: [],
  });
}

function proteinDocument(): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: "doc-protein",
    name: "Clipboard test protein",
    molecule: "protein",
    topology: "linear",
    residues: "MKAV",
    features: [],
    primers: [],
  });
}

const range = (start: number, end: number): Span => ({ kind: "range", start, end });
const caret = (position: number): Span => ({ kind: "caret", start: position, end: position });

describe("selectedResidues", () => {
  it("returns only the residues a range covers, in document order", () => {
    expect(selectedResidues(dnaDocument(), [range(8, 12), range(0, 4)])).toBe("ACGTACGT");
  });

  it("ignores carets and returns null when nothing is selected", () => {
    expect(selectedResidues(dnaDocument(), [caret(3)])).toBeNull();
    expect(selectedResidues(dnaDocument(), [])).toBeNull();
  });
});

describe("selectedPrimer", () => {
  const TAILED: Primer = {
    id: "primer-tailed",
    name: "Tailed forward",
    sequence: "TTTTACGT",
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata: {
      snapgene: { bindingSite: { location: "4-7", boundStrand: "0" } },
    },
  };

  function primerDocument(primers: readonly Primer[]): MoleculeDocument {
    return moleculeDocumentFromDraft({
      documentId: "doc-primer-clipboard",
      name: "Primer clipboard",
      molecule: "dna",
      topology: "linear",
      residues: RESIDUES,
      features: [],
      primers,
    });
  }

  it("returns the primer whose drawn binding the click selected", () => {
    const document = primerDocument([TAILED]);

    // The click selects the template's annealed bases, not the oligo.
    expect(selectedResidues(document, [range(4, 8)])).toBe("ACGT");
    expect(selectedPrimer(document, [range(4, 8)])?.primer.sequence).toBe("TTTTACGT");
    expect(selectedPrimer(document, [range(4, 8)])?.primer.name).toBe("Tailed forward");
  });

  it("keeps a mismatched annealed base in the copied oligo", () => {
    const mismatched: Primer = { ...TAILED, sequence: "TTTTATGT" };
    const document = primerDocument([mismatched]);

    expect(selectedPrimer(document, [range(4, 8)])?.primer.sequence).toBe("TTTTATGT");
  });

  it("does not claim a partial range, several ranges or a different span", () => {
    const document = primerDocument([TAILED]);

    expect(selectedPrimer(document, [range(4, 7)])).toBeNull();
    expect(selectedPrimer(document, [range(4, 8), range(0, 2)])).toBeNull();
    expect(selectedPrimer(document, [range(0, 8)])).toBeNull();
    expect(selectedPrimer(document, [caret(4)])).toBeNull();
  });

  it("refuses a span two primers with different sequences both claim", () => {
    const other: Primer = { ...TAILED, id: "primer-other", sequence: "GGGGACGT" };
    const same: Primer = { ...TAILED, id: "primer-same" };
    const ambiguous = primerDocument([TAILED, other]);
    const agreed = primerDocument([TAILED, same]);

    expect(selectedPrimer(ambiguous, [range(4, 8)])).toBeNull();
    expect(selectedPrimer(agreed, [range(4, 8)])?.primer.sequence).toBe("TTTTACGT");
  });
});

describe("normalizePastedResidues", () => {
  it("drops layout whitespace and upper-cases the fragment", () => {
    expect(normalizePastedResidues(" ac gt\nacgt\t ")).toEqual({ ok: true, text: "ACGTACGT" });
  });

  it("names the first non-IUPAC character and its 1-based position", () => {
    expect(normalizePastedResidues("AC GT5AC")).toEqual({
      ok: false,
      code: "paste.non-iupac",
      message:
        'Paste refused: residue "5" at position 5 is not in the DNA IUPAC alphabet (A C G T R Y S W K M B D H V N)',
    });
  });

  it("refuses an empty clipboard instead of inserting nothing", () => {
    expect(normalizePastedResidues(" \n\t")).toEqual({
      ok: false,
      code: "paste.empty",
      message: "The clipboard contains no residues to paste",
    });
  });
});

describe("planPaste", () => {
  it("replaces one range with a single replace operation", () => {
    expect(planPaste(dnaDocument(), { spans: [range(2, 6)], caret: null }, "tttt")).toEqual({
      ok: true,
      operation: {
        kind: "replace",
        span: range(2, 6),
        residues: "TTTT",
      },
      insertedLength: 4,
      residues: "TTTT",
    });
  });

  it("inserts at the caret when no range is selected", () => {
    expect(planPaste(dnaDocument(), { spans: [], caret: 5 }, "GG")).toEqual({
      ok: true,
      operation: { kind: "insert", at: caret(5), residues: "GG" },
      insertedLength: 2,
      residues: "GG",
    });
  });

  it("refuses a non-DNA document by name", () => {
    expect(planPaste(proteinDocument(), { spans: [], caret: 1 }, "ACGT")).toEqual({
      ok: false,
      code: "paste.not-dna",
      message: "Paste is only available for DNA documents; this document is PROTEIN",
    });
  });

  it("refuses a multi-range selection and a caretless selection by name", () => {
    expect(
      planPaste(dnaDocument(), { spans: [range(0, 2), range(4, 6)], caret: null }, "A"),
    ).toEqual({
      ok: false,
      code: "paste.multi-range",
      message: "Paste needs one contiguous range or a caret; this selection has 2 ranges",
    });
    expect(planPaste(dnaDocument(), { spans: [], caret: null }, "A")).toEqual({
      ok: false,
      code: "paste.no-anchor",
      message: "Click in the sequence to place the caret, or select a range, before pasting",
    });
  });
});

describe("selectionDeleteOperation", () => {
  it("deletes a single range with one operation", () => {
    expect(selectionDeleteOperation([range(2, 6)])).toEqual({ kind: "delete", span: range(2, 6) });
  });

  it("joins several ranges into one compound operation, highest first", () => {
    expect(selectionDeleteOperation([range(0, 2), range(4, 6)])).toEqual({
      kind: "compound",
      edits: [
        { kind: "delete", span: range(4, 6) },
        { kind: "delete", span: range(0, 2) },
      ],
    });
  });

  it("returns null when no range is selected", () => {
    expect(selectionDeleteOperation([caret(3)])).toBeNull();
  });
});

describe("annotated copy and paste", () => {
  const FULL: Feature = {
    id: "f-full",
    name: "FULL",
    type: "CDS",
    strand: "forward",
    location: { kind: "single", segments: [{ start: 2, end: 6 }] },
    color: "#112233",
    qualifiers: [{ key: "note", value: "kept" }],
    originNodeId: "history:1",
    metadata: {},
  };
  const CROSSING: Feature = {
    ...FULL,
    id: "f-crossing",
    name: "CROSSING",
    location: { kind: "single", segments: [{ start: 8, end: 12 }] },
  };
  const OUTSIDE: Feature = {
    ...FULL,
    id: "f-outside",
    name: "OUTSIDE",
    location: { kind: "single", segments: [{ start: 0, end: 2 }] },
  };
  const INSIDE_PRIMER: Primer = {
    id: "p-inside",
    name: "Inside primer",
    sequence: "ACGT",
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata: { snapgene: { bindingSite: { location: "4-7", boundStrand: "0" } } },
  };
  const CROSSING_PRIMER: Primer = {
    ...INSIDE_PRIMER,
    id: "p-crossing",
    name: "Crossing primer",
    metadata: { snapgene: { bindingSite: { location: "9-11", boundStrand: "1" } } },
  };

  function annotated(): MoleculeDocument {
    return moleculeDocumentFromDraft({
      documentId: "doc-annotated-clipboard",
      name: "Annotated clipboard",
      molecule: "dna",
      topology: "linear",
      residues: RESIDUES,
      features: [FULL, CROSSING, OUTSIDE],
      primers: [INSIDE_PRIMER, CROSSING_PRIMER],
    });
  }

  it("captures the features and primers that meet one copied range", () => {
    const document = annotated();
    const annotations = capturePasteAnnotations(
      document,
      { spans: [range(2, 10)], caret: null },
      document.residues.slice(2, 10),
    );
    expect(annotations).not.toBeNull();
    if (annotations === null) return;
    expect(annotations.features.map((feature) => feature.name)).toEqual(["FULL", "CROSSING"]);
    expect(annotations.features[0]?.segments).toEqual([{ start: 0, end: 4 }]);
    expect(annotations.features[1]?.segments).toEqual([{ start: 6, end: 8 }]);
    expect(annotations.clippedFeatures).toBe(1);
    expect(annotations.primers.map((primer) => primer.name)).toEqual(["Inside primer"]);
    expect(annotations.primers[0]?.binding).toEqual({ start: 2, end: 6, strand: "forward" });
  });

  it("counts a joined feature as clipped when an entire segment lies outside the copy", () => {
    const joined: Feature = {
      ...FULL,
      id: "f-joined",
      name: "JOINED",
      location: {
        kind: "joined",
        segments: [
          { start: 2, end: 4 },
          { start: 8, end: 10 },
        ],
      },
    };
    const document = moleculeDocumentFromDraft({
      documentId: "doc-joined-clipboard",
      name: "Joined clipboard",
      molecule: "dna",
      topology: "linear",
      residues: RESIDUES,
      features: [joined],
      primers: [],
    });
    const annotations = capturePasteAnnotations(
      document,
      { spans: [range(0, 6)], caret: null },
      document.residues.slice(0, 6),
    );
    expect(annotations?.clippedFeatures).toBe(1);
    expect(annotations?.features[0]?.segments).toEqual([{ start: 2, end: 4 }]);
  });

  it("carries nothing for a primer copy, several ranges or no annotations", () => {
    const document = annotated();
    expect(
      capturePasteAnnotations(document, { spans: [range(4, 8)], caret: null }, "TTTTACGT"),
    ).toBeNull();
    expect(
      capturePasteAnnotations(document, { spans: [range(2, 4), range(6, 8)], caret: null }, "ACGT"),
    ).toBeNull();
    expect(
      capturePasteAnnotations(dnaDocument(), { spans: [range(0, 4)], caret: null }, "ACGT"),
    ).toBeNull();
  });

  it("moves and re-identifies the captured annotations at the paste offset", () => {
    const document = annotated();
    const annotations = capturePasteAnnotations(
      document,
      { spans: [range(2, 10)], caret: null },
      document.residues.slice(2, 10),
    );
    if (annotations === null) throw new Error("expected annotations");
    const edits = pasteAnnotationEdits(annotations, {
      offset: 20,
      mintId: (kind) => `minted-${kind}`,
    });
    expect(edits.map((edit) => edit.kind)).toEqual(["add-feature", "add-feature", "add-primer"]);
    const first = edits[0];
    if (first?.kind !== "add-feature") throw new Error("expected a feature edit");
    expect(first.feature.id).toBe("minted-feature");
    expect(first.feature.name).toBe("FULL");
    expect(first.feature.location).toEqual({
      kind: "single",
      segments: [{ start: 20, end: 24 }],
    });
    expect(first.feature.originNodeId).toBeNull();
    expect(first.feature.qualifiers).toEqual([{ key: "note", value: "kept" }]);
    const primerEdit = edits[2];
    if (primerEdit?.kind !== "add-primer") throw new Error("expected a primer edit");
    expect(primerEdit.primer.id).toBe("minted-primer");
    expect(primerEdit.primer.metadata.binding).toEqual({ start: 22, end: 26, strand: "forward" });
    expect(primerEdit.primer.metadata.snapgene).toMatchObject({
      bindingSite: { location: "22-25", boundStrand: "0" },
    });
  });

  it("remembers annotations only for the exact copied text", () => {
    const document = annotated();
    const annotations = capturePasteAnnotations(
      document,
      { spans: [range(2, 10)], caret: null },
      document.residues.slice(2, 10),
    );
    if (annotations === null) throw new Error("expected annotations");
    rememberCopiedAnnotations("GTACGTAC", annotations);
    expect(copiedAnnotationsFor("GTACGTAC")).toBe(annotations);
    expect(copiedAnnotationsFor("GTACGTAG")).toBeNull();
    rememberCopiedAnnotations("GTACGTAC", null);
    expect(copiedAnnotationsFor("GTACGTAC")).toBeNull();
  });

  it("saves a transferred primer at the pasted binding site, not the copied record", () => {
    const residues = "AACCGGTTACGTACGT";
    function sourcePrimer(
      id: string,
      name: string,
      sequence: string,
      location: string,
      boundStrand: "0" | "1",
    ): Primer {
      return {
        id,
        name,
        sequence,
        notes: "",
        color: null,
        phosphorylated5Prime: false,
        dateAdded: null,
        metadata: {
          snapgene: {
            rawXml: `<Primer recentID="1" name="${name}" sequence="${sequence}"><BindingSite location="${location}" boundStrand="${boundStrand}"/></Primer>`,
            parsedName: name,
            parsedSequence: sequence,
            parsedNotes: "",
            bindingSite: { location, boundStrand },
            bindingSites: [`<BindingSite location="${location}" boundStrand="${boundStrand}"/>`],
          },
        },
      };
    }
    const source = moleculeDocumentFromDraft({
      documentId: "doc-raw-primers",
      name: "Raw primers",
      molecule: "dna",
      topology: "linear",
      residues,
      features: [],
      primers: [
        sourcePrimer("p-forward", "Forward", "CCGGTTACGTAC", "2-13", "0"),
        sourcePrimer("p-reverse", "Reverse", "ACGTACGTAACC", "4-15", "1"),
      ],
    });
    const annotations = capturePasteAnnotations(
      source,
      { spans: [range(0, residues.length)], caret: null },
      residues,
    );
    if (annotations === null) throw new Error("expected annotations");
    let minted = 0;
    const edits = pasteAnnotationEdits(annotations, {
      offset: 20,
      mintId: (kind) => `minted-${kind}-${String(minted++)}`,
    });
    const recipients = edits.filter(
      (edit): edit is Extract<(typeof edits)[number], { kind: "add-primer" }> =>
        edit.kind === "add-primer",
    );
    expect(recipients).toHaveLength(2);
    const recipient = moleculeDocumentFromDraft({
      documentId: "doc-raw-primers-pasted",
      name: "Pasted primers",
      molecule: "dna",
      topology: "linear",
      residues: "T".repeat(20) + residues,
      features: [],
      primers: recipients.map((edit) => edit.primer),
    });
    const written = writeSnapGeneDna(recipient);
    if (!written.ok) throw new Error(JSON.stringify(written.diagnostics));
    const reread = parseSnapGeneDna(written.value, {
      documentId: "doc-raw-primers-pasted",
      revision: 0,
      name: "Pasted primers",
    });
    if (!reread.ok) throw new Error(JSON.stringify(reread.diagnostics));
    expect(
      reread.value.primers.map((primer) => {
        const snapgene = primer.metadata["snapgene"] as {
          bindingSite?: { location?: string; boundStrand?: string };
        };
        return {
          name: primer.name,
          location: snapgene.bindingSite?.location,
          boundStrand: snapgene.bindingSite?.boundStrand,
        };
      }),
    ).toEqual([
      { name: "Forward", location: "22-33", boundStrand: "0" },
      { name: "Reverse", location: "24-35", boundStrand: "1" },
    ]);
  });

  it("mints a new SnapGene feature identity instead of copying the source record", () => {
    const residues = "AACCGGTTAACCGGTT";
    const sourceFeature: Feature = {
      id: "f-copied",
      name: "COPIED",
      type: "misc_feature",
      strand: "forward",
      location: { kind: "single", segments: [{ start: 0, end: 4 }] },
      color: null,
      qualifiers: [],
      originNodeId: null,
      metadata: { snapgene: { recentId: "1" } },
    };
    const source = moleculeDocumentFromDraft({
      documentId: "doc-feature-identity",
      name: "Feature identity",
      molecule: "dna",
      topology: "linear",
      residues,
      features: [sourceFeature],
      primers: [],
    });
    const annotations = capturePasteAnnotations(
      source,
      { spans: [range(0, 4)], caret: null },
      residues.slice(0, 4),
    );
    if (annotations === null) throw new Error("expected annotations");
    const edits = pasteAnnotationEdits(annotations, {
      offset: 8,
      mintId: () => "minted-feature",
    });
    const pasted = edits[0];
    if (pasted?.kind !== "add-feature") throw new Error("expected a feature edit");
    const existing: Feature = {
      ...sourceFeature,
      id: "f-existing",
      name: "EXISTING",
      location: { kind: "single", segments: [{ start: 8, end: 12 }] },
    };
    const recipient = moleculeDocumentFromDraft({
      documentId: "doc-feature-identity",
      name: "Feature identity",
      molecule: "dna",
      topology: "linear",
      residues,
      features: [existing, pasted.feature],
      primers: [],
    });
    const written = writeSnapGeneDna(recipient);
    if (!written.ok) throw new Error(JSON.stringify(written.diagnostics));
    const reread = parseSnapGeneDna(written.value, {
      documentId: "doc-feature-identity",
      revision: 0,
      name: "Feature identity",
    });
    if (!reread.ok) throw new Error(JSON.stringify(reread.diagnostics));
    expect(
      reread.diagnostics.filter((entry) => entry.code === "codec.dna.duplicate-feature-id"),
    ).toEqual([]);
    expect(
      reread.value.features.map((feature) => ({
        name: feature.name,
        location: feature.location,
      })),
    ).toEqual([
      { name: "EXISTING", location: { kind: "single", segments: [{ start: 8, end: 12 }] } },
      { name: "COPIED", location: { kind: "single", segments: [{ start: 8, end: 12 }] } },
    ]);
  });

  it("keeps a surviving segment's colour and type when a joined feature is clipped", () => {
    const residues = "AACCGGTTAACCGGTT";
    const joined: Feature = {
      id: "f-joined",
      name: "JOINED",
      type: "misc_feature",
      strand: "forward",
      location: {
        kind: "joined",
        segments: [
          { start: 2, end: 4 },
          { start: 6, end: 8 },
        ],
      },
      color: "#111111",
      qualifiers: [],
      originNodeId: null,
      metadata: {
        snapgene: {
          recentId: "1",
          directionality: "1",
          parsedColor: "#111111",
          segments: [
            { color: "#111111", type: "standard", attributes: {} },
            { color: "#222222", type: "standard", attributes: { customSegment: "kept" } },
          ],
          qualifierAttributes: [],
          qualifierValueAttributes: [],
          rawChildren: [],
        },
      },
    };
    const source = moleculeDocumentFromDraft({
      documentId: "doc-clipped-segment",
      name: "Clipped segment",
      molecule: "dna",
      topology: "linear",
      residues,
      features: [joined],
      primers: [],
    });
    // The copied range keeps only the second segment.
    const annotations = capturePasteAnnotations(
      source,
      { spans: [range(5, 9)], caret: null },
      residues.slice(5, 9),
    );
    if (annotations === null) throw new Error("expected annotations");
    expect(annotations.features[0]?.color).toBe("#222222");
    const edits = pasteAnnotationEdits(annotations, {
      offset: 20,
      mintId: () => "minted-feature",
    });
    const pasted = edits[0];
    if (pasted?.kind !== "add-feature") throw new Error("expected a feature edit");
    const recipient = moleculeDocumentFromDraft({
      documentId: "doc-clipped-segment-pasted",
      name: "Clipped segment pasted",
      molecule: "dna",
      topology: "linear",
      residues: "T".repeat(20) + residues,
      features: [pasted.feature],
      primers: [],
    });
    const written = writeSnapGeneDna(recipient);
    if (!written.ok) throw new Error(JSON.stringify(written.diagnostics));
    const reread = parseSnapGeneDna(written.value, {
      documentId: "doc-clipped-segment-pasted",
      revision: 0,
      name: "Clipped segment pasted",
    });
    if (!reread.ok) throw new Error(JSON.stringify(reread.diagnostics));
    const rereadFeature = reread.value.features[0];
    if (rereadFeature === undefined) throw new Error("expected a feature");
    const snapgene = rereadFeature.metadata["snapgene"] as {
      segments?: readonly {
        color?: string | null;
        type?: string;
        attributes?: Record<string, string>;
      }[];
    };
    expect(rereadFeature.location).toEqual({
      kind: "single",
      segments: [{ start: 21, end: 23 }],
    });
    expect(rereadFeature.color).toBe("#222222");
    expect(snapgene.segments?.[0]).toMatchObject({
      color: "#222222",
      type: "standard",
      attributes: { customSegment: "kept" },
    });
  });
});

describe("detachFeatureEditsForPaste", () => {
  function withFeatures(
    features: readonly Feature[],
    options: { readonly topology?: "linear" | "circular"; readonly length?: number } = {},
  ): MoleculeDocument {
    return moleculeDocumentFromDraft({
      documentId: "doc-split",
      name: "Split test",
      molecule: "dna",
      topology: options.topology ?? "linear",
      residues: "A".repeat(options.length ?? RESIDUES.length * 2),
      features,
      primers: [],
    });
  }

  function feature(
    id: string,
    segments: readonly { readonly start: number; readonly end: number }[],
    kind: "single" | "joined" | "circular-wrap" = segments.length === 1 ? "single" : "joined",
    strand: Feature["strand"] = "forward",
  ): Feature {
    return {
      id,
      name: id.toUpperCase(),
      type: "CDS",
      strand,
      location:
        kind === "single"
          ? { kind: "single", segments: [segments[0] as { start: number; end: number }] }
          : kind === "joined"
            ? { kind: "joined", segments }
            : { kind: "circular-wrap", segments },
      color: null,
      qualifiers: [],
      originNodeId: null,
      metadata: {},
    };
  }

  it("splits the segment containing a caret insertion point", () => {
    const edits = detachFeatureEditsForPaste(
      withFeatures([feature("span", [{ start: 4, end: 16 }])]),
      10,
      10,
    );
    expect(edits).toEqual([
      {
        kind: "update-feature",
        featureId: "span",
        feature: expect.objectContaining({
          location: {
            kind: "joined",
            segments: [
              { start: 4, end: 10 },
              { start: 10, end: 16 },
            ],
          },
        }),
      },
    ]);
  });

  it("keeps the recipient feature's identity, name and qualifiers when it splits", () => {
    const recipient = {
      ...feature("span", [{ start: 4, end: 16 }]),
      name: "Recipient CDS",
      qualifiers: [
        { key: "note", value: "keep" },
        { key: "gene", value: "g1" },
      ],
      originNodeId: "node-1",
    };
    const [edit] = detachFeatureEditsForPaste(withFeatures([recipient]), 10, 10);
    if (edit?.kind !== "update-feature") throw new Error("expected an update");
    expect(edit.feature).toEqual({
      ...recipient,
      location: {
        kind: "joined",
        segments: [
          { start: 4, end: 10 },
          { start: 10, end: 16 },
        ],
      },
    });
  });

  it("leaves features that only touch the block boundaries", () => {
    const before = feature("before", [{ start: 2, end: 10 }]);
    const after = feature("after", [{ start: 10, end: 18 }]);
    expect(detachFeatureEditsForPaste(withFeatures([before, after]), 10, 10)).toEqual([]);
    expect(detachFeatureEditsForPaste(withFeatures([before, after]), 10, 14)).toEqual([
      {
        kind: "update-feature",
        featureId: "after",
        feature: expect.objectContaining({
          location: { kind: "single", segments: [{ start: 14, end: 18 }] },
        }),
      },
    ]);
  });

  it("detaches a replaced span from a feature that spans it", () => {
    const edits = detachFeatureEditsForPaste(
      withFeatures([feature("span", [{ start: 4, end: 24 }])]),
      10,
      20,
    );
    expect(edits[0]).toEqual(
      expect.objectContaining({
        kind: "update-feature",
        feature: expect.objectContaining({
          location: {
            kind: "joined",
            segments: [
              { start: 4, end: 10 },
              { start: 20, end: 24 },
            ],
          },
        }),
      }),
    );
  });

  it("removes a feature wholly inside the replaced span and clips a tail", () => {
    const inside = feature("inside", [{ start: 12, end: 18 }]);
    const tail = feature("tail", [{ start: 14, end: 26 }]);
    const edits = detachFeatureEditsForPaste(withFeatures([inside, tail]), 10, 20);
    expect(edits.map((edit) => edit.kind)).toEqual(["remove-feature", "update-feature"]);
    expect(edits[1]).toEqual(
      expect.objectContaining({
        feature: expect.objectContaining({
          location: { kind: "single", segments: [{ start: 20, end: 26 }] },
        }),
      }),
    );
  });

  it("leaves the split segments on either side of a replacement after the core edit", () => {
    const document = withFeatures([feature("span", [{ start: 4, end: 24 }])]);
    const [edit] = detachFeatureEditsForPaste(document, 10, 20);
    if (edit?.kind !== "update-feature") throw new Error("expected an update");
    const prepared: MoleculeDocument = { ...document, features: [edit.feature] };
    const replaced = editReplace(prepared, { kind: "range", start: 10, end: 20 }, "AAAA");
    expect(replaced.features[0]?.location).toEqual({
      kind: "joined",
      segments: [
        { start: 4, end: 10 },
        { start: 14, end: 18 },
      ],
    });
  });

  function prepared(
    document: MoleculeDocument,
    edits: readonly MutationOperation[],
  ): MoleculeDocument {
    let next = document;
    for (const edit of edits) {
      if (edit.kind !== "update-feature") throw new Error("expected an update");
      next = {
        ...next,
        features: next.features.map((entry) =>
          entry.id === edit.featureId ? edit.feature : entry,
        ),
      };
    }
    return next;
  }

  function locationOf(outcome: { readonly features: readonly Feature[] }): Feature["location"] {
    const location = outcome.features[0]?.location;
    if (location === undefined) throw new Error("expected a feature location");
    return location;
  }

  /** The adapter refuses a join whose segments change direction. */
  function expectMonotonic(location: Feature["location"]): void {
    const { segments } = location;
    for (let index = 1; index < segments.length; index += 1) {
      const previous = segments[index - 1];
      const current = segments[index];
      if (previous === undefined || current === undefined) continue;
      expect(current.start >= previous.end || current.end <= previous.start).toBe(true);
    }
  }

  it("splits reverse-strand features in biological order so the join projects", () => {
    const single = withFeatures([feature("rev", [{ start: 4, end: 16 }], "single", "reverse")], {
      length: 240,
    });
    const inserted = editInsert(
      prepared(single, detachFeatureEditsForPaste(single, 10, 10)),
      { kind: "caret", start: 10, end: 10 },
      "GG",
    );
    const singleLocation = locationOf(inserted);
    expect(singleLocation).toEqual({
      kind: "joined",
      segments: [
        { start: 12, end: 18 },
        { start: 4, end: 10 },
      ],
    });
    expectMonotonic(singleLocation);

    const joined = withFeatures(
      [
        feature(
          "rev-join",
          [
            { start: 61, end: 70 },
            { start: 41, end: 50 },
          ],
          "joined",
          "reverse",
        ),
      ],
      { length: 240 },
    );
    const joinedInserted = editInsert(
      prepared(joined, detachFeatureEditsForPaste(joined, 45, 45)),
      { kind: "caret", start: 45, end: 45 },
      "GG",
    );
    const joinedLocation = locationOf(joinedInserted);
    expect(joinedLocation).toEqual({
      kind: "joined",
      segments: [
        { start: 63, end: 72 },
        { start: 47, end: 52 },
        { start: 41, end: 45 },
      ],
    });
    expectMonotonic(joinedLocation);
  });

  it("keeps a split circular wrap projectable and off the pasted bases", () => {
    const document = withFeatures(
      [
        feature(
          "wrap",
          [
            { start: 200, end: 240 },
            { start: 0, end: 10 },
          ],
          "circular-wrap",
        ),
      ],
      { topology: "circular", length: 240 },
    );
    const inserted = editInsert(
      prepared(document, detachFeatureEditsForPaste(document, 5, 5)),
      { kind: "caret", start: 5, end: 5 },
      "GG",
    );
    const location = locationOf(inserted);
    expect(location).toEqual({
      kind: "joined",
      segments: [
        { start: 202, end: 242 },
        { start: 7, end: 12 },
        { start: 0, end: 5 },
      ],
    });
    expect(location.segments.every((segment) => segment.end <= 5 || segment.start >= 7)).toBe(true);
    expectMonotonic(location);
  });

  it("detaches a circular wrap when the paste lands on either origin", () => {
    const document = withFeatures(
      [
        feature(
          "wrap",
          [
            { start: 200, end: 240 },
            { start: 0, end: 10 },
          ],
          "circular-wrap",
        ),
      ],
      { topology: "circular", length: 240 },
    );
    const atStart = detachFeatureEditsForPaste(document, 0, 0);
    expect(atStart).toHaveLength(1);
    const startInserted = editInsert(
      prepared(document, atStart),
      { kind: "caret", start: 0, end: 0 },
      "GG",
    );
    const startLocation = locationOf(startInserted);
    expect(startLocation).toEqual({
      kind: "joined",
      segments: [
        { start: 202, end: 242 },
        { start: 2, end: 12 },
      ],
    });
    expect(startLocation.segments.every((segment) => segment.end <= 0 || segment.start >= 2)).toBe(
      true,
    );

    const atEnd = detachFeatureEditsForPaste(document, 240, 240);
    expect(atEnd).toHaveLength(1);
    const endInserted = editInsert(
      prepared(document, atEnd),
      { kind: "caret", start: 240, end: 240 },
      "GG",
    );
    expect(
      locationOf(endInserted).segments.every(
        (segment) => segment.end <= 240 || segment.start >= 242,
      ),
    ).toBe(true);
  });

  it("keeps per-segment SnapGene records aligned with the surviving pieces", () => {
    const red = { color: "#111111", type: "standard", attributes: { tag: "red" } };
    const blue = { color: "#222222", type: "standard", attributes: { tag: "blue" } };
    const document = withFeatures([
      {
        ...feature("joined", [
          { start: 2, end: 4 },
          { start: 6, end: 8 },
        ]),
        color: "#111111",
        metadata: { snapgene: { parsedColor: "#111111", segments: [red, blue] } },
      },
    ]);

    const [removed] = detachFeatureEditsForPaste(document, 2, 4);
    if (removed?.kind !== "update-feature") throw new Error("expected an update");
    expect(removed.feature.color).toBe("#222222");
    expect(removed.feature.location).toEqual({
      kind: "single",
      segments: [{ start: 6, end: 8 }],
    });
    expect(removed.feature.metadata["snapgene"]).toEqual({
      parsedColor: "#222222",
      segments: [blue],
    });

    const [split] = detachFeatureEditsForPaste(document, 3, 3);
    if (split?.kind !== "update-feature") throw new Error("expected an update");
    expect(split.feature.metadata["snapgene"]).toEqual({
      parsedColor: "#111111",
      segments: [red, red, blue],
    });
  });
});
