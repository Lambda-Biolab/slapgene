/**
 * GU0-R1 / UX-01 independent overlap-policy oracle (lane D). SYNTHETIC fixture.
 *
 * Independent derivation (no production call computes an expected value):
 *
 *   A = C15 + middle570 + S15                                    600 bp
 *   B = S15 + middle150 + C15                                    180 bp
 *   designed tails at a 15/15 window: A.fwd=C15, A.rev=RC(S15),
 *                                     B.fwd=S15,  B.rev=RC(C15)
 *   circle = A + B[15..165] = C15 + middle570 + S15 + middle150   750 bp
 *
 * The 15-bp design window and the wizard's default 20-bp Product minimum are
 * separate inputs today. This file pins both the coherent product and the
 * inconsistency: the design may not publish 15-bp arms that the wizard's own
 * default refuses. An explicitly requested 20-bp minimum is honored or refuses
 * before a product; it is never satisfied by a silently shortened arm.
 */
import { describe, expect, it } from "vitest";

import {
  C15,
  INSERT_MIDDLE,
  INSERT_RESIDUES,
  PRODUCT_RESIDUES,
  S15,
  VECTOR_MIDDLE,
  VECTOR_RESIDUES,
  fixtureConflicts,
} from "../fixtures/gibson-ux/wave1";
import {
  assemblyScienceEngine,
  designOverlappingPrimers,
  runAssembly,
} from "../../src/renderer/src/assembly-model";
import { assemblyMinimumOf } from "../../src/renderer/src/assembly-readiness";
import { runOptions } from "../../src/renderer/src/components/assembly/assembly-wizard-actions";
import { ASSEMBLY_DEFAULT_OVERLAP } from "@slapgene/science";

function reverseComplement(residues: string): string {
  const complement: Readonly<Record<string, string>> = { A: "T", C: "G", G: "C", T: "A" };
  return [...residues]
    .reverse()
    .map((base) => complement[base] ?? base)
    .join("");
}

const drafts = [
  { key: "vector", name: "vector", residues: VECTOR_RESIDUES, topology: "linear" as const },
  { key: "insert", name: "insert", residues: INSERT_RESIDUES, topology: "linear" as const },
];

/** The 15/15 design window used by the reported reproduction. */
function design15() {
  return designOverlappingPrimers(assemblyScienceEngine(), drafts, {
    targetTmCelsius: 60,
    overlapTmTarget: 50,
    overlapMode: "tm",
    overlapWindow: { min: 15, max: 15, target: 15 },
    circularAssembly: true,
  });
}

describe("GU0-R1 synthetic 600+180 overlap policy", () => {
  it("has the hand-derived geometry and no accidental terminal homology", () => {
    expect(fixtureConflicts()).toEqual([]);
    expect(VECTOR_RESIDUES).toBe(`${C15}${VECTOR_MIDDLE}${S15}`);
    expect(INSERT_RESIDUES).toBe(`${S15}${INSERT_MIDDLE}${C15}`);
    expect(PRODUCT_RESIDUES).toBe(`${VECTOR_RESIDUES}${INSERT_RESIDUES.slice(15, -15)}`);
    expect(PRODUCT_RESIDUES).toHaveLength(750);
  });

  it("publishes the four hand-derived 15 bp tails from the 15/15 window", async () => {
    const designed = await design15();
    expect(designed.ok).toBe(true);
    if (!designed.ok) return;
    expect(designed.pairs).toHaveLength(2);
    const [vector, insert] = designed.pairs;
    expect(vector?.forward.tail).toBe(C15);
    expect(vector?.reverse.tail).toBe(reverseComplement(S15));
    expect(insert?.forward.tail).toBe(S15);
    expect(insert?.reverse.tail).toBe(reverseComplement(C15));
    expect(
      designed.pairs.flatMap((pair) => [pair.forward.tail.length, pair.reverse.tail.length]),
    ).toEqual([15, 15, 15, 15]);
  });

  it("a 15/15 design supplies the wizard minimum without a manual override", async () => {
    const designed = await design15();
    expect(designed.ok).toBe(true);
    if (!designed.ok) return;
    const designedMinimum = Math.min(
      ...designed.pairs.flatMap((pair) => [pair.forward.tail.length, pair.reverse.tail.length]),
    );
    expect(designedMinimum).toBe(15);

    // The integrated wizard derives one minimum from the design policy for a
    // designed row; the Advanced field's 20 is only the direct-homology
    // threshold. The oracle drives that seam rather than the raw engine
    // default, but still refuses to accept a silently shortened arm.
    expect(ASSEMBLY_DEFAULT_OVERLAP).toBe(20);
    const minimum = assemblyMinimumOf(
      { overlapMode: "tm", overlapWindow: { min: 15, max: 15, target: 15 } },
      [{ sourceMode: "template", design: { amplicon: null } }],
      String(ASSEMBLY_DEFAULT_OVERLAP),
    );
    expect(minimum).toEqual({ minimum: 15, source: "design", valid: true });
    const options = runOptions({
      isGoldenGate: false,
      enzyme: "BsaI",
      overlapMinimum: minimum.minimum,
      productTopology: "circular",
    });
    expect(options).toEqual({ overlap: 15, circular: false });
    const outcome = await runAssembly(assemblyScienceEngine(), "gibson", drafts, options);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.products).toHaveLength(1);
    expect(outcome.products[0]?.length).toBe(750);
    expect(outcome.products[0]?.residues).toBe(PRODUCT_RESIDUES);
  });

  it("the same 600+180 preparation yields one exact 750 bp circle under its 15 bp policy", async () => {
    const outcome = await runAssembly(assemblyScienceEngine(), "gibson", drafts, {
      overlap: 15,
      circular: true,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.products).toHaveLength(1);
    const product = outcome.products[0];
    expect(product?.topology).toBe("circular");
    expect(product?.length).toBe(750);
    expect(product?.residues).toBe(PRODUCT_RESIDUES);
    expect(product?.residues.slice(0, 15)).toBe(C15);
    expect(product?.residues.slice(600)).toBe(INSERT_MIDDLE);
  });

  it("an explicit strict 20 is never satisfied by a 15 bp design silently assembling", async () => {
    const designed = await design15();
    expect(designed.ok).toBe(true);
    if (!designed.ok) return;
    const arms = designed.pairs.flatMap((pair) => [pair.forward.tail, pair.reverse.tail]);
    const strictMinimum = 20;
    const outcome = await runAssembly(assemblyScienceEngine(), "gibson", drafts, {
      overlap: strictMinimum,
      circular: true,
    });
    if (outcome.ok) {
      // A product under a strict minimum requires arms that actually meet it.
      expect(Math.min(...arms.map((arm) => arm.length))).toBeGreaterThanOrEqual(strictMinimum);
      return;
    }
    // Refusal before a product is the other legal answer; it must be named.
    expect(outcome.code).toBe("science.gibson-assembly.no-circular-product");
  });
});
