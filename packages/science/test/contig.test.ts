/**
 * Contig overlap evidence.
 *
 * The committed corpus derives its overlap values from the legacy
 * `services.alignment` primitive (the CAP3 wrapper in `contig_assembly` has no
 * pure overlap function and CAP3 is not installed). This test recomputes the
 * TS end-anchored overlap and verifies that every rejection is the documented
 * named code rather than a fabricated contig.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { checkContigOverlap, ContigOverlapError } from "../src/contig.js";
import type { ContigOverlapParameters } from "../src/operations.js";

interface OverlapExpectation {
  readonly orientation: "a-before-b" | "b-before-a";
  readonly aStart: number;
  readonly aEnd: number;
  readonly bStart: number;
  readonly bEnd: number;
  readonly overlapLength: number;
  readonly matches: number;
  readonly mismatches: number;
  readonly gaps: number;
  readonly identity: number;
  readonly score: number;
}

interface ContigCase {
  readonly id: string;
  readonly inputs: readonly { readonly residues: string }[];
  readonly parameters: ContigOverlapParameters;
  readonly expected?: OverlapExpectation;
  readonly expectedError?: { readonly code: string };
}

interface ContigFixture {
  readonly cases: readonly ContigCase[];
}

const FIXTURE = JSON.parse(
  readFileSync(
    join(
      fileURLToPath(new URL("../../../tests/science/fixtures/golden/", import.meta.url)),
      "contig-overlap.json",
    ),
    "utf8",
  ),
) as ContigFixture;

const CONTIG_SCORING = {
  match: 2.0,
  mismatch: -1.0,
  gapOpen: -2.0,
  gapExtend: -0.5,
} as const;

function inputsOf(golden: ContigCase): [string, string] {
  const first = golden.inputs[0];
  const second = golden.inputs[1];
  if (first === undefined || second === undefined) {
    throw new Error(`${golden.id} does not have two reads`);
  }
  return [first.residues, second.residues];
}

describe("contig overlap goldens", () => {
  for (const golden of FIXTURE.cases) {
    it(`reproduces ${golden.id}`, () => {
      const [first, second] = inputsOf(golden);
      if (golden.expectedError !== undefined) {
        try {
          checkContigOverlap(first, second, golden.parameters);
        } catch (error: unknown) {
          expect(error).toBeInstanceOf(ContigOverlapError);
          expect((error as ContigOverlapError).code).toBe(golden.expectedError.code);
          return;
        }
        throw new Error(`Expected ${golden.id} to be rejected`);
      }
      const expected = golden.expected;
      if (expected === undefined) {
        throw new Error(`${golden.id} has neither expected nor expectedError`);
      }
      const overlap = checkContigOverlap(first, second, golden.parameters);
      expect(overlap.orientation).toBe(expected.orientation);
      expect(overlap.aStart).toBe(expected.aStart);
      expect(overlap.aEnd).toBe(expected.aEnd);
      expect(overlap.bStart).toBe(expected.bStart);
      expect(overlap.bEnd).toBe(expected.bEnd);
      expect(overlap.overlapLength).toBe(expected.overlapLength);
      expect(overlap.matches).toBe(expected.matches);
      expect(overlap.mismatches).toBe(expected.mismatches);
      expect(overlap.gaps).toBe(expected.gaps);
      expect(Math.abs(overlap.identity - expected.identity)).toBeLessThanOrEqual(1e-12);
      expect(Math.abs(overlap.score - expected.score)).toBeLessThanOrEqual(1e-9);
    });
  }
});

describe("contig overlap orientation and rejection", () => {
  const left = "GATCCGTAGCTAGGCTAAC";
  const right = "CGGATTCAGGTACCGATTA";
  const motif = "TTGACCGATACGTAGGCTAA";

  it("detects the reverse read order without fabricating a contig", () => {
    const overlap = checkContigOverlap(motif + right, left + motif, {
      minOverlap: 20,
      minIdentity: 1.0,
      ...CONTIG_SCORING,
    });
    expect(overlap.orientation).toBe("b-before-a");
    expect(overlap.aStart).toBe(0);
    expect(overlap.aEnd).toBe(20);
    expect(overlap.bStart).toBe(19);
    expect(overlap.bEnd).toBe(39);
    expect(overlap.overlapLength).toBe(20);
    expect(overlap.identity).toBe(1);
  });

  it("rejects an empty read", () => {
    try {
      checkContigOverlap("", "ACGT", {
        minOverlap: 1,
        minIdentity: 0.9,
        ...CONTIG_SCORING,
      });
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(ContigOverlapError);
      expect((error as ContigOverlapError).code).toBe("science.contig.empty-read");
      return;
    }
    throw new Error("Expected an empty-read rejection");
  });
});
