/**
 * GP12-1 — the primer-order export writes the exact bytes of hand-built
 * primers, in the fixed column order, with no header.
 *
 * Independent derivation
 * ----------------------
 * Both primers are literal records; nothing is designed or derived. The export
 * columns are known in order (`name`, `sequence`, `direction`, `length`, `tm`,
 * `gc`, `binding`), and each cell is written by hand here:
 *
 *   forward: name F1, sequence 24 bp, Forward, length 24,
 *            Tm 58.26 -> "58.3 °C", GC 52.54 -> "52.5%",
 *            binding [5, 28) -> "6-28"
 *   reverse: name R1, sequence = reverse complement of the 30-base template
 *            top strand (the orderable 5'->3' oligo, never the template),
 *            Reverse, length 30,
 *            Tm 61.04 -> "61.0 °C", GC 44.44 -> "44.4%",
 *            binding [40, 62) -> "41-62"
 *
 * Rows are joined by one newline and the text ends with exactly one newline:
 *
 *   text = forwardRow + "\n" + reverseRow + "\n"
 *
 * The reverse row is the reverse complement of the template span the same
 * primer binds; exporting the template strand left to right would be a
 * different string. An empty document refuses by name rather than writing a
 * header-only or empty order.
 */
import { moleculeDocumentFromDraft } from "@slapgene/core";
import type { MoleculeDocument, Primer } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import { buildPrimerExport } from "../../src/renderer/src/primer-export-model";
import { reverseComplement } from "../fixtures/gibson-next-wave/experiment";

const DATE_ADDED = "2026-11-24T00:00:00.000Z";

/** The 30-base template top strand the reverse primer anneals to. */
const TEMPLATE_TOP = "TTGACCGTATGCCTAGGCATTCAGGTACCT";
const FORWARD_SEQUENCE = "ACGTACGTACGTACGTACGTACGT";
const REVERSE_SEQUENCE = reverseComplement(TEMPLATE_TOP);

function primer(overrides: Partial<Primer> & Pick<Primer, "id" | "name" | "sequence">): Primer {
  return {
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: DATE_ADDED,
    metadata: {},
    ...overrides,
  };
}

const FORWARD = primer({
  id: "primer-forward",
  name: "F1",
  sequence: FORWARD_SEQUENCE,
  metadata: {
    gibson: { annealingTmCelsius: 58.26, gcPercent: 52.54 },
    binding: { start: 5, end: 28, strand: "forward" },
  },
});

const REVERSE = primer({
  id: "primer-reverse",
  name: "R1",
  sequence: REVERSE_SEQUENCE,
  metadata: {
    gibson: { annealingTmCelsius: 61.04, gcPercent: 44.44 },
    binding: { start: 40, end: 62, strand: "reverse" },
  },
});

function documentWith(primers: readonly Primer[]): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: "doc-gp12-primer-order",
    name: "GP12 primer order",
    molecule: "dna",
    topology: "linear",
    residues: TEMPLATE_TOP,
    primers,
  });
}

describe("GP12-1 primer order export", () => {
  it("writes the exact tab-delimited text in the fixed column order", () => {
    const result = buildPrimerExport(documentWith([FORWARD, REVERSE]));
    expect(result.ok, result.ok ? "exported" : `${result.code}: ${result.message}`).toBe(true);
    if (!result.ok) return;

    const forwardRow = ["F1", FORWARD_SEQUENCE, "Forward", "24", "58.3 °C", "52.5%", "6-28"].join(
      "\t",
    );
    const reverseRow = ["R1", REVERSE_SEQUENCE, "Reverse", "30", "61.0 °C", "44.4%", "41-62"].join(
      "\t",
    );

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
    expect(result.plan.rows).toEqual([
      ["F1", FORWARD_SEQUENCE, "Forward", "24", "58.3 °C", "52.5%", "6-28"],
      ["R1", REVERSE_SEQUENCE, "Reverse", "30", "61.0 °C", "44.4%", "41-62"],
    ]);
    // Exactly the hand-built bytes: no header, one trailing newline.
    expect(result.plan.text).toBe(`${forwardRow}\n${reverseRow}\n`);
    expect(result.plan.text.split("\n")).toEqual([forwardRow, reverseRow, ""]);
    expect(result.plan.text.endsWith("\n")).toBe(true);
    expect(result.plan.text.endsWith("\n\n")).toBe(false);
    expect(result.plan.suggestedFileName).toBe("Primers from GP12_primer_order.txt");
  });

  it("writes the reverse row as the oligo, never the template strand", () => {
    const result = buildPrimerExport(documentWith([FORWARD, REVERSE]));
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const reverseRow = result.plan.rows[1];
    expect(reverseRow).toBeDefined();
    if (reverseRow === undefined) return;
    // The stored sequence is already the orderable 5'->3' oligo.
    expect(reverseRow[1]).toBe(REVERSE_SEQUENCE);
    expect(reverseRow[1]).toBe(REVERSE.sequence);
    // The reverse primer is the reverse complement of the template span.
    expect(reverseRow[1]).toBe(reverseComplement(TEMPLATE_TOP));
    expect(reverseRow[1]).not.toBe(TEMPLATE_TOP);
    expect(reverseRow[1]).not.toBe(reverseComplement(REVERSE_SEQUENCE));
  });

  it("refuses an empty document by name", () => {
    const result = buildPrimerExport(documentWith([]));
    expect(result).toEqual({
      ok: false,
      code: "primer-export.no-primers",
      message: "This document has no primers to export.",
    });
  });
});
