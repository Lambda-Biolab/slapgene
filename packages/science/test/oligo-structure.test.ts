/**
 * R5g oligo secondary-structure thermodynamics.
 *
 * The model is a clean-room implementation of published SantaLucia & Hicks
 * (2004) stacking plus Table 4 loop initiation; primer3 is only an offline
 * oracle. `tests/science/fixtures/golden/oligo-*.json` pins that oracle, and
 * these tests keep the local behaviour, the structural invariants and the named
 * rejections readable without the Python oracle.
 */
import type { ScienceRequest, ScienceSequenceInput } from "@slapgene/core";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  createSlapGeneScienceEngine,
  foldOligoHairpin,
  foldOligoHeterodimer,
  foldOligoHomodimer,
  hairpinLoopEnergy,
  OLIGO_HAIRPIN_MIN_LENGTH,
  OLIGO_STRUCTURE_MAX_LENGTH,
  SCIENCE_OPERATION_SPECS,
  verifyGoldenCorpus,
} from "../src/index.js";
import { reverseComplement } from "../src/dna.js";
import { readGoldenCorpus } from "../src/node.js";
import { at, expectValid } from "./helpers.js";

const ENGINE = createSlapGeneScienceEngine();

function dna(residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "dna",
    topology: "linear",
    strandedness: "single",
    residues,
  };
}

function protein(residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "protein",
    topology: "linear",
    strandedness: "single",
    residues,
  };
}

async function run(
  operation: string,
  inputs: readonly ScienceSequenceInput[],
): Promise<Awaited<ReturnType<typeof ENGINE.run>>> {
  const request: ScienceRequest = {
    schemaVersion: 1,
    requestId: `${operation}/test`,
    operation,
    capabilityVersion: "1.0",
    parameters: {},
    inputs,
  };
  return ENGINE.run(request);
}

describe("hairpin thermodynamics", () => {
  it("is exactly invariant under reverse complement", () => {
    for (const sequence of [
      "GGGGAAAACCCC",
      "GGGCGGGCCCGCGCCC",
      "GAATTCAAAAGAATTC",
      "GCGCGCGCGCGCGCGCGCGC",
      "GGGTAAAACCCC",
    ]) {
      expect(foldOligoHairpin(reverseComplement(sequence))).toEqual(foldOligoHairpin(sequence));
    }
  });

  it("reports the loop at the 3, 6 and longer-than-6 boundaries", () => {
    const three = foldOligoHairpin("GGGAAACCC");
    const six = foldOligoHairpin("GGGGAAAAAACCCC");
    const eight = foldOligoHairpin("GGGGAAAAAAAACCCC");
    expect(three?.loopLength).toBe(3);
    expect(three?.stemLength).toBe(3);
    expect(six?.loopLength).toBe(6);
    expect(six?.stemLength).toBe(4);
    expect(eight?.loopLength).toBe(8);
    expect(eight?.stemLength).toBe(4);
  });

  it("makes a longer perfect stem strictly more stable", () => {
    const four = foldOligoHairpin("GGGGAAAACCCC");
    const five = foldOligoHairpin("GGGGGAAAACCCCC");
    expect(four?.stemLength).toBe(4);
    expect(five?.stemLength).toBe(5);
    expect(five?.dgKcal).toBeLessThan(four?.dgKcal ?? Number.POSITIVE_INFINITY);
  });

  it("scores a mismatched stem as less stable than the perfect stem", () => {
    // The model has no mismatch parameter: an A at index 0 breaks the outer
    // pair, so the stem is one pair shorter and the structure is less stable.
    // That is the documented behaviour, not a tolerated disagreement.
    const perfect = foldOligoHairpin("GCACAAAAGTGC");
    const mismatched = foldOligoHairpin("ACACAAAAGTGC");
    expect(perfect).not.toBeNull();
    expect(mismatched).not.toBeNull();
    expect(mismatched?.stemLength).toBeLessThan(perfect?.stemLength ?? 0);
    expect(mismatched?.dgKcal).toBeGreaterThan(perfect?.dgKcal ?? Number.NEGATIVE_INFINITY);
  });

  it("uses the published Table 4 loop initiation and Eq 7 extrapolation", () => {
    expect(hairpinLoopEnergy(3)).toBe(3.5);
    expect(hairpinLoopEnergy(4)).toBe(3.5);
    expect(hairpinLoopEnergy(5)).toBe(3.3);
    expect(hairpinLoopEnergy(6)).toBe(4);
    expect(hairpinLoopEnergy(30)).toBe(6.3);
    const jacobson = (2.44 * 1.9872 * 310.15 * Math.log(31 / 30)) / 1000;
    expect(hairpinLoopEnergy(31)).toBeCloseTo(6.3 + jacobson, 12);
    // Unlisted sizes interpolate between their published neighbours.
    expect(hairpinLoopEnergy(11)).toBeGreaterThan(hairpinLoopEnergy(10));
    expect(hairpinLoopEnergy(11)).toBeLessThan(hairpinLoopEnergy(12));
  });

  it("reports no structure for poly-A and poly-T", () => {
    expect(foldOligoHairpin("A".repeat(20))).toBeNull();
    expect(foldOligoHairpin("T".repeat(20))).toBeNull();
  });
});

describe("dimer thermodynamics", () => {
  it("is invariant under reverse complement for a homodimer", () => {
    for (const sequence of ["GAATTC", "GCATGC", "GGGGCCCC", "GCGCGCGCGCGCGCGCGCGC"]) {
      expect(foldOligoHomodimer(reverseComplement(sequence))).toEqual(foldOligoHomodimer(sequence));
    }
  });

  it("makes a longer perfect dimer stem strictly more stable", () => {
    const four = foldOligoHeterodimer("GATC", "GATC");
    const six = foldOligoHeterodimer("GATCGA", "TCGATC");
    expect(four?.stemLength).toBe(4);
    expect(six?.stemLength).toBe(6);
    expect(six?.dgKcal).toBeLessThan(four?.dgKcal ?? Number.POSITIVE_INFINITY);
  });

  it("is commutative for a heterodimer by construction", async () => {
    const left = "GTAAAACGACGGCCAGT";
    const right = "CAGGAAACAGCTATGAC";
    expect(foldOligoHeterodimer(left, right)).toEqual(foldOligoHeterodimer(right, left));
    const forward = await run("oligo-heterodimer", [dna(left), dna(right)]);
    const reversed = await run("oligo-heterodimer", [dna(right), dna(left)]);
    expect(forward.status).toBe("ok");
    expect(forward).toEqual(reversed);
    const perfect = foldOligoHeterodimer("GATTACA", "TGTAATC");
    expect(perfect).toEqual(foldOligoHeterodimer("TGTAATC", "GATTACA"));
    expect(perfect?.stemLength).toBe(7);
  });

  it("reports no structure when no three-pair perfect stem exists", () => {
    expect(foldOligoHomodimer("A".repeat(20))).toBeNull();
    expect(foldOligoHomodimer("GATTACA")).toBeNull();
    expect(foldOligoHeterodimer("A".repeat(8), "A".repeat(8))).toBeNull();
  });
});

describe("oligo handlers", () => {
  it("publishes null rather than primer3's 0.0 sentinel when nothing is found", async () => {
    const result = await run("oligo-hairpin", [dna("A".repeat(20))]);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") {
      throw new Error("expected a successful result");
    }
    expect(result.outputs[0]?.value).toEqual({
      structureFound: false,
      dgKcal: null,
      tmCelsius: null,
    });
  });

  it("publishes dG only for a hairpin but both quantities for a dimer", async () => {
    const hairpin = await run("oligo-hairpin", [dna("GGGAAACCC")]);
    expect(hairpin.status).toBe("ok");
    if (hairpin.status !== "ok") {
      throw new Error("expected a successful hairpin result");
    }
    const hairpinValue = hairpin.outputs[0]?.value as {
      readonly structureFound: boolean;
      readonly dgKcal: number | null;
      readonly tmCelsius: number | null;
    };
    expect(hairpinValue.structureFound).toBe(true);
    expect(hairpinValue.dgKcal).toBeCloseTo(0.186, 3);
    expect(hairpinValue.tmCelsius).toBeNull();

    for (const [operation, inputs] of [
      ["oligo-homodimer", [dna("GAATTC")]],
      ["oligo-heterodimer", [dna("GATTACA"), dna("TGTAATC")]],
    ] as const) {
      const result = await run(operation, inputs);
      expect(result.status).toBe("ok");
      if (result.status !== "ok") {
        throw new Error(`expected a successful ${operation} result`);
      }
      const value = result.outputs[0]?.value as {
        readonly structureFound: boolean;
        readonly dgKcal: number | null;
        readonly tmCelsius: number | null;
      };
      expect(value.structureFound).toBe(true);
      expect(value.dgKcal).toEqual(expect.any(Number));
      expect(value.tmCelsius).toEqual(expect.any(Number));
    }
  });

  it("names every rejection code and points at the offending input", async () => {
    const cases: readonly {
      operation: string;
      inputs: readonly ScienceSequenceInput[];
      code: string;
      path: string;
    }[] = [
      {
        operation: "oligo-hairpin",
        inputs: [dna("GGGGAAAACCCC"), dna("GGGGAAAACCCC")],
        code: "science.oligo-hairpin.input-count",
        path: "$.inputs",
      },
      {
        operation: "oligo-homodimer",
        inputs: [dna("GAATTC"), dna("GAATTC")],
        code: "science.oligo-homodimer.input-count",
        path: "$.inputs",
      },
      {
        operation: "oligo-heterodimer",
        inputs: [dna("GATTACA")],
        code: "science.oligo-heterodimer.input-count",
        path: "$.inputs",
      },
      {
        operation: "oligo-heterodimer",
        inputs: [dna("GATTACA"), dna("TGTAATC"), dna("TGTAATC")],
        code: "science.oligo-heterodimer.input-count",
        path: "$.inputs",
      },
      {
        operation: "oligo-hairpin",
        inputs: [protein("ACDEFG")],
        code: "science.oligo-hairpin.unsupported-molecule",
        path: "$.inputs[0].molecule",
      },
      {
        operation: "oligo-homodimer",
        inputs: [dna("")],
        code: "science.oligo-homodimer.empty-sequence",
        path: "$.inputs[0].residues",
      },
      {
        operation: "oligo-hairpin",
        inputs: [dna("GATTACN")],
        code: "science.oligo-hairpin.non-acgt-base",
        path: "$.inputs[0].residues[6]",
      },
      {
        operation: "oligo-heterodimer",
        inputs: [dna("GATTACA"), dna("TGTAAN")],
        code: "science.oligo-heterodimer.non-acgt-base",
        path: "$.inputs[1].residues[5]",
      },
      {
        operation: "oligo-hairpin",
        inputs: [dna("A".repeat(OLIGO_HAIRPIN_MIN_LENGTH - 1))],
        code: "science.oligo-hairpin.sequence-too-short",
        path: "$.inputs[0].residues",
      },
      {
        operation: "oligo-homodimer",
        inputs: [dna("AA")],
        code: "science.oligo-homodimer.sequence-too-short",
        path: "$.inputs[0].residues",
      },
      {
        operation: "oligo-heterodimer",
        inputs: [dna("GATTACA"), dna("TG")],
        code: "science.oligo-heterodimer.sequence-too-short",
        path: "$.inputs[1].residues",
      },
      {
        operation: "oligo-hairpin",
        inputs: [dna("A".repeat(OLIGO_STRUCTURE_MAX_LENGTH + 1))],
        code: "science.oligo-hairpin.sequence-too-long",
        path: "$.inputs[0].residues",
      },
    ];

    for (const entry of cases) {
      const result = await run(entry.operation, entry.inputs);
      expect(result.status, `${entry.operation} ${entry.code}`).toBe("error");
      if (result.status !== "error") {
        throw new Error("expected a rejection");
      }
      expect(result.reason).toBe("failed");
      const diagnostic = at(result.diagnostics, 0);
      expect(diagnostic.code).toBe(entry.code);
      expect(diagnostic.path).toBe(entry.path);
    }
  });
});

describe("oligo golden corpus", () => {
  it("conforms to the primer3-derived fixtures within the declared tolerances", async () => {
    const fixtures = expectValid(
      readGoldenCorpus(
        fileURLToPath(new URL("../../../tests/science/fixtures/golden", import.meta.url)),
        SCIENCE_OPERATION_SPECS,
      ),
    ).filter((fixture) =>
      ["oligo-hairpin", "oligo-homodimer", "oligo-heterodimer"].includes(fixture.operation),
    );
    expect(fixtures.map((fixture) => fixture.operation).sort()).toEqual([
      "oligo-hairpin",
      "oligo-heterodimer",
      "oligo-homodimer",
    ]);
    const report = await verifyGoldenCorpus(ENGINE, fixtures);
    expect(report.failures).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.checked).toBe(
      fixtures.reduce((total, fixture) => total + fixture.cases.length, 0),
    );
  });
});
