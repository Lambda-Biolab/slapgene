/**
 * R6 / R1 independent exact-sequence oracles.
 *
 * Expected residues, junction lengths and allocation facts come from
 * `apps/desktop/test/fixtures/gibson-r/oracles.ts`, whose values are generated
 * by plain arithmetic and independently recomputed by
 * `docs/qa/gibson-r/derive-oracles.mjs`. No production result is used to build
 * an expectation. The R1 allocator contract is the frozen `v2-shared` meaning
 * in `docs/archive/gx5-gx10-completion-2026-11-26.md` §2.1–2.2: achieved is
 * `max(native, requested)`, direct DNA is never mutated, a linear request has
 * no last-to-first join, and a circular request has exactly one closing join.
 */
import type { ScienceSequenceInput } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  ScienceHandlerRejection,
  planSharedOverlapArms,
  reverseComplement,
  runGibsonAssembly,
  type SharedOverlapRequest,
} from "../src/index.js";

import {
  ASYMMETRIC_EXPECTED,
  ASYMMETRIC_LEFT_160,
  ASYMMETRIC_REQUEST,
  ASYMMETRIC_RIGHT_160,
  CHAIN_LEFT_140,
  CHAIN_RIGHT_140,
  DIRECT_LEFT_77,
  DIRECT_RIGHT_77,
  DIRECT_THRESHOLD_EXPECTED,
  DIRECT_VECTOR_600,
  LINEAR_CHAIN_240,
  LINEAR_EXPECTED,
  MIXED_CIRCLE_639,
  MIXED_EXPECTED,
  NATIVE_LEFT_160,
  NATIVE_OVER_TARGET_EXPECTED,
  NATIVE_RIGHT_160,
  PCR_LEFT_SOURCE_160,
  PCR_RIGHT_SOURCE_160,
  PREPARED_INSERT_119,
  REVERSE_CIRCLE_639,
  REVERSE_INSERT_119,
  TWO_PCR_CHAIN_280,
  TWO_PCR_EXPECTED,
  fixtureConflicts,
} from "../../../apps/desktop/test/fixtures/gibson-r/oracles";

/** The R0 topology field is optional and additive, so it compiles at the base. */
interface V2OverlapRequest extends SharedOverlapRequest {
  readonly topology?: "linear" | "circular";
}

function plan(request: V2OverlapRequest) {
  return planSharedOverlapArms(request);
}

function input(residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    residues,
  };
}

function refusalCode(run: () => unknown): string | null {
  try {
    run();
    return null;
  } catch (error) {
    return error instanceof ScienceHandlerRejection ? error.code : "unexpected-error";
  }
}

describe("R6 fixture arithmetic", () => {
  it("has no self-contradictory derived value", () => {
    expect(fixtureConflicts()).toEqual([]);
  });
});

describe("R6 / R1 exact prepared residues and products", () => {
  it("single PCR beside a direct vector gives a 639 bp circle with two 40 bp joins", () => {
    const result = runGibsonAssembly(
      {
        fragments: [
          { residues: DIRECT_VECTOR_600, circular: false },
          { residues: PREPARED_INSERT_119, circular: false },
        ],
        overlap: 40,
        circular: true,
      },
      [input(DIRECT_VECTOR_600)],
    );
    expect(result.products).toHaveLength(1);
    const product = result.products[0];
    expect(product).toBeDefined();
    if (product === undefined) return;
    expect(product.residues).toBe(MIXED_CIRCLE_639);
    expect(product.residues).toHaveLength(MIXED_EXPECTED.circleLength);
    expect(product.circular).toBe(true);
    expect(product.terminalJunctions.map((junction) => junction.length)).toEqual(
      MIXED_EXPECTED.junctionLengths,
    );
    expect(product.terminalJunctions.map((junction) => junction.sequence)).toEqual(
      MIXED_EXPECTED.junctionSequences,
    );
  });

  it("two PCR parts with one native junction give a 280 bp open chain", () => {
    const result = runGibsonAssembly(
      {
        fragments: [
          { residues: PCR_LEFT_SOURCE_160, circular: false },
          { residues: PCR_RIGHT_SOURCE_160, circular: false },
        ],
        overlap: 40,
        circular: false,
      },
      [input(PCR_LEFT_SOURCE_160)],
    );
    expect(result.products).toHaveLength(1);
    const product = result.products[0];
    expect(product).toBeDefined();
    if (product === undefined) return;
    expect(product.residues).toBe(TWO_PCR_CHAIN_280);
    expect(product.residues).toHaveLength(TWO_PCR_EXPECTED.chainLength);
    expect(product.circular).toBe(false);
    expect(product.terminalJunctions).toHaveLength(TWO_PCR_EXPECTED.internalJunctions);
    expect(product.terminalJunctions[0]?.length).toBe(TWO_PCR_EXPECTED.junctionLength);
  });

  it("a linear chain keeps two free ends and refuses an unverified closure", () => {
    const linear = runGibsonAssembly(
      {
        fragments: [
          { residues: CHAIN_LEFT_140, circular: false },
          { residues: CHAIN_RIGHT_140, circular: false },
        ],
        overlap: 40,
        circular: false,
      },
      [input(CHAIN_LEFT_140)],
    );
    expect(linear.products).toHaveLength(1);
    expect(linear.products[0]?.residues).toBe(LINEAR_CHAIN_240);
    expect(linear.products[0]?.residues).toHaveLength(LINEAR_EXPECTED.length);
    expect(linear.products[0]?.terminalJunctions).toHaveLength(LINEAR_EXPECTED.internalJunctions);
    expect(
      refusalCode(() =>
        runGibsonAssembly(
          {
            fragments: [
              { residues: CHAIN_LEFT_140, circular: false },
              { residues: CHAIN_RIGHT_140, circular: false },
            ],
            overlap: 20,
            circular: true,
          },
          [input(CHAIN_LEFT_140)],
        ),
      ),
    ).toBe("science.gibson-assembly.no-circular-product");
  });

  it("a 17 bp direct join fails its own 20 bp request but passes a separate 15 bp request", () => {
    const fragments = [
      { residues: DIRECT_LEFT_77, circular: false },
      { residues: DIRECT_RIGHT_77, circular: false },
    ];
    expect(
      refusalCode(() =>
        runGibsonAssembly(
          { fragments, overlap: DIRECT_THRESHOLD_EXPECTED.directMinimum, circular: false },
          [input(DIRECT_LEFT_77)],
        ),
      ),
    ).toBe("science.gibson-assembly.no-product");
    const accepted = runGibsonAssembly(
      { fragments, overlap: DIRECT_THRESHOLD_EXPECTED.designedMinimum, circular: false },
      [input(DIRECT_LEFT_77)],
    );
    expect(accepted.products[0]?.residues).toHaveLength(DIRECT_THRESHOLD_EXPECTED.chainLength);
    expect(accepted.products[0]?.terminalJunctions[0]?.length).toBe(
      DIRECT_THRESHOLD_EXPECTED.nativeShared,
    );
  });

  it("opposite orientations produce exact reverse-complement residues", () => {
    expect(reverseComplement(PREPARED_INSERT_119)).toBe(REVERSE_INSERT_119);
    expect(reverseComplement(MIXED_CIRCLE_639)).toBe(REVERSE_CIRCLE_639);
    expect(REVERSE_CIRCLE_639).toHaveLength(MIXED_EXPECTED.circleLength);
  });
});

describe("R6 / R1 shared-overlap allocation", () => {
  it("single PCR beside a direct part allocates only to the PCR side", () => {
    // The 600 bp direct part and the first PCR source share no terminal bases,
    // so the whole 40 bp target must come from the mutable PCR side.
    const allocations = plan({
      fragments: [DIRECT_VECTOR_600, PCR_LEFT_SOURCE_160],
      requiredIndices: [1],
      requestedShared: 40,
      topology: "linear",
    });
    const pcr = allocations.find((entry) => entry.fragmentIndex === 1);
    const direct = allocations.find((entry) => entry.fragmentIndex === 0);
    expect(pcr).toBeDefined();
    expect(direct).toBeUndefined();
    expect(pcr?.forwardArm).toBe(40);
    expect(pcr?.reverseArm).toBe(0);
    expect(pcr?.achievedShared).toBe(40);
  });

  it("a linear request never allocates arms at the two free ends", () => {
    const allocations = plan({
      fragments: [PCR_LEFT_SOURCE_160, PCR_RIGHT_SOURCE_160],
      requiredIndices: [0, 1],
      requestedShared: 40,
      topology: "linear",
    });
    expect(allocations.find((entry) => entry.fragmentIndex === 0)?.forwardArm).toBe(0);
    expect(allocations.find((entry) => entry.fragmentIndex === 1)?.reverseArm).toBe(0);
    expect(allocations.find((entry) => entry.fragmentIndex === 0)?.achievedShared).toBe(40);
    expect(allocations.find((entry) => entry.fragmentIndex === 1)?.achievedShared).toBe(40);
  });

  it("native homology longer than the request is kept without new arms", () => {
    const allocations = plan({
      fragments: [NATIVE_LEFT_160, NATIVE_RIGHT_160],
      requiredIndices: [0, 1],
      requestedShared: NATIVE_OVER_TARGET_EXPECTED.requestedShared,
      topology: "linear",
    });
    for (const entry of allocations) {
      expect((entry.forwardArm ?? 0) + (entry.reverseArm ?? 0)).toBe(
        NATIVE_OVER_TARGET_EXPECTED.addedArms,
      );
      expect(entry.achievedShared).toBeGreaterThanOrEqual(
        NATIVE_OVER_TARGET_EXPECTED.achievedShared,
      );
    }
  });

  it("an odd target is asymmetric with one extra base on the upstream side", () => {
    const allocations = plan({
      fragments: [ASYMMETRIC_LEFT_160, ASYMMETRIC_RIGHT_160],
      requiredIndices: [0, 1],
      requestedShared: ASYMMETRIC_REQUEST,
      topology: "linear",
    });
    const arms = allocations.flatMap((entry) => [entry.forwardArm, entry.reverseArm]);
    expect(arms.reduce((sum, arm) => sum + arm, 0)).toBe(ASYMMETRIC_EXPECTED.armTotal);
    expect(arms).toContain(ASYMMETRIC_EXPECTED.longerArm);
    expect(arms).toContain(ASYMMETRIC_EXPECTED.shorterArm);
    expect(allocations[0]?.achievedShared).toBe(ASYMMETRIC_EXPECTED.achievedShared);
  });

  it("a circular request adds exactly one closing join", () => {
    const allocations = plan({
      fragments: [PCR_LEFT_SOURCE_160, PCR_RIGHT_SOURCE_160],
      requiredIndices: [0, 1],
      requestedShared: 40,
      topology: "circular",
    });
    // The last part's reverse arm and the first part's forward arm serve the
    // closure; the internal junction uses the opposite arms.
    expect((allocations[0]?.forwardArm ?? 0) + (allocations[1]?.reverseArm ?? 0)).toBeGreaterThan(
      0,
    );
    // The internal junction already owns 40 native bases, so it needs no arms.
    expect((allocations[0]?.reverseArm ?? 0) + (allocations[1]?.forwardArm ?? 0)).toBe(0);
  });
});
