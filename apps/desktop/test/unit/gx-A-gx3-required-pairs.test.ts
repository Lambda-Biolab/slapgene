/**
 * GX3 — the wizard's design seam emits only the insert pair.
 *
 * Hand-derived fixture (no planner output is used as an oracle):
 *   V = 600 bp direct linear vector
 *   R = insert region [100, 139), 39 bp
 *   prepared insert = V[560..600) + R + V[0..40), 119 bp
 *   verified circle = V + R, 639 bp, two 40 bp junctions
 */
import { describe, expect, it } from "vitest";

import { generatedResidues } from "../fixtures/gibson-next-wave/experiment";
import {
  assemblyScienceEngine,
  designOverlappingPrimers,
  runAssembly,
  type AssemblyFragmentDraft,
} from "../../src/renderer/src/assembly-model";

function reverseComplementOf(bases: string): string {
  return [...bases]
    .reverse()
    .map((base) => ({ A: "T", C: "G", G: "C", T: "A" })[base] ?? base)
    .join("");
}

/** Longest suffix of `left` equal to a prefix of `right`, derived locally. */
function nativeShared(left: string, right: string): number {
  for (let length = Math.min(left.length, right.length); length > 0; length -= 1) {
    if (left.slice(left.length - length) === right.slice(0, length)) return length;
  }
  return 0;
}

const VECTOR = generatedResidues(600, 0xc0ffee);
const INSERT_SOURCE = generatedResidues(600, 2);
const REGION = INSERT_SOURCE.slice(100, 139);
const FORWARD_HOMOLOGY = VECTOR.slice(560, 600);
const REVERSE_HOMOLOGY = VECTOR.slice(0, 40);
const PREPARED_INSERT = `${FORWARD_HOMOLOGY}${REGION}${REVERSE_HOMOLOGY}`;

function draft(key: string, name: string, residues: string): AssemblyFragmentDraft {
  return { key, name, residues, topology: "linear" };
}

describe("GX3 required PCR target design", () => {
  // eslint-disable-next-line complexity -- GX3 oracle drives one full 600+39/40 design and asserts every exact residue in one transaction
  it("produces one insert pair, a 119 bp amplicon and a 639 bp circle", async () => {
    const engine = assemblyScienceEngine();
    const design = await designOverlappingPrimers(
      engine,
      [draft("vector", "direct vector", VECTOR), draft("insert", "insert region", REGION)],
      {
        overlapMode: "fixed40",
        fixedOverlapLength: 40,
        circularAssembly: true,
        requiredTargets: [1],
      },
    );
    expect(design.ok, design.ok ? "designed" : `${design.code}: ${design.message}`).toBe(true);
    if (!design.ok) return;
    expect(design.pairs).toHaveLength(1);
    expect(design.targetIndexes).toEqual([1]);
    expect(design.pairs[0]?.forward.tail).toBe(FORWARD_HOMOLOGY);
    expect(design.pairs[0]?.reverse.tail).toBe(reverseComplementOf(REVERSE_HOMOLOGY));
    expect(PREPARED_INSERT).toHaveLength(119);

    const assembled = await runAssembly(
      engine,
      "gibson",
      [
        draft("vector", "direct vector", VECTOR),
        draft("insert-pcr", "insert PCR", PREPARED_INSERT),
      ],
      { overlap: 40, circular: true },
    );
    expect(
      assembled.ok,
      assembled.ok ? "assembled" : `${assembled.code}: ${assembled.message}`,
    ).toBe(true);
    if (!assembled.ok) return;
    const circle = assembled.products.find((product) => product.topology === "circular");
    expect(circle?.length).toBe(639);
    expect(circle?.residues).toBe(`${VECTOR}${REGION}`);
    expect(circle?.terminalJunctions).toHaveLength(2);
    expect(circle?.terminalJunctions?.map((junction) => junction.length)).toEqual([40, 40]);
    expect(circle?.terminalJunctions?.every((junction) => junction.sequence.length === 40)).toBe(
      true,
    );
  });

  it("V2 activation: one PCR target beside a direct vector emits the exact shared arms", async () => {
    // Hand-derived: the only mutable part is the insert, so it supplies the
    // whole requested shared span at each junction. Native homology is inside
    // that span, not additional to it: the insert copies the full 40 bases of
    // each neighbour, and the locally measured terminal overlap is exactly 40,
    // not the 80 a two-sided v1 arm pair would create.
    const outcome = await designOverlappingPrimers(
      assemblyScienceEngine(),
      [draft("vector", "direct vector", VECTOR), draft("insert", "insert region", REGION)],
      {
        overlapMode: "fixed40",
        fixedOverlapLength: 40,
        circularAssembly: true,
        requiredTargets: [1],
        overlapSemantics: "v2-shared",
      },
    );
    expect(outcome.ok, outcome.ok ? "designed" : `${outcome.code}: ${outcome.message}`).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.pairs).toHaveLength(1);
    expect(outcome.pairs[0]?.forward.tail).toBe(VECTOR.slice(VECTOR.length - 40));
    expect(outcome.pairs[0]?.reverse.tail).toBe(reverseComplementOf(VECTOR.slice(0, 40)));
    expect(outcome.achievedShared).toEqual([{ fragmentIndex: 1, achieved: 40 }]);
    expect(nativeShared(VECTOR, PREPARED_INSERT)).toBe(40);
    expect(nativeShared(PREPARED_INSERT, VECTOR)).toBe(40);
  });

  it("V2 activation: two PCR targets split one 40 bp junction into exact 20 bp arms", async () => {
    // Hand-derived: a linear pair with no native homology and a requested 40 bp
    // shared junction. Each side is mutable, so the requested 40 splits evenly:
    // A's reverse tail copies 20 leading bases of B and B's forward tail copies
    // 20 trailing bases of A. The free ends carry no arm. No allocator output is
    // used to build these expectations.
    const left = generatedResidues(120, 11);
    const right = generatedResidues(120, 12);
    const outcome = await designOverlappingPrimers(
      assemblyScienceEngine(),
      [draft("a", "left insert", left), draft("b", "right insert", right)],
      {
        overlapMode: "fixed40",
        fixedOverlapLength: 40,
        circularAssembly: false,
        requiredTargets: [0, 1],
        overlapSemantics: "v2-shared",
      },
    );
    expect(outcome.ok, outcome.ok ? "designed" : `${outcome.code}: ${outcome.message}`).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.targetIndexes).toEqual([0, 1]);
    expect(outcome.pairs[0]?.forward.tail).toBe("");
    expect(outcome.pairs[0]?.reverse.tail).toBe(reverseComplementOf(right.slice(0, 20)));
    expect(outcome.pairs[1]?.forward.tail).toBe(left.slice(left.length - 20));
    expect(outcome.pairs[1]?.reverse.tail).toBe("");
    expect(outcome.achievedShared).toEqual([
      { fragmentIndex: 0, achieved: 40 },
      { fragmentIndex: 1, achieved: 40 },
    ]);
  });

  it("keeps the legacy whole-request refusal so an unfiltered caller cannot fabricate a pair", async () => {
    const outcome = await designOverlappingPrimers(
      assemblyScienceEngine(),
      [draft("vector", "direct vector", VECTOR), draft("insert", "insert region", REGION)],
      { overlapMode: "fixed40", fixedOverlapLength: 40, circularAssembly: true },
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.code).toContain("overlap-length-shortfall");
  });
});
