/**
 * GU-A / GU1: one overlap policy for primer design.
 *
 * Every expected residue below is a plain slice or reverse complement of the
 * fixture, never an output of the planner being asserted. The two "preserve"
 * cases pin the existing valid requests byte for byte; the policy cases fail
 * against the pre-GU code, which hardcodes 40 and ignores a requested length.
 */
import { reverseComplement } from "@slapgene/science";
import { describe, expect, it } from "vitest";

import * as assemblyModel from "../../src/renderer/src/assembly-model";
import type {
  PrimerDesignOptions,
  ResolvedOverlapPolicy,
} from "../../src/renderer/src/assembly-model";

const engine = () => assemblyModel.assemblyScienceEngine();

/**
 * The pre-export view used only to keep this file type-safe before the green
 * slice lands. Once `resolveOverlapPolicy` exists it is the real function.
 */
const policyReader = assemblyModel as unknown as {
  resolveOverlapPolicy?: (options: PrimerDesignOptions) => ResolvedOverlapPolicy;
};

const OV1 = "ACGTACGTACGTACGTACGT";
const OV2 = "GGGGAAAACCCCTTTTGGGG";
const FRAGMENT_A = OV2 + "CTAG" + OV1; // 44 bp
const FRAGMENT_B = OV1 + "TCAAGG" + OV2; // 46 bp

/** A deterministic 600 + 180 bp hand fixture with a 15 bp junction on each side. */
const C15 = "ACGTTGCAACGTTGC";
const S15 = "GGACTTGCAGTCATG";
function middle(length: number, seed: number): string {
  let state = seed >>> 0;
  let residues = "";
  for (let index = 0; index < length; index += 1) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    residues += "ACGT".charAt((state >>> 16) & 3);
  }
  return residues;
}
const FRAG_600 = C15 + middle(570, 0x6000_0001) + S15;
const FRAG_180 = S15 + middle(150, 0x1800_0002) + C15;

const draftsOf = (...fragments: string[]) =>
  fragments.map((residues, index) => ({
    key: `frag-${String(index)}`,
    name: `Fragment ${String(index + 1)}`,
    residues,
    topology: "linear" as const,
  }));

describe("resolveOverlapPolicy", () => {
  it("reports the fixed default, a requested fixed length, and both range forms", () => {
    expect(typeof policyReader.resolveOverlapPolicy).toBe("function");
    const resolve = policyReader.resolveOverlapPolicy;
    if (resolve === undefined) return;

    expect(resolve({ overlapMode: "fixed40" })).toEqual({
      mode: "fixed",
      min: 40,
      max: 40,
      targetLength: 40,
    });
    expect(resolve({ overlapMode: "fixed40", fixedOverlapLength: 25 })).toEqual({
      mode: "fixed",
      min: 25,
      max: 25,
      targetLength: 25,
    });
    expect(resolve({ overlapMode: "tm" })).toEqual({
      mode: "range",
      min: 15,
      max: 25,
      targetLength: 20,
    });
    expect(resolve({ overlapMode: "tm", overlapWindow: { min: 18, max: 20, target: 19 } })).toEqual(
      { mode: "range", min: 18, max: 20, targetLength: 19 },
    );
  });

  it("refuses a non-positive or fractional fixed length by name before designing", async () => {
    for (const fixedOverlapLength of [0, -5, 25.5]) {
      const outcome = await assemblyModel.designOverlappingPrimers(
        engine(),
        draftsOf(FRAGMENT_A, FRAGMENT_B),
        {
          overlapMode: "fixed40",
          fixedOverlapLength,
        },
      );
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(outcome.code).toBe("assembly.overlap-policy.invalid-fixed-length");
        expect(outcome.message).toContain("fixedOverlapLength");
      }
    }
  });
});

describe("designOverlappingPrimers uses the resolved policy", () => {
  it("honours a requested fixed length instead of the hardcoded 40", async () => {
    const outcome = await assemblyModel.designOverlappingPrimers(
      engine(),
      draftsOf(FRAGMENT_A, FRAGMENT_B),
      {
        targetTmCelsius: 60,
        overlapMode: "fixed40",
        fixedOverlapLength: 25,
      },
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.pairs[1]?.forward.tail).toBe(FRAGMENT_A.slice(-25));
    expect(outcome.pairs[1]?.reverse.tail).toBe(reverseComplement(FRAGMENT_A.slice(0, 25)));
    for (const pair of outcome.pairs) {
      expect(pair.forward.overlapLength).toBe(25);
      expect(pair.reverse.overlapLength).toBe(25);
    }
  });

  it("designs a 15 bp range at exactly 15/15 on the 600 + 180 bp fixture", async () => {
    const outcome = await assemblyModel.designOverlappingPrimers(
      engine(),
      draftsOf(FRAG_600, FRAG_180),
      {
        targetTmCelsius: 60,
        overlapTmTarget: 50,
        overlapMode: "tm",
        overlapWindow: { min: 15, max: 15, target: 15 },
      },
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    for (const pair of outcome.pairs) {
      expect(pair.forward.overlapLength).toBe(15);
      expect(pair.reverse.overlapLength).toBe(15);
    }
    // Fragment 1's forward arm is copied from fragment 0's 3' end (S15); its
    // reverse arm wraps to fragment 0's 5' end (C15) because the design is circular.
    expect(outcome.pairs[1]?.forward.tail).toBe(S15);
    expect(outcome.pairs[1]?.reverse.tail).toBe(reverseComplement(C15));
    const resolve = policyReader.resolveOverlapPolicy;
    if (resolve !== undefined) {
      expect(
        resolve({
          overlapMode: "tm",
          overlapWindow: { min: 15, max: 15, target: 15 },
        }).min,
      ).toBe(15);
    }
  });

  it("keeps the existing fixed-40 and tm-window designs byte-identical", async () => {
    const drafts = draftsOf(FRAGMENT_A, FRAGMENT_B);
    const fixed = await assemblyModel.designOverlappingPrimers(engine(), drafts, {
      targetTmCelsius: 60,
      overlapMode: "fixed40",
    });
    expect(fixed.ok).toBe(true);
    if (!fixed.ok) return;
    expect(fixed.pairs[1]?.forward.tail).toBe(FRAGMENT_A.slice(-40));
    expect(fixed.pairs[1]?.reverse.tail).toBe(reverseComplement(FRAGMENT_A.slice(0, 40)));
    expect(fixed.pairs[1]?.forward.sequence).toBe(
      FRAGMENT_A.slice(-40) + fixed.pairs[1]?.forward.bindingRegion,
    );

    const ranged = await assemblyModel.designOverlappingPrimers(engine(), drafts, {
      targetTmCelsius: 60,
      overlapMode: "tm",
      overlapTmTarget: 50,
    });
    expect(ranged.ok).toBe(true);
    if (!ranged.ok) return;
    expect(ranged.pairs.map((pair) => pair.forward.overlapLength)).toEqual([16, 17]);
  });
});
