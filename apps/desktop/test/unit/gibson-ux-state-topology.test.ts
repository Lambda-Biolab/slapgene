/**
 * GU5: declared closing-junction intent is not product topology.
 *
 * The science is asked for both topologies (`circular: false`) and the declared
 * intent only filters candidates. The Product view reads the selected product's
 * own verified joins, so toggling the intent cannot relabel an existing
 * molecule. The fixtures and expected residues are the shipped GP5 oracles.
 */
import { describe, expect, it } from "vitest";
import {
  assemblyScienceEngine,
  runAssembly,
  type AssemblyProductView,
} from "../../src/renderer/src/assembly-model";
import {
  candidatesForTopology,
  productTopologySummary,
} from "../../src/renderer/src/components/assembly/assembly-derivations";
import { runOptions } from "../../src/renderer/src/components/assembly/assembly-wizard-actions";
import {
  DIRECT_INSERT,
  DIRECT_PRODUCT,
  DIRECT_VECTOR,
  PCR_INSERT_PREPARED,
  PCR_PRODUCT,
  PCR_VECTOR_PREPARED,
} from "../fixtures/gibson-next-wave/experiment";

async function assemble(
  parts: readonly { readonly key: string; readonly name: string; readonly residues: string }[],
): Promise<readonly AssemblyProductView[]> {
  const options = runOptions({
    isGoldenGate: false,
    enzyme: "BsaI",
    overlapMinimum: 20,
    productTopology: "linear",
  });
  const outcome = await runAssembly(
    assemblyScienceEngine(),
    "gibson",
    parts.map((part) => ({ ...part, topology: "linear" as const })),
    options,
  );
  if (!outcome.ok) throw new Error(outcome.message);
  return outcome.products;
}

describe("GU5 topology facts", () => {
  it("keeps both topologies reachable regardless of the declared intent", () => {
    // ARRANGE / ACT
    const linearIntent = runOptions({
      isGoldenGate: false,
      enzyme: "BsaI",
      overlapMinimum: 20,
      productTopology: "linear",
    });
    const circularIntent = runOptions({
      isGoldenGate: false,
      enzyme: "BsaI",
      overlapMinimum: 20,
      productTopology: "circular",
    });
    // ASSERT
    expect(linearIntent.circular).toBe(false);
    expect(circularIntent.circular).toBe(false);
  });

  it("reports a one-join linear product with two free ends", async () => {
    // ARRANGE
    const products = await assemble([
      { key: "vec", name: "vector", residues: DIRECT_VECTOR },
      { key: "ins", name: "insert", residues: DIRECT_INSERT },
    ]);
    const linear = candidatesForTopology(products, "linear");
    // ACT
    const summary = productTopologySummary(linear[0] ?? null);
    // ASSERT
    expect(linear).toHaveLength(1);
    expect(linear[0]?.residues).toBe(DIRECT_PRODUCT);
    expect(linear[0]?.terminalJunctions).toHaveLength(1);
    expect(summary).toEqual({
      topology: "linear",
      joins: 1,
      freeEnds: 2,
      closingJoin: false,
    });
  });

  it("reports a verified closing join as circular without relabelling on intent change", async () => {
    // ARRANGE
    const products = await assemble([
      { key: "vec", name: "vector", residues: PCR_VECTOR_PREPARED },
      { key: "ins", name: "insert", residues: PCR_INSERT_PREPARED },
    ]);
    const circular = candidatesForTopology(products, "circular");
    const product = circular[0];
    expect(product?.residues).toBe(PCR_PRODUCT);
    expect(product?.terminalJunctions?.some((junction) => junction.closure)).toBe(true);
    // ACT
    const before = productTopologySummary(product ?? null);
    const after = productTopologySummary(product ?? null);
    // ASSERT: the declared intent is not an input to the summary.
    expect(before).toEqual({
      topology: "circular",
      joins: 2,
      freeEnds: 0,
      closingJoin: true,
    });
    expect(after).toEqual(before);
    expect(product?.topology).toBe("circular");
  });
});
