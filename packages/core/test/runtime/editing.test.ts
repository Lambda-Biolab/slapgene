import { describe, expect, it } from "vitest";

import {
  caretSpan,
  complementResidues,
  editDelete,
  editInsert,
  editReplace,
  editReverseComplement,
  rangeSpan,
  reverseComplementResidues,
  type Feature,
} from "../../src/index.js";
import { at, expectIssue } from "../helpers.js";
import { feature, location, makeDocument, translation } from "./helpers.js";

function singleSegment(item: Feature): readonly [number, number] {
  const segment = item.location.segments[0];
  if (segment === undefined) {
    throw new Error("Expected a single segment");
  }
  return [segment.start, segment.end];
}

function coordinates(features: readonly Feature[]): Record<string, readonly [number, number]> {
  return Object.fromEntries(features.map((item) => [item.id, singleSegment(item)]));
}

// Expected residue and coordinate values are the public legacy contracts in
// tests/test_editing.py (at the frozen base commit), not values copied from a
// Python runtime.
describe("editing: insert/delete/replace coordinate biology", () => {
  it("inserts at a caret, grows an enclosing feature and shifts downstream features", () => {
    const document = makeDocument({
      residues: "AAAACCCC",
      features: [feature("up", 0, 2), feature("span", 1, 6), feature("down", 6, 8)],
    });
    const outcome = editInsert(document, caretSpan(4), "GG");

    expect(outcome.residues).toBe("AAAAGGCCCC");
    expect(coordinates(outcome.features)).toEqual({
      up: [0, 2],
      span: [1, 8],
      down: [8, 10],
    });
    expect(outcome.editMarkers).toEqual([{ kind: "insertion", span: rangeSpan(4, 6) }]);
    expect(outcome.diagnostics).toEqual([]);
  });

  it("deletes and trims features, dropping a consumed feature with a diagnostic", () => {
    const document = makeDocument({
      residues: "AAAACCCC",
      features: [feature("a", 0, 2), feature("b", 2, 6), feature("c", 6, 8), feature("gone", 3, 4)],
    });
    const outcome = editDelete(document, rangeSpan(2, 5));

    expect(outcome.residues).toBe("AACCC");
    expect(coordinates(outcome.features)).toEqual({
      a: [0, 2],
      b: [2, 3],
      c: [3, 5],
    });
    expect(outcome.features.map((item) => item.id)).not.toContain("gone");
    expectIssue(outcome.diagnostics, "editing.feature-dropped");
    expect(outcome.editMarkers).toEqual([{ kind: "deletion", span: caretSpan(2) }]);
  });

  it("replaces and records exactly one substitution marker", () => {
    const document = makeDocument({ residues: "AAAACCCC" });
    const outcome = editReplace(document, rangeSpan(2, 5), "GG");

    expect(outcome.residues).toBe("AAGGCCC");
    expect(outcome.editMarkers).toEqual([{ kind: "substitution", span: rangeSpan(2, 4) }]);
  });

  it("remaps split feature segments through deletion and insertion", () => {
    const deleted = editDelete(
      makeDocument({
        residues: "A".repeat(30),
        features: [
          feature("split", 0, 30, {
            location: location("joined", [
              [5, 12],
              [20, 25],
            ]),
          }),
        ],
      }),
      rangeSpan(3, 10),
    );
    const deletedFeature = at(deleted.features, 0);
    expect(deletedFeature.location.kind).toBe("joined");
    expect(deletedFeature.location.segments).toEqual([
      { start: 3, end: 5 },
      { start: 13, end: 18 },
    ]);

    const inserted = editInsert(
      makeDocument({
        residues: "A".repeat(20),
        features: [
          feature("split", 0, 20, {
            location: location("joined", [
              [2, 4],
              [10, 12],
            ]),
          }),
        ],
      }),
      caretSpan(5),
      "GG",
    );
    expect(at(inserted.features, 0).location.segments).toEqual([
      { start: 2, end: 4 },
      { start: 12, end: 14 },
    ]);
  });

  it("clips a partial overlap explicitly and preserves ordered qualifiers and metadata", () => {
    const document = makeDocument({
      residues: "AAAATTTT",
      features: [
        feature("partial", 1, 3, {
          qualifiers: [
            { key: "note", value: "first" },
            { key: "note", value: "second" },
          ],
          metadata: { nested: { keep: [1, true, null] } },
        }),
      ],
    });
    const outcome = editReplace(document, rangeSpan(2, 6), "GG");

    expect(outcome.features).toHaveLength(1);
    const remapped = at(outcome.features, 0);
    expect(singleSegment(remapped)).toEqual([1, 2]);
    expect(remapped.qualifiers).toEqual([
      { key: "note", value: "first" },
      { key: "note", value: "second" },
    ]);
    expect(remapped.metadata).toEqual({ nested: { keep: [1, true, null] } });
    expectIssue(outcome.diagnostics, "editing.feature-clipped");
  });

  it("clips a right-side replacement overlap to surviving residues without absorbing replacement bases", () => {
    const document = makeDocument({
      residues: "AAAACCCC",
      features: [feature("right-partial", 5, 7), feature("consumed", 5, 6)],
    });
    const outcome = editReplace(document, rangeSpan(2, 6), "GG");

    expect(outcome.residues).toBe("AAGGCC");
    expect(coordinates(outcome.features)).toEqual({ "right-partial": [4, 5] });
    expect(outcome.features.map((item) => item.id)).not.toContain("consumed");
    expectIssue(outcome.diagnostics, "editing.feature-clipped");
    expectIssue(outcome.diagnostics, "editing.feature-dropped");
  });

  it("remaps reverse-strand single and joined features without changing their strand", () => {
    const document = makeDocument({
      residues: "ACGTRYSWKMBDHVN",
      features: [
        feature("rev", 1, 6, { strand: "reverse" }),
        feature("rev-join", 0, 0, {
          strand: "reverse",
          location: location("joined", [
            [6, 8],
            [2, 4],
          ]),
        }),
      ],
    });

    const inserted = editInsert(document, caretSpan(4), "NN");
    expect(inserted.residues).toBe("ACGTNNRYSWKMBDHVN");
    expect(singleSegment(at(inserted.features, 0))).toEqual([1, 8]);
    expect(at(inserted.features, 0).strand).toBe("reverse");
    expect(at(inserted.features, 1).location.segments).toEqual([
      { start: 8, end: 10 },
      { start: 2, end: 4 },
    ]);
    expect(at(inserted.features, 1).strand).toBe("reverse");

    const deleted = editDelete(document, rangeSpan(2, 5));
    expect(singleSegment(at(deleted.features, 0))).toEqual([1, 3]);
    expect(at(deleted.features, 1).location).toEqual({
      kind: "single",
      segments: [{ start: 3, end: 5 }],
    });
    expect(at(deleted.features, 1).strand).toBe("reverse");
  });

  it("keeps circular-wrap locations attached to the origin and degrades when the origin arm vanishes", () => {
    const circular = (): ReturnType<typeof makeDocument> =>
      makeDocument({
        residues: "A".repeat(240),
        topology: "circular",
        features: [
          feature("wrap", 0, 0, {
            location: location("circular-wrap", [
              [200, 240],
              [0, 40],
            ]),
          }),
        ],
      });

    const insertedAtOrigin = editInsert(circular(), caretSpan(240), "GG");
    const wrapped = at(insertedAtOrigin.features, 0);
    expect(insertedAtOrigin.residues).toHaveLength(242);
    expect(wrapped.location).toEqual({
      kind: "circular-wrap",
      segments: [
        { start: 200, end: 242 },
        { start: 0, end: 40 },
      ],
    });

    const deletedArm = editDelete(circular(), rangeSpan(0, 40));
    const degraded = at(deletedArm.features, 0);
    expect(deletedArm.residues).toHaveLength(200);
    expect(degraded.location).toEqual({
      kind: "single",
      segments: [{ start: 160, end: 200 }],
    });
    expectIssue(deletedArm.diagnostics, "editing.location-degraded");
  });

  it("identifies the wrap arms by shape when the origin arm is stored first", () => {
    const circular = (): ReturnType<typeof makeDocument> =>
      makeDocument({
        residues: "A".repeat(240),
        topology: "circular",
        features: [
          feature("wrap", 0, 0, {
            location: location("circular-wrap", [
              [0, 40],
              [200, 240],
            ]),
          }),
        ],
      });

    // The insertion is inside the length arm, so a positional remap would
    // treat the origin arm as the length arm and collapse the feature.
    const outcome = editInsert(circular(), caretSpan(220), "GG");
    expect(outcome.residues).toHaveLength(242);
    expect(at(outcome.features, 0).location).toEqual({
      kind: "circular-wrap",
      segments: [
        { start: 200, end: 242 },
        { start: 0, end: 40 },
      ],
    });
  });
});

describe("editing: IUPAC reverse complement", () => {
  it("complements and reverse-complements every DNA and RNA ambiguity code", () => {
    expect(complementResidues("ACGTRYSWKMBDHVN", "dna")).toBe("TGCAYRSWMKVHDBN");
    expect(reverseComplementResidues("ACGTRYSWKMBDHVN", "dna")).toBe("NBDHVKMWSRYACGT");
    expect(complementResidues("ACGURYSWKMBDHVN", "rna")).toBe("UGCAYRSWMKVHDBN");
    expect(reverseComplementResidues("ACGURYSWKMBDHVN", "rna")).toBe("NBDHVKMWSRYACGU");
    expect(() => reverseComplementResidues("ACD", "protein")).toThrow(RangeError);
  });

  it("flips residues, feature coordinates/strand, marker and translation frame together", () => {
    const document = makeDocument({
      residues: "ATGC",
      features: [feature("f", 0, 2)],
      translations: [translation("t", 0, 2)],
      editMarkers: [{ kind: "substitution", span: rangeSpan(1, 3) }],
    });
    const outcome = editReverseComplement(document, { kind: "whole" });

    expect(outcome.residues).toBe("GCAT");
    expect(at(outcome.features, 0).location.segments).toEqual([{ start: 2, end: 4 }]);
    expect(at(outcome.features, 0).strand).toBe("reverse");
    expect(at(outcome.translations, 0).source).toEqual(rangeSpan(2, 4));
    expect(at(outcome.translations, 0).frame).toBe(-1);
    expect(at(outcome.translations, 0).sourceStrand).toBe("reverse");
    expect(at(outcome.translations, 0).residues).toBe("M");
    expect(outcome.editMarkers).toEqual([{ kind: "substitution", span: rangeSpan(1, 3) }]);
    expect(outcome.diagnostics).toEqual([]);
  });

  it("flips a joined feature's ordered segments, not only an envelope, and is its own inverse", () => {
    const document = makeDocument({
      residues: "A".repeat(20),
      features: [
        feature("join", 0, 0, {
          location: location("joined", [
            [10, 15],
            [2, 5],
          ]),
        }),
      ],
    });
    const once = editReverseComplement(document, { kind: "whole" });
    const onceFeature = at(once.features, 0);
    expect(onceFeature.location.segments).toEqual([
      { start: 15, end: 18 },
      { start: 5, end: 10 },
    ]);
    expect(onceFeature.strand).toBe("reverse");

    const twice = editReverseComplement(makeDocument({ ...document, features: once.features }), {
      kind: "whole",
    });
    expect(at(twice.features, 0).location.segments).toEqual([
      { start: 10, end: 15 },
      { start: 2, end: 5 },
    ]);
    expect(at(twice.features, 0).strand).toBe("forward");
  });

  it("keeps a circular-wrap location valid after a whole reverse complement", () => {
    const document = makeDocument({
      residues: "A".repeat(240),
      topology: "circular",
      features: [
        feature("wrap", 0, 0, {
          location: location("circular-wrap", [
            [220, 240],
            [0, 30],
          ]),
        }),
      ],
    });
    const outcome = editReverseComplement(document, { kind: "whole" });
    expect(at(outcome.features, 0).location).toEqual({
      kind: "circular-wrap",
      segments: [
        { start: 210, end: 240 },
        { start: 0, end: 20 },
      ],
    });
    expect(at(outcome.features, 0).strand).toBe("reverse");
  });

  it("clips features to a targeted reverse-complemented range with explicit diagnostics", () => {
    const document = makeDocument({
      residues: "AATGCCTT",
      features: [feature("inside", 3, 5), feature("partial", 1, 4)],
      translations: [translation("t", 2, 6)],
    });
    const outcome = editReverseComplement(document, {
      kind: "range",
      span: rangeSpan(2, 6),
    });

    expect(outcome.residues).toBe("AAGGCATT");
    expect(coordinates(outcome.features)).toEqual({
      inside: [3, 5],
      partial: [4, 6],
    });
    expect(at(outcome.features, 0).strand).toBe("reverse");
    expect(at(outcome.features, 1).strand).toBe("reverse");
    expectIssue(outcome.diagnostics, "editing.feature-clipped");
    expect(at(outcome.translations, 0).source).toEqual(rangeSpan(2, 6));
    expect(at(outcome.translations, 0).frame).toBe(-1);
    expect(at(outcome.translations, 0).sourceStrand).toBe("reverse");
  });

  it("refuses to invent protein reverse-complement biology", () => {
    const document = makeDocument({
      molecule: "protein",
      strandedness: "single",
      topology: "linear",
      residues: "ACD",
    });
    const outcome = editReverseComplement(document, { kind: "whole" });
    expect(outcome.residues).toBe("ACD");
    expectIssue(outcome.diagnostics, "editing.reverse-complement-protein");
  });
});

describe("editing: markers and derived translations", () => {
  it("shifts, grows and collapses tracked-change markers like the public contract", () => {
    const base = makeDocument({
      residues: "AAAACCCC",
      editMarkers: [{ kind: "substitution", span: rangeSpan(6, 8) }],
    });
    expect(at(editInsert(base, caretSpan(4), "GG").editMarkers, 0)).toEqual({
      kind: "substitution",
      span: rangeSpan(8, 10),
    });

    const spanning = makeDocument({
      residues: "AAAACCCC",
      editMarkers: [{ kind: "substitution", span: rangeSpan(3, 7) }],
    });
    expect(at(editInsert(spanning, caretSpan(4), "GG").editMarkers, 0)).toEqual({
      kind: "substitution",
      span: rangeSpan(3, 9),
    });

    const collapsed = makeDocument({
      residues: "AAAACCCC",
      editMarkers: [{ kind: "substitution", span: rangeSpan(3, 4) }],
    });
    const deleted = editDelete(collapsed, rangeSpan(2, 5));
    expect(at(deleted.editMarkers, 0)).toEqual({
      kind: "deletion",
      span: caretSpan(2),
    });
    expectIssue(deleted.diagnostics, "editing.marker-collapsed");

    const overlapping = makeDocument({
      residues: "AAAACCCC",
      editMarkers: [{ kind: "substitution", span: rangeSpan(3, 6) }],
    });
    expect(at(editDelete(overlapping, rangeSpan(2, 5)).editMarkers, 0)).toEqual({
      kind: "substitution",
      span: rangeSpan(2, 3),
    });
  });

  it("shifts unaffected translations and drops overlapping ones with a diagnostic", () => {
    const document = makeDocument({
      residues: "A".repeat(20),
      translations: [translation("t", 2, 6)],
    });

    expect(at(editInsert(document, caretSpan(1), "GG").translations, 0).source).toEqual(
      rangeSpan(4, 8),
    );
    expect(at(editDelete(document, rangeSpan(0, 1)).translations, 0).source).toEqual(
      rangeSpan(1, 5),
    );
    expect(at(editDelete(document, rangeSpan(8, 10)).translations, 0).source).toEqual(
      rangeSpan(2, 6),
    );
    expect(at(editReplace(document, rangeSpan(8, 10), "TTT").translations, 0).source).toEqual(
      rangeSpan(2, 6),
    );

    const insideInsert = editInsert(document, caretSpan(3), "GG");
    expect(insideInsert.translations).toHaveLength(0);
    expectIssue(insideInsert.diagnostics, "editing.translation-dropped");

    const overlapDelete = editDelete(document, rangeSpan(3, 5));
    expect(overlapDelete.translations).toHaveLength(0);
    expectIssue(overlapDelete.diagnostics, "editing.translation-dropped");
  });

  it("does not mutate its input document", () => {
    const document = makeDocument({
      residues: "AAAACCCC",
      features: [feature("f", 1, 6)],
      editMarkers: [{ kind: "insertion", span: rangeSpan(6, 8) }],
    });
    const before = JSON.stringify(document);
    editInsert(document, caretSpan(4), "GG");
    expect(JSON.stringify(document)).toBe(before);
  });
});
