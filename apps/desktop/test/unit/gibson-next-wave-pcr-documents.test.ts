/**
 * GP12-2 — the optional PCR intermediate document carries the amplicon's own
 * residues, the pair at the amplicon's two ends, and is created before the
 * assembled product.
 *
 * Independent derivation
 * ----------------------
 * The forward row's amplicon is plain concatenation:
 *
 *   forward tail  12 bp
 *   region       100 bp, source 0-based half-open [100, 200)
 *   reverse tail 10 bp, in the top strand as its reverse complement
 *   amplicon      12 + 100 + 10 = 122 bp
 *
 * The forward primer is `forwardTail + region[0:20]`, so its footprint on the
 * amplicon is `[12, 32)`. The reverse primer is
 * `reverseTail + reverseComplement(region[80:100])`; the top strand under it is
 * `region[80:100]`, so its footprint is `[92, 112)` and the amplicon's last 30
 * bases are the reverse complement of that primer. The payload residues are the
 * amplicon string itself.
 *
 * Create ordering: with the box on, every PCR document is created first and the
 * product last, so the product stays active. Rows the R2 mapper cannot prove
 * (here, a reversed row whose amplicon is not the reverse complement of its
 * source, and a wrap on a linear source) are refused by name rather than written
 * with a shifted span; a requested run with a refusal writes nothing.
 */
import { moleculeDocumentFromDraft } from "@slapgene/core";
import type { MoleculeDocument, Primer } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import type { AssemblyPrimerPairView } from "../../src/renderer/src/assembly-model";
import {
  buildPcrIntermediateDocuments,
  createDocumentSteps,
} from "../../src/renderer/src/components/assembly/assembly-creation";
import type {
  FragmentRow,
  RowDesign,
} from "../../src/renderer/src/components/assembly/assembly-helpers";
import type { CreateDocumentPayload } from "../../src/shared/ipc";
import {
  PCR_DOCUMENT_AMPLICON,
  PCR_DOCUMENT_FORWARD_ANNEALER,
  PCR_DOCUMENT_FORWARD_TAIL,
  PCR_DOCUMENT_REGION_END,
  PCR_DOCUMENT_REGION_START,
  PCR_DOCUMENT_REVERSE_ANNEALER,
  PCR_DOCUMENT_REVERSE_TAIL,
  PCR_DOCUMENT_SOURCE,
  reverseComplement,
} from "../fixtures/gibson-next-wave/experiment";

const DATE = "2026-11-24T00:00:00.000Z";
const ROW_KEY = "row-pcr-document";
const AMPLICON_LENGTH = PCR_DOCUMENT_AMPLICON.length;
const FORWARD_EXTENSION = PCR_DOCUMENT_FORWARD_TAIL.length;
const REVERSE_EXTENSION = PCR_DOCUMENT_REVERSE_TAIL.length;

const SOURCE: MoleculeDocument = moleculeDocumentFromDraft({
  documentId: "doc-pcr-source",
  name: "PCR source",
  molecule: "dna",
  topology: "linear",
  residues: PCR_DOCUMENT_SOURCE,
});

function view(
  side: "forward" | "reverse",
  tail: string,
  annealer: string,
): AssemblyPrimerPairView["forward"] {
  return {
    name: `pcr_${side}`,
    sequence: `${tail}${annealer}`,
    bindingRegion: annealer,
    tail,
    siteExtension: "",
    overlapLength: tail.length,
    tmCelsius: 58,
    overlapTmCelsius: 55,
    gcPercent: 50,
    bindingStart: side === "forward" ? PCR_DOCUMENT_REGION_START : PCR_DOCUMENT_REGION_END - 20,
    bindingEnd: side === "forward" ? PCR_DOCUMENT_REGION_START + 20 : PCR_DOCUMENT_REGION_END,
  };
}

function design(overrides: Partial<RowDesign> = {}): RowDesign {
  return {
    pair: {
      forward: view("forward", PCR_DOCUMENT_FORWARD_TAIL, PCR_DOCUMENT_FORWARD_ANNEALER),
      reverse: view("reverse", PCR_DOCUMENT_REVERSE_TAIL, PCR_DOCUMENT_REVERSE_ANNEALER),
    },
    amplicon: {
      residues: PCR_DOCUMENT_AMPLICON,
      length: AMPLICON_LENGTH,
      start: PCR_DOCUMENT_REGION_START,
      end: PCR_DOCUMENT_REGION_END,
      sourceLength: PCR_DOCUMENT_REGION_END - PCR_DOCUMENT_REGION_START,
    },
    origin: "designed",
    refusal: null,
    circularAssembly: false,
    ...overrides,
  };
}

function row(overrides: Partial<FragmentRow> = {}): FragmentRow {
  return {
    rowKey: ROW_KEY,
    kind: "document",
    documentId: SOURCE.documentId,
    name: "PCR insert",
    pastedResidues: "",
    region: "whole",
    selection: null,
    orientation: "+",
    sourceMode: "template",
    design: design(),
    ...overrides,
  };
}

function projection(rows: readonly FragmentRow[]) {
  return buildPcrIntermediateDocuments({ rows, documents: [SOURCE], dateAdded: DATE });
}

const PRODUCT: { readonly payload: CreateDocumentPayload; readonly summary: string } = {
  payload: {
    name: "Assembled product",
    molecule: "dna",
    topology: "circular",
    residues: "ACGTACGTACGT",
  },
  summary: "product summary",
};

function bindingOf(primer: Primer): { start: number; end: number; strand: string } {
  const binding = primer.metadata["binding"];
  if (typeof binding !== "object" || binding === null) throw new Error("no binding metadata");
  return binding as { start: number; end: number; strand: string };
}

describe("GP12-2 PCR intermediate documents", () => {
  it("writes the amplicon payload and the pair's hand-derived footprints", () => {
    const outcome = projection([row()]);
    expect(outcome.refused).toEqual([]);
    expect(outcome.documents).toHaveLength(1);
    const document = outcome.documents[0];
    expect(document).toBeDefined();
    if (document === undefined) return;

    expect(document.rowKey).toBe(ROW_KEY);
    expect(document.name).toBe("PCR insert PCR product");
    expect(document.payload.name).toBe("PCR insert PCR product");
    expect(document.payload.residues).toBe(PCR_DOCUMENT_AMPLICON);
    expect(document.payload.topology).toBe("linear");
    expect(document.payload.molecule).toBe("dna");

    const [forward, reverse] = document.payload.primers ?? [];
    expect(forward).toBeDefined();
    expect(reverse).toBeDefined();
    if (forward === undefined || reverse === undefined) return;

    // Forward: 12-base tail then the first 20 region bases, footprint [12, 32).
    expect(forward.sequence).toBe(`${PCR_DOCUMENT_FORWARD_TAIL}${PCR_DOCUMENT_FORWARD_ANNEALER}`);
    expect(bindingOf(forward)).toEqual({
      start: FORWARD_EXTENSION,
      end: FORWARD_EXTENSION + PCR_DOCUMENT_FORWARD_ANNEALER.length,
      strand: "forward",
    });
    expect(forward.metadata["gibson"]).toMatchObject({
      role: "forward",
      tail: PCR_DOCUMENT_FORWARD_TAIL,
      annealer: PCR_DOCUMENT_FORWARD_ANNEALER,
    });
    expect(fingerprint(document.payload.residues, bindingOf(forward))).toBe(
      PCR_DOCUMENT_FORWARD_ANNEALER,
    );

    // Reverse: 10-base tail then rc(last 20 region bases), footprint [92, 112).
    const reverseStart = AMPLICON_LENGTH - REVERSE_EXTENSION - PCR_DOCUMENT_REVERSE_ANNEALER.length;
    const reverseEnd = AMPLICON_LENGTH - REVERSE_EXTENSION;
    expect(reverse.sequence).toBe(`${PCR_DOCUMENT_REVERSE_TAIL}${PCR_DOCUMENT_REVERSE_ANNEALER}`);
    expect(bindingOf(reverse)).toEqual({
      start: reverseStart,
      end: reverseEnd,
      strand: "reverse",
    });
    expect(reverse.metadata["gibson"]).toMatchObject({
      role: "reverse",
      tail: PCR_DOCUMENT_REVERSE_TAIL,
      annealer: PCR_DOCUMENT_REVERSE_ANNEALER,
    });
    // The top strand under the reverse footprint is the annealer's complement.
    expect(fingerprint(document.payload.residues, bindingOf(reverse))).toBe(
      reverseComplement(PCR_DOCUMENT_REVERSE_ANNEALER),
    );
    // The amplicon's 3' end is the reverse primer's reverse complement.
    expect(PCR_DOCUMENT_AMPLICON.slice(-reverse.sequence.length)).toBe(
      reverseComplement(reverse.sequence),
    );
  });

  it("creates the PCR document first and the product last", () => {
    const outcome = projection([row()]);
    const withDocuments = createDocumentSteps({
      savePcrDocuments: true,
      pcrDocuments: outcome.documents,
      refusals: outcome.refused,
      product: PRODUCT,
    });
    expect(withDocuments.ok).toBe(true);
    if (!withDocuments.ok) return;
    expect(withDocuments.steps).toHaveLength(2);
    expect(withDocuments.steps[0]?.payload.residues).toBe(PCR_DOCUMENT_AMPLICON);
    expect(withDocuments.steps[1]).toBe(PRODUCT);
    expect(withDocuments.steps.map((step) => step.payload.name)).toEqual([
      "PCR insert PCR product",
      "Assembled product",
    ]);

    // Box off: exactly the shipped single product create.
    const withoutDocuments = createDocumentSteps({
      savePcrDocuments: false,
      pcrDocuments: outcome.documents,
      refusals: outcome.refused,
      product: PRODUCT,
    });
    expect(withoutDocuments).toEqual({ ok: true, steps: [PRODUCT] });
  });

  it("names a reversed row whose amplicon is not the reverse-complement of its source", () => {
    // R5: the R2 mapper proves the reversed footprint. Here the fixture keeps
    // the forward amplicon, so the reverse-complement template is not present
    // and the mapper refuses by name instead of writing a shifted document.
    const outcome = projection([row({ orientation: "-" })]);
    expect(outcome.documents).toEqual([]);
    expect(outcome.refused).toHaveLength(1);
    expect(outcome.refused[0]?.code).toBe("pcr-mapping.template-not-found");
    expect(outcome.refused[0]?.rowKey).toBe(ROW_KEY);
  });

  it("refuses a wrap amplicon by name", () => {
    const wrapping = design({
      amplicon: {
        residues: PCR_DOCUMENT_AMPLICON,
        length: AMPLICON_LENGTH,
        start: 500,
        end: 100,
        sourceLength: 200,
      },
    });
    const outcome = projection([row({ design: wrapping })]);
    expect(outcome.documents).toEqual([]);
    expect(outcome.refused).toHaveLength(1);
    expect(outcome.refused[0]?.code).toBe("pcr-mapping.source-topology");

    // GX10: the unsupported intermediate is named in the final status, but
    // the valid assembled product is still created.
    const steps = createDocumentSteps({
      savePcrDocuments: true,
      pcrDocuments: outcome.documents,
      refusals: outcome.refused,
      product: PRODUCT,
    });
    expect(steps.ok).toBe(true);
    if (!steps.ok) return;
    expect(steps.steps.at(-1)?.summary).toContain("PCR insert PCR product");
    expect(steps.steps.at(-1)?.payload).toStrictEqual(PRODUCT.payload);
  });
});

function fingerprint(
  residues: string,
  span: { readonly start: number; readonly end: number },
): string {
  return residues.slice(span.start, span.end);
}
