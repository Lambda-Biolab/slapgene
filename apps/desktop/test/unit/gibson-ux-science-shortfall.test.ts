/**
 * GU-A / GU2: a requested arm is published in full or refused by name.
 *
 * The expectations are plain slices of the fixtures, never planner output. At
 * the pre-GU head a 40 bp request against a 25 bp neighbour silently published
 * the 25 bp tail; these cases require the named shortfall refusal instead.
 */
import {
  ScienceHandlerRejection,
  reverseComplement,
  runOverlappingPrimerDesign,
} from "@slapgene/science";
import { describe, expect, it } from "vitest";

function dna(residues: string) {
  return {
    kind: "sequence" as const,
    molecule: "dna" as const,
    topology: "linear" as const,
    strandedness: "double" as const,
    residues,
  };
}

function middle(length: number, seed: number): string {
  let state = seed >>> 0;
  let residues = "";
  for (let index = 0; index < length; index += 1) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    residues += "ACGT".charAt((state >>> 16) & 3);
  }
  return residues;
}

const NEIGHBOUR_25 = middle(25, 0x25);
const LONG_FRAGMENT = middle(60, 0x60);
const SECOND_FRAGMENT = middle(60, 0x61);

const FIXED_40 = {
  overlapLengthMin: 40,
  overlapLengthMax: 40,
  overlapLengthTarget: 40,
} as const;

function shortfallOf(run: () => unknown): ScienceHandlerRejection {
  try {
    run();
  } catch (error) {
    if (error instanceof ScienceHandlerRejection) return error;
    throw error;
  }
  throw new Error("Expected the named overlap-length-shortfall refusal");
}

describe("overlapping-primer-design fixed-length feasibility", () => {
  it("refuses a 40 bp fixed arm when the neighbour has only 25 bases", () => {
    const error = shortfallOf(() =>
      runOverlappingPrimerDesign(FIXED_40, [dna(LONG_FRAGMENT), dna(NEIGHBOUR_25)]),
    );
    expect(error.code).toBe("science.overlapping-primer-design.overlap-length-shortfall");
    expect(error.message).toContain("40");
    expect(error.message).toContain("25");
    expect(error.message).toContain("fragment 2");
  });

  it("refuses a range whose minimum exceeds the neighbour instead of clamping it", () => {
    const error = shortfallOf(() =>
      runOverlappingPrimerDesign(
        {
          ...FIXED_40,
          matchOverlapTm: true,
          overlapTmTarget: 50,
        },
        [dna(LONG_FRAGMENT), dna(NEIGHBOUR_25)],
      ),
    );
    expect(error.code).toBe("science.overlapping-primer-design.overlap-length-shortfall");
    expect(error.message).toContain("40");
    expect(error.message).toContain("25");
  });

  it("leaves linear free ends empty and does not demand tails for them", () => {
    const output = runOverlappingPrimerDesign(
      {
        ...FIXED_40,
        overlapLengthMin: 20,
        overlapLengthMax: 20,
        overlapLengthTarget: 20,
        circularAssembly: false,
      },
      [dna(LONG_FRAGMENT), dna(NEIGHBOUR_25)],
    );
    expect(output.primers[0]?.forward.tail).toBe("");
    expect(output.primers[1]?.reverse.tail).toBe("");
    // The internal junction still copies real bases from its neighbour.
    expect(output.primers[0]?.reverse.tail).toBe(reverseComplement(NEIGHBOUR_25.slice(0, 20)));
    expect(output.primers[1]?.forward.tail).toBe(LONG_FRAGMENT.slice(-20));
  });

  it("keeps a feasible fixed-40 design byte-identical", () => {
    const output = runOverlappingPrimerDesign(FIXED_40, [dna(LONG_FRAGMENT), dna(SECOND_FRAGMENT)]);
    expect(output.primers[1]?.forward.tail).toBe(LONG_FRAGMENT.slice(-40));
    // The last fragment's reverse arm wraps to the first fragment's 5' end.
    expect(output.primers[1]?.reverse.tail).toBe(reverseComplement(LONG_FRAGMENT.slice(0, 40)));
    for (const pair of output.primers) {
      expect(pair.forward.overlapLength).toBe(40);
      expect(pair.reverse.overlapLength).toBe(40);
    }
  });
});
