import type { MoleculeDocument, Span } from "@slapgene/core";
import { createSlapGeneScienceEngine } from "@slapgene/science";
import { describe, expect, it } from "vitest";
import {
  PCR_PRIMER_FORWARD_NAME,
  PCR_PRIMER_REVERSE_NAME,
  buildPrimerPairOperation,
  choosePrimerTemplate,
  describeBindingSpan,
  describePrimerTemplate,
  designPrimerPair,
  formatGc,
  formatTm,
  planPrimerPairNames,
  primerPairFromOutput,
  type PrimerPair,
} from "../../src/renderer/src/primer-design-model";

const ENGINE = createSlapGeneScienceEngine();

/** R5h `gc-balanced-300-bp`: known forward/reverse pair for the whole template. */
const CORPUS_TEMPLATE =
  "GGTAATCCAGCACAATTCGCGTGTGCTGTTAAATCGTACGACCCGCACCCATTTACACGCCCCTTAGAACTTTGAGCTATCGGAGTCAGTCGCGCCCGTTTAGATGGAAGAGTGTTGGGGACCTGACTGCTGAACAGTCGTTTGATAGACGCTTGGTTCGTACCCCAAGGGTTGTATACTTACCGGAAAAGTGACGTTACTCGCCAGGTGTTTCTTCGCGCCGACTATCAGCTGAGGTGAAATCCGGCGATAAATAACTAAACCGCGGCGTGATAATGGTCCCGCGATGAAATGTGGTAG";
const CORPUS_FORWARD = "GGTAATCCAGCACAATTCGCG";
const CORPUS_REVERSE = "CTACCACATTTCATCGCGGGA";

/** R5h `at-rich-3-prime-edge-best-effort`: constrained scan fails on the 3' edge. */
const BEST_EFFORT_TEMPLATE =
  "GGGGGTCAGGATGAAAGGATACATACAACGTCCTATATCAATCAGTCCTGCTCCGTGTCCGCTGCTGGCATTTCCAACTTTCTTAGAGAAGTACACCCGTGACTAGCACTTCATCACGTCATCGTGGCCTCAACGCGCATCGTCGACGTAGCCTACCCATAAATACCTCCGTACTTAGCCATCGACCCGAACATCGGGTAAAATTTTAATATAATAATATTAATTAAATTTATAAAAT";

function dnaDocument(
  residues: string,
  molecule: "dna" | "rna" | "protein" = "dna",
): MoleculeDocument {
  return {
    schemaVersion: 1,
    documentId: "doc-primer-design",
    revision: 0,
    name: "pPCR",
    molecule,
    topology: "linear",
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

function range(start: number, end: number): Span {
  return { kind: "range", start, end };
}

async function design(
  document: MoleculeDocument,
  selection: readonly Span[] = [],
): Promise<Awaited<ReturnType<typeof designPrimerPair>>> {
  return designPrimerPair(ENGINE, { document, selection });
}

async function corpusPair(offset = 0, prefix = ""): Promise<PrimerPair> {
  const residues = `${prefix}${CORPUS_TEMPLATE}`;
  const document = dnaDocument(residues);
  const outcome = await design(document, [range(offset, offset + CORPUS_TEMPLATE.length)]);
  if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.message}`);
  return outcome.pair;
}

describe("PCR primer template scope", () => {
  it("uses the whole document when the selection is empty", () => {
    const template = choosePrimerTemplate(dnaDocument(CORPUS_TEMPLATE), []);

    expect(template.source).toBe("document");
    expect(template.documentStart).toBe(0);
    expect(template.documentEnd).toBe(CORPUS_TEMPLATE.length);
    expect(template.selectionRanges).toBe(0);
    expect(describePrimerTemplate(template)).toBe("whole document");
  });

  it("falls back to the document for a caret-only selection", () => {
    const template = choosePrimerTemplate(dnaDocument(CORPUS_TEMPLATE), [
      { kind: "caret", start: 12, end: 12 },
    ]);

    expect(template.source).toBe("document");
    expect(template.residues).toBe(CORPUS_TEMPLATE);
  });

  it("uses one range selection and reports 1-based bounds", () => {
    const template = choosePrimerTemplate(dnaDocument("AACCGGTTAACCGGTT"), [range(4, 12)]);

    expect(template.source).toBe("selection");
    expect(template.documentStart).toBe(4);
    expect(template.documentEnd).toBe(12);
    expect(template.residues).toBe("GGTTAACC");
    expect(template.selectionRanges).toBe(1);
    expect(describePrimerTemplate(template)).toBe("selection 5–12");
  });

  it("clamps a range that extends past the document", () => {
    const template = choosePrimerTemplate(dnaDocument("AACCGGTTAACCGGTT"), [range(-5, 99)]);

    expect(template.documentStart).toBe(0);
    expect(template.documentEnd).toBe(16);
    expect(template.residues).toBe("AACCGGTTAACCGGTT");
  });

  it("records every disjoint range instead of folding them", () => {
    const template = choosePrimerTemplate(dnaDocument(CORPUS_TEMPLATE), [
      range(40, 60),
      range(0, 21),
    ]);

    expect(template.source).toBe("selection");
    expect(template.selectionRanges).toBe(2);
    expect(template.documentStart).toBe(0);
    expect(template.documentEnd).toBe(21);
  });
});

describe("PCR primer pair mapping", () => {
  it("maps the corpus pair onto the whole-document template", async () => {
    const outcome = await design(dnaDocument(CORPUS_TEMPLATE));

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.pair.forward.sequence).toBe(CORPUS_FORWARD);
    expect(outcome.pair.reverse.sequence).toBe(CORPUS_REVERSE);
    expect(outcome.pair.ampliconLength).toBe(300);
    expect(outcome.pair.bestEffort).toBe(false);
    expect(outcome.pair.forward.span).toEqual(range(0, 21));
    expect(outcome.pair.forward.bindingStart).toBe(1);
    expect(outcome.pair.forward.bindingEnd).toBe(21);
    expect(outcome.pair.reverse.span).toEqual(range(279, 300));
    expect(outcome.pair.reverse.bindingStart).toBe(280);
    expect(outcome.pair.reverse.bindingEnd).toBe(300);
    expect(outcome.pair.forward.strand).toBe("forward");
    expect(outcome.pair.reverse.strand).toBe("reverse");
    expect(outcome.pair.forward.tmCelsius).toBeCloseTo(58.36604752737469, 9);
    expect(outcome.pair.reverse.tmCelsius).toBeCloseTo(58.529600333104725, 9);
    expect(outcome.pair.forward.gcPercent).toBeCloseTo(52.38095238095239, 9);
    expect(outcome.pair.reverse.gcPercent).toBeCloseTo(52.38095238095239, 9);
    expect(formatTm(outcome.pair.forward.tmCelsius)).toBe("58.4 °C");
    expect(formatGc(outcome.pair.forward.gcPercent)).toBe("52.4%");
  });

  it("keeps a selection offset on both the forward and reverse spans", async () => {
    const prefix = "A".repeat(10);
    const pair = await corpusPair(10, prefix);

    expect(pair.template.source).toBe("selection");
    expect(pair.template.documentStart).toBe(10);
    expect(pair.forward.span).toEqual(range(10, 31));
    expect(pair.reverse.span).toEqual(range(289, 310));
    expect(pair.forward.bindingStart).toBe(11);
    expect(pair.forward.bindingEnd).toBe(31);
    expect(pair.reverse.bindingStart).toBe(290);
    expect(pair.reverse.bindingEnd).toBe(310);
    expect(describeBindingSpan(pair.reverse.span)).toBe("290–310");
  });

  it("maps the reverse binding to top-strand coordinates whose sequence is the primer", async () => {
    const pair = await corpusPair();
    const document = dnaDocument(CORPUS_TEMPLATE);

    expect(document.residues.slice(pair.forward.span.start, pair.forward.span.end)).toBe(
      pair.forward.sequence,
    );
    const topStrandSite = document.residues.slice(pair.reverse.span.start, pair.reverse.span.end);
    expect(topStrandSite).toBe("TCCCGCGATGAAATGTGGTAG");
    expect(reverseComplement(topStrandSite)).toBe(pair.reverse.sequence);
  });

  it("propagates the operation's best-effort fallback flag", async () => {
    const outcome = await design(dnaDocument(BEST_EFFORT_TEMPLATE));

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.pair.bestEffort).toBe(true);
    expect(outcome.pair.forward.sequence).toBe("GGGGGTCAGGATGAAAGGATACA");
    expect(outcome.pair.reverse.sequence).toBe("ATTTTATAAATTTAATTAATATTATTATAT");
    expect(outcome.pair.ampliconLength).toBe(BEST_EFFORT_TEMPLATE.length);
  });

  it("refuses a multi-range selection by name instead of folding it", async () => {
    const outcome = await design(dnaDocument(CORPUS_TEMPLATE), [range(0, 21), range(100, 121)]);

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("primer-design.multi-range");
    expect(outcome.template.selectionRanges).toBe(2);
    expect(outcome.message).toContain("2 ranges");
    expect(outcome.message).toContain("one contiguous template");
  });

  it("surfaces the operation's too-short diagnostic for a small selection", async () => {
    const outcome = await design(dnaDocument(CORPUS_TEMPLATE), [range(0, 17)]);

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.pcr-primer-design.template-too-short");
    expect(outcome.message).toContain("minimum binding length of 18 bp");
  });

  it("surfaces the operation's molecule diagnostic for a non-DNA document", async () => {
    const outcome = await design(dnaDocument("ACGUACGUACGUACGUACGUA", "rna"));

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.pcr-primer-design.unsupported-molecule");
  });
});

describe("PCR primer names", () => {
  it("uses the base names when they are free", () => {
    expect(planPrimerPairNames([])).toEqual({
      forward: PCR_PRIMER_FORWARD_NAME,
      reverse: PCR_PRIMER_REVERSE_NAME,
    });
  });

  it("suffixes only the colliding name", () => {
    expect(planPrimerPairNames(["PCR forward"])).toEqual({
      forward: "PCR forward 2",
      reverse: "PCR reverse",
    });
  });

  it("takes the first free numeric suffix for each name", () => {
    expect(planPrimerPairNames(["PCR forward", "PCR forward 2", "PCR reverse"])).toEqual({
      forward: "PCR forward 3",
      reverse: "PCR reverse 2",
    });
  });

  it("does not mutate the supplied name list", () => {
    const existing = ["PCR forward"];
    planPrimerPairNames(existing);
    expect(existing).toEqual(["PCR forward"]);
  });
});

describe("PCR primer pair command", () => {
  it("builds one compound command with two add-primer edits and no invented ids", async () => {
    const pair = await corpusPair();
    const dateAdded = "2026-11-12T08:00:00.000Z" as const;
    const operation = buildPrimerPairOperation({
      pair,
      names: { forward: "PCR forward", reverse: "PCR reverse" },
      ids: { forward: "session-primer-1", reverse: "session-primer-2" },
      dateAdded,
    });

    expect(operation.kind).toBe("compound");
    expect(operation.edits).toHaveLength(2);
    const [forward, reverse] = operation.edits;
    expect(forward?.kind).toBe("add-primer");
    expect(reverse?.kind).toBe("add-primer");
    if (forward?.kind !== "add-primer" || reverse?.kind !== "add-primer") return;

    expect(forward.primer.id).toBe("session-primer-1");
    expect(forward.primer.name).toBe("PCR forward");
    expect(forward.primer.sequence).toBe(CORPUS_FORWARD);
    expect(forward.primer.dateAdded).toBe(dateAdded);
    expect(forward.primer.color).toBeNull();
    expect(forward.primer.notes).toBe("");
    expect(forward.primer.phosphorylated5Prime).toBe(false);
    expect(forward.primer.metadata).toEqual({
      snapgene: { bindingSite: { location: "0-20", boundStrand: "0" } },
    });

    expect(reverse.primer.id).toBe("session-primer-2");
    expect(reverse.primer.name).toBe("PCR reverse");
    expect(reverse.primer.sequence).toBe(CORPUS_REVERSE);
    expect(reverse.primer.metadata).toEqual({
      snapgene: { bindingSite: { location: "279-299", boundStrand: "1" } },
    });
  });

  it("maps output through the public mapper without changing the values", async () => {
    const outcome = await design(dnaDocument(CORPUS_TEMPLATE));
    if (!outcome.ok) throw new Error(outcome.code);
    const output = {
      forward: {
        sequence: CORPUS_FORWARD,
        bindingStart: 0,
        bindingEnd: 21,
        tmCelsius: 58.36604752737469,
        gcPercent: 52.38095238095239,
      },
      reverse: {
        sequence: CORPUS_REVERSE,
        bindingStart: 279,
        bindingEnd: 300,
        tmCelsius: 58.529600333104725,
        gcPercent: 52.38095238095239,
      },
      ampliconLength: 300,
      bestEffort: false,
    };
    const mapped = primerPairFromOutput(output, outcome.pair.template, "doc-primer-design");

    expect(mapped).toEqual(outcome.pair);
  });
});

describe("target Tm parameter", () => {
  it("passes the requested target through and returns a pair inside its window", async () => {
    const outcome = await designPrimerPair(ENGINE, {
      document: dnaDocument(CORPUS_TEMPLATE),
      selection: [],
      targetTmCelsius: 60,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.pair.forward.tmCelsius).toBeGreaterThanOrEqual(58);
    expect(outcome.pair.forward.tmCelsius).toBeLessThanOrEqual(62);
  });

  it("moves the designed pair when the target moves", async () => {
    const standard = await designPrimerPair(ENGINE, {
      document: dnaDocument(CORPUS_TEMPLATE),
      selection: [],
      targetTmCelsius: 60,
    });
    const lower = await designPrimerPair(ENGINE, {
      document: dnaDocument(CORPUS_TEMPLATE),
      selection: [],
      targetTmCelsius: 56,
    });
    expect(standard.ok && lower.ok).toBe(true);
    if (!standard.ok || !lower.ok) return;
    expect(lower.pair.forward.tmCelsius).toBeLessThan(standard.pair.forward.tmCelsius);
    expect(lower.pair.ampliconLength).toBe(standard.pair.ampliconLength);
  });

  it("surfaces the operation's named refusal for an unreachable target", async () => {
    const outcome = await designPrimerPair(ENGINE, {
      document: dnaDocument(CORPUS_TEMPLATE),
      selection: [],
      targetTmCelsius: 95,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.pcr-primer-design.unsatisfiable-target-tm");
  });
});

/** Local copy of the operation's reverse complement, to keep this test honest. */
function reverseComplement(sequence: string): string {
  const complement: Record<string, string> = { A: "T", C: "G", G: "C", T: "A" };
  return sequence
    .split("")
    .reverse()
    .map((base) => complement[base] ?? base)
    .join("");
}
