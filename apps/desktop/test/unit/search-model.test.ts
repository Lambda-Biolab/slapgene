import { describe, expect, it } from "vitest";
import { SCHEMA_VERSION, type MoleculeDocument, type Timestamp } from "@slapgene/core";
import {
  searchDocuments,
  toleranceBudget,
  type SearchDocumentSummary,
} from "../../src/renderer/src/search-model";

const NOW = "2026-01-01T00:00:00.000Z" as Timestamp;

function document(documentId: string, overrides: Partial<MoleculeDocument> = {}): MoleculeDocument {
  return {
    schemaVersion: SCHEMA_VERSION,
    documentId,
    revision: 0,
    name: documentId,
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    residues: "ACGTACGTACGTACGT",
    features: [],
    primers: [],
    translations: [],
    editMarkers: [],
    methylation: { dam: false, dcm: false, ecoki: false },
    metadata: {},
    provenance: [],
    ...overrides,
  };
}

function summary(documentId: string, documentModel: MoleculeDocument): SearchDocumentSummary {
  return {
    documentId,
    name: `${documentId}.dna`,
    molecule: documentModel.molecule,
    topology: documentModel.topology,
    length: documentModel.residues.length,
    featureCount: documentModel.features.length,
    primerCount: documentModel.primers.length,
    revision: documentModel.revision,
    dirty: false,
  };
}

const FEATURE = {
  id: "f1",
  name: "Shared feature",
  type: "CDS",
  strand: "forward" as const,
  location: { kind: "single" as const, segments: [{ start: 2, end: 6 }] },
  color: null,
  qualifiers: [{ key: "note", value: "searchable note" }],
  originNodeId: null,
  metadata: {},
};

const PRIMER = {
  id: "p1",
  name: "Forward primer",
  sequence: "ACGT",
  notes: "primer note",
  color: null,
  phosphorylated5Prime: false,
  dateAdded: NOW,
  metadata: {},
};

describe("search model", () => {
  it("groups feature hits by document and kind without mutating the documents", () => {
    const first = document("doc_a", { features: [FEATURE] });
    const second = document("doc_b", { features: [FEATURE], residues: "TTTTTTTT" });
    const before = JSON.stringify([first, second]);
    const result = searchDocuments(
      [summary("doc_a", first), summary("doc_b", second)],
      { document: (id) => (id === "doc_a" ? first : second) },
      "shared",
      { bothStrands: true },
    );
    expect(result.hits).toBe(2);
    expect(result.documents).toHaveLength(2);
    expect(result.documents[0]?.name).toBe("doc_a.dna");
    expect(result.documents[0]?.groups[0]).toMatchObject({
      kind: "feature",
      label: "Features",
    });
    expect(result.documents[0]?.groups[0]?.hits[0]).toMatchObject({
      title: "Shared feature",
      spans: [{ kind: "range", start: 2, end: 6 }],
    });
    expect(JSON.stringify([first, second])).toBe(before);
  });

  it("matches IUPAC motifs on both strands and returns the exact spans", () => {
    const first = document("doc_a", { residues: "AACCGGTTAACCGGTT" });
    const second = document("doc_b", { residues: "TTGGCCAATTGGCCAA" });
    const oneStrand = searchDocuments(
      [summary("doc_a", first), summary("doc_b", second)],
      { document: (id) => (id === "doc_a" ? first : second) },
      "CCGG",
      { bothStrands: false },
    );
    expect(oneStrand.hits).toBe(2);
    expect(oneStrand.documents[0]?.groups[0]?.kind).toBe("motif");
    expect(oneStrand.documents[0]?.groups[0]?.hits[0]?.spans).toEqual([
      { kind: "range", start: 2, end: 6 },
    ]);

    const both = searchDocuments([summary("doc_a", first)], { document: () => first }, "CCGG", {
      bothStrands: true,
    });
    // Forward at 2 and 10, reverse-complement occurrences at 2 and 10 as well
    // because this sequence is its own reverse-complement repeat.
    expect(both.hits).toBeGreaterThan(1);
    expect(both.documents[0]?.groups[0]?.hits.map((hit) => hit.title)).toContain(
      "Motif CCGG (reverse strand)",
    );
  });

  it("reports a closed document instead of reading a stale copy", () => {
    const open = document("doc_open", { residues: "ACGT" });
    const result = searchDocuments(
      [summary("doc_open", open), summary("doc_closed", open)],
      {
        document: (id) => {
          if (id === "doc_closed") throw new Error("workspace.closed-document");
          return open;
        },
      },
      "ACGT",
      { bothStrands: false },
    );
    expect(result.documents.map((group) => group.documentId)).toEqual(["doc_open"]);
    expect(result.notes).toContain("doc_closed.dna: the document is no longer open.");
  });

  it("reverse-complements every IUPAC code when searching both strands", () => {
    const sequence = document("doc_a", { residues: "ACGT" });
    // Independent complement table for the documented ambiguity codes. A
    // reverse-strand hit at position `start` covers `residues[start]`, so the
    // reverse hits must land on the bases the complemented query accepts.
    const reverseBases: Readonly<Record<string, string>> = {
      R: "CT",
      Y: "AG",
      S: "CG",
      W: "AT",
      K: "AC",
      M: "GT",
      B: "ACG",
      D: "ACT",
      H: "AGT",
      V: "CGT",
      N: "ACGT",
    };
    for (const [code, bases] of Object.entries(reverseBases)) {
      const result = searchDocuments(
        [summary("doc_a", sequence)],
        { document: () => sequence },
        code,
        { bothStrands: true },
      );
      const reverseStarts = (result.documents[0]?.groups[0]?.hits ?? [])
        .filter((hit) => hit.title.includes("(reverse strand)"))
        .map((hit) => hit.spans[0]?.start);
      const expected = [..."ACGT"]
        .map((base, index) => (bases.includes(base) ? index : -1))
        .filter((index) => index >= 0);
      expect(reverseStarts, code).toEqual(expected);
    }
  });

  it("searches primer text and keeps an unbound primer selectable with no span", () => {
    const first = document("doc_a", { primers: [PRIMER], residues: "TTTTTTTT" });
    const result = searchDocuments(
      [summary("doc_a", first)],
      { document: () => first },
      "primer note",
      { bothStrands: true },
    );
    expect(result.documents[0]?.groups[0]).toMatchObject({ kind: "primer" });
    // The resolver reports a primer with no stored binding convention instead of
    // guessing a sequence match, so search shows it as unrecorded, not unmapped.
    expect(result.documents[0]?.groups[0]?.hits[0]).toMatchObject({
      title: "Forward primer",
      spans: [],
      location: "not recorded",
    });
  });

  it("explains empty, no-result and protein-document states", () => {
    const first = document("doc_a", { features: [FEATURE] });
    const protein = document("protein_doc", { molecule: "protein", residues: "MKT" });
    const source = {
      document: (id: string) => (id === "doc_a" ? first : protein),
    };
    const summaries = [summary("doc_a", first), summary("protein_doc", protein)];
    const empty = searchDocuments(summaries, source, "   ", { bothStrands: true });
    expect(empty.hits).toBe(0);
    expect(empty.documents).toHaveLength(0);
    expect(empty.refusal).toBeNull();

    const none = searchDocuments(summaries, source, "absent", { bothStrands: true });
    expect(none.hits).toBe(0);
    expect(none.refusal).toBeNull();

    const proteinMotif = searchDocuments(summaries, source, "MKT", { bothStrands: true });
    expect(proteinMotif.notes.join(" ")).toContain(
      "nucleotide motif search is unavailable for protein documents",
    );
  });

  it("searches a circular motif that crosses the origin as two spans", () => {
    const circular = document("circular", {
      topology: "circular",
      residues: "ACGTTGCA",
    });
    const result = searchDocuments(
      [summary("circular", circular)],
      { document: () => circular },
      "GCAAC",
      { bothStrands: false },
    );
    const hit = result.documents[0]?.groups[0]?.hits[0];
    expect(hit?.spans).toEqual([
      { kind: "range", start: 5, end: 8 },
      { kind: "range", start: 0, end: 2 },
    ]);
  });
});

function collect(
  dna: MoleculeDocument,
  query: string,
  options: Parameters<typeof searchDocuments>[3],
) {
  return searchDocuments([summary("doc_a", dna)], { document: () => dna }, query, options);
}

function groups(result: ReturnType<typeof searchDocuments>, kind: string) {
  return result.documents.flatMap((entry) => entry.groups).filter((group) => group.kind === kind);
}

describe("search model enzyme hits", () => {
  it("reports one hit per site for an enzyme name, case-insensitively", () => {
    const dna = document("doc_a", { residues: "AAAAGAATTCTTTTGAATTCAAAA" });
    const result = collect(dna, "ecori", { bothStrands: true });
    const enzyme = groups(result, "enzyme");
    expect(enzyme).toHaveLength(1);
    expect(enzyme[0]?.label).toBe("Enzymes");
    expect(enzyme[0]?.hits.map((hit) => hit.spans[0]?.start)).toEqual([4, 14]);
    expect(enzyme[0]?.hits[0]).toMatchObject({
      title: "EcoRI",
      location: "4–10",
      spans: [{ kind: "range", start: 4, end: 10 }],
    });
    // The cut is the science site's own 0-based nick, shown 1-based, plus the
    // catalog overhang; search never recomputes either.
    expect(enzyme[0]?.hits[0]?.detail).toContain("cut at 6");
    expect(enzyme[0]?.hits[0]?.detail).toContain("5' overhang");
  });

  it("produces no enzyme group for an unknown name or an absent site", () => {
    const dna = document("doc_a", { residues: "AAAAGAATTCTTTT" });
    const unknown = collect(dna, "NotAnEnzyme", { bothStrands: true });
    expect(unknown.hits).toBe(0);
    expect(unknown.refusal).toBeNull();
    expect(groups(unknown, "enzyme")).toHaveLength(0);

    const absent = collect(dna, "HindIII", { bothStrands: true });
    expect(absent.refusal).toBeNull();
    expect(groups(absent, "enzyme")).toHaveLength(0);

    // An enzyme name that also matches a feature name reports both groups: the
    // site still comes from the catalog, never from the feature text.
    const named = document("doc_a", {
      residues: "AAAAGAATTCTTTT",
      features: [{ ...FEATURE, name: "EcoRI site" }],
    });
    const withFeature = collect(named, "EcoRI", { bothStrands: true });
    expect(groups(withFeature, "feature")).toHaveLength(1);
    expect(groups(withFeature, "enzyme")[0]?.hits).toHaveLength(1);
  });

  it("explains a named double cutter instead of silently skipping it", () => {
    const dna = document("doc_a", { residues: "GAACAAAAAATCC" });
    const result = collect(dna, "AloI", { bothStrands: true });
    expect(result.hits).toBe(0);
    expect(groups(result, "enzyme")).toHaveLength(0);
    expect(result.notes.join(" ")).toContain("AloI cuts twice");
  });

  it("folds a circular site that crosses the origin into two spans", () => {
    // GAATTC is the last base G followed by the leading AATTC on the circle.
    const circular = document("circular", {
      topology: "circular",
      residues: "AATTCAAAAAAG",
    });
    const result = collect(circular, "EcoRI", { bothStrands: true });
    const hits = groups(result, "enzyme")[0]?.hits ?? [];
    expect(hits.map((hit) => hit.spans)).toEqual([
      [
        { kind: "range", start: 11, end: 12 },
        { kind: "range", start: 0, end: 5 },
      ],
    ]);
  });
});

describe("search model translated protein hits", () => {
  it("finds a peptide in the forward frame with its span, residues, GC and frame", () => {
    const dna = document("doc_a", { residues: "ATGAAACCC" });
    const result = collect(dna, "MK", { bothStrands: true, mode: "protein" });
    const protein = groups(result, "protein");
    expect(protein).toHaveLength(1);
    expect(protein[0]?.hits).toHaveLength(1);
    expect(protein[0]?.hits[0]).toMatchObject({
      title: "Protein MK (frame +1)",
      location: "0–6",
      spans: [{ kind: "range", start: 0, end: 6 }],
    });
    expect(protein[0]?.hits[0]?.detail).toContain("MK");
    expect(protein[0]?.hits[0]?.detail).toContain("frame +1");
    expect(protein[0]?.hits[0]?.detail).toContain("GC 16.7%");
    // A nucleotide motif is not a translation query: no motif group appears.
    expect(groups(result, "motif")).toHaveLength(0);
  });

  it("reports only translated-protein hits, not feature or primer text", () => {
    const dna = document("doc_a", {
      residues: "ATGAAACCC",
      features: [{ ...FEATURE, name: "MK feature" }],
    });
    const result = collect(dna, "MK", { bothStrands: true, mode: "protein" });
    expect(result.hits).toBe(1);
    expect(groups(result, "feature")).toHaveLength(0);
    expect(groups(result, "protein")[0]?.hits).toHaveLength(1);
  });

  it("finds a reverse-strand peptide and reports the forward-strand span", () => {
    // The reverse complement of ATGAAACCC carries the peptide MK on -1.
    const dna = document("doc_a", { residues: "GGGTTTCAT" });
    const result = collect(dna, "MK", { bothStrands: true, mode: "protein" });
    const hit = groups(result, "protein")[0]?.hits[0];
    expect(hit).toMatchObject({
      title: "Protein MK (frame -1)",
      spans: [{ kind: "range", start: 3, end: 9 }],
    });

    const forwardOnly = collect(dna, "MK", { bothStrands: false, mode: "protein" });
    expect(groups(forwardOnly, "protein")).toHaveLength(0);
  });

  it("finds the expected peptide in each of the six frames", () => {
    const cases = [
      ["ATGAAACCC", false, "Protein MK (frame +1)", 0, 6],
      ["CATGAAACCC", false, "Protein MK (frame +2)", 1, 7],
      ["CCATGAAACCC", false, "Protein MK (frame +3)", 2, 8],
      ["GGGTTTCAT", true, "Protein MK (frame -1)", 3, 9],
      ["GGGTTTCATG", true, "Protein MK (frame -2)", 3, 9],
      ["GGGTTTCATGG", true, "Protein MK (frame -3)", 3, 9],
    ] as const;
    for (const [residues, bothStrands, title, start, end] of cases) {
      const dna = document("doc_a", { residues });
      const result = collect(dna, "MK", { bothStrands, mode: "protein" });
      expect(
        groups(result, "protein")
          .flatMap((group) => group.hits)
          .map((hit) => ({ title: hit.title, spans: hit.spans })),
        title,
      ).toEqual([{ title, spans: [{ kind: "range", start, end }] }]);
    }
  });

  it("reports overlapping peptide occurrences inside one frame", () => {
    // Frame +1 translates ATG GCT GCT GCT to MAAA, so AA occurs at 1 and 2.
    const dna = document("doc_a", { residues: "ATGGCTGCTGCT" });
    const result = collect(dna, "AA", { bothStrands: false, mode: "protein" });
    expect(groups(result, "protein")[0]?.hits.map((hit) => hit.spans[0])).toEqual([
      { kind: "range", start: 3, end: 9 },
      { kind: "range", start: 6, end: 12 },
    ]);
  });

  it("refuses a stop symbol or an invalid amino-acid letter by name", () => {
    const dna = document("doc_a", { residues: "ATGAAACCC" });
    const stop = collect(dna, "MK*", { bothStrands: true, mode: "protein" });
    expect(stop.hits).toBe(0);
    expect(stop.refusal?.code).toBe("search.protein.invalid-query");
    expect(stop.refusal?.message).toContain('stop symbol "*"');

    const invalid = collect(dna, "MK1", { bothStrands: true, mode: "protein" });
    expect(invalid.hits).toBe(0);
    expect(invalid.refusal?.code).toBe("search.protein.invalid-query");
    expect(invalid.refusal?.message).toContain('"1"');
  });

  it("explains that a protein document has no translation to search", () => {
    const proteinDocument = document("protein_doc", {
      molecule: "protein",
      residues: "MKT",
    });
    const result = searchDocuments(
      [summary("protein_doc", proteinDocument)],
      { document: () => proteinDocument },
      "MK",
      { bothStrands: true, mode: "protein" },
    );
    expect(result.hits).toBe(0);
    expect(result.notes.join(" ")).toContain(
      "protein_doc.dna: translated protein search applies to DNA documents",
    );
  });
});

describe("search model similar DNA hits", () => {
  it("maps the frequency to one whole-change budget and refuses an inapplicable one", () => {
    expect(toleranceBudget(25, { mode: "mismatch", everyBases: 10 })).toEqual({
      ok: true,
      budget: { mismatches: 2, indels: 0 },
    });
    expect(toleranceBudget(25, { mode: "gap", everyBases: 10 })).toEqual({
      ok: true,
      budget: { mismatches: 2, indels: 2 },
    });
    expect(toleranceBudget(9, { mode: "gap", everyBases: 10 }).ok).toBe(false);
    expect(toleranceBudget(25, { mode: "mismatch", everyBases: 4 }).ok).toBe(false);
    expect(toleranceBudget(25, { mode: "mismatch", everyBases: 31 }).ok).toBe(false);
    expect(toleranceBudget(10, { mode: "mismatch", everyBases: 5 })).toEqual({
      ok: true,
      budget: { mismatches: 2, indels: 0 },
    });
  });

  it("finds a one-mismatch hit, reports the differences and sorts by position", () => {
    const dna = document("doc_a", {
      residues: "TTTTCCCCGGGTTTTTCCCCGGGATTTT",
    });
    const result = searchDocuments([summary("doc_a", dna)], { document: () => dna }, "CCCCGGGT", {
      bothStrands: false,
      mode: "similar",
      tolerance: { mode: "mismatch", everyBases: 8 },
    });
    const hits = groups(result, "similar")[0]?.hits ?? [];
    expect(hits.map((hit) => hit.spans[0]?.start)).toEqual([4, 16]);
    expect(hits[0]?.detail).toContain("0 mismatches");
    expect(hits[1]?.detail).toContain("1 mismatch");
    expect(hits[1]?.spans).toEqual([{ kind: "range", start: 16, end: 24 }]);
  });

  it("keeps a mismatch-mode hit whose gap-aware optimal alignment would be gapped", () => {
    // The window at 4 is the query with its last two bases transposed: two
    // substitutions, the whole budget for a 10-base query at one change every
    // 5 bases. Gap scoring prefers a two-gap alignment for that window, and
    // the scan must still judge the ungapped comparison mismatch mode defines.
    const dna = document("doc_a", { residues: "GGGGACGTACGTCAGGGG" });
    const result = searchDocuments([summary("doc_a", dna)], { document: () => dna }, "ACGTACGTAC", {
      bothStrands: false,
      mode: "similar",
      tolerance: { mode: "mismatch", everyBases: 5 },
    });
    const hits = groups(result, "similar")[0]?.hits ?? [];
    expect(hits.map((hit) => hit.spans[0]?.start)).toEqual([4]);
    expect(hits[0]?.detail).toContain("2 mismatches");
    expect(hits[0]?.detail).toContain("0 gaps");
  });

  it("reports only similar-DNA hits, not feature or primer text", () => {
    const dna = document("doc_a", {
      residues: "AAAACCCCGTTT",
      features: [{ ...FEATURE, name: "CCCCG feature" }],
    });
    const result = collect(dna, "CCCCG", {
      bothStrands: false,
      mode: "similar",
      tolerance: { mode: "mismatch", everyBases: 5 },
    });
    expect(result.hits).toBe(1);
    expect(groups(result, "feature")).toHaveLength(0);
    expect(groups(result, "similar")[0]?.hits).toHaveLength(1);
  });

  it("finds an indel only when the tolerance allows a gap", () => {
    const dna = document("doc_a", { residues: "TTTTAGCTTCGAGCTAGCACCCC" });
    const query = "AGCTTCGATGCTAGCA";
    const tolerant = searchDocuments([summary("doc_a", dna)], { document: () => dna }, query, {
      bothStrands: false,
      mode: "similar",
      tolerance: { mode: "gap", everyBases: 16 },
    });
    const hit = groups(tolerant, "similar")[0]?.hits[0];
    expect(hit).toMatchObject({ location: "4–19", spans: [{ kind: "range", start: 4, end: 19 }] });
    expect(hit?.detail).toContain("1 gap");

    const mismatchesOnly = searchDocuments(
      [summary("doc_a", dna)],
      { document: () => dna },
      query,
      {
        bothStrands: false,
        mode: "similar",
        tolerance: { mode: "mismatch", everyBases: 16 },
      },
    );
    expect(groups(mismatchesOnly, "similar")).toHaveLength(0);
  });

  it("reports a reverse-strand hit in forward coordinates", () => {
    const dna = document("doc_a", { residues: "TTTTTACCCGGGGAAAA" });
    const result = searchDocuments([summary("doc_a", dna)], { document: () => dna }, "CCCCGGGT", {
      bothStrands: true,
      mode: "similar",
      tolerance: { mode: "mismatch", everyBases: 8 },
    });
    const hits = groups(result, "similar")[0]?.hits ?? [];
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      title: "Similar CCCCGGGT (reverse strand)",
      spans: [{ kind: "range", start: 5, end: 13 }],
    });
  });

  it("lists a palindromic match once when both strands carry the same site", () => {
    const dna = document("doc_a", { residues: "AAAAGAATTCAAAA" });
    const result = collect(dna, "GAATTC", {
      bothStrands: true,
      mode: "similar",
      tolerance: { mode: "mismatch", everyBases: 6 },
    });
    const hits = groups(result, "similar")[0]?.hits ?? [];
    expect(hits).toHaveLength(1);
    expect(hits[0]?.spans).toEqual([{ kind: "range", start: 4, end: 10 }]);
    expect(hits[0]?.title).toBe("Similar GAATTC");
  });

  it("does not report overlapping hits from opposite strands", () => {
    const dna = document("doc_a", { residues: "ATATATAT" });
    const result = collect(dna, "ATATA", {
      bothStrands: true,
      mode: "similar",
      tolerance: { mode: "mismatch", everyBases: 5 },
    });
    const hits = groups(result, "similar")[0]?.hits ?? [];
    expect(hits.map((hit) => hit.spans)).toEqual([[{ kind: "range", start: 0, end: 5 }]]);
  });

  it("matches IUPAC ambiguity codes at degenerate positions", () => {
    const dna = document("doc_a", { residues: "GGGCTTCAATGTAGCCC" });
    const result = searchDocuments(
      [summary("doc_a", dna)],
      { document: () => dna },
      "CTTCAWWGTAG",
      {
        bothStrands: false,
        mode: "similar",
        tolerance: { mode: "mismatch", everyBases: 11 },
      },
    );
    const hits = groups(result, "similar")[0]?.hits ?? [];
    expect(hits).toHaveLength(1);
    expect(hits[0]?.spans).toEqual([{ kind: "range", start: 3, end: 14 }]);
    expect(hits[0]?.detail).toContain("0 mismatches");
  });

  it("treats ! as an exclusion, not a wildcard", () => {
    // The guide's CTTCAWW!TAG example excludes T at the eighth position; the
    // fixture has G there, so the hit spans ten bases, not eleven.
    const dna = document("doc_a", { residues: "GGGCTTCAATGAGCCC" });
    const result = searchDocuments(
      [summary("doc_a", dna)],
      { document: () => dna },
      "CTTCAWW!TAG",
      {
        bothStrands: false,
        mode: "similar",
        tolerance: { mode: "mismatch", everyBases: 10 },
      },
    );
    const hits = groups(result, "similar")[0]?.hits ?? [];
    expect(hits).toHaveLength(1);
    expect(hits[0]?.spans).toEqual([{ kind: "range", start: 3, end: 13 }]);
    expect(hits[0]?.detail).toContain("0 mismatches");
    expect(hits[0]?.title).toBe("Similar CTTCAWW!TAG");

    // Three excluded positions cost three mismatches, over the one-change
    // budget, so the all-A tail is not a wildcard match.
    const forbidden = document("doc_a", { residues: "TTTTCCCCAAATTTT" });
    const none = collect(forbidden, "CCCC!A!A!A", {
      bothStrands: false,
      mode: "similar",
      tolerance: { mode: "mismatch", everyBases: 7 },
    });
    expect(none.refusal).toBeNull();
    expect(groups(none, "similar")).toHaveLength(0);
  });

  it("excludes a parenthesised group and refuses an exclusion that removes every base", () => {
    const dna = document("doc_a", { residues: "TTTTCCCCGTTT" });
    const grouped = collect(dna, "CCCC!(TA)", {
      bothStrands: false,
      mode: "similar",
      tolerance: { mode: "mismatch", everyBases: 5 },
    });
    const hits = groups(grouped, "similar")[0]?.hits ?? [];
    expect(hits).toHaveLength(1);
    expect(hits[0]?.spans).toEqual([{ kind: "range", start: 4, end: 9 }]);
    expect(hits[0]?.detail).toContain("0 mismatches");

    const impossible = collect(dna, "CCCC!N", {
      bothStrands: false,
      mode: "similar",
      tolerance: { mode: "mismatch", everyBases: 5 },
    });
    expect(impossible.hits).toBe(0);
    expect(impossible.refusal?.code).toBe("search.similar.invalid-query");
    expect(impossible.refusal?.message).toContain("excludes every base");
  });

  it("reports no group for an unrelated sequence and refuses a non-nucleotide query", () => {
    const dna = document("doc_a", { residues: "AAAACCCCGGGGTTTT" });
    const none = collect(dna, "TTTTGGGG", {
      bothStrands: false,
      mode: "similar",
      tolerance: { mode: "mismatch", everyBases: 8 },
    });
    expect(none.hits).toBe(0);
    expect(none.refusal).toBeNull();

    const invalid = collect(dna, "ACGTZ", {
      bothStrands: false,
      mode: "similar",
      tolerance: { mode: "mismatch", everyBases: 5 },
    });
    expect(invalid.hits).toBe(0);
    expect(invalid.refusal?.code).toBe("search.similar.invalid-query");
  });
});
