/**
 * Primer-order export: full 5'→3' oligos, preparation metadata and a refusal
 * for a document that has none.
 *
 * The designed pair is not hand-written. It comes from the shipped insert-PCR
 * planner (`planInsertPcrForRow`), so the tails, binding regions, Tm, GC and
 * binding coordinates are the science's real output for this template. The
 * core records are then built by `gibsonPrimers` and stamped with an occurrence
 * id, exactly as the assembly creation seam does.
 */
import type { Primer } from "@slapgene/core";
import { moleculeDocumentFromDraft } from "@slapgene/core";
import { expectedInsertPcrProduct, reverseComplement } from "@slapgene/science";
import { describe, expect, it } from "vitest";

import type { AssemblyPrimerPairView } from "../../src/renderer/src/assembly-model";
import { gibsonPrimers } from "../../src/renderer/src/assembly-model";
import { withOccurrenceIdentity } from "../../src/renderer/src/assembly-provenance";
import { planInsertPcrForRow } from "../../src/renderer/src/assembly-pcr-planning";
import { buildPrimerExport } from "../../src/renderer/src/primer-export-model";

const DATE_ADDED = "2026-11-24T00:00:00.000Z";

/** The two-fragment template from the GP6 creation fixture. */
const TEMPLATE = "TTGACCGTATGCCTAGGCATTCAGGTACCTGCATAGCTTGGTACCGATCAGTTGCAGCTAGGCTAACGTTCAGATCGATC";
const FORWARD_TAIL = "TTGGCCAATTGGCCGTAACCGGTTA";
const REVERSE_TAIL = reverseComplement("GGCATCCGGATCCGCGGATCCTTAA");

interface DesignedPair {
  readonly pair: AssemblyPrimerPairView;
  readonly rowKey: string;
}

/** The planner's primer as the assembly view, with explicit optional spans. */
function primerView(primer: {
  readonly name: string;
  readonly sequence: string;
  readonly bindingRegion: string;
  readonly tail: string;
  readonly tmCelsius: number | null;
  readonly overlapTmCelsius: number | null;
  readonly gcPercent: number;
  readonly bindingStart?: number | null;
  readonly bindingEnd?: number | null;
}): AssemblyPrimerPairView["forward"] {
  return {
    name: primer.name,
    sequence: primer.sequence,
    bindingRegion: primer.bindingRegion,
    tail: primer.tail,
    siteExtension: "",
    overlapLength: primer.tail.length,
    tmCelsius: primer.tmCelsius,
    overlapTmCelsius: primer.overlapTmCelsius,
    gcPercent: primer.gcPercent,
    bindingStart: primer.bindingStart ?? null,
    bindingEnd: primer.bindingEnd ?? null,
  };
}

/** The pair the shipped planner designs for the whole template. */
function designedPair(): DesignedPair {
  const planned = planInsertPcrForRow({
    source: {
      documentId: "doc-template",
      name: "TEMPLATE",
      residues: TEMPLATE,
      topology: "linear",
    },
    span: { kind: "range", start: 0, end: TEMPLATE.length },
    orientation: "+",
    forwardTail: FORWARD_TAIL,
    reverseTail: REVERSE_TAIL,
    expected: expectedInsertPcrProduct(TEMPLATE, "+", FORWARD_TAIL, REVERSE_TAIL),
  });
  if (!planned.ok) throw new Error(`${planned.code}: ${planned.message}`);
  return {
    rowKey: "row-template",
    pair: {
      forward: primerView(planned.plan.pair.forward),
      reverse: primerView(planned.plan.pair.reverse),
    },
  };
}

/** The designed pair as the two core primer records the creation seam writes. */
function designedPrimers(design: DesignedPair): readonly Primer[] {
  const outcome = gibsonPrimers({
    rowKey: design.rowKey,
    sourceDocumentId: "doc-template",
    insertProductStart: 0,
    regionLength: TEMPLATE.length,
    orientation: "forward",
    pair: design.pair,
    dateAdded: DATE_ADDED,
  });
  if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.message}`);
  return outcome.primers.map((primer) => withOccurrenceIdentity(primer, design.rowKey));
}

function plainPrimer(): Primer {
  return {
    id: "plain",
    name: "plain_primer",
    sequence: "ACGTACGTAC",
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: DATE_ADDED,
    metadata: {},
  };
}

describe("primer order export", () => {
  it("writes one tab-delimited row per primer in the fixed column order", () => {
    const primers = designedPrimers(designedPair());
    const document = moleculeDocumentFromDraft({
      documentId: "doc-product",
      name: "Two-fragment product",
      molecule: "dna",
      topology: "linear",
      residues: TEMPLATE,
      primers,
    });

    const result = buildPrimerExport(document);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.columns).toEqual([
      "name",
      "sequence",
      "direction",
      "length",
      "tm",
      "gc",
      "binding",
    ]);
    expect(result.plan.rowCount).toBe(2);
    expect(result.plan.suggestedFileName).toBe("Primers from Two-fragment_product.txt");

    // No header, exactly one trailing newline, one row per primer.
    const lines = result.plan.text.split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe("");
    const rows = lines.slice(0, 2).map((line) => line.split("\t"));
    for (const row of rows) expect(row).toHaveLength(7);
    expect(rows.map((row) => row[0])).toEqual(primers.map((primer) => primer.name));
  });

  it("exports the reverse primer as the 5'→3' oligo, never the template strand", () => {
    const design = designedPair();
    const primers = designedPrimers(design);
    const document = moleculeDocumentFromDraft({
      documentId: "doc-product",
      name: "Two-fragment product",
      molecule: "dna",
      topology: "linear",
      residues: TEMPLATE,
      primers,
    });

    const result = buildPrimerExport(document);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const reverseRow = result.plan.rows[1];
    const storedReverse = primers[1];
    if (reverseRow === undefined || storedReverse === undefined) throw new Error("missing row");

    // The stored sequence is the orderable oligo, and the row repeats it verbatim.
    expect(reverseRow[1]).toBe(storedReverse.sequence);
    expect(reverseRow[1]).toBe(`${design.pair.reverse.tail}${design.pair.reverse.bindingRegion}`);

    // The 3' annealer is the reverse complement of the template top strand it
    // binds, so the row cannot be the template strand read left to right.
    const reverseStart = design.pair.reverse.bindingStart ?? 0;
    const reverseEnd = design.pair.reverse.bindingEnd ?? 0;
    const templateTopStrand = TEMPLATE.slice(reverseStart, reverseEnd);
    expect(reverseComplement(templateTopStrand)).toBe(design.pair.reverse.bindingRegion);
    expect(reverseRow[1]?.endsWith(templateTopStrand)).toBe(false);
    expect(reverseRow[2]).toBe("Reverse");
  });

  it("takes Tm and GC from the recorded preparation metadata only", () => {
    const design = designedPair();
    const primers = designedPrimers(design);
    const document = moleculeDocumentFromDraft({
      documentId: "doc-product",
      name: "Two-fragment product",
      molecule: "dna",
      topology: "linear",
      residues: TEMPLATE,
      primers,
    });

    const result = buildPrimerExport(document);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [forwardRow, reverseRow] = result.plan.rows;
    if (forwardRow === undefined || reverseRow === undefined) throw new Error("missing row");

    const forwardTm = design.pair.forward.tmCelsius;
    const forwardGc = design.pair.forward.gcPercent;
    const reverseTm = design.pair.reverse.tmCelsius;
    const reverseGc = design.pair.reverse.gcPercent;
    expect(forwardTm).toBeTypeOf("number");
    expect(reverseTm).toBeTypeOf("number");
    expect(forwardRow[4]).toBe(`${forwardTm?.toFixed(1)} °C`);
    expect(forwardRow[5]).toBe(`${forwardGc.toFixed(1)}%`);
    expect(reverseRow[4]).toBe(`${reverseTm?.toFixed(1)} °C`);
    expect(reverseRow[5]).toBe(`${reverseGc.toFixed(1)}%`);

    const plain = moleculeDocumentFromDraft({
      documentId: "doc-plain",
      name: "Plain",
      molecule: "dna",
      topology: "linear",
      residues: "ACGTACGTAC",
      primers: [plainPrimer()],
    });
    const plainResult = buildPrimerExport(plain);
    expect(plainResult.ok).toBe(true);
    if (!plainResult.ok) return;
    expect(plainResult.plan.rows[0]).toEqual(["plain_primer", "ACGTACGTAC", "", "10", "", "", ""]);
  });

  it("refuses a document with no primers instead of writing a fictional order", () => {
    const document = moleculeDocumentFromDraft({
      documentId: "doc-direct",
      name: "Direct assembly",
      molecule: "dna",
      topology: "linear",
      residues: TEMPLATE,
    });

    const result = buildPrimerExport(document);
    expect(result).toEqual({
      ok: false,
      code: "primer-export.no-primers",
      message: "This document has no primers to export.",
    });
  });
});
