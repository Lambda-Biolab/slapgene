/**
 * Primer insertion catalog and resolvers.
 *
 * These are the values the three insertion tools submit, so the assertions
 * check the exact DNA a primer will carry, the label the annotation will show
 * and every refusal that must leave Insert disabled. The short-feature block is
 * a verbatim transcription of the legacy library, kept separate from the
 * implementation so a typo in either file fails here.
 */
import { describe, expect, it } from "vitest";

import {
  codonInsertion,
  enzymeInsertion,
  findInsertionEnzyme,
  findPrimerShortFeature,
  motifAmbiguityCodes,
  normaliseUpstreamBases,
  PRIMER_SHORT_FEATURES,
  primerAminoAcids,
  primerCodonOptions,
  primerCodonTables,
  primerEnzymeOptions,
  shortFeatureInsertion,
} from "../../src/renderer/src/components/primer/primer-insertion-catalog";

/** The legacy catalog, transcribed independently of the implementation. */
const LEGACY_SHORT_FEATURES = [
  ["6xHis", "CACCATCACCATCACCAT"],
  ["FLAG", "GATTACAAGGATGACGATGACAAG"],
  ["HA", "TACCCATACGATGTTCCAGATTACGCT"],
  ["V5", "GGTAAGCCTATCCCTAACCCTCTCCTCGGTCTCGATTCTACG"],
  ["Myc", "GAACAAAAACTCATCTCAGAAGAGGATCTG"],
  ["T7 promoter", "TAATACGACTCACTATAGGG"],
  ["SP6 promoter", "ATTTAGGTGACACTATAG"],
  ["lac operator", "AATTGTGAGCGGATAACAATT"],
] as const;

describe("short-feature catalog", () => {
  it("ports all eight legacy features with their exact DNA", () => {
    expect(
      PRIMER_SHORT_FEATURES.map((feature) => [feature.name, feature.sequence] as const),
    ).toEqual(LEGACY_SHORT_FEATURES);
  });

  it("carries the legacy library as provenance for every entry", () => {
    for (const feature of PRIMER_SHORT_FEATURES) {
      expect(feature.provenance.source).toContain("legacy primer short-feature catalog");
      expect(feature.provenance.license).toBe("public-domain-fact");
      expect(feature.provenance.reference.length).toBeGreaterThan(0);
    }
  });

  it("finds a feature by name without case sensitivity", () => {
    expect(findPrimerShortFeature("t7 PROMOTER")?.sequence).toBe("TAATACGACTCACTATAGGG");
    expect(findPrimerShortFeature("unknown feature")).toBeNull();
  });
});

describe("codon options", () => {
  it("lists only the codons the selected table uses for the residue", () => {
    expect(primerCodonOptions(1, "A")).toEqual([
      { codon: "GCT", label: "Ala (GCT)" },
      { codon: "GCC", label: "Ala (GCC)" },
      { codon: "GCA", label: "Ala (GCA)" },
      { codon: "GCG", label: "Ala (GCG)" },
    ]);
    expect(primerCodonOptions(1, "M")).toEqual([{ codon: "ATG", label: "Met (ATG)" }]);
  });

  it("follows the selected genetic code rather than the standard one", () => {
    expect(primerCodonOptions(2, "W").map((option) => option.codon)).toEqual(["TGA", "TGG"]);
    expect(primerCodonOptions(1, "W").map((option) => option.codon)).toEqual(["TGG"]);
  });

  it("offers no codon for a stop, an ambiguity code or an unshipped table", () => {
    expect(primerCodonOptions(1, "*")).toEqual([]);
    expect(primerCodonOptions(1, "X")).toEqual([]);
    expect(primerCodonOptions(1, "")).toEqual([]);
    expect(primerCodonOptions(7, "A")).toEqual([]);
  });

  it("offers the standard residues with three-letter labels and no stop", () => {
    const aminoAcids = primerAminoAcids(1);
    expect(aminoAcids).toHaveLength(20);
    expect(aminoAcids.map((option) => option.residue)).not.toContain("*");
    expect(aminoAcids.find((option) => option.residue === "A")).toEqual({
      residue: "A",
      code: "Ala",
      name: "Alanine",
      label: "Ala (A)",
    });
    expect(primerAminoAcids(7)).toEqual([]);
  });

  it("offers the NCBI genetic codes in catalog order", () => {
    const tables = primerCodonTables();
    expect(tables[0]).toEqual({ id: 1, name: "Standard" });
    expect(tables.some((table) => table.id === 11)).toBe(true);
    expect(tables.some((table) => table.id === 7)).toBe(false);
  });
});

describe("codon insertion", () => {
  it("composes the chosen codon with the SnapGene label", () => {
    expect(codonInsertion({ tableId: 1, aminoAcid: "A", codon: "GCA" })).toEqual({
      ok: true,
      insertion: { sequence: "GCA", kind: "codon", label: "Ala (GCA)" },
    });
  });

  it("reverse-complements the codon when the caller asks for it", () => {
    expect(
      codonInsertion({ tableId: 1, aminoAcid: "A", codon: "GCA", reverseComplemented: true }),
    ).toEqual({
      ok: true,
      insertion: {
        sequence: "TGC",
        kind: "codon",
        label: "Ala (GCA) · reverse complement",
      },
    });
  });

  it("refuses a stop, a foreign codon and an unshipped table", () => {
    const stop = codonInsertion({ tableId: 1, aminoAcid: "*", codon: "TAA" });
    const foreign = codonInsertion({ tableId: 1, aminoAcid: "A", codon: "TGA" });
    const unshipped = codonInsertion({ tableId: 7, aminoAcid: "A", codon: "GCT" });
    const empty = codonInsertion({ tableId: 1, aminoAcid: "", codon: "" });

    expect(stop.ok).toBe(false);
    expect(foreign.ok).toBe(false);
    expect(unshipped.ok).toBe(false);
    expect(empty.ok).toBe(false);
    if (unshipped.ok) throw new Error("expected a refusal for an unshipped table");
    expect(unshipped.code).toBe("primer-insertion.unknown-codon-table");
  });
});

describe("enzyme catalog helpers", () => {
  it("finds an enzyme by name without case sensitivity", () => {
    expect(findInsertionEnzyme("ecori")?.site).toBe("GAATTC");
    expect(findInsertionEnzyme("")).toBeNull();
    expect(findInsertionEnzyme("not an enzyme")).toBeNull();
  });

  it("builds searchable rows that show the recognition site", () => {
    const row = primerEnzymeOptions().find((option) => option.value === "EcoRI");
    expect(row).toEqual({ value: "EcoRI", label: "EcoRI", description: "GAATTC" });
  });
});

describe("enzyme insertion", () => {
  it("names the motif alone when no flank is added", () => {
    expect(enzymeInsertion({ enzyme: "EcoRI" })).toEqual({
      ok: true,
      insertion: {
        sequence: "GAATTC",
        kind: "restriction-site",
        label: "EcoRI",
        recognition: { start: 0, end: 6 },
      },
    });
  });

  it("prepends the upstream bases to the catalog recognition sequence", () => {
    expect(enzymeInsertion({ enzyme: "EcoRI", upstreamBases: "CAGTCA" })).toEqual({
      ok: true,
      insertion: {
        sequence: "CAGTCAGAATTC",
        kind: "restriction-site",
        label: "EcoRI",
        recognition: { start: 6, end: 12 },
        flank: { start: 0, end: 6 },
      },
    });
  });

  it("keeps the motif and flank spans on exactly the bases they name", () => {
    const resolution = enzymeInsertion({ enzyme: "EcoRI", upstreamBases: "TTGACC" });
    expect(resolution.ok).toBe(true);
    if (!resolution.ok) throw new Error("expected EcoRI to resolve");
    const { insertion } = resolution;
    expect(insertion.sequence).toBe("TTGACCGAATTC");
    expect(insertion.flank).toEqual({ start: 0, end: 6 });
    expect(insertion.recognition).toEqual({ start: 6, end: 12 });
    const flank = insertion.flank ?? { start: 0, end: 0 };
    const recognition = insertion.recognition ?? { start: 0, end: 0 };
    expect(insertion.sequence.slice(flank.start, flank.end)).toBe("TTGACC");
    expect(insertion.sequence.slice(recognition.start, recognition.end)).toBe("GAATTC");
  });

  it("recomposes the insertion when the flank length changes", () => {
    const resolution = enzymeInsertion({ enzyme: "EcoRI", upstreamBases: "acg" });
    expect(resolution.ok).toBe(true);
    if (!resolution.ok) throw new Error("expected EcoRI to resolve");
    expect(resolution.insertion.sequence).toBe("ACGGAATTC");
    expect(resolution.insertion.flank).toEqual({ start: 0, end: 3 });
    expect(resolution.insertion.recognition).toEqual({ start: 3, end: 9 });
  });

  it("flips the site and its upstream bases together", () => {
    expect(
      enzymeInsertion({ enzyme: "EcoRI", upstreamBases: "CAGTCA", reverseComplemented: true }),
    ).toEqual({
      ok: true,
      insertion: {
        sequence: "GAATTCTGACTG",
        kind: "restriction-site",
        label: "EcoRI · reverse complement",
        recognition: { start: 0, end: 6 },
        flank: { start: 6, end: 12 },
      },
    });
  });

  it("mirrors both spans onto the flipped bases", () => {
    const resolution = enzymeInsertion({
      enzyme: "EcoRI",
      upstreamBases: "TTGACC",
      reverseComplemented: true,
    });
    expect(resolution.ok).toBe(true);
    if (!resolution.ok) throw new Error("expected EcoRI to resolve");
    const { insertion } = resolution;
    expect(insertion.sequence).toBe("GAATTCGGTCAA");
    expect(insertion.recognition).toEqual({ start: 0, end: 6 });
    expect(insertion.flank).toEqual({ start: 6, end: 12 });
    expect(insertion.sequence.slice(0, 6)).toBe("GAATTC");
    expect(insertion.sequence.slice(6, 12)).toBe("GGTCAA");
  });

  it("keeps the catalog's IUPAC code instead of an N placeholder", () => {
    const resolution = enzymeInsertion({ enzyme: "EcoRII" });
    expect(resolution.ok).toBe(true);
    if (!resolution.ok) throw new Error("expected EcoRII to resolve");
    expect(resolution.insertion.sequence).toBe("CCWGG");
    expect(resolution.insertion.recognition).toEqual({ start: 0, end: 5 });
    expect(resolution.insertion.flank).toBeUndefined();
    expect(resolution.insertion.sequence).not.toContain("N");
  });

  it("refuses an unknown enzyme and an invalid upstream character", () => {
    const unknown = enzymeInsertion({ enzyme: "NotAnEnzyme" });
    const empty = enzymeInsertion({ enzyme: "" });
    const upstream = enzymeInsertion({ enzyme: "EcoRI", upstreamBases: "CAGTN" });

    expect(unknown.ok).toBe(false);
    expect(empty.ok).toBe(false);
    expect(upstream.ok).toBe(false);
    if (upstream.ok) throw new Error("expected the upstream bases to be refused");
    expect(upstream.code).toBe("primer-insertion.invalid-upstream");
  });
});

describe("motif ambiguity", () => {
  it("reports no ambiguity for a concrete catalog site", () => {
    expect(motifAmbiguityCodes("GAATTC")).toEqual([]);
  });

  it("reports each distinct ambiguity code a catalog site publishes", () => {
    expect(motifAmbiguityCodes("CCWGG")).toEqual(["W"]);
    expect(motifAmbiguityCodes("RYWNN")).toEqual(["R", "Y", "W", "N"]);
    expect(motifAmbiguityCodes("ccwgg")).toEqual(["W"]);
  });

  it("never rewrites the ambiguous motif it warns about", () => {
    const resolution = enzymeInsertion({ enzyme: "EcoRII", upstreamBases: "TTGACC" });
    expect(resolution.ok).toBe(true);
    if (!resolution.ok) throw new Error("expected EcoRII to resolve");
    expect(resolution.insertion.sequence).toBe("TTGACCCCWGG");
    expect(motifAmbiguityCodes("CCWGG")).not.toHaveLength(0);
  });
});

describe("upstream bases", () => {
  it("drops whitespace and uppercases the field", () => {
    expect(normaliseUpstreamBases(" cagt cag ")).toEqual({ ok: true, value: "CAGTCAG" });
    expect(normaliseUpstreamBases("")).toEqual({ ok: true, value: "" });
  });

  it("accepts concrete ACGT only", () => {
    const ambiguous = normaliseUpstreamBases("CAGTN");
    expect(ambiguous.ok).toBe(false);
    if (ambiguous.ok) throw new Error("expected N to be refused");
    expect(ambiguous.message).toContain('"N"');
  });
});

describe("short-feature insertion", () => {
  it("inserts the catalog DNA with the feature label", () => {
    expect(shortFeatureInsertion({ feature: "6xHis" })).toEqual({
      ok: true,
      insertion: {
        sequence: "CACCATCACCATCACCAT",
        kind: "short-feature",
        label: "6xHis",
      },
    });
  });

  it("reverse-complements the whole feature", () => {
    expect(shortFeatureInsertion({ feature: "6xHis", reverseComplemented: true })).toEqual({
      ok: true,
      insertion: {
        sequence: "ATGGTGATGGTGATGGTG",
        kind: "short-feature",
        label: "6xHis · reverse complement",
      },
    });
  });

  it("refuses an unknown feature", () => {
    const resolution = shortFeatureInsertion({ feature: "NotAFeature" });
    expect(resolution.ok).toBe(false);
    if (resolution.ok) throw new Error("expected an unknown feature to be refused");
    expect(resolution.code).toBe("primer-insertion.unknown-feature");
  });
});
