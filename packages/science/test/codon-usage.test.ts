/**
 * R5d codon-usage scoring and protein recoding.
 *
 * The codon table is always a request parameter. The package ships only the
 * uniform table; Kazusa-derived TSVs are intentionally absent (the licensing
 * escalation matches the REBASE decision).
 */
import type { ScienceRequest, ScienceSequenceInput, ScienceResult } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  codonUsageGroups,
  createSlapGeneScienceEngine,
  documentCodonTable,
  UNIFORM_CODON_USAGE,
  type CodonOptimisationOutput,
  type CodonUsageOutput,
  type CodonUsageTableParameter,
} from "../src/index.js";

const ENGINE = createSlapGeneScienceEngine();

const SYNTHETIC_TABLE: CodonUsageTableParameter = {
  name: "synthetic",
  fractions: {
    ATG: 1,
    GCT: 0.7,
    GCC: 0.2,
    GCA: 0.1,
    GCG: 0,
    GGT: 0.4,
    GGC: 0.3,
    GGA: 0.2,
    GGG: 0.1,
    TAA: 0.6,
    TAG: 0.3,
    TGA: 0.1,
  },
};

const ALT_TABLE: CodonUsageTableParameter = {
  name: "synthetic-alt",
  fractions: {
    ATG: 1,
    GCC: 0.5,
    GCT: 0.3,
    GCA: 0.2,
    GCG: 0,
    TAA: 0.2,
    TAG: 0.3,
    TGA: 0.5,
  },
};

function dna(residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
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

function request(
  operation: string,
  parameters: Record<string, unknown>,
  inputs: readonly ScienceSequenceInput[],
): ScienceRequest {
  return {
    schemaVersion: 1,
    requestId: `${operation}-test`,
    operation,
    capabilityVersion: "1.0",
    parameters: parameters as unknown as ScienceRequest["parameters"],
    inputs,
  };
}

function caiOf(result: ScienceResult): CodonUsageOutput {
  expect(result.status).toBe("ok");
  if (result.status !== "ok") {
    throw new Error("expected an ok result");
  }
  return result.outputs[0]?.value as unknown as CodonUsageOutput;
}

function optimisedOf(result: ScienceResult): CodonOptimisationOutput {
  expect(result.status).toBe("ok");
  if (result.status !== "ok") {
    throw new Error("expected an ok result");
  }
  return result.outputs[0]?.value as unknown as CodonOptimisationOutput;
}

function failure(result: ScienceResult, code: string): readonly string[] {
  expect(result.status).toBe("error");
  if (result.status !== "error") {
    throw new Error("expected an error result");
  }
  const codes = result.diagnostics.map((entry) => entry.code);
  expect(codes).toContain(code);
  return result.diagnostics.map((entry) => entry.message);
}

describe("UNIFORM_CODON_USAGE", () => {
  it("contains all 64 standard codons with equal fractions per residue", () => {
    expect(Object.keys(UNIFORM_CODON_USAGE.fractions)).toHaveLength(64);
    expect(UNIFORM_CODON_USAGE.fractions["ATG"]).toBe(1);
    expect(UNIFORM_CODON_USAGE.fractions["GCT"]).toBe(0.25);
    expect(UNIFORM_CODON_USAGE.fractions["GGT"]).toBe(0.25);
    expect(UNIFORM_CODON_USAGE.fractions["TAA"]).toBeCloseTo(1 / 3, 15);
  });
});

describe("codonUsageGroups", () => {
  it("groups synonymous codons by residue with counts and per-residue fractions", () => {
    const groups = codonUsageGroups("ATGGCCGCATAA");
    expect(groups.map((group) => group.residue)).toEqual(["M", "A", "*"]);
    const alanine = groups.find((group) => group.residue === "A");
    expect(alanine?.total).toBe(2);
    expect(alanine?.codons.map((entry) => entry.codon)).toEqual(["GCT", "GCC", "GCA", "GCG"]);
    expect(alanine?.codons.map((entry) => entry.count)).toEqual([0, 1, 1, 0]);
    expect(alanine?.codons.map((entry) => entry.frequency)).toEqual([0, 0.5, 0.5, 0]);
    expect(groups.find((group) => group.residue === "M")?.codons).toEqual([
      { codon: "ATG", count: 1, frequency: 1 },
    ]);
  });

  it("lists the three stop codons together", () => {
    const stop = codonUsageGroups("TAA").find((group) => group.residue === "*");
    expect(stop?.codons.map((entry) => entry.codon)).toEqual(["TAA", "TAG", "TGA"]);
    expect(stop?.codons.map((entry) => entry.count)).toEqual([1, 0, 0]);
  });

  it("omits residues the sequence does not contain", () => {
    expect(codonUsageGroups("ATGGCCGCATAA").some((group) => group.residue === "W")).toBe(false);
  });
});

describe("documentCodonTable", () => {
  it("normalises observed groups and keeps uniform fractions elsewhere", () => {
    const table = documentCodonTable(codonUsageGroups("ATGGCCGCATAA"));
    expect(table.name).toBe("document");
    expect(table.fractions["GCC"]).toBe(0.5);
    expect(table.fractions["GCA"]).toBe(0.5);
    expect(table.fractions["GCT"]).toBe(0);
    expect(table.fractions["ATG"]).toBe(1);
    // Tryptophan is absent from the probe, so the shipped uniform value stays.
    expect(table.fractions["TGG"]).toBe(1);
  });
});

describe("codon-usage", () => {
  it("scores a coding sequence against the supplied uniform table", async () => {
    const output = caiOf(
      await ENGINE.run(
        request("codon-usage", { table: UNIFORM_CODON_USAGE }, [dna("ATGGCTGGTTAA")]),
      ),
    );

    expect(output.cai).toBe(1);
  });

  it("scores non-preferred codons below one with a synthetic table", async () => {
    const output = caiOf(
      await ENGINE.run(request("codon-usage", { table: SYNTHETIC_TABLE }, [dna("ATGGCCGGGTAA")])),
    );

    expect(output.cai).toBeCloseTo(0.41491326668312173, 12);
  });

  it("strips one trailing stop codon before scoring", async () => {
    const output = caiOf(
      await ENGINE.run(request("codon-usage", { table: SYNTHETIC_TABLE }, [dna("ATGGCTGGTTAA")])),
    );

    expect(output.cai).toBe(1);
  });

  it("rejects an empty table by name", async () => {
    failure(
      await ENGINE.run(
        request("codon-usage", { table: { name: "empty", fractions: {} } }, [dna("ATG")]),
      ),
      "science.codon-usage.empty-table",
    );
  });

  it("rejects a table whose residue group does not sum to one", async () => {
    failure(
      await ENGINE.run(
        request("codon-usage", { table: { name: "bad", fractions: { ATG: 0.5 } } }, [dna("ATG")]),
      ),
      "science.codon-usage.table-group-sum",
    );
  });

  it("reports every ambiguous codon in the coding sequence", async () => {
    const messages = failure(
      await ENGINE.run(
        request("codon-usage", { table: UNIFORM_CODON_USAGE }, [dna("ATGGCNNNNAAA")]),
      ),
      "science.codon-usage.ambiguous-codon",
    );
    const report = messages.join(" ");
    expect(report).toContain("GCN");
    expect(report).toContain("NNN");
  });

  it("rejects a codon absent from a partial supplied table", async () => {
    failure(
      await ENGINE.run(
        request("codon-usage", { table: { name: "partial", fractions: { ATG: 1, GCT: 1 } } }, [
          dna("ATGGCTGGT"),
        ]),
      ),
      "science.codon-usage.unknown-codon",
    );
  });

  it("rejects a protein input", async () => {
    failure(
      await ENGINE.run(request("codon-usage", { table: UNIFORM_CODON_USAGE }, [protein("MAG")])),
      "science.codon-usage.unsupported-molecule",
    );
  });
});

describe("codon-optimisation", () => {
  it("recodes a short protein to the supplied table's preferred codons", async () => {
    const output = optimisedOf(
      await ENGINE.run(
        request("codon-optimisation", { table: UNIFORM_CODON_USAGE }, [protein("MAG*")]),
      ),
    );

    expect(output).toEqual({ residues: "ATGGCTGGTTAA", cai: 1 });
  });

  it("follows a synthetic table's highest-frequency codon and stop", async () => {
    const output = optimisedOf(
      await ENGINE.run(request("codon-optimisation", { table: ALT_TABLE }, [protein("MA*")])),
    );

    expect(output).toEqual({ residues: "ATGGCCTGA", cai: 1 });
  });

  it("omits a stop codon when the protein has none", async () => {
    const output = optimisedOf(
      await ENGINE.run(
        request("codon-optimisation", { table: UNIFORM_CODON_USAGE }, [protein("MAG")]),
      ),
    );

    expect(output).toEqual({ residues: "ATGGCTGGT", cai: 1 });
  });

  it("rejects every unknown residue by name", async () => {
    const messages = failure(
      await ENGINE.run(
        request("codon-optimisation", { table: UNIFORM_CODON_USAGE }, [protein("MXZU")]),
      ),
      "science.codon-optimisation.unknown-residue",
    );
    const report = messages.join(" ");
    expect(report).toContain('"X"');
    expect(report).toContain('"Z"');
    expect(report).toContain('"U"');
  });

  it("rejects a residue without codons in the supplied table", async () => {
    const messages = failure(
      await ENGINE.run(
        request("codon-optimisation", { table: { name: "partial", fractions: { ATG: 1 } } }, [
          protein("MW"),
        ]),
      ),
      "science.codon-optimisation.residue-without-codons",
    );
    expect(messages.join(" ")).toContain('"W"');
  });

  it("rejects an empty table by name", async () => {
    failure(
      await ENGINE.run(
        request("codon-optimisation", { table: { name: "empty", fractions: {} } }, [
          protein("MAG"),
        ]),
      ),
      "science.codon-usage.empty-table",
    );
  });

  it("rejects a DNA input", async () => {
    failure(
      await ENGINE.run(
        request("codon-optimisation", { table: UNIFORM_CODON_USAGE }, [dna("ATGGCT")]),
      ),
      "science.codon-optimisation.unsupported-molecule",
    );
  });
});
