import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  caretSpan,
  editDelete,
  editInsert,
  editReplace,
  rangeSpan,
  reverseComplementResidues,
} from "../../src/index.js";
import { makeDocument } from "./helpers.js";

const DNA_ALPHABET = ["A", "C", "G", "T", "R", "Y", "S", "W", "K", "M", "B", "D", "H", "V", "N"];

function dna(minLength: number, maxLength: number): fc.Arbitrary<string> {
  return fc
    .array(fc.constantFrom(...DNA_ALPHABET), { minLength, maxLength })
    .map((residues) => residues.join(""));
}

/** A residue string and one non-empty half-open range inside it. */
function editableRange(
  minLength: number,
  maxLength: number,
): fc.Arbitrary<{ residues: string; start: number; end: number }> {
  return dna(minLength, maxLength).chain((residues) =>
    fc
      .integer({ min: 0, max: residues.length - 1 })
      .chain((start) =>
        fc
          .integer({ min: 1, max: residues.length - start })
          .map((width) => ({ residues, start, end: start + width })),
      ),
  );
}

describe("editing: property invariants", () => {
  it("inserts residues at a caret between the unchanged flanks", () => {
    fc.assert(
      fc.property(
        dna(0, 40).chain((residues) =>
          fc.tuple(fc.constant(residues), fc.integer({ min: 0, max: residues.length }), dna(1, 6)),
        ),
        ([before, position, inserted]) => {
          const outcome = editInsert(
            makeDocument({ residues: before }),
            caretSpan(position),
            inserted,
          );

          expect(outcome.residues).toBe(
            before.slice(0, position) + inserted + before.slice(position),
          );
          expect(outcome.residues.length).toBe(before.length + inserted.length);
          expect(outcome.diagnostics).toEqual([]);
        },
      ),
    );
  });

  it("deletes a range and joins the unchanged flanks", () => {
    fc.assert(
      fc.property(editableRange(1, 40), ({ residues, start, end }) => {
        const outcome = editDelete(makeDocument({ residues }), rangeSpan(start, end));

        expect(outcome.residues).toBe(residues.slice(0, start) + residues.slice(end));
        expect(outcome.residues.length).toBe(residues.length - (end - start));
        expect(outcome.diagnostics).toEqual([]);
      }),
    );
  });

  it("replaces a range by splicing the new residues between the flanks", () => {
    fc.assert(
      fc.property(
        editableRange(1, 40).chain((range) => fc.tuple(fc.constant(range), dna(0, 6))),
        ([{ residues, start, end }, inserted]) => {
          const outcome = editReplace(makeDocument({ residues }), rangeSpan(start, end), inserted);

          expect(outcome.residues).toBe(residues.slice(0, start) + inserted + residues.slice(end));
          expect(outcome.residues.length).toBe(residues.length + inserted.length - (end - start));
        },
      ),
    );
  });

  it("reverse-complements uppercase DNA back to the original residues", () => {
    fc.assert(
      fc.property(dna(0, 40), (residues) => {
        expect(reverseComplementResidues(reverseComplementResidues(residues, "dna"), "dna")).toBe(
          residues,
        );
      }),
    );
  });
});
