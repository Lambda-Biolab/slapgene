import { PRESERVATION_FEATURES, parseRepositoryCapabilities } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  FORMAT_LIMITS,
  PLAIN_TEXT_CAPABILITIES,
  PLAIN_TEXT_EXTENSIONS,
  PLAIN_TEXT_FORMAT_ID,
  looksLikeFastaText,
  parseFasta,
  parseFastaDocuments,
  parsePlainTextSequence,
} from "../src/index.js";

const OPTIONS = { documentId: "plain-doc", revision: 0 } as const;

function codes(diagnostics: readonly { readonly code: string }[]): string[] {
  return diagnostics.map((entry) => entry.code);
}

describe("plain-text sequence reading", () => {
  it("reads wrapped residues into one linear document with no annotations", () => {
    const result = parsePlainTextSequence(
      "ACGTACGTAC\r\nACGTACGTAC\r\n  ACGTACGTAC\nACGTACGTAC\n",
      { ...OPTIONS, name: "pUC19.txt", molecule: "dna" },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const document = result.value;
    expect(document.documentId).toBe("plain-doc");
    expect(document.revision).toBe(0);
    expect(document.name).toBe("pUC19.txt");
    expect(document.molecule).toBe("dna");
    expect(document.topology).toBe("linear");
    expect(document.strandedness).toBe("double");
    expect(document.residues).toBe("ACGTACGTACACGTACGTACACGTACGTACACGTACGTAC");
    expect(document.features).toEqual([]);
    expect(document.primers).toEqual([]);
    expect(document.translations).toEqual([]);
    expect(document.editMarkers).toEqual([]);
    expect(document.methylation).toEqual({ dam: false, dcm: false, ecoki: false });
    expect(document.provenance).toEqual([]);
    expect(document.metadata["plain-text"]).toEqual({ moleculeDeclared: false });
    expect(result.diagnostics).toEqual([]);
  });

  it("uppercases lowercase residues with a diagnostic instead of refusing them", () => {
    const result = parsePlainTextSequence("acgt\nacgt", { ...OPTIONS, molecule: "dna" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.residues).toBe("ACGTACGT");
    expect(codes(result.diagnostics)).toEqual(["codec.plain-text.normalized-case"]);
  });

  it("keeps an explicit RNA or protein molecule instead of assuming DNA", () => {
    const rna = parsePlainTextSequence("acgu\nacgu", { ...OPTIONS, molecule: "rna" });
    expect(rna.ok).toBe(true);
    if (!rna.ok) return;
    expect(rna.value.molecule).toBe("rna");
    expect(rna.value.strandedness).toBe("single");

    const protein = parsePlainTextSequence("MKVW\nAAAG", { ...OPTIONS, molecule: "protein" });
    expect(protein.ok).toBe(true);
    if (!protein.ok) return;
    expect(protein.value.molecule).toBe("protein");
    expect(protein.value.strandedness).toBe("single");
    expect(protein.value.residues).toBe("MKVWAAAG");
  });
});

describe("plain-text molecule honesty", () => {
  it("refuses to choose a molecule from residues alone", () => {
    // The same residues are valid protein: "guessing DNA from letters" is not
    // evidence, so the ambiguous read is refused rather than defaulted.
    expect(parsePlainTextSequence("ACGT", { ...OPTIONS, molecule: "protein" }).ok).toBe(true);
    const result = parsePlainTextSequence("ACGT", OPTIONS);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(codes(result.diagnostics)).toEqual(["codec.plain-text.molecule-unknown"]);
    expect(result.diagnostics[0]?.message).toContain("MOLECULE:");
  });

  it("reads a molecule the file states itself", () => {
    const result = parsePlainTextSequence("MOLECULE: RNA\nACGUACGU\nACGU", OPTIONS);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.molecule).toBe("rna");
    expect(result.value.strandedness).toBe("single");
    expect(result.value.residues).toBe("ACGUACGUACGU");
    expect(result.value.metadata["plain-text"]).toEqual({ moleculeDeclared: true });
  });

  it("accepts the declaration after blank lines and with either separator", () => {
    const result = parsePlainTextSequence("\n\nmolecule=dna\nACGT\n", OPTIONS);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.molecule).toBe("dna");
    expect(result.value.residues).toBe("ACGT");
  });

  it("refuses a declaration that contradicts the caller", () => {
    const result = parsePlainTextSequence("MOLECULE: DNA\nMKVW", {
      ...OPTIONS,
      molecule: "protein",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(codes(result.diagnostics)).toEqual(["codec.plain-text.molecule-mismatch"]);
  });

  it("refuses an unknown declaration token instead of ignoring it", () => {
    const result = parsePlainTextSequence("MOLECULE: plasmid\nACGT", OPTIONS);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(codes(result.diagnostics)).toEqual(["codec.plain-text.invalid-header"]);
  });

  it("refuses a declaration that is not the first non-blank line", () => {
    const firstLine = parsePlainTextSequence("ACGT\nMOLECULE: DNA", OPTIONS);
    expect(firstLine.ok).toBe(false);
    if (firstLine.ok) return;
    expect(codes(firstLine.diagnostics)).toEqual(["codec.plain-text.misplaced-header"]);

    const repeated = parsePlainTextSequence("MOLECULE: DNA\nMOLECULE: DNA\nACGT", OPTIONS);
    expect(repeated.ok).toBe(false);
    if (repeated.ok) return;
    expect(codes(repeated.diagnostics)).toEqual(["codec.plain-text.misplaced-header"]);
  });
});

describe("plain-text refusals", () => {
  it("refuses an empty file, a whitespace-only file and a header-only file", () => {
    const empty = parsePlainTextSequence("", { ...OPTIONS, molecule: "dna" });
    expect(empty.ok).toBe(false);
    if (empty.ok) return;
    expect(codes(empty.diagnostics)).toEqual(["codec.plain-text.empty-file"]);

    const blank = parsePlainTextSequence(" \n\t\r\n", { ...OPTIONS, molecule: "dna" });
    expect(blank.ok).toBe(false);
    if (blank.ok) return;
    expect(codes(blank.diagnostics)).toEqual(["codec.plain-text.no-residues"]);

    const headerOnly = parsePlainTextSequence("MOLECULE: DNA\n", OPTIONS);
    expect(headerOnly.ok).toBe(false);
    if (headerOnly.ok) return;
    expect(codes(headerOnly.diagnostics)).toEqual(["codec.plain-text.no-residues"]);
  });

  it("refuses control bytes as binary instead of stripping them", () => {
    const result = parsePlainTextSequence("AC\u0000GT", { ...OPTIONS, molecule: "dna" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(codes(result.diagnostics)).toEqual(["codec.plain-text.binary"]);
    expect(result.diagnostics[0]?.message).toContain("U+0000");
  });

  it("refuses residues outside the requested IUPAC alphabet", () => {
    const digits = parsePlainTextSequence("ACGT123", { ...OPTIONS, molecule: "dna" });
    expect(digits.ok).toBe(false);
    if (digits.ok) return;
    expect(codes(digits.diagnostics)).toEqual(["codec.plain-text.invalid-residues"]);
    expect(digits.diagnostics[0]?.message).toContain('"1"');

    // Plain text has no comment syntax; a comment line is refused, not skipped.
    const comment = parsePlainTextSequence("; pUC19\nACGT", { ...OPTIONS, molecule: "dna" });
    expect(comment.ok).toBe(false);
    if (comment.ok) return;
    expect(codes(comment.diagnostics)).toContain("codec.plain-text.invalid-residues");
  });

  it("refuses non-ASCII characters instead of case-folding them into residues", () => {
    // Unicode uppercasing can expand or remap a character: "ß" becomes "SS"
    // and "ſ" becomes "S", either of which would silently invent residues.
    const expanded = parsePlainTextSequence("ß", { ...OPTIONS, molecule: "dna" });
    expect(expanded.ok).toBe(false);
    if (expanded.ok) return;
    expect(codes(expanded.diagnostics)).toEqual(["codec.plain-text.invalid-residues"]);
    expect(expanded.diagnostics[0]?.message).toContain("ß");

    const remapped = parsePlainTextSequence("ACGTſ", { ...OPTIONS, molecule: "dna" });
    expect(remapped.ok).toBe(false);
    if (remapped.ok) return;
    expect(codes(remapped.diagnostics)).toEqual(["codec.plain-text.invalid-residues"]);
    expect(remapped.diagnostics[0]?.message).toContain("ſ");
  });

  it("refuses prototype-named molecule declarations instead of crashing", () => {
    for (const token of ["constructor", "toString", "__proto__"]) {
      const result = parsePlainTextSequence(`MOLECULE: ${token}\nACGT`, OPTIONS);
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(codes(result.diagnostics)).toEqual(["codec.plain-text.invalid-header"]);
    }
  });

  it("names amino-acid letters in a DNA context", () => {
    const result = parsePlainTextSequence("MELK", { ...OPTIONS, molecule: "dna" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(codes(result.diagnostics)).toEqual(["codec.plain-text.protein-in-dna"]);
  });

  it("applies the byte and residue budgets", () => {
    const oversized = parsePlainTextSequence("A".repeat(FORMAT_LIMITS.maxFileBytes + 1), {
      ...OPTIONS,
      molecule: "dna",
    });
    expect(oversized.ok).toBe(false);
    if (oversized.ok) return;
    expect(codes(oversized.diagnostics)).toEqual(["codec.plain-text.too-large"]);

    const long = parsePlainTextSequence("A".repeat(FORMAT_LIMITS.maxResidues + 1), {
      ...OPTIONS,
      molecule: "dna",
    });
    expect(long.ok).toBe(false);
    if (long.ok) return;
    expect(codes(long.diagnostics)).toEqual(["codec.plain-text.residues-too-long"]);
  });

  it("strips a byte-order mark with a warning", () => {
    const result = parsePlainTextSequence("\uFEFFACGT", { ...OPTIONS, molecule: "dna" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.residues).toBe("ACGT");
    expect(codes(result.diagnostics)).toEqual(["codec.plain-text.bom-stripped"]);
  });
});

describe("plain-text and FASTA routing", () => {
  it("recognises FASTA text from its first non-blank character", () => {
    expect(looksLikeFastaText(">record\nACGT")).toBe(true);
    expect(looksLikeFastaText("\n  \t>record\nACGT")).toBe(true);
    expect(looksLikeFastaText("\uFEFF>record\nACGT")).toBe(true);
    expect(looksLikeFastaText("ACGT\n>record")).toBe(false);
    expect(looksLikeFastaText("AC>GT")).toBe(false);
  });

  it("refuses FASTA input by name and leaves it to the FASTA reader", () => {
    const fasta = ">pUC19 pUC19 cloning vector DNA\nACGTACGT\nACGTACGT\n";
    const plain = parsePlainTextSequence(fasta, OPTIONS);
    expect(plain.ok).toBe(false);
    if (plain.ok) return;
    expect(codes(plain.diagnostics)).toEqual(["codec.plain-text.fasta-input"]);
    expect(plain.diagnostics[0]?.message).toContain("FASTA reader");

    const parsed = parseFasta(fasta, OPTIONS);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.name).toBe("pUC19");
    expect(parsed.value.molecule).toBe("dna");
  });

  it("leaves a multi-record FASTA to the multi-record inspection path", () => {
    const multi = ">one\nACGT\n>two\nTTTT\n";
    expect(parsePlainTextSequence(multi, OPTIONS).ok).toBe(false);
    expect(parseFasta(multi, OPTIONS).ok).toBe(false);
    const documents = parseFastaDocuments(multi, OPTIONS);
    expect(documents.ok).toBe(true);
    if (!documents.ok) return;
    expect(documents.value).toHaveLength(2);
  });
});

describe("plain-text format contract", () => {
  it("declares every preservation category as omitted and preserves none", () => {
    const parsed = parseRepositoryCapabilities(PLAIN_TEXT_CAPABILITIES);
    expect(parsed.ok).toBe(true);
    expect(PLAIN_TEXT_CAPABILITIES.formatId).toBe(PLAIN_TEXT_FORMAT_ID);
    expect(PLAIN_TEXT_FORMAT_ID).toBe("plain-text");
    expect(PLAIN_TEXT_CAPABILITIES.preserves).toEqual([]);
    const declared = [
      ...PLAIN_TEXT_CAPABILITIES.preserves,
      ...PLAIN_TEXT_CAPABILITIES.omissions.map((omission) => omission.feature),
    ];
    expect(new Set(declared)).toEqual(new Set(PRESERVATION_FEATURES));
    expect(declared).toHaveLength(PRESERVATION_FEATURES.length);
  });

  it("names the two plain-text extensions", () => {
    expect(PLAIN_TEXT_EXTENSIONS).toEqual([".txt", ".seq"]);
    expect(Object.isFrozen(PLAIN_TEXT_EXTENSIONS)).toBe(true);
  });
});
