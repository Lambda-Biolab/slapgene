/**
 * GU0-R4 / UX-04 independent junction-evidence oracle (lane D).
 *
 * Independent derivation:
 *
 *   H = P15 + Q15 (30 bp actual shared terminal match)
 *   vector = K20 + middle170 + H                          220 bp
 *   insert = H + middle120 + K20                          170 bp
 *   circle = vector + insert[30..150]                     340 bp
 *
 * A designer looking only at one neighbour can publish a 15 bp tail (Q15)
 * even though 30 bp of real homology exists at that join. Validity must come
 * from the actual shared match, not from adding two tail lengths.
 *
 * The non-trigger case shares only Q15: two 15 bp tails "sum" to 30 on paper
 * but no 30 bp match exists, so a 20 bp assembly minimum must refuse.
 */
import { describe, expect, it } from "vitest";

import {
  CLOSURE_HOMOLOGY,
  JUNCTION_HOMOLOGY,
  JUNCTION_LEFT,
  JUNCTION_RIGHT,
  LONG_JUNCTION_INSERT,
  LONG_JUNCTION_PRODUCT,
  LONG_JUNCTION_VECTOR,
  SHORT_MATCH_INSERT,
  SHORT_MATCH_VECTOR,
  fixtureConflicts,
} from "../fixtures/gibson-ux/wave1";
import { assemblyScienceEngine, runAssembly } from "../../src/renderer/src/assembly-model";
import { vectorOverlapsOf } from "../../src/renderer/src/components/assembly/assembly-derivations";
import type { RowDesign } from "../../src/renderer/src/components/assembly/assembly-helpers";

function reverseComplement(residues: string): string {
  const complement: Readonly<Record<string, string>> = { A: "T", C: "G", G: "C", T: "A" };
  return [...residues]
    .reverse()
    .map((base) => complement[base] ?? base)
    .join("");
}

function drafts(vector: string, insert: string) {
  return [
    { key: "vector", name: "vector", residues: vector, topology: "linear" as const },
    { key: "insert", name: "insert", residues: insert, topology: "linear" as const },
  ];
}

/** The one 340 bp circle, or a thrown failure so the test body stays flat. */
async function longJunctionProduct() {
  const outcome = await runAssembly(
    assemblyScienceEngine(),
    "gibson",
    drafts(LONG_JUNCTION_VECTOR, LONG_JUNCTION_INSERT),
    { overlap: 20, circular: true },
  );
  if (!outcome.ok) throw new Error(`assembly refused: ${outcome.code}`);
  const product = outcome.products[0];
  if (product === undefined) throw new Error("assembly returned no product");
  return product;
}

describe("GU0-R4 junction evidence vs per-tail arithmetic", () => {
  it("has a hand-derived 30 bp match and a 15 bp-only control", () => {
    expect(fixtureConflicts()).toEqual([]);
    expect(JUNCTION_HOMOLOGY).toBe(`${JUNCTION_LEFT}${JUNCTION_RIGHT}`);
    expect(JUNCTION_HOMOLOGY).toHaveLength(30);
    expect(LONG_JUNCTION_VECTOR.slice(-30)).toBe(JUNCTION_HOMOLOGY);
    expect(LONG_JUNCTION_INSERT.slice(0, 30)).toBe(JUNCTION_HOMOLOGY);
    expect(SHORT_MATCH_VECTOR.slice(-15)).toBe(JUNCTION_RIGHT);
    expect(SHORT_MATCH_INSERT.slice(0, 15)).toBe(JUNCTION_RIGHT);
    expect(SHORT_MATCH_VECTOR.slice(-16)).not.toBe(SHORT_MATCH_INSERT.slice(0, 16));
  });

  it("assembles the 340 bp circle and reports the actual 30 bp join", async () => {
    const product = await longJunctionProduct();
    expect(product.length).toBe(340);
    expect(product.residues).toBe(LONG_JUNCTION_PRODUCT);
    expect(product.terminalJunctions).toBeDefined();
    const join = (product.terminalJunctions ?? []).find((entry) => !entry.closure);
    expect(join?.length).toBe(30);
    expect(join?.sequence).toBe(JUNCTION_HOMOLOGY);
    const closure = (product.terminalJunctions ?? []).find((entry) => entry.closure);
    expect(closure?.sequence).toBe(CLOSURE_HOMOLOGY);
  });

  it("refuses the 15 bp-only control even though two tails sum to 30", async () => {
    // The designer would publish Q15 on the insert's forward primer: the two
    // flanking tails sum to 30 on paper, but only 15 bp are actually shared.
    expect(JUNCTION_RIGHT).toHaveLength(15);
    expect(CLOSURE_HOMOLOGY).toHaveLength(20);
    const outcome = await runAssembly(
      assemblyScienceEngine(),
      "gibson",
      drafts(SHORT_MATCH_VECTOR, SHORT_MATCH_INSERT),
      { overlap: 20, circular: true },
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.gibson-assembly.no-circular-product");
  });

  it("a published product's verified join makes a 15 bp tail informational, not invalid", () => {
    // The insert forward tail is the vector's last 15 bases, Q15. The join it
    // serves is H = P15+Q15, so a 20 bp tail criterion is the wrong test.
    const insertDesign = {
      pair: {
        forward: { tail: JUNCTION_RIGHT },
        reverse: { tail: reverseComplement(CLOSURE_HOMOLOGY) },
      },
      amplicon: null,
      origin: "designed",
      refusal: null,
      circularAssembly: true,
    } as unknown as RowDesign;
    const rows = [
      {
        rowKey: "row-1",
        kind: "pasted",
        documentId: "",
        name: "insert",
        pastedResidues: LONG_JUNCTION_INSERT,
        region: "whole",
        selection: null,
        orientation: "+",
        sourceMode: "template",
        design: insertDesign,
      },
    ] as const;
    const beforeProduct = vectorOverlapsOf({ rows, circularOnly: true, minimum: 20 });
    expect(beforeProduct[0]?.valid).toBe(false);
    expect(beforeProduct[0]?.detail).toContain("15 bp from the vector");

    // The 340 bp circle was published by the second case above, so the
    // verified 30 bp join, not this 15 bp tail, owns validity once it exists.
    const overlaps = vectorOverlapsOf({
      rows,
      circularOnly: true,
      minimum: 20,
      hasProduct: true,
    });
    expect(overlaps).toHaveLength(2);
    expect(overlaps[0]?.name).toContain("5' homology");
    expect(overlaps[0]?.valid).toBe(true);
    expect(overlaps[0]?.detail).toContain("15 bp from the vector");
  });
});
