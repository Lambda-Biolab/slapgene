import { grouped } from "../../src/renderer/src/components/wizard/grouped-number";
import { describe, expect, it } from "vitest";
import type { Feature, MoleculeDocument, Primer } from "@slapgene/core";
import { tokenValue } from "../../../../packages/ui/src/tokens";

import {
  describeVectorPreparation,
  resolveVectorPreparation,
  type VectorPreparationFacts,
} from "../../src/renderer/src/vector-preparation";
import {
  PREVIEW_TOKENS,
  arcLabel,
  drawableArcs,
  featureSpanLabels,
  productPreviewDocument,
  spanLength,
  vectorPreviewAnnotation,
  vectorPreviewCaption,
  vectorPrimerFootprints,
  vectorPrimerRows,
  type VectorPrimerFacts,
} from "../../src/renderer/src/components/wizard/gibson-preview-model";

/**
 * The preview's annotations are derived from the frozen preparation facts, so
 * these cases assert the drawing inputs against the same reported plasmid the
 * vector-preparation suite uses: 7,235 bp circular, range 2,759–3,347 (589 bp)
 * removed, 6,646 bp kept, opening at 3,348. Sequence content is generated so no
 * long DNA literal is committed; only coordinates matter here.
 */
const LENGTH = 7235;
const RESIDUES = "ACGTTGCAAG".repeat(Math.ceil(LENGTH / 10)).slice(0, LENGTH);

const SOURCE = {
  documentId: "doc-vector",
  name: "pIB2-SEC13-mEGFP",
  residues: RESIDUES,
  topology: "circular" as const,
};

const DOCUMENT = Object.freeze({
  name: SOURCE.name,
  residues: RESIDUES,
}) as Pick<MoleculeDocument, "name" | "residues">;

function replacementFacts(): VectorPreparationFacts {
  const outcome = resolveVectorPreparation({
    source: SOURCE,
    selection: { kind: "range", start: 2758, end: 3347 },
    declared: "replace-region",
  });
  if (!outcome.ok) throw new Error(`the fixture must resolve: ${outcome.message}`);
  return outcome.facts;
}

function wholeFacts(): VectorPreparationFacts {
  const outcome = resolveVectorPreparation({
    source: SOURCE,
    selection: null,
    declared: "whole",
  });
  if (!outcome.ok) throw new Error(`the fixture must resolve: ${outcome.message}`);
  return outcome.facts;
}

function design(overrides: Partial<VectorPrimerFacts["forward"]> = {}): VectorPrimerFacts {
  return {
    forward: {
      name: "vector_forward",
      sequence: "ACGTTGCAAGTCCTAGGCTA",
      bindingStart: 0,
      bindingEnd: 20,
      tmCelsius: 61.2,
      ...overrides,
    },
    reverse: {
      name: "vector_reverse",
      sequence: "TAGCCTAGGACTTGCAACGT",
      bindingStart: 7215,
      bindingEnd: 7235,
      tmCelsius: 60.4,
    },
    amplicon: { residues: "A".repeat(LENGTH), length: LENGTH },
  };
}

describe("preview tokens", () => {
  it("resolves every pass token through the design-token module", () => {
    for (const [name, token] of Object.entries(PREVIEW_TOKENS)) {
      expect(token, `${name} names a custom property`).toMatch(/^--og-color-[a-z-]+$/u);
      expect(tokenValue(token), `${name} resolves`).toMatch(/^#[0-9a-f]{6}$/iu);
    }
  });
});

describe("drawableArcs", () => {
  it("turns a plain half-open span into one drawable arc", () => {
    expect(drawableArcs(10, 20, 100)).toEqual([{ start: 10, end: 20 }]);
  });

  it("splits a span that wraps the origin at the molecule's end", () => {
    expect(drawableArcs(90, 10, 100)).toEqual([
      { start: 90, end: 100 },
      { start: 0, end: 10 },
    ]);
  });

  it("draws nothing for an empty, reversed-without-wrap or invalid span", () => {
    expect(drawableArcs(10, 10, 100)).toEqual([]);
    expect(drawableArcs(10, 10, 0)).toEqual([]);
    expect(drawableArcs(Number.NaN, 4, 100)).toEqual([]);
    expect(drawableArcs(-4, -4, 100)).toEqual([]);
  });

  it("clamps a span that names bases beyond the molecule instead of drawing them", () => {
    expect(drawableArcs(95, 120, 100)).toEqual([{ start: 95, end: 100 }]);
    expect(drawableArcs(110, 120, 100)).toEqual([]);
  });
});

describe("spanLength", () => {
  it("measures a plain and an origin-crossing span", () => {
    expect(spanLength({ start: 2758, end: 3347 }, LENGTH)).toBe(589);
    expect(spanLength({ start: 7200, end: 100 }, LENGTH)).toBe(135);
    expect(spanLength({ start: 10, end: 10 }, LENGTH)).toBe(0);
  });
});

describe("arcLabel", () => {
  it("formats 1-based inclusive coordinates with grouping, as the sentence does", () => {
    expect(
      arcLabel([
        { start: 0, end: 2758 },
        { start: 3347, end: 7235 },
      ]),
    ).toBe("1-2,758 + 3,348-7,235");
    expect(arcLabel([])).toBe("none");
    expect(grouped(6646)).toBe("6,646");
  });
});

describe("vectorPreviewAnnotation", () => {
  it("draws the source's kept arcs, the removed arc and the junction from the facts", () => {
    const facts = replacementFacts();
    const annotation = vectorPreviewAnnotation(facts, LENGTH);
    expect(annotation.kept).toEqual([
      { start: 3347, end: 7235 },
      { start: 0, end: 2758 },
    ]);
    expect(annotation.removed).toEqual([{ start: 2758, end: 3347 }]);
    // The junction is the one base the molecule opens at, not a guessed window.
    expect(annotation.junction).toEqual({ start: 3347, end: 3348 });
  });

  it("marks nothing as removed for a whole circular vector", () => {
    const facts = wholeFacts();
    const annotation = vectorPreviewAnnotation(facts, LENGTH);
    expect(annotation.kept).toEqual([{ start: 0, end: LENGTH }]);
    expect(annotation.removed).toEqual([]);
    expect(annotation.junction).toBeNull();
  });

  it("marks the last base of the molecule without leaving the sequence", () => {
    const facts: VectorPreparationFacts = {
      ...wholeFacts(),
      junction: { position: LENGTH - 1, kind: "cut" },
    };
    expect(vectorPreviewAnnotation(facts, LENGTH).junction).toEqual({
      start: LENGTH - 1,
      end: LENGTH,
    });
  });
});

describe("vectorPreviewCaption", () => {
  it("states source, planned length, kept arcs, removed length and junction from the facts", () => {
    const facts = replacementFacts();
    const caption = vectorPreviewCaption(facts, DOCUMENT);
    expect(caption.rows).toEqual([
      { label: "Source", value: "pIB2-SEC13-mEGFP · 7,235 bp" },
      { label: "Planned length", value: "6,646 bp" },
      { label: "Kept", value: "3,348-7,235 + 1-2,758 (6,646 bp)" },
      { label: "Removed", value: "2,759-3,347 (589 bp)" },
      { label: "Junction", value: "3,348 (region)" },
      { label: "Mechanism", value: "pcr" },
    ]);
    expect(caption.plannedLength).toBe(6646);
    expect(caption.plannedOrigin).toBe(3347);
    expect(caption.removedLength).toBe(589);
    // The sentence is the model's, not a second composition of the same facts.
    expect(caption.sentence).toBe(describeVectorPreparation(facts));
    expect(caption.sentence).toContain("Replace 2,759-3,347 (589 bp)");
    expect(caption.sentence).toContain("6,646 bp");
  });

  it("says none for a whole circular vector rather than inventing a junction", () => {
    const caption = vectorPreviewCaption(wholeFacts(), DOCUMENT);
    expect(caption.removedLabel).toBe("none");
    expect(caption.junctionLabel).toBe("none");
    expect(caption.removedLength).toBe(0);
    expect(caption.plannedLength).toBe(LENGTH);
    expect(caption.plannedOrigin).toBe(0);
  });
});

describe("vectorPrimerFootprints", () => {
  it("maps both binding spans from the rotated plan into source coordinates", () => {
    const footprints = vectorPrimerFootprints(design(), {
      origin: 2846,
      sourceLength: LENGTH,
      orientation: "+",
    });
    expect(footprints).toHaveLength(2);
    const [forward, reverse] = footprints;
    expect(forward?.side).toBe("forward");
    expect(forward?.label).toBe("2847\u20132866");
    expect(forward?.arcs).toEqual([{ start: 2846, end: 2866 }]);
    expect(forward?.strand).toBe("+");
    expect(forward?.tailLength).toBe(0);
    expect(reverse?.side).toBe("reverse");
    expect(reverse?.label).toBe("2827\u20132846");
    expect(reverse?.arcs).toEqual([{ start: 2826, end: 2846 }]);
    expect(reverse?.strand).toBe("-");
  });

  it("splits a footprint that crosses the source origin into two arcs", () => {
    const footprints = vectorPrimerFootprints(design({ bindingStart: 0, bindingEnd: 100 }), {
      origin: 7200,
      sourceLength: LENGTH,
      orientation: "+",
    });
    expect(footprints[0]?.arcs).toEqual([
      { start: 7200, end: LENGTH },
      { start: 0, end: 65 },
    ]);
    expect(footprints[0]?.label).toBe("7201\u20137235 + 1\u201365");
  });

  it("publishes no top-strand footprint for a reverse-complement plan", () => {
    expect(
      vectorPrimerFootprints(design(), {
        origin: 2846,
        sourceLength: LENGTH,
        orientation: "-",
      }),
    ).toEqual([]);
    expect(
      vectorPrimerFootprints(null, { origin: 0, sourceLength: LENGTH, orientation: "+" }),
    ).toEqual([]);
  });

  it("reports the 5' bases outside the footprint and the GC when the model publishes it", () => {
    const withTail = vectorPrimerFootprints(
      design({ sequence: "GGGGGACGTTGCAAGTCCTAGGCTA", gcPercent: 55 }),
      { origin: 0, sourceLength: LENGTH, orientation: "+" },
    );
    expect(withTail[0]?.tailLength).toBe(5);
    expect(withTail[0]?.gcPercent).toBe(55);
    // A caller that supplies no GC is shown as unavailable, never derived.
    expect(
      vectorPrimerFootprints(design(), {
        origin: 0,
        sourceLength: LENGTH,
        orientation: "+",
      })[0]?.gcPercent,
    ).toBeNull();
  });
});

describe("vectorPrimerRows", () => {
  it("keeps the designed sequence, Tm and GC on a reverse-complement plan", () => {
    const rows = vectorPrimerRows(design({ gcPercent: 55 }), {
      origin: 2846,
      sourceLength: LENGTH,
      orientation: "-",
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      side: "forward",
      sequence: design().forward.sequence,
      tmCelsius: 61.2,
      gcPercent: 55,
      sourceLabel: null,
      strand: null,
      bindingLength: 20,
      tailLength: 0,
      arcs: [],
    });
    expect(rows[1]).toMatchObject({
      side: "reverse",
      sequence: design().reverse.sequence,
      tmCelsius: 60.4,
      sourceLabel: null,
      strand: null,
    });
    // The source footprint is the one thing the reverse plan cannot publish.
    expect(
      vectorPrimerFootprints(design(), {
        origin: 2846,
        sourceLength: LENGTH,
        orientation: "-",
      }),
    ).toEqual([]);
  });

  it("publishes the source label and strand on a forward plan", () => {
    const [forward, reverse] = vectorPrimerRows(design(), {
      origin: 2846,
      sourceLength: LENGTH,
      orientation: "+",
    });
    expect(forward).toMatchObject({
      sourceLabel: "2847\u20132866",
      strand: "+",
      bindingLength: 20,
      tailLength: 0,
    });
    expect(reverse).toMatchObject({
      sourceLabel: "2827\u20132846",
      strand: "-",
    });
  });
});

describe("the product preview document", () => {
  const feature: Feature = {
    id: "feature-vector",
    name: "vector feature",
    type: "CDS",
    strand: "forward",
    location: { kind: "single", segments: [{ start: 200, end: 260 }] },
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
  const joined: Feature = {
    ...feature,
    id: "feature-joined",
    name: "joined feature",
    location: {
      kind: "joined",
      segments: [
        { start: 300, end: 320 },
        { start: 400, end: 410 },
      ],
    },
  };
  const primer: Primer = {
    id: "gibson:row-0:forward",
    name: "insert_forward",
    sequence: "ACGTACGTACGTACGTACGT",
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: "2026-11-15T00:00:00.000Z",
    metadata: {
      binding: { start: 200, end: 220, strand: "forward" },
      snapgene: {
        parsedName: "insert_forward",
        parsedSequence: "ACGTACGTACGTACGTACGT",
        bindingSite: { location: "200-219", boundStrand: "0" },
      },
    },
  };

  const payload = {
    name: "Gibson product",
    molecule: "dna" as const,
    topology: "circular" as const,
    residues: "ACGT".repeat(200),
    features: [feature, joined],
    primers: [primer],
  };

  it("copies the payload's residues, topology, features and primers verbatim", () => {
    const document = productPreviewDocument(payload);
    expect(document.documentId).toBe("assembly-product-preview");
    expect(document.name).toBe("Gibson product");
    expect(document.residues).toBe(payload.residues);
    expect(document.residues.length).toBe(800);
    expect(document.topology).toBe("circular");
    expect(document.features).toEqual(payload.features);
    expect(document.primers).toEqual(payload.primers);
  });

  it("projects the same feature spans the payload names", () => {
    expect(featureSpanLabels(payload.features)).toEqual(["200-260", "300-320+400-410"]);
  });

  it("leaves features and primers empty when the payload omits them, as the create channel does", () => {
    const document = productPreviewDocument({
      name: "bare",
      molecule: "dna",
      topology: "linear",
      residues: "ACGT",
    });
    expect(document.features).toEqual([]);
    expect(document.primers).toEqual([]);
  });
});
