/**
 * GX3 — design only the PCR pairs the assembly actually needs.
 *
 * Independent fixture, derived by hand:
 *
 *   vector V (600 bp, direct linear, no preparation needed)
 *   insert region R = template[100..139), 39 bp
 *   forward homology = V[560..600), 40 bp
 *   reverse tail     = revcomp(V[0..40)), 40 bp, so the top-strand product
 *                      ends with V[0..40) and closes the circle
 *   prepared insert  = V[560..600) + R + V[0..40) = 119 bp
 *   circle           = V + R = 600 + 39 = 639 bp
 *
 * The old whole-request design tries to give the direct vector a pair too and
 * refuses: its reverse tail would need 40 bp from the 39 bp insert. Pair
 * emission is a separate fact from neighbour homology context.
 */
import { describe, expect, it } from "vitest";

import { reverseComplement } from "../src/dna.js";
import {
  designRequiredOverlappingPrimerPairs,
  runOverlappingPrimerDesign,
} from "../src/primer-design.js";
import type { ScienceSequenceInput } from "@slapgene/core";

function generated(length: number, seed: number): string {
  let state = seed >>> 0;
  let value = "";
  for (let index = 0; index < length; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    value += "ACGT"[Math.floor((state / 0x100000000) * 4)];
  }
  return value;
}

const VECTOR = generated(600, 0xc0ffee);
const INSERT_SOURCE = generated(600, 2);
const REGION = INSERT_SOURCE.slice(100, 139);
const FORWARD_HOMOLOGY = VECTOR.slice(560, 600);
const REVERSE_TAIL = reverseComplement(VECTOR.slice(0, 40));
const PREPARED_INSERT = `${FORWARD_HOMOLOGY}${REGION}${VECTOR.slice(0, 40)}`;

function input(residues: string, topology: "linear" | "circular"): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "dna",
    topology,
    strandedness: "double",
    residues,
  };
}

const FIXED_40 = {
  overlapLengthMin: 40,
  overlapLengthMax: 40,
  overlapLengthTarget: 40,
  circularAssembly: true,
} as const;

/** The machine-readable code, not the human sentence, is the named refusal. */
function rejectionCode(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return (error as { readonly code?: string }).code ?? "";
  }
  return "";
}

describe("GX3 required PCR targets", () => {
  it("derives the hand-built 119 bp insert and 639 bp circle", () => {
    expect(REGION).toHaveLength(39);
    expect(FORWARD_HOMOLOGY).toHaveLength(40);
    expect(REVERSE_TAIL).toHaveLength(40);
    expect(PREPARED_INSERT).toBe(`${FORWARD_HOMOLOGY}${REGION}${VECTOR.slice(0, 40)}`);
    expect(PREPARED_INSERT).toHaveLength(119);
    expect(VECTOR + REGION).toHaveLength(639);
  });

  it("refuses the whole-request design because the unused vector row needs a 40 bp tail from a 39 bp insert", () => {
    expect(
      rejectionCode(() =>
        runOverlappingPrimerDesign(FIXED_40, [
          input(VECTOR, "linear"),
          input(INSERT_SOURCE.slice(100, 139), "linear"),
        ]),
      ),
    ).toBe("science.overlapping-primer-design.overlap-length-shortfall");
  });

  it("designs only the insert pair while still copying both 40 bp arms from the direct vector", () => {
    const output = designRequiredOverlappingPrimerPairs(
      FIXED_40,
      [input(VECTOR, "linear"), input(REGION, "linear")],
      [1],
    );
    expect(output.primers).toHaveLength(1);
    const pair = output.primers[0];
    expect(pair?.index).toBe(1);
    expect(pair?.forward.tail).toBe(FORWARD_HOMOLOGY);
    expect(pair?.forward.tail).toHaveLength(40);
    expect(pair?.reverse.tail).toBe(REVERSE_TAIL);
    expect(pair?.forward.sequence.startsWith(FORWARD_HOMOLOGY)).toBe(true);
    expect(pair?.reverse.sequence.startsWith(REVERSE_TAIL)).toBe(true);
  });

  it("names an invalid target index instead of silently omitting a needed pair", () => {
    expect(
      rejectionCode(() =>
        designRequiredOverlappingPrimerPairs(
          FIXED_40,
          [input(VECTOR, "linear"), input(REGION, "linear")],
          [2],
        ),
      ),
    ).toBe("science.overlapping-primer-design.invalid-targets");
  });
});
