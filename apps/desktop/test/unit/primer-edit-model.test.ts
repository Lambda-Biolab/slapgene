import { isGelDocument, type MoleculeDocument, type Primer, type Timestamp } from "@slapgene/core";
import { createProjectFile, readProjectFile, writeProjectFile } from "@slapgene/formats";
import { createSlapGeneScienceEngine } from "@slapgene/science";
import { describe, expect, it } from "vitest";
import {
  PRIMER_GOLDEN_SEQUENCE,
  PRIMER_GOLDEN_TEMPLATE,
} from "../fixtures/primer-hybridization-golden";
import { assertDefined, assertOk } from "./helpers/assertions";
import {
  analysePrimerHybridization,
  analysePrimerSequence,
  buildAddPrimerOperation,
  buildAddedPrimer,
  buildRemovePrimerOperation,
  buildUpdatedPrimer,
  buildUpdatePrimerOperation,
  deriveLibraryPrimerSite,
  formatPrimerBindingReadout,
  formatPrimerExactness,
  formatPrimerLength,
  formatPrimerSiteSpan,
  formatPrimerTm,
  hybridizationPolicyLine,
  MAX_PRIMER_BASES,
  normalisePrimerColor,
  normalisePrimerName,
  normalisePrimerNotes,
  primerSelectionRange,
  primerSelectionChoice,
  primerSequenceFromSelection,
  resolveHybridizationPolicyInput,
  resolvePrimerSiteChoice,
  siteMatchesSequence,
  storedPrimerBindingSite,
  upstreamPrimerBases,
  type PrimerEditDraft,
} from "../../src/renderer/src/primer-edit-model";

const ENGINE = createSlapGeneScienceEngine();

/** R5h `gc-balanced-300-bp`, the template the R7e dialog also uses. */
const TEMPLATE =
  "GGTAATCCAGCACAATTCGCGTGTGCTGTTAAATCGTACGACCCGCACCCATTTACACGCCCCTTAGAACTTTGAGCTATCGGAGTCAGTCGCGCCCGTTTAGATGGAAGAGTGTTGGGGACCTGACTGCTGAACAGTCGTTTGATAGACGCTTGGTTCGTACCCCAAGGGTTGTATACTTACCGGAAAAGTGACGTTACTCGCCAGGTGTTTCTTCGCGCCGACTATCAGCTGAGGTGAAATCCGGCGATAAATAACTAAACCGCGGCGTGATAATGGTCCCGCGATGAAATGTGGTAG";
/** Occurs once, on the top strand, at 0-based 0-21. */
const UNIQUE_PRIMER = "GGTAATCCAGCACAATTCGCG";
/** Occurs twice on the top strand, at 0-based 147 and 192. */
const TWICE_PRIMER = "GACG";
/** Occurs nowhere on either strand. */
const ABSENT_PRIMER = "AAAAAAAAAAAAAAAAAAAA";
/** A 20-mer long enough for the 18-base hybridization policy. */
const TWICE_20MER = "GGCATCCAGTTACGTAGCTA";

function dnaDocument(
  residues: string,
  molecule: MoleculeDocument["molecule"] = "dna",
  topology: MoleculeDocument["topology"] = "linear",
): MoleculeDocument {
  return {
    schemaVersion: 1,
    documentId: "doc-primer-edit",
    revision: 0,
    name: "pPrimer",
    molecule,
    topology,
    strandedness: molecule === "protein" ? "single" : "double",
    residues,
    features: [],
    primers: [],
    translations: [],
    editMarkers: [],
    methylation: { dam: false, dcm: false, ecoki: false },
    metadata: {},
    provenance: [],
  };
}

async function analyse(
  primer: string,
  document: MoleculeDocument = dnaDocument(TEMPLATE),
): Promise<Awaited<ReturnType<typeof analysePrimerSequence>>> {
  return analysePrimerSequence(ENGINE, document, primer);
}

function storedPrimer(overrides: Partial<Primer> = {}): Primer {
  return {
    id: "primer:1",
    name: "Stored primer",
    sequence: UNIQUE_PRIMER,
    notes: "kept",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: "2026-11-01T00:00:00.000Z",
    metadata: {
      snapgene: {
        recentId: "7",
        rawXml: '<Primer name="Stored primer"/>',
        parsedName: "Stored primer",
        parsedSequence: UNIQUE_PRIMER,
        attributes: { description: "old" },
        bindingSite: { location: "0-20", boundStrand: "0" },
        bindingSites: ['<BindingSite location="0-20" boundStrand="0"/>'],
      },
    },
    ...overrides,
  };
}

function draft(overrides: Partial<PrimerEditDraft> = {}): PrimerEditDraft {
  return {
    name: "New primer",
    sequence: UNIQUE_PRIMER,
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    site: null,
    documentResidues: TEMPLATE,
    ...overrides,
  };
}

describe("primer sequence validation", () => {
  it("binds a unique top-strand site with the science span, strand, Tm and GC", async () => {
    const result = await analyse(UNIQUE_PRIMER);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.sequence).toBe(UNIQUE_PRIMER);
    expect(result.length).toBe(21);
    expect(result.sites).toHaveLength(1);
    const site = result.sites[0];
    expect(site).toBeDefined();
    if (site === undefined) return;
    expect(site.start).toBe(0);
    expect(site.end).toBe(21);
    expect(site.strand).toBe(1);
    expect(site.boundStrand).toBe("0");
    expect(site.directionLabel).toBe("forward");
    expect(site.strandLabel).toBe("top strand (+)");
    // 0-based 0-21 is displayed as the 1-based inclusive 1-21 a biologist reads.
    expect(site.spanLabel).toBe("1–21");
    // Tm and GC are the operation's values, passed through unchanged.
    expect(site.tm).toBeCloseTo(58.4, 1);
    expect(site.gcPercent).toBeCloseTo(52.4, 1);
    expect(result.tm).toBe(site.tm);
    expect(result.gcPercent).toBe(site.gcPercent);
  });

  it("maps a bottom-strand site to the reverse direction and boundStrand 1", async () => {
    const result = await analyse("TGCG");

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const site = result.sites[0];
    expect(site).toBeDefined();
    if (site === undefined) return;
    expect(site.strand).toBe(-1);
    expect(site.boundStrand).toBe("1");
    expect(site.directionLabel).toBe("reverse");
    expect(site.strandLabel).toBe("bottom strand (−)");
    expect(site.start).toBe(43);
    expect(site.end).toBe(47);
    expect(site.spanLabel).toBe("44–47");
    // The footprint is the top-strand read, so it is the primer's reverse complement.
    expect(site.footprint).toBe("CGCA");
  });

  it("records which sequence each site was found for and rejects a stale site", async () => {
    const result = await analyse(UNIQUE_PRIMER);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const site = result.sites[0];
    expect(site).toBeDefined();
    if (site === undefined) return;
    expect(site.primerSequence).toBe(UNIQUE_PRIMER);
    expect(siteMatchesSequence(site, UNIQUE_PRIMER)).toBe(true);
    expect(siteMatchesSequence(site, "TGCG")).toBe(false);
  });

  it("reports every exact site when the sequence occurs more than once", async () => {
    const result = await analyse(TWICE_PRIMER);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.sites).toHaveLength(2);
    expect(result.sites.map((site) => site.spanLabel)).toEqual(["148–151", "193–196"]);
    expect(result.sites.map((site) => site.strand)).toEqual([1, 1]);
    expect(result.gcPercent).toBeCloseTo(75, 5);
  });

  it("refuses a sequence with no exact site and states the exact-binding limit", async () => {
    const result = await analyse(ABSENT_PRIMER);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("primer-edit.no-exact-site");
    expect(result.message).toContain("exact matches only");
    expect(result.message).toContain("mismatch-tolerant binding is not implemented");
    // The user's sequence is named in the refusal, never silently trimmed.
    expect(result.message).toContain(ABSENT_PRIMER);
  });

  it("refuses an empty sequence before calling the science operation", async () => {
    const result = await analyse("   ");

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("primer-edit.empty-sequence");
  });

  it("refuses a non-DNA document", async () => {
    const result = await analyse(UNIQUE_PRIMER, dnaDocument("MKV", "protein"));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("primer-edit.not-dna");
    expect(result.message).toContain("PROTEIN");
  });

  it("surfaces the operation's own alphabet and length diagnostics", async () => {
    const alphabet = await analyse("ACGTZZ");
    expect(alphabet.ok).toBe(false);
    if (!alphabet.ok) {
      expect(alphabet.code).toBe("science.primer-binding-sites.non-dna-primer");
      expect(alphabet.message).toContain("non-DNA character");
    }

    const tooLong = await analyse("A".repeat(TEMPLATE.length + 1));
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) {
      expect(tooLong.code).toBe("science.primer-binding-sites.primer-longer-than-template");
    }
  });

  it("refuses a primer longer than the core maximum before either matcher runs", async () => {
    const overlong = "A".repeat(MAX_PRIMER_BASES + 1);
    const library = await analyse(overlong);
    expect(library.ok).toBe(false);
    if (!library.ok) {
      expect(library.code).toBe("primer-edit.primer-too-long");
      expect(library.message).toContain(String(MAX_PRIMER_BASES));
    }

    const hybridized = await analysePrimerHybridization(ENGINE, dnaDocument(TEMPLATE), overlong);
    expect(hybridized.ok).toBe(false);
    if (!hybridized.ok) {
      expect(hybridized.code).toBe("primer-edit.primer-too-long");
      expect(hybridized.message).toContain(String(MAX_PRIMER_BASES));
    }
  });

  it("keeps a circular origin-spanning site in 0-based half-open coordinates", async () => {
    const result = await analyse("GGGTTT", dnaDocument("TTTAAAGGG", "dna", "circular"));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const wrapped = result.sites.find((site) => site.start === 6);
    expect(wrapped).toBeDefined();
    if (wrapped === undefined) return;
    expect(wrapped.end).toBe(3);
    // 1-based display keeps the science convention for a wrapping span, and the
    // label names both sides of the origin instead of reading as inverted.
    expect(wrapped.spanLabel).toBe("7–9 + 1–3");
  });
});

describe("library primer derivation", () => {
  const ADDED_AT = "2026-11-13T00:00:00.000Z" as Timestamp;

  async function derivedPrinter(
    sequence: string,
    document: MoleculeDocument = dnaDocument(TEMPLATE),
  ): Promise<Primer> {
    const derived = await deriveLibraryPrimerSite(ENGINE, document, sequence);
    if (!derived.ok) throw new Error(`${derived.code}: ${derived.message}`);
    return buildAddedPrimer(
      {
        name: "Library forward",
        sequence: derived.site.primerSequence,
        notes: "from the library",
        // The v1 library record carries no colour or 5' phosphorylation, so the
        // add path supplies the same neutral values the record does.
        color: null,
        phosphorylated5Prime: false,
        site: derived.site,
        documentResidues: document.residues,
      },
      "pl-library-1",
      ADDED_AT,
    );
  }

  it("binds the only exact site in the SnapGene convention on the right strand", async () => {
    const derived = await deriveLibraryPrimerSite(ENGINE, dnaDocument(TEMPLATE), UNIQUE_PRIMER);

    expect(derived.ok).toBe(true);
    if (!derived.ok) return;
    expect(derived.site.start).toBe(0);
    expect(derived.site.end).toBe(21);
    expect(derived.site.strand).toBe(1);
    expect(derived.site.boundStrand).toBe("0");
    expect(derived.site.spanLabel).toBe("1–21");
  });

  it("maps a unique bottom-strand site to boundStrand 1", async () => {
    const derived = await deriveLibraryPrimerSite(ENGINE, dnaDocument(TEMPLATE), "TGCG");

    expect(derived.ok).toBe(true);
    if (!derived.ok) return;
    expect(derived.site.start).toBe(43);
    expect(derived.site.end).toBe(47);
    expect(derived.site.boundStrand).toBe("1");
  });

  it("refuses several exact sites with the count and points at Add Primer", async () => {
    const derived = await deriveLibraryPrimerSite(ENGINE, dnaDocument(TEMPLATE), TWICE_PRIMER);

    expect(derived.ok).toBe(false);
    if (derived.ok) return;
    expect(derived.code).toBe("primer-edit.multiple-exact-sites");
    expect(derived.message).toContain("2 exact sites");
    expect(derived.message).toContain("use Add Primer");
  });

  it("refuses no exact site with the existing named reason", async () => {
    const derived = await deriveLibraryPrimerSite(ENGINE, dnaDocument(TEMPLATE), ABSENT_PRIMER);

    expect(derived.ok).toBe(false);
    if (derived.ok) return;
    expect(derived.code).toBe("primer-edit.no-exact-site");
    expect(derived.message).toContain("mismatch-tolerant binding is not implemented");
  });

  it("carries the library record's name, sequence and notes into one add command", async () => {
    const primer = await derivedPrinter(UNIQUE_PRIMER);

    expect(primer).toMatchObject({
      id: "pl-library-1",
      name: "Library forward",
      sequence: UNIQUE_PRIMER,
      notes: "from the library",
      color: null,
      phosphorylated5Prime: false,
      dateAdded: ADDED_AT,
      metadata: { snapgene: { bindingSite: { location: "0-20", boundStrand: "0" } } },
    });
    expect(buildAddPrimerOperation(primer)).toEqual({ kind: "add-primer", primer });
  });

  it("round-trips the stored span, name and notes through the project container", async () => {
    const document = dnaDocument(TEMPLATE);
    const primer = await derivedPrinter(UNIQUE_PRIMER, document);
    const clock = { now: () => ADDED_AT };
    const created = createProjectFile(
      {
        projectId: "project-library-primer",
        documents: [{ document: { ...document, primers: [primer] } }],
      },
      clock,
    );
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error(created.diagnostics.map((entry) => entry.message).join("; "));
    const written = writeProjectFile(created.value, clock);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      throw new Error(written.diagnostics.map((entry) => entry.message).join("; "));
    }
    const read = readProjectFile(written.value);
    expect(read.ok).toBe(true);
    if (!read.ok) throw new Error(read.diagnostics.map((entry) => entry.message).join("; "));

    const reopenedRecord = read.value.documents[0];
    const reopened =
      reopenedRecord !== undefined && !isGelDocument(reopenedRecord.document)
        ? reopenedRecord.document.primers[0]
        : undefined;
    expect(reopened?.name).toBe("Library forward");
    expect(reopened?.notes).toBe("from the library");
    expect(reopened?.metadata).toEqual({
      snapgene: { bindingSite: { location: "0-20", boundStrand: "0" } },
    });
  });
});

describe("primer field validation", () => {
  it("normalises a name and refuses empty, control-character and overlong values", () => {
    expect(normalisePrimerName("  Forward  ")).toEqual({ ok: true, value: "Forward" });
    expect(normalisePrimerName("   ")).toEqual({ ok: false, message: "Enter a primer name." });
    expect(normalisePrimerName("a\nb").ok).toBe(false);
    expect(normalisePrimerName("x".repeat(1_025)).ok).toBe(false);
  });

  it("accepts a bounded description and refuses an overlong one", () => {
    expect(normalisePrimerNotes("")).toEqual({ ok: true, value: "" });
    expect(normalisePrimerNotes("x".repeat(100_000)).ok).toBe(true);
    expect(normalisePrimerNotes("x".repeat(100_001)).ok).toBe(false);
  });

  it("normalises hex colours and refuses anything else", () => {
    expect(normalisePrimerColor("#3366CC")).toEqual({ ok: true, color: "#3366cc" });
    expect(normalisePrimerColor("#abc")).toEqual({ ok: true, color: "#aabbcc" });
    expect(normalisePrimerColor("  ")).toEqual({ ok: true, color: null });
    const invalid = normalisePrimerColor("blue");
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.message).toContain("hexadecimal digits");
    expect(normalisePrimerColor("#12345").ok).toBe(false);
    expect(normalisePrimerColor("#1234567").ok).toBe(false);
  });

  it("formats length and an unavailable Tm without inventing a value", () => {
    expect(formatPrimerLength(1)).toBe("1 base");
    expect(formatPrimerLength(21)).toBe("21 bases");
    expect(formatPrimerTm(58.4)).toBe("58.4 °C");
    expect(formatPrimerTm(null)).toBe("Tm unknown");
  });
});

describe("primer command shape", () => {
  it("adds one primer with a session-minted id and the chosen binding site", async () => {
    const analysis = await analyse(UNIQUE_PRIMER);
    if (!analysis.ok) throw new Error(analysis.message);
    const site = analysis.sites[0];
    if (site === undefined) throw new Error("no site");
    const primer = buildAddedPrimer(
      draft({ site, color: "#3366cc" }),
      "primer:42",
      "2026-11-13T00:00:00.000Z",
    );

    expect(primer).toMatchObject({
      id: "primer:42",
      name: "New primer",
      sequence: UNIQUE_PRIMER,
      notes: "",
      color: "#3366cc",
      phosphorylated5Prime: false,
      dateAdded: "2026-11-13T00:00:00.000Z",
      metadata: { snapgene: { bindingSite: { location: "0-20", boundStrand: "0" } } },
    });
    expect(buildAddPrimerOperation(primer)).toEqual({ kind: "add-primer", primer });
  });

  it("writes boundStrand 1 for a bottom-strand site", async () => {
    const analysis = await analyse("TGCG");
    if (!analysis.ok) throw new Error(analysis.message);
    const site = analysis.sites[0];
    if (site === undefined) throw new Error("no site");
    const primer = buildAddedPrimer(draft({ site }), "primer:43", "2026-11-13T00:00:00.000Z");

    expect(primer.metadata).toEqual({
      snapgene: { bindingSite: { location: "43-46", boundStrand: "1" } },
    });
  });

  it("keeps the stored binding and identity on a name and colour edit", () => {
    const existing = storedPrimer();
    const updated = buildUpdatedPrimer(
      existing,
      draft({ name: "Renamed", sequence: UNIQUE_PRIMER, color: "#ff0000" }),
    );

    expect(updated.id).toBe(existing.id);
    expect(updated.name).toBe("Renamed");
    expect(updated.color).toBe("#ff0000");
    expect(updated.dateAdded).toBe(existing.dateAdded);
    expect(updated.phosphorylated5Prime).toBe(false);
    const snapgene = (updated.metadata as Record<string, Record<string, unknown>>)["snapgene"];
    expect(snapgene?.["bindingSite"]).toEqual({ location: "0-20", boundStrand: "0" });
    // The retained raw XML described the old name, so a regenerated element is honest.
    expect(snapgene?.["rawXml"]).toBeUndefined();
    expect(snapgene?.["parsedName"]).toBe("Renamed");
    expect(snapgene?.["parsedSequence"]).toBe(UNIQUE_PRIMER);
    // Unknown SnapGene attributes survive the edit.
    expect(snapgene?.["attributes"]).toEqual({ description: "old" });
  });

  it("rewrites the binding site when the sequence changes", async () => {
    const analysis = await analyse("TGCG");
    if (!analysis.ok) throw new Error(analysis.message);
    const site = analysis.sites[0];
    if (site === undefined) throw new Error("no site");
    const updated = buildUpdatedPrimer(storedPrimer(), draft({ sequence: "TGCG", site }));

    expect(updated.sequence).toBe("TGCG");
    const snapgene = (updated.metadata as Record<string, Record<string, unknown>>)["snapgene"];
    expect(snapgene?.["bindingSite"]).toEqual({ location: "43-46", boundStrand: "1" });
    expect(snapgene?.["bindingSites"]).toBeUndefined();
    expect(snapgene?.["parsedSequence"]).toBe("TGCG");
  });

  it("round-trips a tailed primer's full sequence and binding through a project", async () => {
    const document = dnaDocument(PRIMER_GOLDEN_TEMPLATE);
    const analysis = await analysePrimerHybridization(ENGINE, document, PRIMER_GOLDEN_SEQUENCE);
    assertOk(analysis);
    const site = assertDefined(analysis.sites[0], "hybridization site");
    const addedAt = "2026-11-13T00:00:00.000Z" as Timestamp;
    const primer = buildAddedPrimer(
      draft({
        name: "mEGFP Forward",
        sequence: PRIMER_GOLDEN_SEQUENCE,
        notes: "tailed",
        site,
        documentResidues: PRIMER_GOLDEN_TEMPLATE,
      }),
      "primer:tailed",
      addedAt,
    );
    const clock = { now: () => addedAt };
    const created = createProjectFile(
      {
        projectId: "project-tails",
        documents: [{ document: { ...document, primers: [primer] } }],
      },
      clock,
    );
    assertOk(created);
    const written = writeProjectFile(created.value, clock);
    assertOk(written);
    const read = readProjectFile(written.value);
    assertOk(read);

    const record = assertDefined(read.value.documents[0], "project record");
    expect(isGelDocument(record.document)).toBe(false);
    if (isGelDocument(record.document)) return;
    const reopened = assertDefined(record.document.primers[0], "project primer");
    expect(reopened.sequence).toBe(PRIMER_GOLDEN_SEQUENCE);
    expect(reopened.notes).toBe("tailed");
    expect(reopened.metadata).toEqual({
      snapgene: { bindingSite: { location: "21-39", boundStrand: "0" } },
    });
  });

  it("updates through one update-primer command and removes through one remove-primer", () => {
    const primer = storedPrimer({ name: "Renamed" });

    expect(buildUpdatePrimerOperation(primer)).toEqual({
      kind: "update-primer",
      primerId: "primer:1",
      primer,
    });
    expect(buildRemovePrimerOperation("primer:1")).toEqual({
      kind: "remove-primer",
      primerId: "primer:1",
    });
  });

  it("carries the chosen 5' phosphorylation on add and preserves it on edit", () => {
    const added = buildAddedPrimer(
      draft({ phosphorylated5Prime: true }),
      "primer:44",
      "2026-11-13T00:00:00.000Z",
    );
    expect(added.phosphorylated5Prime).toBe(true);

    const existing = storedPrimer({ phosphorylated5Prime: true });
    // The dialog seeds its checkbox from the primer, so an unchanged edit keeps
    // the stored value; unchecking it clears the flag.
    const kept = buildUpdatedPrimer(
      existing,
      draft({ name: "Renamed", phosphorylated5Prime: true }),
    );
    expect(kept.phosphorylated5Prime).toBe(true);

    const cleared = buildUpdatedPrimer(existing, draft({ phosphorylated5Prime: false }));
    expect(cleared.phosphorylated5Prime).toBe(false);
  });
});

describe("primer from the selection", () => {
  const range = (start: number, end: number) => ({ kind: "range" as const, start, end });
  const caret = (start: number) => ({ kind: "caret" as const, start, end: start });

  it("accepts exactly one contiguous range and refuses empty or multi-range selections", () => {
    expect(primerSelectionRange([range(0, 21)])).toEqual({
      ok: true,
      range: { start: 0, end: 21 },
    });

    const empty = primerSelectionRange([caret(4)]);
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.code).toBe("primer-edit.no-range-selection");

    const multi = primerSelectionRange([range(0, 21), range(40, 60)]);
    expect(multi.ok).toBe(false);
    if (!multi.ok) {
      expect(multi.code).toBe("primer-edit.multi-range-selection");
      expect(multi.message).toContain("2 ranges");
    }
  });

  it("copies the top strand and the science reverse complement for the bottom strand", () => {
    const document = dnaDocument(TEMPLATE);
    const selection = { start: 0, end: 21 };

    expect(primerSequenceFromSelection(document, selection, "top")).toEqual({
      ok: true,
      value: UNIQUE_PRIMER,
    });
    // Hand-checked: the bottom-strand primer for the 1-21 site.
    expect(primerSequenceFromSelection(document, selection, "bottom")).toEqual({
      ok: true,
      value: "CGCGAATTGTGCTGGATTACC",
    });
  });

  it("refuses a non-DNA document and a range outside the molecule", () => {
    const protein = primerSequenceFromSelection(
      dnaDocument("MKV", "protein"),
      { start: 0, end: 3 },
      "top",
    );
    expect(protein.ok).toBe(false);
    if (!protein.ok) expect(protein.message).toContain("PROTEIN");

    const outside = primerSequenceFromSelection(
      dnaDocument(TEMPLATE),
      { start: 0, end: TEMPLATE.length + 1 },
      "top",
    );
    expect(outside.ok).toBe(false);
  });
});

describe("primer selection choice", () => {
  /** Two copies of a 20-mer separated by a spacer, so the sequence is ambiguous. */
  const DUPLICATE_TEMPLATE = `${TWICE_20MER}TTTTTTTTTT${TWICE_20MER}`;

  it("carries the top-strand sequence and the selected span start", () => {
    expect(primerSelectionChoice(dnaDocument(TEMPLATE), { start: 0, end: 21 }, 1)).toEqual({
      ok: true,
      choice: { sequence: UNIQUE_PRIMER, site: { start: 0, strand: 1 } },
    });
  });

  it("carries the science reverse complement for the bottom strand", () => {
    expect(primerSelectionChoice(dnaDocument(TEMPLATE), { start: 0, end: 21 }, -1)).toEqual({
      ok: true,
      choice: { sequence: "CGCGAATTGTGCTGGATTACC", site: { start: 0, strand: -1 } },
    });
  });

  it("keeps the selected copy on a template that repeats the sequence", () => {
    // The second copy starts at 0-based 30; the choice must name that locus, not
    // the first occurrence the binding search would report.
    expect(
      primerSelectionChoice(dnaDocument(DUPLICATE_TEMPLATE), { start: 30, end: 50 }, 1),
    ).toEqual({
      ok: true,
      choice: { sequence: TWICE_20MER, site: { start: 30, strand: 1 } },
    });
  });

  it("refuses an empty or out-of-range selection by name", () => {
    const outside = primerSelectionChoice(
      dnaDocument(TEMPLATE),
      { start: 0, end: TEMPLATE.length + 1 },
      1,
    );
    expect(outside.ok).toBe(false);
    if (!outside.ok) expect(outside.message).toContain("outside the");

    const protein = primerSelectionChoice(dnaDocument("MKV", "protein"), { start: 0, end: 3 }, 1);
    expect(protein.ok).toBe(false);
    if (!protein.ok) expect(protein.message).toContain("PROTEIN");
  });
});

describe("binding-site choice resolution", () => {
  it("keeps a chosen site that is still among the candidates", async () => {
    const analysis = await analyse(TWICE_PRIMER);
    if (!analysis.ok) throw new Error(analysis.message);
    const second = analysis.sites[1];
    if (second === undefined) throw new Error("no second site");

    expect(
      resolvePrimerSiteChoice(analysis.sites, { start: second.start, strand: second.strand }),
    ).toBe(second);
  });

  it("selects a sole remaining site when the choice is absent or gone", async () => {
    const analysis = await analyse(UNIQUE_PRIMER);
    if (!analysis.ok) throw new Error(analysis.message);
    const only = analysis.sites[0];
    if (only === undefined) throw new Error("no site");

    expect(resolvePrimerSiteChoice(analysis.sites, null)).toBe(only);
    // The old choice (a different locus) no longer exists; one site is shown.
    expect(resolvePrimerSiteChoice(analysis.sites, { start: 43, strand: -1 })).toBe(only);
  });

  it("selects nothing when several sites remain without a choice", async () => {
    const analysis = await analyse(TWICE_PRIMER);
    if (!analysis.ok) throw new Error(analysis.message);

    expect(analysis.sites).toHaveLength(2);
    expect(resolvePrimerSiteChoice(analysis.sites, null)).toBeNull();
    // A vanished choice with several sites is not moved to another locus.
    expect(resolvePrimerSiteChoice(analysis.sites, { start: 0, strand: 1 })).toBeNull();
  });

  it("selects nothing when there are no candidates", () => {
    expect(resolvePrimerSiteChoice([], { start: 0, strand: 1 })).toBeNull();
    expect(resolvePrimerSiteChoice([], null)).toBeNull();
  });
});

describe("primer hybridization analysis", () => {
  it("maps the golden full primer to its annealed site and 5' extension", async () => {
    const result = await analysePrimerHybridization(
      ENGINE,
      dnaDocument(PRIMER_GOLDEN_TEMPLATE),
      PRIMER_GOLDEN_SEQUENCE,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.primer).toBe(PRIMER_GOLDEN_SEQUENCE);
    expect(result.length).toBe(30);
    expect(result.gcPercent).toBeCloseTo(53.33, 1);
    expect(result.sites).toHaveLength(1);
    const site = result.sites[0];
    expect(site).toBeDefined();
    if (site === undefined) return;
    expect(site.start).toBe(21);
    expect(site.end).toBe(40);
    expect(site.strand).toBe(1);
    expect(site.spanLabel).toBe("22–40");
    expect(site.boundStrand).toBe("0");
    // The annealed 3' region is what matches; the EcoRI tail is the 5' prefix.
    expect(site.primerSequence).toBe("CATGGTGAGCAAGGGCGAG");
    expect(site.wholeSequence).toBe(PRIMER_GOLDEN_SEQUENCE);
    expect(site.tailBases).toBe("CAGTCAGAATT");
    expect(site.annealedLength).toBe(19);
    expect(site.footprint).toBe("CATGGTGAGCAAGGGCGAG");
    expect(site.tm).toBeCloseTo(59.63, 1);
    expect(site.gcPercent).toBeCloseTo(53.33, 1);
    // The science output the preview consumes is carried unchanged.
    expect(result.hybridization.primer).toBe(PRIMER_GOLDEN_SEQUENCE);
    expect(result.hybridization.sites[0]?.annealedLength).toBe(19);
  });

  it("reports a sequence with no exact site as a valid empty analysis", async () => {
    const result = await analysePrimerHybridization(ENGINE, dnaDocument(TEMPLATE), ABSENT_PRIMER);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.sites).toHaveLength(0);
    expect(result.warnings.some((warning) => warning.message.includes("No locus"))).toBe(true);
  });

  it("honours the minimum annealed length policy", async () => {
    const result = await analysePrimerHybridization(ENGINE, dnaDocument(TEMPLATE), UNIQUE_PRIMER, {
      minimumAnnealedBases: 22,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.sites).toHaveLength(0);
  });

  it("accepts an 11-base match at the 8-base floor and refuses a 7-base one", async () => {
    const eleven = TEMPLATE.slice(0, 11);
    const accepted = await analysePrimerHybridization(ENGINE, dnaDocument(TEMPLATE), eleven);
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    expect(accepted.sites).toHaveLength(1);
    const site = accepted.sites[0];
    expect(site).toBeDefined();
    if (site === undefined) return;
    expect(site.start).toBe(0);
    expect(site.annealedLength).toBe(11);
    expect(site.tm).not.toBeNull();
    if (site.tm !== null) expect(site.tm).toBeGreaterThanOrEqual(10);

    const seven = TEMPLATE.slice(0, 7);
    const refused = await analysePrimerHybridization(ENGINE, dnaDocument(TEMPLATE), seven);
    expect(refused.ok).toBe(true);
    if (!refused.ok) return;
    expect(refused.sites).toHaveLength(0);
  });

  it("maps a bottom-strand site to boundStrand 1 and the top-strand footprint", async () => {
    const bottom = "CGCGAATTGTGCTGGATTACC";
    const result = await analysePrimerHybridization(ENGINE, dnaDocument(TEMPLATE), bottom);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const site = result.sites[0];
    expect(site).toBeDefined();
    if (site === undefined) return;
    expect(site.strand).toBe(-1);
    expect(site.boundStrand).toBe("1");
    expect(site.primerSequence).toBe(bottom);
    expect(site.footprint).toBe(UNIQUE_PRIMER);
    expect(site.start).toBe(0);
    expect(site.end).toBe(21);
  });

  it("keeps a wrapped circular site readable instead of an inverted range", async () => {
    const template = "GGGGGGGGGGTTTTTTTTTTAAAAAAAAAA";
    const primer = "AAAAAAAAAAGGGGGGGGGG";
    const result = await analysePrimerHybridization(
      ENGINE,
      dnaDocument(template, "dna", "circular"),
      primer,
      { minimumAnnealedBases: 20 },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const site = result.sites[0];
    expect(site).toBeDefined();
    if (site === undefined) return;
    expect(site.start).toBe(20);
    expect(site.end).toBe(10);
    expect(site.spanLabel).toBe("21–30 + 1–10");
    expect(formatPrimerSiteSpan(site.start, site.end, template.length)).toBe("21–30 + 1–10");
    expect(formatPrimerBindingReadout(site, 1, 1)).toContain("21–30 + 1–10");
  });

  it("formats a linear site in the dialog's 1-based inclusive convention", () => {
    expect(formatPrimerSiteSpan(21, 40, 60)).toBe("22..40");
  });

  it("refuses an empty sequence and a non-DNA document before the engine", async () => {
    const empty = await analysePrimerHybridization(ENGINE, dnaDocument(TEMPLATE), "   ");
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.code).toBe("primer-edit.empty-sequence");

    const protein = await analysePrimerHybridization(ENGINE, dnaDocument("MKV", "protein"), "ATG");
    expect(protein.ok).toBe(false);
    if (!protein.ok) expect(protein.code).toBe("primer-edit.not-dna");
  });
});

/**
 * A 21-mer whose annealed region has one internal unpaired base at primer index
 * 15: the template carries T there and the primer carries G, and the 3'
 * terminal five bases stay paired, so no exact 3'-anchored suffix reaches the
 * 8-base floor.
 */
const MISMATCH_PRIMER = `${UNIQUE_PRIMER.slice(0, 15)}G${UNIQUE_PRIMER.slice(16)}`;

describe("hybridization policy controls", () => {
  it("resolves the dialog defaults and the explicit no-floor state", () => {
    expect(
      resolveHybridizationPolicyInput({
        mismatchPolicy: "exact",
        minimumAnnealedBases: "8",
        minimumTmCelsius: "10",
      }),
    ).toEqual({
      ok: true,
      policy: {
        minimumAnnealedBases: 8,
        minimumTmCelsius: 10,
        mismatchPolicy: "exact",
        anchoring: "3-prime",
      },
    });
    expect(
      resolveHybridizationPolicyInput({
        mismatchPolicy: "single-isolated",
        minimumAnnealedBases: "12",
        minimumTmCelsius: "  ",
      }),
    ).toEqual({
      ok: true,
      policy: {
        minimumAnnealedBases: 12,
        minimumTmCelsius: null,
        mismatchPolicy: "single-isolated",
        anchoring: "3-prime",
      },
    });
  });

  it("refuses a malformed floor by name instead of falling back to a default", () => {
    const badBases = resolveHybridizationPolicyInput({
      mismatchPolicy: "exact",
      minimumAnnealedBases: "eight",
      minimumTmCelsius: "10",
    });
    expect(badBases.ok).toBe(false);
    if (!badBases.ok) {
      expect(badBases.field).toBe("annealed");
      expect(badBases.code).toBe("primer-edit.invalid-annealed-bases");
    }

    const zeroBases = resolveHybridizationPolicyInput({
      mismatchPolicy: "exact",
      minimumAnnealedBases: "0",
      minimumTmCelsius: "10",
    });
    expect(zeroBases.ok).toBe(false);
    if (!zeroBases.ok) expect(zeroBases.code).toBe("primer-edit.invalid-annealed-bases");

    const badTm = resolveHybridizationPolicyInput({
      mismatchPolicy: "exact",
      minimumAnnealedBases: "8",
      minimumTmCelsius: "-5",
    });
    expect(badTm.ok).toBe(false);
    if (!badTm.ok) {
      expect(badTm.field).toBe("tm");
      expect(badTm.code).toBe("primer-edit.invalid-tm-floor");
    }
  });

  it("states the resolved policy in one line", () => {
    expect(
      hybridizationPolicyLine({
        minimumAnnealedBases: 8,
        minimumTmCelsius: 10,
        mismatchPolicy: "exact",
      }),
    ).toBe("Exact match, anchored at the 3′ end: at least 8 bases and Tm at least 10 °C.");
    expect(
      hybridizationPolicyLine({
        minimumAnnealedBases: 12,
        minimumTmCelsius: null,
        mismatchPolicy: "single-isolated",
      }),
    ).toBe(
      "At most one internal mismatch, anchored at the 3′ end: at least 12 bases and no Tm floor.",
    );
    expect(
      hybridizationPolicyLine({
        minimumAnnealedBases: 8,
        minimumTmCelsius: 10,
        mismatchPolicy: "exact",
        anchoring: "5-prime",
      }),
    ).toBe("Exact match, anchored at the 5′ end: at least 8 bases and Tm at least 10 °C.");
  });
});

describe("mismatch policy analysis", () => {
  it("anchors the analysis on the 5' end and keeps the 3' suffix as the extension", async () => {
    const tailed = `${UNIQUE_PRIMER}CCCC`;
    const result = await analysePrimerHybridization(ENGINE, dnaDocument(TEMPLATE), tailed, {
      minimumAnnealedBases: 21,
      minimumTmCelsius: null,
      anchoring: "5-prime",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.sites).toHaveLength(1);
    expect(result.sites[0]).toMatchObject({
      start: 0,
      end: 21,
      strand: 1,
      primerSequence: UNIQUE_PRIMER,
      tailBases: "CCCC",
      annealedLength: 21,
      wholeSequence: tailed,
    });
    expect(result.hybridization.sites[0]?.anchoring).toBe("5-prime");
  });

  it("finds no exact site but one internal-mismatch site under single-isolated", async () => {
    const exact = await analysePrimerHybridization(ENGINE, dnaDocument(TEMPLATE), MISMATCH_PRIMER, {
      minimumTmCelsius: null,
    });
    expect(exact.ok).toBe(true);
    if (!exact.ok) return;
    expect(exact.sites).toHaveLength(0);

    const tolerant = await analysePrimerHybridization(
      ENGINE,
      dnaDocument(TEMPLATE),
      MISMATCH_PRIMER,
      { mismatchPolicy: "single-isolated", minimumTmCelsius: null },
    );
    expect(tolerant.ok).toBe(true);
    if (!tolerant.ok) return;
    const site = tolerant.sites.find((entry) => entry.start === 0 && entry.strand === 1);
    expect(site).toBeDefined();
    if (site === undefined) return;
    expect(site.end).toBe(21);
    expect(site.mismatches).toEqual([
      { primerIndex: 15, templateIndex: 15, primerBase: "G", templateBase: "T" },
    ]);
    expect(site.tmStatus).toBe("unknown");
    expect(site.tm).toBeNull();
    expect(formatPrimerExactness(site)).toBe(
      "not exact · 1 mismatch: primer base 16 (G→T) at template base 16",
    );
  });

  it("drops the unknown-Tm site under a positive floor and names why", async () => {
    const floored = await analysePrimerHybridization(
      ENGINE,
      dnaDocument(TEMPLATE),
      MISMATCH_PRIMER,
      { mismatchPolicy: "single-isolated", minimumTmCelsius: 10 },
    );
    expect(floored.ok).toBe(true);
    if (!floored.ok) return;
    expect(floored.sites).toHaveLength(0);
    expect(floored.warnings.map((entry) => entry.code)).toContain(
      "science.primer-hybridization.tm-unknown-excluded",
    );
  });
});

describe("stored binding site identity", () => {
  it("parses the stored SnapGene location and bound strand", () => {
    expect(storedPrimerBindingSite(storedPrimer())).toEqual({ start: 0, strand: 1 });
    const bottom = storedPrimer({
      metadata: { snapgene: { bindingSite: { location: "43-46", boundStrand: "1" } } },
    });
    expect(storedPrimerBindingSite(bottom)).toEqual({ start: 43, strand: -1 });
  });

  it("returns null for missing or malformed metadata", () => {
    expect(storedPrimerBindingSite(storedPrimer({ metadata: {} }))).toBeNull();
    expect(
      storedPrimerBindingSite(
        storedPrimer({
          metadata: { snapgene: { bindingSite: { location: "abc", boundStrand: "0" } } },
        }),
      ),
    ).toBeNull();
    expect(
      storedPrimerBindingSite(
        storedPrimer({
          metadata: { snapgene: { bindingSite: { location: "0-20", boundStrand: "2" } } },
        }),
      ),
    ).toBeNull();
  });
});

describe("upstream template bases", () => {
  it("reads the top-strand bases immediately 5' of the footprint", () => {
    expect(
      upstreamPrimerBases(
        dnaDocument(PRIMER_GOLDEN_TEMPLATE),
        { start: 21, end: 40, strand: 1 },
        6,
      ),
    ).toBe("CGCCAC");
  });

  it("reverse-complements the bottom-strand flank for a reverse primer", () => {
    expect(
      upstreamPrimerBases(
        dnaDocument(PRIMER_GOLDEN_TEMPLATE),
        { start: 21, end: 40, strand: -1 },
        6,
      ),
    ).toBe("CAGCTC");
  });

  it("wraps a circular document through the origin", () => {
    const circular = dnaDocument("TTTAAAGGG", "dna", "circular");
    expect(upstreamPrimerBases(circular, { start: 6, end: 3, strand: 1 }, 3)).toBe("AAA");
    expect(upstreamPrimerBases(circular, { start: 6, end: 3, strand: -1 }, 3)).toBe("TTT");
  });

  it("does not wrap a bottom-strand flank off the end of a linear document", () => {
    const linear = dnaDocument(PRIMER_GOLDEN_TEMPLATE);
    // The 5' flank of a reverse primer at the end of a line is unavailable; it
    // must not be read from the start of the document as if it were circular.
    expect(upstreamPrimerBases(linear, { start: 40, end: 60, strand: -1 }, 6)).toBe("");

    const circular = dnaDocument(PRIMER_GOLDEN_TEMPLATE, "dna", "circular");
    expect(upstreamPrimerBases(circular, { start: 40, end: 60, strand: -1 }, 6)).toBe("TCCCTT");
  });

  it("returns an empty suggestion when the flank is unavailable", () => {
    const document = dnaDocument(PRIMER_GOLDEN_TEMPLATE);
    expect(upstreamPrimerBases(document, { start: 2, end: 21, strand: 1 }, 6)).toBe("");
    expect(upstreamPrimerBases(document, null, 6)).toBe("");
    expect(
      upstreamPrimerBases(dnaDocument("MKV", "protein"), { start: 0, end: 3, strand: 1 }, 3),
    ).toBe("");
  });
});

describe("reverse complement and SnapGene readout", () => {
  it("formats the SnapGene binding readout with the ordinal, span, annealed bases and Tm", async () => {
    const analysis = await analyse(UNIQUE_PRIMER);
    if (!analysis.ok) throw new Error(analysis.message);
    const site = analysis.sites[0];
    if (site === undefined) throw new Error("no site");

    expect(formatPrimerBindingReadout(site, 1, 1)).toBe(
      "Binding site: (1/1) 1..21 · 21 annealed bases · Tm = 58.4 °C",
    );

    const multi = await analyse(TWICE_PRIMER);
    if (!multi.ok) throw new Error(multi.message);
    const second = multi.sites[1];
    if (second === undefined) throw new Error("no second site");
    expect(formatPrimerBindingReadout(second, 2, 2)).toBe(
      "Binding site: (2/2) 193..196 · 4 annealed bases · Tm = -29.9 °C",
    );
  });
});
