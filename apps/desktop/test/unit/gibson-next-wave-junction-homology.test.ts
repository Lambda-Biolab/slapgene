/**
 * GP5 — the junction is the actual shared terminal sequence, not a primer tail.
 *
 * Independent derivation
 * ----------------------
 * PCR-to-PCR pair (circular):
 *
 *   junction homology H = A40 + B40                      80 bp, A != B
 *   closure homology   C                                 40 bp
 *   vector prepared    C40 + vectorMiddle160 + H          280 bp
 *   insert prepared    H + insertMiddle120 + C40          240 bp
 *   product            vectorPrepared + insertMiddle      400 bp
 *
 * The vector's last 80 bases equal the insert's first 80 bases, so the true
 * terminal homology is 80 bp. The designed insert forward tail is only A40
 * (40 bp), and the designed closing tail is C40. Because A != B the 40-base
 * suffix/prefix test does not also match, so the science finds exactly one
 * circular product. The closing join is the insert's C40 suffix against the
 * vector's C40 prefix: 40 bp.
 *
 * All-direct linear pair:
 *
 *   vector D150 + H40                                     190 bp
 *   insert H40 + E110                                     150 bp
 *   product vector + insert[40:]                          300 bp
 *   one internal join with 40 bp of true homology, two free ends, no closure.
 *
 * The model under test is the selected-product projection: the science's
 * `terminalJunctions` are mapped by `selectedProductJunctionsFor`. A designed
 * tail is not an input, so the 80 bp prepared homology cannot be reported as
 * the 40 bp tail and an all-direct join still reports its 40 bp match.
 */
import { describe, expect, it } from "vitest";

import { assemblyScienceEngine, runAssembly } from "../../src/renderer/src/assembly-model";
import type { AssemblyProductView } from "../../src/renderer/src/assembly-model";
import type { GibsonProductJunction } from "../../src/renderer/src/assembly-workspace-model";
import { selectedProductJunctionsFor } from "../../src/renderer/src/components/assembly/assembly-derivations";
import {
  CLOSURE_HOMOLOGY,
  DIRECT_HOMOLOGY,
  DIRECT_INSERT,
  DIRECT_PRODUCT,
  DIRECT_VECTOR,
  DIRECT_VECTOR_KEPT,
  JUNCTION_HOMOLOGY,
  JUNCTION_TAIL_A,
  PCR_INSERT_PREPARED,
  PCR_PRODUCT,
  PCR_VECTOR_KEPT,
  PCR_VECTOR_PREPARED,
  directTerminalHomology,
  pcrTerminalHomology,
} from "../fixtures/gibson-next-wave/experiment";

async function assemble(
  fragments: readonly { readonly key: string; readonly name: string; readonly residues: string }[],
  circular: boolean,
): Promise<AssemblyProductView> {
  const outcome = await runAssembly(
    assemblyScienceEngine(),
    "gibson",
    fragments.map((entry) => ({ ...entry, topology: "linear" as const })),
    { overlap: 20, circular },
  );
  if (!outcome.ok) throw new Error(outcome.message);
  const product = outcome.products[0];
  if (product === undefined) throw new Error("no product");
  return product;
}

async function circularJunctions(): Promise<readonly GibsonProductJunction[]> {
  const product = await assemble(
    [
      { key: "vec", name: "vector", residues: PCR_VECTOR_PREPARED },
      { key: "ins", name: "insert", residues: PCR_INSERT_PREPARED },
    ],
    true,
  );
  return selectedProductJunctionsFor({ isTerminalHomology: true, product });
}

async function linearJunctions(): Promise<readonly GibsonProductJunction[]> {
  const product = await assemble(
    [
      { key: "vec", name: "vector", residues: DIRECT_VECTOR },
      { key: "ins", name: "insert", residues: DIRECT_INSERT },
    ],
    false,
  );
  return selectedProductJunctionsFor({ isTerminalHomology: true, product });
}

describe("GP5 junction fixture", () => {
  it("has exactly the intended terminal homologies", () => {
    expect(JUNCTION_HOMOLOGY).toHaveLength(80);
    expect(JUNCTION_TAIL_A).toHaveLength(40);
    expect(CLOSURE_HOMOLOGY).toHaveLength(40);
    expect(PCR_VECTOR_PREPARED).toHaveLength(280);
    expect(PCR_INSERT_PREPARED).toHaveLength(240);
    expect(PCR_PRODUCT).toHaveLength(400);
    expect(pcrTerminalHomology()).toEqual({
      forward: [80],
      reverse: [40],
      outboundReverse: [],
      inboundReverse: [],
    });
    expect(directTerminalHomology()).toEqual({ forward: [40], reverse: [] });
  });

  it("keeps the science product equal to the hand-built molecule", async () => {
    const outcome = await runAssembly(
      assemblyScienceEngine(),
      "gibson",
      [
        { key: "vec", name: "vector", residues: PCR_VECTOR_PREPARED, topology: "linear" },
        { key: "ins", name: "insert", residues: PCR_INSERT_PREPARED, topology: "linear" },
      ],
      { overlap: 20, circular: true },
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.products).toHaveLength(1);
    const product = outcome.products[0];
    if (product === undefined) return;
    expect(product.topology).toBe("circular");
    expect(product.length).toBe(400);
    expect(product.residues).toBe(PCR_PRODUCT);
    // The 80 shared bases are the vector's suffix and the insert's prefix.
    expect(PCR_PRODUCT.slice(PCR_VECTOR_KEPT - 80, PCR_VECTOR_KEPT)).toBe(JUNCTION_HOMOLOGY);
    expect(PCR_INSERT_PREPARED.slice(0, 80)).toBe(JUNCTION_HOMOLOGY);
  });
});

describe("GP5 junction model", () => {
  it("reports the 80 bp true homology instead of the 40 bp designed tail", async () => {
    const junctions = await circularJunctions();
    expect(junctions).toHaveLength(2);
    const first = junctions[0];
    expect(first).toBeDefined();
    if (first === undefined) return;
    // The shipped readout places the boundary after the vector's prepared part
    // (its kept run ends at the untrimmed boundary), not at the homology start.
    expect(first.position).toBe(PCR_VECTOR_KEPT);
    expect(first.positionLabel).toBe("+280");
    // Captions keep the composed strand, as the shipped readout does.
    expect(first.leftLabel).toBe("vector (forward)");
    expect(first.rightLabel).toBe("insert (forward)");
    // The fixture proves the prepared ends share 80 bases; the model must say
    // 80, not the 40-base tail it was handed.
    expect(first.overlapLength).toBe(80);
    expect(first.overlap).toBe(JUNCTION_HOMOLOGY);
  });

  it("reports the 40 bp closing join at the product origin", async () => {
    const junctions = await circularJunctions();
    const closing = junctions[1];
    expect(closing).toBeDefined();
    if (closing === undefined) return;
    expect(closing.position).toBe(0);
    expect(closing.positionLabel).toBe("+0");
    expect(closing.overlapLength).toBe(40);
    expect(closing.overlap).toBe(CLOSURE_HOMOLOGY);
    expect(closing.windows).toHaveLength(2);
  });

  it("reports an all-direct join's 40 bp homology with one window, no closure", async () => {
    const junctions = await linearJunctions();
    expect(junctions).toHaveLength(1);
    const only = junctions[0];
    expect(only).toBeDefined();
    if (only === undefined) return;
    // Same rule on a linear path: the boundary follows the vector's prepared
    // part, presented 1-based.
    expect(only.position).toBe(DIRECT_VECTOR_KEPT);
    expect(only.positionLabel).toBe("at 191");
    expect(only.overlapLength).toBe(40);
    expect(only.overlap).toBe(DIRECT_HOMOLOGY);
    expect(only.windows).toHaveLength(1);

    const outcome = await runAssembly(
      assemblyScienceEngine(),
      "gibson",
      [
        { key: "vec", name: "vector", residues: DIRECT_VECTOR, topology: "linear" },
        { key: "ins", name: "insert", residues: DIRECT_INSERT, topology: "linear" },
      ],
      { overlap: 20, circular: false },
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.products).toHaveLength(1);
    expect(outcome.products[0]?.topology).toBe("linear");
    expect(outcome.products[0]?.length).toBe(300);
    expect(outcome.products[0]?.residues).toBe(DIRECT_PRODUCT);
  });
});
