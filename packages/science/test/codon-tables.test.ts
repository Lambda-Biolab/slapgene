/**
 * Complete NCBI genetic-code coverage for translation and ORF finding.
 *
 * The 64-codon maps, start sets and stop sets are derived from NCBI's genetic
 * code page and cross-checked offline against Biopython 1.87. These unit tests
 * bind the shipped registry, the two handlers and the table-1/table-2 legacy
 * behaviour.
 */
import type { ScienceRequest, ScienceResult, ScienceSequenceInput } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  aminoAcidFor,
  codonTableById,
  createSlapGeneScienceEngine,
  SUPPORTED_CODON_TABLE_IDS,
  SUPPORTED_CODON_TABLES,
  UNASSIGNED_CODON_TABLE_IDS,
} from "../src/index.js";

const ENGINE = createSlapGeneScienceEngine();

const NCBI_IDS = [
  1, 2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 14, 15, 16, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32,
  33,
];

const BASES = ["T", "C", "A", "G"];
const ALL_CODONS = BASES.flatMap((first) =>
  BASES.flatMap((second) => BASES.map((third) => `${first}${second}${third}`)),
);

function dna(residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    residues,
  };
}

function request(
  operation: string,
  parameters: Record<string, unknown>,
  residues: string,
): ScienceRequest {
  return {
    schemaVersion: 1,
    requestId: `${operation}-test`,
    operation,
    capabilityVersion: "1.0",
    parameters: parameters as unknown as ScienceRequest["parameters"],
    inputs: [dna(residues)],
  };
}

/**
 * A registered table, or a failure naming the missing id. Looking the table up
 * once keeps the assertions below free of optional chains.
 */
function requiredTable(id: number) {
  const table = codonTableById(id);
  if (table === undefined) {
    throw new Error(`genetic code ${String(id)} is not registered`);
  }
  return table;
}

function errorMessages(result: ScienceResult): readonly string[] {
  expect(result.status).toBe("error");
  if (result.status !== "error") {
    throw new Error("expected an error result");
  }
  return result.diagnostics.map((entry) => entry.message);
}

describe("NCBI genetic-code registry", () => {
  it("ships exactly the ids NCBI defines in the 1-33 contract range", () => {
    expect([...SUPPORTED_CODON_TABLE_IDS]).toEqual(NCBI_IDS);
    for (const gap of UNASSIGNED_CODON_TABLE_IDS) {
      expect(SUPPORTED_CODON_TABLE_IDS).not.toContain(gap);
      expect(codonTableById(gap)).toBeUndefined();
    }
    expect(
      [...SUPPORTED_CODON_TABLE_IDS, ...UNASSIGNED_CODON_TABLE_IDS].sort((a, b) => a - b),
    ).toEqual(Array.from({ length: 33 }, (_unused, index) => index + 1));
  });

  it("gives every table a name, a complete 64-codon map and consistent codon sets", () => {
    for (const table of SUPPORTED_CODON_TABLES) {
      expect(table.name.length).toBeGreaterThan(0);
      expect(Object.keys(table.codons).sort()).toEqual([...ALL_CODONS].sort());
      expect(table.startCodons.length).toBeGreaterThan(0);
      expect(table.stopCodons.length).toBeGreaterThan(0);
      for (const codon of [...table.startCodons, ...table.stopCodons]) {
        expect(table.codons[codon]).toBeDefined();
      }
    }
  });

  it("preserves table 1 and table 2 exactly", () => {
    const standard = requiredTable(1);
    const vertebrate = requiredTable(2);
    expect(standard.name).toBe("Standard");
    expect(standard.startCodons).toEqual(["ATG"]);
    expect(standard.stopCodons).toEqual(["TAA", "TAG", "TGA"]);
    expect(standard.resolveAmbiguousCodons).toBe(false);

    expect(vertebrate.name).toBe("Vertebrate Mitochondrial");
    expect(vertebrate.startCodons).toEqual(["ATT", "ATC", "ATA", "ATG", "GTG"]);
    expect(vertebrate.stopCodons).toEqual(["TAA", "TAG", "AGA", "AGG"]);
    expect(vertebrate.resolveAmbiguousCodons).toBe(true);
    expect(vertebrate.codons["TGA"]).toBe("W");
    expect(vertebrate.codons["ATA"]).toBe("M");
    expect(vertebrate.codons["AGA"]).toBe("*");
    expect(vertebrate.codons["AGG"]).toBe("*");
  });

  it("keeps sense residues for dual-coding stops but lists them as stops", () => {
    const karyorelict = codonTableById(27);
    expect(karyorelict?.codons["TGA"]).toBe("W");
    expect(karyorelict?.stopCodons).toContain("TGA");

    const blastocrithidia = codonTableById(31);
    expect(blastocrithidia?.codons["TAA"]).toBe("E");
    expect(blastocrithidia?.codons["TAG"]).toBe("E");
    expect(blastocrithidia?.stopCodons).toEqual(["TAA", "TAG"]);
  });
});

describe("translation and ORF table acceptance", () => {
  it("accepts every supported id and refuses every unassigned id by name", async () => {
    for (let id = 1; id <= 33; id += 1) {
      const translation = await ENGINE.run(
        request("translation", { frame: 0, codonTable: id }, "ATG"),
      );
      const orf = await ENGINE.run(
        request("orf-finding", { minAminoAcids: 1, codonTable: id, requireStart: false }, "TAA"),
      );
      if (SUPPORTED_CODON_TABLE_IDS.includes(id)) {
        expect(translation.status, `translation table ${String(id)}`).toBe("ok");
        expect(orf.status, `orf table ${String(id)}`).toBe("ok");
      } else {
        expect(UNASSIGNED_CODON_TABLE_IDS).toContain(id);
        for (const message of errorMessages(translation)) {
          expect(message).toContain(`genetic code ${String(id)}`);
          expect(message).toContain("does not define");
        }
        for (const message of errorMessages(orf)) {
          expect(message).toContain(`genetic code ${String(id)}`);
          expect(message).toContain("does not define");
        }
      }
    }
  });

  it("translates table-specific reassignments", async () => {
    const cases: readonly [number, string, string][] = [
      [4, "ATGTGATAA", "MW*"],
      [11, "ATGAAATGA", "MK*"],
      [33, "TAATGAAGAAGGTAG", "YWSK*"],
      [6, "TAATAGTGA", "QQ*"],
      [22, "TCATAG", "*L"],
    ];
    for (const [codonTable, residues, expected] of cases) {
      const result = await ENGINE.run(request("translation", { frame: 0, codonTable }, residues));
      expect(result.status, `table ${String(codonTable)}`).toBe("ok");
      if (result.status === "ok") {
        expect(result.outputs[0]?.value).toEqual({ residues: expected });
      }
    }
  });

  it("uses each table's own start codons in ORF finding", async () => {
    // GTG starts table 11 but not table 1.
    const bacterial = await ENGINE.run(
      request("orf-finding", { minAminoAcids: 2, codonTable: 11, requireStart: true }, "GTGAAATAA"),
    );
    expect(bacterial.status).toBe("ok");
    if (bacterial.status === "ok") {
      expect(bacterial.outputs[0]?.value).toEqual({ orfs: [{ start: 0, end: 9, strand: 1 }] });
    }

    const standard = await ENGINE.run(
      request("orf-finding", { minAminoAcids: 2, codonTable: 1, requireStart: true }, "GTGAAATAA"),
    );
    expect(standard.status).toBe("ok");
    if (standard.status === "ok") {
      expect(standard.outputs[0]?.value).toEqual({ orfs: [] });
    }

    // CTG starts table 33; TAA is tyrosine and TGA is tryptophan, so TAG ends it.
    const cephalodiscid = await ENGINE.run(
      request(
        "orf-finding",
        { minAminoAcids: 2, codonTable: 33, requireStart: true },
        "CTGTAATGATAG",
      ),
    );
    expect(cephalodiscid.status).toBe("ok");
    if (cephalodiscid.status === "ok") {
      expect(cephalodiscid.outputs[0]?.value).toEqual({
        orfs: [{ start: 0, end: 12, strand: 1 }],
      });
    }
  });

  it("treats a dual-coding stop as a stop for ORF finding and a residue for translation", async () => {
    const table = codonTableById(27);
    if (table === undefined) {
      throw new Error("table 27 is missing");
    }
    expect(aminoAcidFor("TGA", table)).toBe("W");
    const result = await ENGINE.run(
      request("orf-finding", { minAminoAcids: 1, codonTable: 27, requireStart: false }, "AAATGA"),
    );
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.outputs[0]?.value).toEqual({ orfs: [{ start: 0, end: 6, strand: 1 }] });
    }
  });
});

describe("ambiguous-codon rule per table", () => {
  it("keeps table 1 literal while every other table resolves like Biopython", () => {
    const table1 = codonTableById(1);
    const table2 = codonTableById(2);
    const table11 = codonTableById(11);
    const table6 = codonTableById(6);
    const table22 = codonTableById(22);
    const table27 = codonTableById(27);
    if (
      table1 === undefined ||
      table2 === undefined ||
      table11 === undefined ||
      table6 === undefined ||
      table22 === undefined ||
      table27 === undefined
    ) {
      throw new Error("expected tables are missing");
    }

    expect(aminoAcidFor("GCN", table1)).toBe("X");
    expect(aminoAcidFor("GCN", table2)).toBe("A");
    expect(aminoAcidFor("GCN", table11)).toBe("A");
    expect(aminoAcidFor("AGR", table2)).toBe("*");
    expect(aminoAcidFor("TAR", table6)).toBe("Q");
    expect(aminoAcidFor("TAR", table22)).toBe("X");
    expect(aminoAcidFor("TGR", table27)).toBe("W");
    expect(aminoAcidFor("RAC", table11)).toBe("B");
    expect(aminoAcidFor("SAA", table11)).toBe("Z");
    expect(aminoAcidFor("MTC", table11)).toBe("J");
    expect(aminoAcidFor("NNN", table11)).toBe("X");
  });

  it("keeps table 11 ambiguity resolution while its codon map equals the standard code", () => {
    const table1 = codonTableById(1);
    const table11 = codonTableById(11);
    expect(table11?.codons).toEqual(table1?.codons);
    expect(
      Object.entries(table1?.codons ?? {}).filter(
        ([codon, residue]) => table11?.codons[codon] !== residue,
      ),
    ).toEqual([]);
    expect(aminoAcidFor("GCN", table11!)).toBe("A");
    expect(aminoAcidFor("GCN", table1!)).toBe("X");
  });
});
