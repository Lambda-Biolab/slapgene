/**
 * GX4 — junction policy is scoped to a physical pair of occurrences.
 *
 * Hand-built fixture (all overlaps are distinct random strings, so no other
 * join can satisfy the 15 bp search by accident):
 *   A (direct)  = H_CA(20) + middleA(100) + H_AB(17)
 *   B (direct)  = H_AB(17) + middleB(100) + H_BC(15)
 *   C (designed)= H_BC(15) + middleC(100) + H_CA(20)
 *   circle      = 137 + 132 + 135 - 17 - 15 - 20 = 352 bp
 *   joins       A->B 17, B->C 15, C->A 20
 *
 * A separate designed row with a 15 bp join must not dilute the explicit 20 bp
 * threshold on the A->B direct/direct join.
 */
import { describe, expect, it } from "vitest";

import { generatedResidues } from "../fixtures/gibson-next-wave/experiment";
import {
  assemblyScienceEngine,
  runAssembly,
  type AssemblyFragmentDraft,
} from "../../src/renderer/src/assembly-model";

const H_AB = generatedResidues(17, 0xab01);
const H_BC = generatedResidues(15, 0xbc02);
const H_CA = generatedResidues(20, 0xca03);
const A = `${H_CA}${generatedResidues(100, 0xa104)}${H_AB}`;
const B = `${H_AB}${generatedResidues(100, 0xb204)}${H_BC}`;
const C = `${H_BC}${generatedResidues(100, 0xc304)}${H_CA}`;

function draft(
  key: string,
  residues: string,
  preparation: "direct" | "design",
): AssemblyFragmentDraft {
  return { key, name: key, residues, topology: "linear", preparation };
}

describe("GX4 per-junction policy", () => {
  it("accepts the 17 bp direct join at an exact 17 bp explicit threshold", async () => {
    const outcome = await runAssembly(
      assemblyScienceEngine(),
      "gibson",
      [draft("A", A, "direct"), draft("B", B, "direct"), draft("C", C, "design")],
      { overlap: 15, circular: true, directOverlapMinimum: 17 },
    );
    expect(outcome.ok, outcome.ok ? "assembled" : `${outcome.code}: ${outcome.message}`).toBe(true);
    if (!outcome.ok) return;
    const circle = outcome.products.find((product) => product.topology === "circular");
    expect(circle?.length).toBe(352);
    expect(circle?.terminalJunctions?.map((junction) => junction.length).sort()).toEqual([
      15, 17, 20,
    ]);
  });

  it("keeps a valid open direct/direct chain linear when an explicit threshold exists", async () => {
    // A linear product has no last-to-first join. A closure policy applied to
    // it would refuse every valid open chain (the GX4 reviewer blocker).
    const outcome = await runAssembly(
      assemblyScienceEngine(),
      "gibson",
      [draft("A", A, "direct"), draft("B", B, "direct")],
      { overlap: 17, circular: false, directOverlapMinimum: 17 },
    );
    expect(outcome.ok, outcome.ok ? "assembled" : `${outcome.code}: ${outcome.message}`).toBe(true);
    if (!outcome.ok) return;
    const linear = outcome.products.find((product) => product.topology === "linear");
    expect(linear).toBeDefined();
    expect(linear?.terminalJunctions?.some((junction) => junction.closure)).not.toBe(true);
  });

  it("refuses that same 17 bp direct join under an explicit 20 bp threshold while the 15 bp designed join stays valid", async () => {
    const outcome = await runAssembly(
      assemblyScienceEngine(),
      "gibson",
      [draft("A", A, "direct"), draft("B", B, "direct"), draft("C", C, "design")],
      { overlap: 15, circular: true, directOverlapMinimum: 20 },
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.code).toBe("assembly.junction-policy.below-minimum");
      expect(outcome.message).toContain("A");
      expect(outcome.message).toContain("B");
      expect(outcome.message).toContain("17");
      expect(outcome.message).not.toContain("C>");
    }
  });

  it("does not dilute the direct threshold when a designed row exists at a lower design minimum", async () => {
    // The science search still runs at 15: lowering the search threshold is not
    // the same as lowering the direct join's declared threshold.
    const permissive = await runAssembly(
      assemblyScienceEngine(),
      "gibson",
      [draft("A", A, "direct"), draft("B", B, "direct"), draft("C", C, "design")],
      { overlap: 15, circular: true },
    );
    expect(permissive.ok, permissive.ok ? "assembled" : `${permissive.code}`).toBe(true);
    if (permissive.ok) {
      expect(permissive.products.some((product) => product.topology === "circular")).toBe(true);
    }
  });
});
