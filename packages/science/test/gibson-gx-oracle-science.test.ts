/**
 * GX11 independent science oracles.
 *
 * These tests drive the raw `@slapgene/science` handlers with residues built by
 * `apps/desktop/test/fixtures/gibson-gx/oracles.ts`, which uses its own ACGT
 * generator and string arithmetic. No expected value is copied from a science
 * result. The desktop-level fixtures share this fixture file so a product
 * asserted in the UI and a product asserted here cannot drift apart.
 */
import type { ScienceSequenceInput } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  ScienceHandlerRejection,
  closeSingleFragment,
  expectedInsertPcrProduct,
  planSharedOverlapArms,
  reverseComplement,
  runGibsonAssembly,
} from "../src/index.js";

import {
  CHAIN_LEFT,
  CHAIN_LINEAR_PRODUCT,
  CHAIN_RIGHT,
  CIRCULAR_DONOR_80,
  CIRCULAR_DONOR_ROTATED_23,
  acgt,
  terminalOverlap,
  DIRECT_LEFT,
  DIRECT_RIGHT,
  DIRECT_VECTOR_600,
  END_ARM,
  EXPECTED_CIRCLE_639,
  INSERT_FORWARD_TAIL_20,
  INSERT_REVERSE_TAIL_20,
  PREPARED_INSERT_119,
  REVERSE_WRAPPED_PRODUCT_80,
  START_ARM,
  WRAPPED_REGION_40,
  fixtureConflicts,
} from "../../../apps/desktop/test/fixtures/gibson-gx/oracles";

function input(residues: string, topology: "linear" | "circular" = "linear"): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "dna",
    topology,
    strandedness: "double",
    residues,
  };
}

/** Named science refusals carry a stable `code`, not a code in the message. */
function expectRejection(run: () => unknown, code: string): void {
  try {
    run();
  } catch (error) {
    expect(error, `expected a ${code} refusal`).toBeInstanceOf(ScienceHandlerRejection);
    if (error instanceof ScienceHandlerRejection) expect(error.code).toBe(code);
    return;
  }
  throw new Error(`expected a ${code} refusal, but the call succeeded`);
}

describe("GX11 science fixture arithmetic", () => {
  it("has no self-contradictory derived values", () => {
    expect(fixtureConflicts()).toEqual([]);
  });
});

describe("GX1: an intact circle stays a single molecule under origin rotation", () => {
  for (const [name, residues] of [
    ["origin at 1", CIRCULAR_DONOR_80],
    ["origin at 24", CIRCULAR_DONOR_ROTATED_23],
  ] as const) {
    it(`${name}: the science does not invent terminal ends`, () => {
      expectRejection(
        () =>
          runGibsonAssembly({ fragments: [{ residues, circular: true }], overlap: 20 }, [
            input(residues, "circular"),
          ]),
        "science.gibson-assembly.too-few-fragments",
      );
    });
  }

  it("can close a prepared linear fragment only through a real terminal repeat", () => {
    const prepared = `${END_ARM}${DIRECT_VECTOR_600.slice(40)}${END_ARM}`;
    const outcome = closeSingleFragment({ residues: prepared, overlap: 40 });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.product.residues.length).toBe(prepared.length - 40);
    expect(outcome.product.circular).toBe(true);
    expect(outcome.product.terminalJunctions[0]?.length).toBe(40);
  });
});

describe("GX3/GX4/GX6: exact products from independent arithmetic", () => {
  it("closes the 600 + 39 fixture into the 639 bp circle with two 40 bp joins", () => {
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
    expect(product.residues).toBe(EXPECTED_CIRCLE_639);
    expect(product.residues.length).toBe(639);
    expect(product.circular).toBe(true);
    expect(product.terminalJunctions.map((junction) => junction.length)).toEqual([40, 40]);
    expect(product.terminalJunctions.map((junction) => junction.sequence)).toEqual([
      END_ARM,
      START_ARM,
    ]);
  });

  it("refuses the 17 bp join at 20 but accepts it at 17", () => {
    const fragments = [
      { residues: DIRECT_LEFT, circular: false },
      { residues: DIRECT_RIGHT, circular: false },
    ];
    expectRejection(
      () => runGibsonAssembly({ fragments, overlap: 20, circular: false }, [input(DIRECT_LEFT)]),
      "science.gibson-assembly.no-product",
    );
    const accepted = runGibsonAssembly({ fragments, overlap: 17, circular: false }, [
      input(DIRECT_LEFT),
    ]);
    expect(accepted.products[0]?.residues.length).toBe(77 + 77 - 17);
  });

  it("returns a linear chain for one join and refuses the unverified closure", () => {
    const linear = runGibsonAssembly(
      {
        fragments: [
          { residues: CHAIN_LEFT, circular: false },
          { residues: CHAIN_RIGHT, circular: false },
        ],
        overlap: 40,
        circular: false,
      },
      [input(CHAIN_LEFT)],
    );
    expect(linear.products).toHaveLength(1);
    expect(linear.products[0]?.circular).toBe(false);
    expect(linear.products[0]?.residues).toBe(CHAIN_LINEAR_PRODUCT);
    expect(linear.products[0]?.terminalJunctions).toHaveLength(1);
    expectRejection(
      () =>
        runGibsonAssembly(
          {
            fragments: [
              { residues: CHAIN_LEFT, circular: false },
              { residues: CHAIN_RIGHT, circular: false },
            ],
            overlap: 40,
            circular: true,
          },
          [input(CHAIN_LEFT)],
        ),
      "science.gibson-assembly.no-circular-product",
    );
  });
});

describe("GX10: reverse and origin-spanning insert arithmetic", () => {
  it("builds the 80 bp reverse insert from tail, wrapped source and reverse tail", () => {
    expect(WRAPPED_REGION_40).toHaveLength(40);
    expect(
      expectedInsertPcrProduct(
        WRAPPED_REGION_40,
        "-",
        INSERT_FORWARD_TAIL_20,
        INSERT_REVERSE_TAIL_20,
      ),
    ).toBe(REVERSE_WRAPPED_PRODUCT_80);
    expect(REVERSE_WRAPPED_PRODUCT_80).toHaveLength(80);
    expect(reverseComplement(reverseComplement(REVERSE_WRAPPED_PRODUCT_80))).toBe(
      REVERSE_WRAPPED_PRODUCT_80,
    );
  });
});

describe("GX5: independent check of the shared-junction allocator", () => {
  it("allocates an even target across two PCR neighbours", () => {
    const left = acgt(120, 201);
    const right = acgt(120, 202);
    const native = terminalOverlap(left, right, 1);
    const target = native + 40;
    const allocations = planSharedOverlapArms({
      fragments: [left, right],
      requiredIndices: [0, 1],
      requestedShared: target,
    });
    const upstream = allocations[0];
    const downstream = allocations[1];
    expect(upstream).toBeDefined();
    expect(downstream).toBeDefined();
    if (upstream === undefined || downstream === undefined) return;
    expect(upstream.reverseArm + downstream.forwardArm).toBe(40);
    for (const entry of allocations) expect(entry.achievedShared).toBe(target);
  });

  it("allows a valid asymmetric allocation for an odd target", () => {
    const left = acgt(120, 203);
    const right = acgt(120, 204);
    // One native base is included in the requested shared span; it is not
    // added on top of the arms, so arms still total the odd 41 bp target.
    expect(terminalOverlap(left, right, 1)).toBe(1);
    const target = 41;
    const allocations = planSharedOverlapArms({
      fragments: [left, right],
      requiredIndices: [0, 1],
      requestedShared: target,
    });
    expect(allocations[0]?.reverseArm).toBe(21);
    expect(allocations[1]?.forwardArm).toBe(20);
    for (const entry of allocations) expect(entry.achievedShared).toBe(target);
  });
});
