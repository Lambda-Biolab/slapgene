/**
 * GX11 independent oracles: junction arithmetic, minimum policy and topology
 * (contract §9 rows 3-6).
 *
 * Every expected residue, length and junction comes from
 * `test/fixtures/gibson-gx/oracles.ts`, which never calls a production planner.
 */
import { describe, expect, it } from "vitest";

import {
  amplifyWithPrimers,
  assemblyScienceEngine,
  designOverlappingPrimers,
  resolveOverlapPolicy,
  runAssembly,
  type AssemblyFragmentDraft,
} from "../../src/renderer/src/assembly-model";
import { assemblyMinimumOf } from "../../src/renderer/src/assembly-readiness";
import { planVector } from "../../src/renderer/src/assembly-wizard-model";
import {
  CHAIN_LEFT,
  CHAIN_LINEAR_PRODUCT,
  CHAIN_RIGHT,
  DIRECT_LEFT,
  DIRECT_RIGHT,
  DIRECT_VECTOR_600,
  END_ARM,
  EXPECTED_CIRCLE_639,
  GX3_EXPECTED,
  GX4_EXPECTED,
  GX5_EXPECTED,
  GX6_EXPECTED,
  INSERT_SOURCE_39,
  PCR_SOURCE_LEFT,
  PCR_SOURCE_RIGHT,
  PREPARED_INSERT_119,
  START_ARM,
  fixtureConflicts,
  legacyArmAmpliconLeft,
  legacyArmAmpliconRight,
} from "../fixtures/gibson-gx/oracles";

function draft(key: string, name: string, residues: string): AssemblyFragmentDraft {
  return { key, name, residues, topology: "linear" };
}

async function assemble(
  parts: readonly AssemblyFragmentDraft[],
  overlap: number,
  circular: boolean,
) {
  return runAssembly(assemblyScienceEngine(), "gibson", parts, { overlap, circular });
}

describe("GX11 fixture arithmetic (junctions)", () => {
  it("has no self-contradictory derived values", () => {
    expect(fixtureConflicts()).toEqual([]);
    expect(GX3_EXPECTED.circleLength).toBe(
      GX3_EXPECTED.vectorLength + GX3_EXPECTED.insertSourceLength,
    );
    expect(GX5_EXPECTED.legacyArmShared).toBe(2 * GX5_EXPECTED.requestedShared);
  });
});

describe("GX3: 600 bp direct vector + 39 bp PCR insert, 40 bp requested homology", () => {
  it("needs no vector PCR for an already-prepared linear vector", () => {
    const outcome = planVector({
      source: {
        documentId: "linear-vector",
        name: "600 bp vector",
        residues: DIRECT_VECTOR_600,
        topology: "linear",
      },
      region: "whole",
      selection: null,
      position: null,
      linearise: false,
      orientation: "+",
      linearization: "direct",
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.part.topology).toBe("linear");
    expect(outcome.part.length).toBe(600);
    expect(outcome.facts?.requiresPcr).toBe(false);
  });

  it("resolves a requested 40 bp arm without inventing a second PCR target", () => {
    expect(resolveOverlapPolicy({ overlapMode: "fixed40" })).toEqual({
      mode: "fixed",
      min: 40,
      max: 40,
      targetLength: 40,
    });
    expect(PREPARED_INSERT_119).toBe(`${END_ARM}${INSERT_SOURCE_39}${START_ARM}`);
    expect(PREPARED_INSERT_119).toHaveLength(119);
  });

  it("closes a 639 bp circle with exactly two 40 bp joins", async () => {
    const outcome = await assemble(
      [
        draft("vector", "600 bp vector", DIRECT_VECTOR_600),
        draft("insert", "39 bp insert PCR", PREPARED_INSERT_119),
      ],
      40,
      true,
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.products).toHaveLength(1);
    const product = outcome.products[0];
    expect(product).toBeDefined();
    if (product === undefined) return;
    expect(product.length).toBe(GX3_EXPECTED.circleLength);
    expect(product.topology).toBe("circular");
    expect(product.residues).toBe(EXPECTED_CIRCLE_639);
    const junctions = product.terminalJunctions ?? [];
    expect(junctions).toHaveLength(2);
    expect(junctions.map((junction) => junction.length)).toEqual([40, 40]);
    expect(junctions.map((junction) => junction.sequence)).toEqual([END_ARM, START_ARM]);
    expect(junctions.map((junction) => junction.closure)).toEqual([false, true]);
    expect(junctions.map((junction) => junction.productWindows[0]?.start)).toEqual([560, 0]);
  });
});

describe("GX4: a designed row cannot relax a direct 20 bp request to 17", () => {
  it("keeps the direct join invalid against its own 20 bp request", async () => {
    const refused = await assemble(
      [draft("left", "direct left", DIRECT_LEFT), draft("right", "direct right", DIRECT_RIGHT)],
      20,
      false,
    );
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.code).toBe("science.gibson-assembly.no-product");
    expect(refused.message).toContain("20 bases");
  });

  it("accepts the same 17 bp join when the request itself is 17", async () => {
    const accepted = await assemble(
      [draft("left", "direct left", DIRECT_LEFT), draft("right", "direct right", DIRECT_RIGHT)],
      17,
      false,
    );
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    expect(accepted.products[0]?.length).toBe(77 + 77 - GX4_EXPECTED.actualSharedBases);
  });

  it("does not lower the assembly minimum because a separate PCR row uses 15", () => {
    // ARRANGE: the direct/direct junction's explicit Advanced value is 20,
    // while a different, PCR-designed row asks for 15-25 bp.
    const choice = {
      overlapMode: "tm" as const,
      overlapWindow: { min: GX4_EXPECTED.separatePcrRowMinimum, max: 25, target: 20 },
    };
    const rows = [
      { sourceMode: "direct" as const, design: null },
      { sourceMode: "template" as const, design: { overlapLengthMin: 15 } },
    ];
    // ACT
    const minimum = assemblyMinimumOf(choice, rows, "20");
    // ASSERT: the designed row owns its own 15 bp minimum; it cannot be
    // borrowed for the direct row's join.
    expect(minimum).toEqual({ minimum: 20, source: "advanced", valid: true });
    expect(GX4_EXPECTED.passesAdvanced20).toBe(false);
    expect(GX4_EXPECTED.passesDesigned15).toBe(true);
  });
});

describe("GX5: requested shared 40 must not become a silent 80", () => {
  it("knows the v1 per-primer-arm arithmetic before testing the new contract", () => {
    expect(`${legacyArmAmpliconLeft().slice(-GX5_EXPECTED.legacyArmShared)}`).toBe(
      `${legacyArmAmpliconRight().slice(0, GX5_EXPECTED.legacyArmShared)}`,
    );
  });

  it("reports the legacy v1 80 bp junction honestly, never as a requested 40 bp shared target", async () => {
    const engine = assemblyScienceEngine();
    const designed = await designOverlappingPrimers(
      engine,
      [
        draft("pcr-left", "left PCR source", PCR_SOURCE_LEFT),
        draft("pcr-right", "right PCR source", PCR_SOURCE_RIGHT),
      ],
      { targetTmCelsius: 60, overlapMode: "fixed40", circularAssembly: true },
    );
    // A named design refusal is an allowed outcome under the migration gate,
    // but one that hides a 40 bp request behind an 80 bp junction is not.
    expect(designed.ok, "the fixture must reach the junction-allocation path").toBe(true);
    if (!designed.ok) return;
    expect(designed.pairs).toHaveLength(2);

    const leftAmplified = await amplifyWithPrimers(
      engine,
      draft("pcr-left", "left PCR source", PCR_SOURCE_LEFT),
      {
        forward: designed.pairs[0]!.forward.sequence,
        reverse: designed.pairs[0]!.reverse.sequence,
      },
      false,
    );
    const rightAmplified = await amplifyWithPrimers(
      engine,
      draft("pcr-right", "right PCR source", PCR_SOURCE_RIGHT),
      {
        forward: designed.pairs[1]!.forward.sequence,
        reverse: designed.pairs[1]!.reverse.sequence,
      },
      false,
    );
    expect(leftAmplified.ok).toBe(true);
    expect(rightAmplified.ok).toBe(true);
    if (!leftAmplified.ok || !rightAmplified.ok) return;

    const outcome = await assemble(
      [
        draft("prepared-left", "left PCR product", leftAmplified.residues),
        draft("prepared-right", "right PCR product", rightAmplified.residues),
      ],
      40,
      true,
    );
    if (!outcome.ok) {
      // A named infeasibility must say why; it may not be a generic "no product"
      // that stands in for an unallocated requested junction.
      expect(outcome.code).toMatch(/overlap|junction|homology/u);
      return;
    }
    const junctions = outcome.products[0]?.terminalJunctions ?? [];
    expect(junctions.length).toBeGreaterThan(0);
    for (const junction of junctions) {
      // The call requests the legacy `fixed40` mode, which adds 40 bases to
      // each primer. The real shared junction is therefore 80. Honest science
      // publishes the achieved value; the defect would be reporting that 80
      // as though a 40 bp shared junction had been requested and delivered.
      expect(junction.length).toBe(GX5_EXPECTED.legacyArmShared);
      expect(junction.length).not.toBe(GX5_EXPECTED.requestedShared);
    }
  });
});

describe("GX6: one verified join is a linear chain, not a circular claim", () => {
  it("keeps the open chain linear with one 40 bp internal join", async () => {
    const outcome = await assemble(
      [draft("chain-left", "left", CHAIN_LEFT), draft("chain-right", "right", CHAIN_RIGHT)],
      40,
      false,
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.products).toHaveLength(1);
    const product = outcome.products[0];
    expect(product).toBeDefined();
    if (product === undefined) return;
    expect(product.topology).toBe("linear");
    expect(product.length).toBe(GX6_EXPECTED.linearLength);
    expect(product.residues).toBe(CHAIN_LINEAR_PRODUCT);
    const junctions = product.terminalJunctions ?? [];
    expect(junctions).toHaveLength(GX6_EXPECTED.linearJunctionCount);
    expect(junctions[0]?.length).toBe(GX6_EXPECTED.chainSharedBases);
    expect(junctions[0]?.closure).toBe(false);
    expect(junctions.some((junction) => junction.closure)).toBe(false);
  });

  it("refuses a circular claim when no closing join is verified", async () => {
    const outcome = await assemble(
      [draft("chain-left", "left", CHAIN_LEFT), draft("chain-right", "right", CHAIN_RIGHT)],
      40,
      true,
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe(GX6_EXPECTED.circularRequestRefusalCode);
  });
});
