/**
 * Independent science regression for the reported Gibson experiment.
 *
 * The expected residues come from `test/fixtures/gibson-parity/experiment.ts`,
 * which slices the synthetic molecules itself; the production planners and the
 * primer designer are the code under test. Everything here is labelled
 * SYNTHETIC because the real `.dna` files are absent.
 */
import { describe, expect, it } from "vitest";

import {
  HOMOLOGY_LENGTH,
  INSERT_AMPLICON_LENGTH,
  INSERT_RESIDUES,
  LUC2_END_ONE_BASED,
  LUC2_LENGTH,
  LUC2_START_ONE_BASED,
  ORACLE_BINDING_LENGTH,
  PRODUCT_LENGTH,
  REMOVED_END_ONE_BASED,
  REMOVED_LENGTH,
  REMOVED_START_ONE_BASED,
  RETAINED_LENGTH,
  VECTOR_NAME,
  VECTOR_RESIDUES,
  amplifyCircular,
  amplifyLinear,
  fixtureConflicts,
  luc2Region,
  oracleInsertAmplicon,
  oracleInsertForward,
  oracleInsertReverse,
  oracleProduct,
  oracleVectorAmplicon,
  oracleVectorForward,
  oracleVectorReverse,
  retainedBackbone,
  reverseComplement,
  shortOverlapScenario,
  vectorEndOverlap,
  vectorStartOverlap,
} from "../fixtures/gibson-parity/experiment";
import {
  amplifyWithPrimers,
  assemblyScienceEngine,
  designOverlappingPrimers,
  runAssembly,
} from "../../src/renderer/src/assembly-model";
import {
  planAssembly,
  planVector,
  requireVectorAmplicon,
  type FragmentPlanRequest,
  type VectorPlanRequest,
} from "../../src/renderer/src/assembly-wizard-model";
import { describeVectorPreparation } from "../../src/renderer/src/vector-preparation";

const VECTOR_SOURCE = {
  documentId: "doc-vector",
  name: VECTOR_NAME,
  residues: VECTOR_RESIDUES,
  topology: "circular" as const,
};
const INSERT_SOURCE = {
  documentId: "doc-insert",
  name: "insert",
  residues: INSERT_RESIDUES,
  topology: "linear" as const,
};
const REMOVED_SPAN = {
  kind: "range" as const,
  start: REMOVED_START_ONE_BASED - 1,
  end: REMOVED_END_ONE_BASED,
};
const LUC2_SPAN = {
  kind: "range" as const,
  start: LUC2_START_ONE_BASED - 1,
  end: LUC2_END_ONE_BASED,
};

function vectorRequest(overrides: Partial<VectorPlanRequest> = {}): VectorPlanRequest {
  return {
    source: VECTOR_SOURCE,
    region: "selection",
    selection: REMOVED_SPAN,
    position: null,
    linearise: false,
    orientation: "+",
    linearization: "replace-region",
    ...overrides,
  };
}

function templateRow(overrides: Partial<FragmentPlanRequest> = {}): FragmentPlanRequest {
  return {
    rowKey: "row-1",
    name: "luc2 insert",
    source: INSERT_SOURCE,
    pasted: null,
    region: "selection",
    selection: LUC2_SPAN,
    orientation: "+",
    sourceMode: "template",
    amplicon: {
      residues: oracleInsertAmplicon(),
      length: INSERT_AMPLICON_LENGTH,
      start: LUC2_START_ONE_BASED - 1,
      end: LUC2_END_ONE_BASED,
      sourceLength: LUC2_LENGTH,
    },
    ...overrides,
  };
}

describe("synthetic Gibson fixture arithmetic", () => {
  it("has the reported lengths and no accidental terminal homology", () => {
    expect(VECTOR_RESIDUES).toHaveLength(2445);
    expect(INSERT_RESIDUES).toHaveLength(2151);
    expect(REMOVED_LENGTH).toBe(708);
    expect(RETAINED_LENGTH).toBe(1737);
    expect(LUC2_LENGTH).toBe(1353);
    expect(PRODUCT_LENGTH).toBe(3090);
    expect(INSERT_AMPLICON_LENGTH).toBe(1433);
    expect(fixtureConflicts()).toEqual([]);
  });

  it("computes the retained backbone as the complement of 89–796", () => {
    const backbone = retainedBackbone();
    expect(backbone).toHaveLength(RETAINED_LENGTH);
    expect(backbone).toBe(
      `${VECTOR_RESIDUES.slice(REMOVED_END_ONE_BASED)}${VECTOR_RESIDUES.slice(
        0,
        REMOVED_START_ONE_BASED - 1,
      )}`,
    );
    // The removed bases are absent from the backbone, byte for byte.
    const removed = VECTOR_RESIDUES.slice(REMOVED_START_ONE_BASED - 1, REMOVED_END_ONE_BASED);
    expect(removed).toHaveLength(REMOVED_LENGTH);
    expect(backbone.includes(removed)).toBe(false);
  });

  it("amplifies the circular vector into exactly the retained backbone", () => {
    const backbone = retainedBackbone();
    expect(oracleVectorForward().tail).toBe("");
    expect(oracleVectorReverse().tail).toBe("");
    expect(oracleVectorForward().bindingStart).toBe(REMOVED_END_ONE_BASED);
    expect(oracleVectorReverse().bindingStart).toBe(
      REMOVED_START_ONE_BASED - 1 - ORACLE_BINDING_LENGTH,
    );
    expect(amplifyCircular(VECTOR_RESIDUES, oracleVectorForward(), oracleVectorReverse())).toBe(
      backbone,
    );
    expect(oracleVectorAmplicon()).toBe(backbone);
  });

  it("amplifies the insert as vector end + luc2 + vector start", () => {
    const ends = [vectorEndOverlap(), vectorStartOverlap()];
    expect(ends[0]).toBe(retainedBackbone().slice(-HOMOLOGY_LENGTH));
    expect(ends[1]).toBe(retainedBackbone().slice(0, HOMOLOGY_LENGTH));
    expect(oracleInsertForward().tail).toBe(ends[0]);
    expect(oracleInsertReverse().tail).toBe(reverseComplement(ends[1]!));
    expect(amplifyLinear(INSERT_RESIDUES, oracleInsertForward(), oracleInsertReverse())).toBe(
      `${ends[0]}${luc2Region()}${ends[1]}`,
    );
    expect(oracleInsertAmplicon()).toHaveLength(INSERT_AMPLICON_LENGTH);
  });

  it("closes the product as backbone + luc2 with 40-base junctions", () => {
    const product = oracleProduct();
    expect(product).toHaveLength(PRODUCT_LENGTH);
    expect(product.slice(0, RETAINED_LENGTH)).toBe(retainedBackbone());
    expect(product.slice(RETAINED_LENGTH)).toBe(luc2Region());
    // Junction 1's 40 shared bases are the vector amplicon's suffix and the
    // insert amplicon's prefix: the last 40 of the backbone.
    expect(product.slice(RETAINED_LENGTH - HOMOLOGY_LENGTH, RETAINED_LENGTH)).toBe(
      vectorEndOverlap(),
    );
    expect(oracleInsertAmplicon().slice(0, HOMOLOGY_LENGTH)).toBe(vectorEndOverlap());
    // Junction 2's 40 shared bases are the insert amplicon's suffix and the
    // vector amplicon's prefix: the first 40 of the backbone.
    expect(product.slice(0, HOMOLOGY_LENGTH)).toBe(vectorStartOverlap());
    expect(oracleInsertAmplicon().slice(-HOMOLOGY_LENGTH)).toBe(vectorStartOverlap());
  });
});

describe("the production vector plan against the synthetic oracle", () => {
  it("plans 89–796 as a replace-region PCR preparation over the kept complement", () => {
    const outcome = planVector(vectorRequest());
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.part.residues).toBe(retainedBackbone());
    expect(outcome.part.length).toBe(RETAINED_LENGTH);
    expect(outcome.part.topology).toBe("linear");
    expect(outcome.part.origin).toBe(REMOVED_END_ONE_BASED);
    expect(outcome.facts?.requiresPcr).toBe(true);
    expect(outcome.facts?.removed).toEqual(REMOVED_SPAN);
    expect(outcome.facts?.retainedLength).toBe(RETAINED_LENGTH);
    expect(outcome.facts?.junction?.position).toBe(REMOVED_END_ONE_BASED);
    expect(outcome.facts?.junction?.kind).toBe("region");
    if (outcome.facts === undefined) return;
    const sentence = describeVectorPreparation(outcome.facts)
      .replaceAll(",", "")
      .replaceAll(/\s+/gu, " ");
    expect(sentence).toContain("Replace 89-796 (708 bp)");
    expect(sentence).toContain("keep 797-2445 + 1-88 (1737 bp)");
    expect(sentence).toContain(`open at ${String(REMOVED_END_ONE_BASED + 1)}`);
  });

  it("requires the vector amplicon to be the planned residues", () => {
    const plan = planAssembly(vectorRequest(), [templateRow()], {
      residues: oracleVectorAmplicon(),
      length: RETAINED_LENGTH,
      start: REMOVED_END_ONE_BASED,
      end: REMOVED_END_ONE_BASED,
      sourceLength: RETAINED_LENGTH,
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(requireVectorAmplicon(plan.plan)).toBeNull();
    expect(plan.plan.vector?.residues).toBe(retainedBackbone());
    expect(plan.plan.fragments[0]?.residues).toBe(oracleInsertAmplicon());
  });

  it("refuses a missing vector PCR product by name", () => {
    const plan = planAssembly(vectorRequest(), [templateRow()], null);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const refused = requireVectorAmplicon(plan.plan);
    expect(refused?.code).toBe("assembly.wizard.vector-pcr-identity");
    expect(refused?.message).toContain("1737 bp kept");
  });
});

describe("the science result against the synthetic oracle", () => {
  it("designs the insert pair with the vector's exact 40-base ends as tails", async () => {
    const designed = await designOverlappingPrimers(
      assemblyScienceEngine(),
      [
        { key: "vector", name: VECTOR_NAME, residues: retainedBackbone(), topology: "linear" },
        { key: "row-1", name: "luc2 insert", residues: luc2Region(), topology: "linear" },
      ],
      { targetTmCelsius: 60, overlapMode: "fixed40" },
    );
    expect(designed.ok).toBe(true);
    if (!designed.ok) return;
    // The wizard keeps the insert pair (index 1); the science also designs a
    // pair for the vector draft (index 0), which the wizard replaces with its
    // extension-free `designVectorPrimers` pair.
    expect(designed.pairs).toHaveLength(2);
    const insertPair = designed.pairs[1];
    if (insertPair === undefined) throw new Error("no insert pair");
    const { forward: insertForward, reverse: insertReverse } = insertPair;
    expect(insertForward.tail).toBe(vectorEndOverlap());
    expect(insertReverse.tail).toBe(reverseComplement(vectorStartOverlap()));
    // The science chooses the annealing length from the Tm target; the
    // coordinates, not that length, are the independent contract.
    const forwardBinding = insertForward.sequence.slice(insertForward.tail.length);
    const reverseBinding = insertReverse.sequence.slice(insertReverse.tail.length);
    expect(forwardBinding.length).toBeGreaterThanOrEqual(18);
    expect(reverseBinding.length).toBeGreaterThanOrEqual(18);
    expect(luc2Region().startsWith(forwardBinding)).toBe(true);
    expect(luc2Region().endsWith(reverseComplement(reverseBinding))).toBe(true);
    expect(insertForward.bindingStart).toBe(0);
    expect(insertForward.bindingEnd).toBe(forwardBinding.length);
    expect(insertReverse.bindingStart).toBe(LUC2_LENGTH - reverseBinding.length);
    expect(insertReverse.bindingEnd).toBe(LUC2_LENGTH);

    const amplified = await amplifyWithPrimers(
      assemblyScienceEngine(),
      { key: "row-1", name: "luc2 insert", residues: luc2Region(), topology: "linear" },
      { forward: insertForward.sequence, reverse: insertReverse.sequence },
      false,
    );
    expect(amplified.ok).toBe(true);
    if (!amplified.ok) return;
    expect(amplified.residues).toBe(oracleInsertAmplicon());
    expect(amplified.length).toBe(INSERT_AMPLICON_LENGTH);
  });

  it("assembles the two amplicons into the expected 3,090 bp circle", async () => {
    const outcome = await runAssembly(
      assemblyScienceEngine(),
      "gibson",
      [
        { key: "vector", name: VECTOR_NAME, residues: retainedBackbone(), topology: "linear" },
        {
          key: "row-1",
          name: "luc2 insert",
          residues: oracleInsertAmplicon(),
          topology: "linear",
        },
      ],
      { overlap: 20, circular: true },
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.products).toHaveLength(1);
    const product = outcome.products[0]!;
    expect(product.length).toBe(PRODUCT_LENGTH);
    expect(product.topology).toBe("circular");
    expect(product.residues).toBe(oracleProduct());
    expect(product.composition).toEqual([
      { part: 0, name: VECTOR_NAME, orientation: "+" },
      { part: 1, name: "luc2 insert", orientation: "+" },
    ]);
  });

  it("refuses a 15-base overlap instead of inventing a junction", async () => {
    const scenario = shortOverlapScenario();
    const outcome = await runAssembly(
      assemblyScienceEngine(),
      "gibson",
      [
        { key: "vector", name: "short vector", residues: scenario.vector, topology: "linear" },
        { key: "row-1", name: "short insert", residues: scenario.insert, topology: "linear" },
      ],
      { overlap: 20, circular: true },
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.gibson-assembly.no-circular-product");
    expect(outcome.message).toContain("terminal homology of at least 20 bases");
  });
});
