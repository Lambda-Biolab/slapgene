import { describe, expect, it } from "vitest";

import {
  caretSpan,
  complementResidues,
  editDelete,
  editInsert,
  editReplace,
  editReverseComplement,
  rangeSpan,
  type Strand,
  type TranslationFrame,
} from "../../src/index.js";
import { at, expectIssue } from "../helpers.js";
import { feature, location, makeDocument, translation } from "./helpers.js";

function translationCases(): readonly (readonly [TranslationFrame, Strand])[] {
  return [
    [1, "forward"],
    [2, "forward"],
    [3, "forward"],
    [-1, "reverse"],
    [-2, "reverse"],
    [-3, "reverse"],
  ];
}

describe("editing: rejected splice requests", () => {
  const document = makeDocument({ residues: "ACGT" });

  it("reports fractional and out-of-bounds bounds without editing", () => {
    const fractional = editInsert(document, { kind: "caret", start: 1.5, end: 1.5 }, "A");
    expectIssue(fractional.diagnostics, "editing.invalid-span");
    expect(fractional.residues).toBe("ACGT");

    const backwards = editDelete(document, { kind: "range", start: 3, end: 1 });
    expectIssue(backwards.diagnostics, "editing.invalid-span");
    expect(backwards.residues).toBe("ACGT");

    const beyond = editReplace(document, rangeSpan(2, 9), "A");
    expectIssue(beyond.diagnostics, "editing.invalid-span");
    expect(beyond.residues).toBe("ACGT");
  });

  it("enforces caret insertion and range edit shapes", () => {
    expectIssue(
      editInsert(document, rangeSpan(1, 3), "A").diagnostics,
      "editing.insert-requires-caret",
    );
    expectIssue(editDelete(document, caretSpan(2)).diagnostics, "editing.edit-requires-range");
    expectIssue(
      editReplace(document, caretSpan(2), "A").diagnostics,
      "editing.edit-requires-range",
    );
    expectIssue(editInsert(document, caretSpan(2), "").diagnostics, "editing.empty-insertion");
  });

  it("rejects residues outside the molecule alphabet", () => {
    const outcome = editInsert(document, caretSpan(2), "X");
    expectIssue(outcome.diagnostics, "editing.invalid-residues");
    expect(outcome.residues).toBe("ACGT");
  });
});

describe("editing: complement edge cases", () => {
  it("throws for residues that have no nucleotide complement", () => {
    expect(() => complementResidues("ACDX", "dna")).toThrow(RangeError);
    expect(() => complementResidues("ACG1", "rna")).toThrow(RangeError);
  });
});

describe("editing: whole reverse complement edge cases", () => {
  it("maps all six translation frames to their opposite frame", () => {
    const cases = translationCases();
    const document = makeDocument({
      residues: "A".repeat(12),
      translations: cases.map(([frame, sourceStrand], index) =>
        translation(`t${String(index)}`, index * 2, index * 2 + 2, {
          frame,
          sourceStrand,
        }),
      ),
    });

    const outcome = editReverseComplement(document, { kind: "whole" });

    expect(outcome.translations.map((item) => item.frame)).toEqual([-1, -2, -3, 1, 2, 3]);
    expect(outcome.translations.map((item) => item.sourceStrand)).toEqual([
      "reverse",
      "reverse",
      "reverse",
      "forward",
      "forward",
      "forward",
    ]);
    expect(outcome.translations.map((item) => item.source)).toEqual([
      rangeSpan(10, 12),
      rangeSpan(8, 10),
      rangeSpan(6, 8),
      rangeSpan(4, 6),
      rangeSpan(2, 4),
      rangeSpan(0, 2),
    ]);
  });

  it("mirrors a deletion caret marker around the midpoint", () => {
    const document = makeDocument({
      residues: "AAGC",
      editMarkers: [{ kind: "deletion", span: caretSpan(1) }],
    });
    const outcome = editReverseComplement(document, { kind: "whole" });
    expect(at(outcome.editMarkers, 0)).toEqual({
      kind: "deletion",
      span: caretSpan(3),
    });
  });

  it("treats a range covering the whole molecule as a whole reverse complement", () => {
    const document = makeDocument({ residues: "AAGC" });
    expect(
      editReverseComplement(document, {
        kind: "range",
        span: rangeSpan(0, 4),
      }),
    ).toEqual(editReverseComplement(document, { kind: "whole" }));
  });

  it("rejects an invalid target span and a caret target", () => {
    const document = makeDocument({ residues: "AAGC" });
    const beyond = editReverseComplement(document, {
      kind: "range",
      span: { kind: "range", start: 2, end: 9 },
    });
    expectIssue(beyond.diagnostics, "editing.invalid-span");
    expect(beyond.residues).toBe("AAGC");

    expectIssue(
      editReverseComplement(document, {
        kind: "range",
        span: caretSpan(2),
      }).diagnostics,
      "editing.reverse-complement-requires-range",
    );
  });
});

describe("editing: circular-wrap behaviour", () => {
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

  it("degrades to one full-length location when a splice closes the gap between the arms", () => {
    const outcome = editDelete(circular(), rangeSpan(40, 200));

    expect(outcome.residues).toHaveLength(80);
    expect(at(outcome.features, 0).location).toEqual({
      kind: "single",
      segments: [{ start: 0, end: 80 }],
    });
    expectIssue(outcome.diagnostics, "editing.location-degraded");
  });

  it("drops the feature when the splice consumes both arms", () => {
    const outcome = editDelete(circular(), rangeSpan(0, 240));

    expect(outcome.residues).toBe("");
    expect(outcome.features).toEqual([]);
    expectIssue(outcome.diagnostics, "editing.feature-dropped");
  });
});

describe("editing: marker remapping", () => {
  it("shifts deletion carets through insert and delete splices", () => {
    const document = makeDocument({
      residues: "AAAACCCC",
      editMarkers: [{ kind: "deletion", span: caretSpan(6) }],
    });

    expect(at(editInsert(document, caretSpan(4), "GG").editMarkers, 0)).toEqual({
      kind: "deletion",
      span: caretSpan(8),
    });
    expect(at(editDelete(document, rangeSpan(0, 5)).editMarkers, 0)).toEqual({
      kind: "deletion",
      span: caretSpan(1),
    });
  });

  it("records an empty replacement as a deletion caret", () => {
    const outcome = editReplace(makeDocument({ residues: "AAAACCCC" }), rangeSpan(2, 5), "");

    expect(outcome.residues).toBe("AACCC");
    expect(at(outcome.editMarkers, 0)).toEqual({
      kind: "deletion",
      span: caretSpan(2),
    });
    expectIssue(outcome.diagnostics, "editing.marker-kind-adjusted");
  });
});

describe("editing: targeted reverse complement remapping", () => {
  it("keeps features, translations and markers consistent with the flipped window", () => {
    const document = makeDocument({
      residues: "AATGCCTT",
      topology: "circular",
      features: [
        feature("outside", 6, 8),
        feature("inside", 3, 5),
        feature("partial", 1, 4),
        feature("wrap", 0, 0, {
          location: location("circular-wrap", [
            [5, 8],
            [0, 1],
          ]),
        }),
      ],
      translations: [
        translation("t-inside", 2, 4),
        translation("t-outside", 6, 8),
        translation("t-partial", 1, 3),
      ],
      editMarkers: [
        { kind: "deletion", span: caretSpan(1) },
        { kind: "deletion", span: caretSpan(3) },
        { kind: "substitution", span: rangeSpan(3, 5) },
        { kind: "substitution", span: rangeSpan(1, 4) },
      ],
    });

    const outcome = editReverseComplement(document, {
      kind: "range",
      span: rangeSpan(2, 6),
    });

    expect(outcome.residues).toBe("AAGGCATT");
    expect(
      outcome.features.map((item) => [
        item.id,
        item.location.kind,
        item.location.segments,
        item.strand,
      ]),
    ).toEqual([
      ["outside", "single", [{ start: 6, end: 8 }], "forward"],
      ["inside", "single", [{ start: 3, end: 5 }], "reverse"],
      ["partial", "single", [{ start: 4, end: 6 }], "reverse"],
      ["wrap", "single", [{ start: 2, end: 3 }], "reverse"],
    ]);
    expect(
      outcome.translations.map((item) => [item.id, item.source, item.frame, item.sourceStrand]),
    ).toEqual([
      ["t-inside", rangeSpan(4, 6), -1, "reverse"],
      ["t-outside", rangeSpan(6, 8), 1, "forward"],
    ]);
    expect(outcome.editMarkers).toEqual([
      { kind: "deletion", span: caretSpan(1) },
      { kind: "deletion", span: caretSpan(5) },
      { kind: "substitution", span: rangeSpan(3, 5) },
      { kind: "substitution", span: rangeSpan(4, 6) },
    ]);

    expectIssue(outcome.diagnostics, "editing.feature-clipped");
    expectIssue(outcome.diagnostics, "editing.location-degraded");
    expectIssue(outcome.diagnostics, "editing.translation-dropped");
    expectIssue(outcome.diagnostics, "editing.marker-clipped");
  });
});
