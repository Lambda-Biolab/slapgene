import {
  moleculeDocumentFromDraft,
  type Feature,
  type MoleculeDocument,
  type Primer,
  type Span,
} from "@slapgene/core";
import { describe, expect, it } from "vitest";

import { createPayloadFromProduct } from "../../src/shared/document-creation";
import { parseCreatePayload } from "../../src/main/document-payload";
import { createPayloadFromSelection } from "../../src/renderer/src/selection-create";
import type { CreateDocumentPayload } from "../../src/shared/ipc";

function feature(
  id: string,
  name: string,
  segments: readonly { readonly start: number; readonly end: number }[],
  kind: "single" | "joined" | "circular-wrap" = segments.length === 1
    ? "single"
    : segments.length === 2 && segments[0]?.start !== segments[0]?.end
      ? "joined"
      : "single",
): Feature {
  return {
    id,
    name,
    type: "misc_feature",
    strand: "forward",
    location: { kind, segments },
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

function primer(id: string, name: string, sequence: string): Primer {
  return {
    id,
    name,
    sequence,
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata: {},
  };
}

function documentWith(
  overrides: Partial<Pick<MoleculeDocument, "residues" | "features" | "primers" | "topology">> = {},
): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: "doc-source",
    name: "Source plasmid",
    molecule: "dna",
    topology: overrides.topology ?? "circular",
    residues: overrides.residues ?? "AAAACCCCGGGGTTTT",
    features: overrides.features ?? [],
    primers: overrides.primers ?? [],
  });
}

const RANGE: Span = { kind: "range", start: 4, end: 12 };

describe("create payload from a science product", () => {
  it("copies the product residues, name and topology verbatim", () => {
    const payload = createPayloadFromProduct({
      product: "ACGTACGT",
      name: "PCR product",
      topology: "linear",
    });
    expect(payload).toEqual({
      name: "PCR product",
      molecule: "dna",
      topology: "linear",
      residues: "ACGTACGT",
    });
  });

  it("keeps a circular ligation product and its provenance, and never invents either", () => {
    const provenance = [
      {
        id: "provenance-1",
        source: "ligation",
        timestamp: null,
        detail: { fragments: 2 },
      },
    ] as const;
    const withProvenance = createPayloadFromProduct({
      product: "AAAACCCC",
      name: "Ligation product",
      topology: "circular",
      provenance,
    });
    expect(withProvenance.topology).toBe("circular");
    expect(withProvenance.provenance).toEqual(provenance);

    const bare = createPayloadFromProduct({
      product: "AAAACCCC",
      name: "Ligation product",
      topology: "circular",
    });
    expect(bare).not.toHaveProperty("provenance");
    // The payload passes the create channel's own shape check unchanged.
    expect(parseCreatePayload(bare).ok).toBe(true);
  });

  it("keeps the one creation event a workflow names", () => {
    const creation = {
      label: "GOLDEN GATE ASSEMBLY: Replace BsaI (20)—BsaI (40) · 40 bp",
      parameters: { operation: "golden-gate-assembly", length: 40 },
    };
    const payload = createPayloadFromProduct({
      product: "AAAACCCC",
      name: "Golden Gate product",
      topology: "circular",
      creation,
    });
    expect(payload.creation).toEqual(creation);
    expect(parseCreatePayload(payload).ok).toBe(true);
  });

  it("forwards the designed primers onto the created product", () => {
    const primers = [
      primer("gibson:forward", "fragment_2_forward", "AAAACCCC"),
      primer("gibson:reverse", "fragment_2_reverse", "GGGGTTTT"),
    ];
    const payload = createPayloadFromProduct({
      product: "AAAACCCCGGGGTTTT",
      name: "Gibson product",
      topology: "circular",
      primers,
    });
    // The created document keeps the pair rather than dropping it in the
    // payload conversion; the create channel already accepts primers.
    expect(payload.primers).toEqual(primers);
    expect(parseCreatePayload(payload).ok).toBe(true);
    expect(
      createPayloadFromProduct({
        product: "AAAACCCC",
        name: "Bare product",
        topology: "linear",
      }),
    ).not.toHaveProperty("primers");
  });
});

describe("create payload from a selection", () => {
  it("refuses a missing document, an empty selection and a multi-range selection by name", () => {
    const empty = createPayloadFromSelection(null, [], "Name");
    expect(empty).toMatchObject({ ok: false, code: "no-document" });

    const noRange = createPayloadFromSelection(
      documentWith(),
      [{ kind: "caret", start: 3, end: 3 }],
      "Name",
    );
    expect(noRange).toMatchObject({ ok: false, code: "empty-selection" });

    const multi = createPayloadFromSelection(
      documentWith(),
      [
        { kind: "range", start: 0, end: 4 },
        { kind: "range", start: 8, end: 12 },
      ],
      "Name",
    );
    expect(multi).toMatchObject({ ok: false, code: "multi-range" });
    if (multi.ok) return;
    expect(multi.message).toContain("2 ranges");
    expect(multi.message).toContain("contiguous");
  });

  it("extracts exactly the selected residues as a linear fragment", () => {
    const document = documentWith();
    const result = createPayloadFromSelection(document, [RANGE], "Fragment");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.payload.residues).toBe("CCCCGGGG");
    expect(result.payload.topology).toBe("linear");
    expect(result.payload.molecule).toBe("dna");
    expect(result.payload.name).toBe("Fragment");
    expect(result.summary).toMatchObject({ start: 4, end: 12, length: 8 });
    expect(result.payload.provenance?.[0]).toMatchObject({
      source: "new-file-from-selection",
      detail: { sourceDocumentId: "doc-source", start: 4, end: 12 },
    });
  });

  it("records a creation event from the actual recorded source mapping", () => {
    const document = { ...documentWith(), name: "Opened source", revision: 3 };
    const result = createPayloadFromSelection(document, [RANGE], "Fragment");
    if (!result.ok) throw new Error(result.message);
    expect(result.payload.creation).toEqual({
      label: "New File from Selection",
      parameters: {
        operation: "new-file-from-selection",
        sourceDocumentId: "doc-source",
        sourceDocumentName: "Opened source",
        sourceRevision: 3,
        sourceMolecule: "dna",
        sourceTopology: "circular",
        start: 4,
        end: 12,
        length: 8,
        topology: "linear",
      },
    });
    expect(parseCreatePayload(result.payload).ok).toBe(true);

    const whole = createPayloadFromSelection(
      document,
      [{ kind: "range", start: 0, end: document.residues.length }],
      "Whole",
    );
    if (!whole.ok) throw new Error(whole.message);
    expect(whole.payload.creation?.parameters).toMatchObject({
      operation: "new-file-from-selection",
      start: 0,
      end: 16,
      length: 16,
      topology: "circular",
    });
  });

  it("leaves the creation event absent when the recorded range is outside the source", () => {
    const result = createPayloadFromSelection(
      documentWith(),
      [{ kind: "range", start: 12, end: 20 }],
      "Clipped",
    );
    if (!result.ok) throw new Error(result.message);
    expect(result.payload.residues).toBe("TTTT");
    expect(result.payload).not.toHaveProperty("creation");
    expect(parseCreatePayload(result.payload).ok).toBe(true);
  });

  it("keeps features wholly inside the range, shifts them, and drops those that cross either edge", () => {
    const document = documentWith({
      features: [
        feature("kept", "inside", [{ start: 4, end: 8 }]),
        feature("left", "crosses left", [{ start: 2, end: 6 }]),
        feature("right", "crosses right", [{ start: 10, end: 14 }]),
        feature("touching", "touches the right edge", [{ start: 8, end: 12 }]),
      ],
    });
    const result = createPayloadFromSelection(
      document,
      [{ kind: "range", start: 4, end: 12 }],
      "Fragment",
    );
    if (!result.ok) throw new Error(result.message);
    expect(result.payload.features?.map((entry) => entry.id)).toEqual(["kept", "touching"]);
    expect(result.payload.features?.map((entry) => entry.location.segments)).toEqual([
      [{ start: 0, end: 4 }],
      [{ start: 4, end: 8 }],
    ]);
    expect(result.summary).toMatchObject({
      keptFeatures: 2,
      droppedFeatures: 2,
    });
  });

  it("drops a joined feature unless every segment is inside the range", () => {
    const document = documentWith({
      residues: "AAAACCCCGGGGTTTTAAAA",
      features: [
        feature("joined-inside", "joined inside", [
          { start: 5, end: 9 },
          { start: 11, end: 15 },
        ]),
        feature("joined-crossing", "joined crossing", [
          { start: 5, end: 9 },
          { start: 15, end: 19 },
        ]),
      ],
    });
    const result = createPayloadFromSelection(
      document,
      [{ kind: "range", start: 4, end: 16 }],
      "Fragment",
    );
    if (!result.ok) throw new Error(result.message);
    expect(result.payload.features?.map((entry) => entry.id)).toEqual(["joined-inside"]);
    expect(result.payload.features?.[0]?.location).toEqual({
      kind: "joined",
      segments: [
        { start: 1, end: 5 },
        { start: 7, end: 11 },
      ],
    });
  });

  it("keeps a circular-wrap feature only when the whole molecule is selected", () => {
    const wrap = feature(
      "wrap",
      "origin feature",
      [
        { start: 12, end: 16 },
        { start: 0, end: 2 },
      ],
      "circular-wrap",
    );
    const document = documentWith({ features: [wrap] });

    const subrange = createPayloadFromSelection(
      document,
      [{ kind: "range", start: 4, end: 12 }],
      "Fragment",
    );
    if (!subrange.ok) throw new Error(subrange.message);
    expect(subrange.payload.features).toEqual([]);
    expect(subrange.payload.topology).toBe("linear");

    const whole = createPayloadFromSelection(
      document,
      [{ kind: "range", start: 0, end: document.residues.length }],
      "Whole",
    );
    if (!whole.ok) throw new Error(whole.message);
    expect(whole.payload.topology).toBe("circular");
    expect(whole.payload.features?.map((entry) => entry.id)).toEqual(["wrap"]);
    expect(whole.payload.residues).toBe(document.residues);
  });

  it("keeps a primer only when its binding sequence occurs inside the range, on either strand", () => {
    const document = documentWith({
      residues: "AAAACCCCGGGGTTTT",
      primers: [
        primer("forward", "forward", "CCCC"),
        primer("reverse", "reverse", "GGGG"),
        primer("outside", "outside", "AAAA"),
        primer("crossing", "crossing", "AACC"),
        primer("long", "longer than the range", "CCCCGGGGTTTT"),
      ],
    });
    // Residues 4..12 are CCCCGGGG. AAAA occurs only outside it; GGCC (the
    // reverse complement of CCCC) is absent, while CCCC (reverse of GGGG) is
    // present, so both strand matches count as inside.
    const result = createPayloadFromSelection(
      document,
      [{ kind: "range", start: 4, end: 12 }],
      "Fragment",
    );
    if (!result.ok) throw new Error(result.message);
    expect(result.payload.primers?.map((entry) => entry.id)).toEqual(["forward", "reverse"]);
    expect(result.summary).toMatchObject({ keptPrimers: 2, droppedPrimers: 3 });
    // Primers keep their own content: only the binding was checked here.
    expect(result.payload.primers?.[0]?.sequence).toBe("CCCC");
  });

  it("finds a primer binding across the origin only when the whole circle is selected", () => {
    const document = documentWith({
      residues: "AAAACCCCGGGGTTTT",
      primers: [primer("wrapped", "wrapped", "TTTTAAAA")],
    });
    const whole = createPayloadFromSelection(
      document,
      [{ kind: "range", start: 0, end: document.residues.length }],
      "Whole",
    );
    if (!whole.ok) throw new Error(whole.message);
    expect(whole.payload.topology).toBe("circular");
    expect(whole.payload.primers?.map((entry) => entry.id)).toEqual(["wrapped"]);

    // A proper subrange is linear, so the origin-spanning sequence is not
    // present even though its two halves are.
    const subrange = createPayloadFromSelection(
      document,
      [{ kind: "range", start: 0, end: 12 }],
      "Fragment",
    );
    if (!subrange.ok) throw new Error(subrange.message);
    expect(subrange.payload.topology).toBe("linear");
    expect(subrange.payload.primers).toEqual([]);
  });

  it("drops source-coordinate binding metadata from a primer carried into a shifted fragment", () => {
    const recorded: Primer = {
      ...primer("recorded", "recorded", "CCCC"),
      metadata: {
        snapgene: {
          recentId: "1",
          parsedName: "recorded",
          parsedSequence: "CCCC",
          rawXml:
            '<Primer recentID="1" name="recorded" sequence="CCCC"><BindingSite location="4-7" boundStrand="0" annealedBases="CCCC"/></Primer>',
          attributes: { sequence: "CCCC" },
          bindingSite: {
            location: "4-7",
            boundStrand: "0",
            attributes: { annealedBases: "CCCC" },
          },
          bindingSites: ['<BindingSite location="4-7" boundStrand="0" annealedBases="CCCC"/>'],
        },
        bindingSite: { location: "4-7", boundStrand: "0" },
      },
    };
    const document = documentWith({
      residues: "AAAACCCCGGGGTTTT",
      primers: [recorded],
    });

    const result = createPayloadFromSelection(
      document,
      [{ kind: "range", start: 1, end: 13 }],
      "Fragment",
    );
    if (!result.ok) throw new Error(result.message);
    const copied = result.payload.primers?.[0];
    expect(copied?.name).toBe("recorded");
    expect(copied?.sequence).toBe("CCCC");
    // The primer survives, but the source coordinates must not: the sequence
    // now starts at fragment offset 3, and a stale 4-7 would display and save
    // the primer at the wrong site. Other SnapGene metadata is not a coordinate
    // and stays for identity.
    expect(copied?.metadata).not.toHaveProperty("bindingSite");
    const snapgene = copied?.metadata["snapgene"] as Record<string, unknown> | undefined;
    expect(snapgene).toMatchObject({ recentId: "1", attributes: { sequence: "CCCC" } });
    expect(snapgene).not.toHaveProperty("bindingSite");
    expect(snapgene).not.toHaveProperty("bindingSites");
    expect(snapgene).not.toHaveProperty("rawXml");

    // A whole-molecule copy keeps the original coordinates and raw XML: nothing
    // moved, so they still describe this document.
    const whole = createPayloadFromSelection(
      document,
      [{ kind: "range", start: 0, end: document.residues.length }],
      "Whole",
    );
    if (!whole.ok) throw new Error(whole.message);
    expect(whole.payload.primers?.[0]?.metadata).toEqual(recorded.metadata);
  });
});

describe("create payload validation", () => {
  const valid: CreateDocumentPayload = {
    name: "New plasmid",
    molecule: "dna",
    topology: "circular",
    residues: "ACGT",
  };

  it("accepts a minimal DNA or RNA payload and passes the optional arrays through", () => {
    expect(parseCreatePayload(valid)).toMatchObject({ ok: true });

    const annotated = parseCreatePayload({
      ...valid,
      features: [feature("f1", "feature", [{ start: 0, end: 2 }])],
      primers: [primer("p1", "primer", "ACGT")],
    });
    expect(annotated.ok).toBe(true);
    if (!annotated.ok) return;
    expect(annotated.value.features).toHaveLength(1);
    expect(annotated.value.primers).toHaveLength(1);
  });

  it("refuses a path, a document id, an unknown key and a missing field", () => {
    for (const extra of [{ path: "/tmp/x.dna" }, { documentId: "doc" }, { revision: 3 }]) {
      expect(parseCreatePayload({ ...valid, ...extra })).toMatchObject({
        ok: false,
      });
    }
    expect(parseCreatePayload({ ...valid, topology: undefined })).toMatchObject({
      ok: false,
    });
    const missing = { name: "x", molecule: "dna", topology: "linear" };
    expect(parseCreatePayload(missing)).toMatchObject({ ok: false });
  });

  it("refuses unknown molecules and topologies and oversized content", () => {
    expect(parseCreatePayload({ ...valid, molecule: "genomic" })).toMatchObject({ ok: false });
    expect(parseCreatePayload({ ...valid, topology: "supercoiled" })).toMatchObject({
      ok: false,
    });
    expect(parseCreatePayload({ ...valid, residues: "A".repeat(1_000_001) })).toMatchObject({
      ok: false,
    });
    expect(parseCreatePayload({ ...valid, name: "" })).toMatchObject({ ok: false });
    expect(parseCreatePayload({ ...valid, features: "not-an-array" })).toMatchObject({
      ok: false,
    });
  });

  it("accepts a bounded JSON creation node and refuses malformed or oversized ones", () => {
    const creation = {
      label: "Delete MboI fragment 1,373–1,447",
      parameters: {
        operation: "delete-restriction-fragment",
        enzymes: ["MboI"],
        cuts: [1372, 1447],
      },
    };
    const accepted = parseCreatePayload({ ...valid, creation });
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    expect(accepted.value.creation).toEqual(creation);

    const deep = (depth: number): Record<string, unknown> => {
      let value: Record<string, unknown> = {};
      for (let index = 0; index < depth; index += 1) value = { nested: value };
      return value;
    };
    const refused = [
      { ...creation, extra: true },
      { label: "", parameters: {} },
      { label: "x".repeat(1_025), parameters: {} },
      { label: "x", parameters: [] },
      { label: "x", parameters: new Date() },
      { label: "x", parameters: { value: Number.NaN } },
      { label: "x", parameters: { nested: deep(70) } },
      { label: "x", parameters: { value: "x".repeat(5_000_001) } },
      { label: "x", parameters: JSON.parse('{"__proto__":{"polluted":true}}') },
    ];
    for (const malformed of refused) {
      expect(parseCreatePayload({ ...valid, creation: malformed })).toMatchObject({
        ok: false,
      });
    }
  });

  it("lets a protein payload reach the service, which refuses it by name", () => {
    // The payload layer is a shape check; "protein is out of scope" is a
    // product decision that belongs to the service, not to the schema.
    const parsed = parseCreatePayload({
      name: "Protein",
      molecule: "protein",
      topology: "linear",
      residues: "MKT",
    });
    expect(parsed.ok).toBe(true);
  });
});
