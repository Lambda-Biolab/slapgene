import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  iupacOccurrences,
  occurrences,
  reverseComplement,
  runTranslation,
  sliceRegion,
} from "../src/index.js";

const IUPAC_ALPHABET = ["A", "C", "G", "T", "R", "Y", "S", "W", "K", "M", "B", "D", "H", "V", "N"];
const DNA_ALPHABET = ["A", "C", "G", "T"];

/** Independent reference table for the legacy IUPAC scanner semantics. */
const IUPAC_MATCHES: Readonly<Record<string, string>> = {
  A: "A",
  C: "C",
  G: "G",
  T: "T",
  U: "T",
  R: "AG",
  Y: "CT",
  S: "CG",
  W: "AT",
  K: "GT",
  M: "AC",
  B: "CGT",
  D: "AGT",
  H: "ACT",
  V: "ACG",
  N: "ACGT",
};

function referenceIupacOccurrences(haystack: string, pattern: string): number[] {
  const sequence = haystack.toUpperCase();
  const query = pattern.toUpperCase();
  if (query.length === 0 || query.length > sequence.length) return [];
  const positions: number[] = [];
  for (let start = 0; start + query.length <= sequence.length; start += 1) {
    let matches = true;
    for (let offset = 0; offset < query.length; offset += 1) {
      const code = query[offset] ?? "";
      const base = sequence[start + offset] ?? "";
      const allowed = IUPAC_MATCHES[code];
      if (allowed === undefined ? base !== code : !allowed.includes(base)) {
        matches = false;
        break;
      }
    }
    if (matches) positions.push(start);
  }
  return positions;
}

function residues(alphabet: readonly string[], minLength: number, maxLength: number) {
  return fc
    .array(fc.constantFrom(...alphabet), { minLength, maxLength })
    .map((symbols) => symbols.join(""));
}

function iupac(minLength: number, maxLength: number): fc.Arbitrary<string> {
  return residues(IUPAC_ALPHABET, minLength, maxLength);
}

function dnaBases(minLength: number, maxLength: number): fc.Arbitrary<string> {
  return residues(DNA_ALPHABET, minLength, maxLength);
}

describe("science DNA primitives: property invariants", () => {
  it("reverse-complements every uppercase IUPAC DNA string back to itself", () => {
    fc.assert(
      fc.property(iupac(0, 40), (sequence) => {
        expect(reverseComplement(reverseComplement(sequence))).toBe(sequence);
      }),
    );
  });

  it("distributes over concatenation in reverse order", () => {
    fc.assert(
      fc.property(iupac(0, 20), iupac(0, 20), (left, right) => {
        expect(reverseComplement(left + right)).toBe(
          reverseComplement(right) + reverseComplement(left),
        );
      }),
    );
  });

  it("translates complete codons for every frame", () => {
    const frame = fc.constantFrom<0 | 1 | 2>(0, 1, 2);

    fc.assert(
      fc.property(
        frame.chain((offset) =>
          dnaBases(0, 60).map((tail) => ({ frame: offset, residues: "A".repeat(offset) + tail })),
        ),
        (scenario) => {
          const outcome = runTranslation({ frame: scenario.frame, codonTable: 1 }, [
            {
              kind: "sequence",
              molecule: "dna",
              topology: "linear",
              strandedness: "double",
              residues: scenario.residues,
            },
          ]);

          expect(outcome.residues.length).toBe(
            Math.floor((scenario.residues.length - scenario.frame) / 3),
          );
        },
      ),
    );
  });

  it("returns exactly the requested number of circular residues for any start", () => {
    fc.assert(
      fc.property(
        dnaBases(1, 30).chain((sequence) =>
          fc.tuple(
            fc.constant(sequence),
            fc.integer({ min: -60, max: 60 }),
            fc.integer({ min: 0, max: sequence.length }),
          ),
        ),
        ([sequence, start, length]) => {
          const sliced = sliceRegion(sequence, start, length, true);

          expect(sliced.length).toBe(length);
          expect(sliceRegion(sequence, start + sequence.length, length, true)).toBe(sliced);
          expect(sliceRegion(sequence, start - sequence.length, length, true)).toBe(sliced);
        },
      ),
    );
  });

  it("rejects a linear slice that crosses an end of the molecule", () => {
    fc.assert(
      fc.property(dnaBases(1, 30), fc.integer({ min: 1, max: 60 }), (sequence, overshoot) => {
        expect(() => sliceRegion(sequence, sequence.length, overshoot, false)).toThrow();
        expect(() => sliceRegion(sequence, -overshoot, 0, false)).toThrow();
      }),
    );
  });

  it("returns exactly the real occurrence starts, strictly increasing", () => {
    fc.assert(
      fc.property(dnaBases(0, 20), dnaBases(1, 5), dnaBases(0, 20), (prefix, needle, suffix) => {
        const haystack = prefix + needle + suffix;
        const positions = occurrences(haystack, needle);
        const expected: number[] = [];
        for (let index = 0; index + needle.length <= haystack.length; index += 1) {
          if (haystack.startsWith(needle, index)) {
            expected.push(index);
          }
        }

        expect(positions).toEqual(expected);
        expect(positions).toContain(prefix.length);
        for (const position of positions) {
          expect(haystack.startsWith(needle, position)).toBe(true);
        }
        expect(positions).toEqual([...positions].sort((left, right) => left - right));
        expect(new Set(positions).size).toBe(positions.length);
      }),
    );
  });

  it("matches exact occurrences for concrete primer patterns, including overlaps and case", () => {
    fc.assert(
      fc.property(dnaBases(0, 60), dnaBases(1, 8), (haystack, pattern) => {
        expect(iupacOccurrences(haystack, pattern)).toEqual(occurrences(haystack, pattern));
        expect(iupacOccurrences(haystack.toLowerCase(), pattern.toLowerCase())).toEqual(
          occurrences(haystack, pattern),
        );
      }),
    );
    expect(iupacOccurrences("acgtacgt", "ACGT")).toEqual([0, 4]);
    expect(iupacOccurrences("AAAA", "AA")).toEqual([0, 1, 2]);
    expect(iupacOccurrences("ACGT", "ACGTACGT")).toEqual([]);
    expect(iupacOccurrences("ACGT", "")).toEqual([]);
  });

  it("keeps IUPAC ambiguity patterns matching the legacy scanner", () => {
    fc.assert(
      fc.property(residues(IUPAC_ALPHABET, 0, 40), iupac(1, 5), (haystack, pattern) => {
        expect(iupacOccurrences(haystack, pattern)).toEqual(
          referenceIupacOccurrences(haystack, pattern),
        );
      }),
    );
    expect(iupacOccurrences("ACGT", "N")).toEqual([0, 1, 2, 3]);
    expect(iupacOccurrences("ACGT", "R")).toEqual([0, 2]);
    expect(iupacOccurrences("TTTT", "U")).toEqual([0, 1, 2, 3]);
  });
});
