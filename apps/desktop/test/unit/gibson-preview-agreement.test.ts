import { describe, expect, it } from "vitest";
import type { Feature, Primer } from "@slapgene/core";

import { projectDocument } from "../../../../packages/ove-adapter/src/projection";

import { remapGibsonFeatures } from "../../src/renderer/src/annotation-remap";
import { gibsonCreation, gibsonPrimers } from "../../src/renderer/src/assembly-model";
import { createPayloadFromProduct } from "../../src/shared/document-creation";
import {
  describeVectorPreparation,
  resolveVectorPreparation,
} from "../../src/renderer/src/vector-preparation";
import { originalSpan, originalSpanLabel } from "../../src/renderer/src/assembly-wizard-model";
import {
  productPreviewDocument,
  vectorPreviewAnnotation,
  vectorPreviewCaption,
  vectorPrimerFootprints,
} from "../../src/renderer/src/components/wizard/gibson-preview-model";
import {
  inspectPrimer,
  primerHighlightSpans,
} from "../../src/renderer/src/components/wizard/primer-inspection";
import type { AssemblyPrimerPairView } from "../../src/renderer/src/assembly-model";

/**
 * Preview-versus-document agreement.
 *
 * The two previews are only honest if they show what creation will write. This
 * suite builds one product the way the create path does (the shared feature
 * remap, the shared primer placement, `createPayloadFromProduct`) and then
 * compares, across independent functions:
 *
 *  - the product preview's document and the payload the create channel receives
 *    agree on length, feature count and one feature's span;
 *  - the adapter projection the OVE map actually draws agrees with both;
 *  - the History node's recorded length agrees with the preview length;
 *  - the designed primers' product spans are the ones the map is given;
 *  - the planned-vector preview's kept and removed arcs tile the source exactly,
 *    and its primer coordinates are the panel's.
 */
const PRODUCT_LENGTH = 960;
const PRODUCT = "ACGT".repeat(PRODUCT_LENGTH / 4);
const VECTOR_FEATURE_START = 137;
const VECTOR_FEATURE_END = 157;
const INSERT_PRODUCT_START = 900;
const SOURCE_VECTOR_LENGTH = 1000;

function feature(id: string, name: string, start: number, end: number): Feature {
  return {
    id,
    name,
    type: "CDS",
    strand: "forward",
    location: { kind: "single", segments: [{ start, end }] },
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

function remap(): readonly Feature[] {
  const remapped = remapGibsonFeatures(
    [
      {
        kind: "rotated",
        role: "vector",
        documentId: "doc-vector",
        features: [
          feature("vec-feature", "vector feature", VECTOR_FEATURE_START, VECTOR_FEATURE_END),
        ],
        productStart: 0,
        windowLength: INSERT_PRODUCT_START,
        productLength: PRODUCT_LENGTH,
        sourceLength: SOURCE_VECTOR_LENGTH,
        rotation: 0,
        reversed: false,
      },
      {
        kind: "window",
        role: "insert",
        documentId: "doc-insert",
        features: [feature("insert-feature", "insert CDS", 200, 260)],
        productStart: INSERT_PRODUCT_START,
        windowLength: 60,
        productLength: PRODUCT_LENGTH,
        sourceStart: 200,
        sourceEnd: 260,
        reversed: false,
      },
    ],
    PRODUCT_LENGTH,
    "circular",
  );
  if (!remapped.ok) throw new Error(`the fixture must remap: ${remapped.message}`);
  return remapped.features;
}

/** The reverse complement of a short fixture site; keeps the pairs consistent. */
function complement(residues: string): string {
  return residues
    .split("")
    .reverse()
    .map((base) => ({ A: "T", C: "G", G: "C", T: "A" })[base] ?? base)
    .join("");
}

function createdPrimers(): readonly Primer[] {
  const forwardSite = PRODUCT.slice(910, 930);
  const reverseSite = PRODUCT.slice(940, 960);
  const dateAdded = "2026-11-15T00:00:00.000Z";
  const pair: AssemblyPrimerPairView = {
    forward: {
      name: "insert_forward",
      sequence: `TTTTTTTTTTTTTTTTTTTT${forwardSite}`,
      bindingRegion: forwardSite,
      tail: "TTTTTTTTTTTTTTTTTTTT",
      siteExtension: "",
      overlapLength: 20,
      tmCelsius: 60,
      overlapTmCelsius: 50,
      gcPercent: 50,
      bindingStart: 10,
      bindingEnd: 30,
    },
    reverse: {
      name: "insert_reverse",
      sequence: `AAAAAAAAAAAAAAAAAAAA${complement(reverseSite)}`,
      bindingRegion: complement(reverseSite),
      tail: "AAAAAAAAAAAAAAAAAAAA",
      siteExtension: "",
      overlapLength: 20,
      tmCelsius: 60,
      overlapTmCelsius: 50,
      gcPercent: 50,
      bindingStart: 40,
      bindingEnd: 60,
    },
  };
  const outcome = gibsonPrimers({
    rowKey: "row-0",
    sourceDocumentId: "doc-insert",
    insertProductStart: INSERT_PRODUCT_START,
    regionLength: 60,
    orientation: "forward",
    pair,
    dateAdded,
  });
  if (!outcome.ok) throw new Error(`the fixture must place primers: ${outcome.message}`);
  return outcome.primers;
}

describe("the product preview agrees with the created document", () => {
  const features = remap();
  const primers = createdPrimers();
  const payload = createPayloadFromProduct({
    product: PRODUCT,
    name: "Gibson product",
    topology: "circular",
    features,
    primers,
  });

  it("agrees on length", () => {
    const document = productPreviewDocument(payload);
    expect(payload.residues.length).toBe(PRODUCT_LENGTH);
    expect(document.residues.length).toBe(payload.residues.length);
    expect(document.topology).toBe("circular");
    const projection = projectDocument(document, { surfaceId: "gibson-agreement" });
    expect(projection.sequenceData.size).toBe(PRODUCT_LENGTH);
  });

  it("agrees on the feature count", () => {
    const document = productPreviewDocument(payload);
    expect(payload.features).toHaveLength(2);
    expect(document.features).toHaveLength(payload.features?.length ?? 0);
    const projection = projectDocument(document, { surfaceId: "gibson-agreement" });
    expect(projection.sequenceData.features).toHaveLength(2);
  });

  it("agrees on one feature's span, in the map's own inclusive coordinates", () => {
    const document = productPreviewDocument(payload);
    const mapped = document.features[0]?.location.segments[0];
    expect(mapped).toEqual({ start: VECTOR_FEATURE_START, end: VECTOR_FEATURE_END });
    const projection = projectDocument(document, { surfaceId: "gibson-agreement" });
    const drawn = projection.sequenceData.features[0];
    // The adapter converts the core half-open span to OVE's inclusive end.
    expect(drawn?.start).toBe(VECTOR_FEATURE_START);
    expect(drawn?.end).toBe(VECTOR_FEATURE_END - 1);
  });

  it("agrees on the designed primers' product spans", () => {
    const document = productPreviewDocument(payload);
    expect(document.primers).toEqual(primers);
    expect(document.primers.map((primer) => primer.metadata["binding"])).toEqual([
      { start: 910, end: 930, strand: "forward" },
      { start: 940, end: 960, strand: "reverse" },
    ]);
    const projection = projectDocument(document, { surfaceId: "gibson-agreement" });
    expect(projection.sequenceData.primers).toHaveLength(2);
  });

  it("agrees with the length the creation node records", () => {
    const creation = gibsonCreation({
      vectorName: "vector",
      vectorLinearization: "direct",
      enzyme: null,
      site: null,
      vectorRegion: null,
      vectorPrimers: null,
      fragments: [],
      productLength: PRODUCT_LENGTH,
      productSelection: { index: 0, count: 1 },
    });
    expect(creation.parameters["length"]).toBe(PRODUCT_LENGTH);
    expect(creation.label).toContain(`${String(PRODUCT_LENGTH)} bp`);
  });
});

describe("the planned-vector preview agrees with the source and the panel", () => {
  const length = 7235;
  const residues = "ACGTTGCAAG".repeat(Math.ceil(length / 10)).slice(0, length);
  const source = {
    documentId: "doc-vector",
    name: "pIB2-SEC13-mEGFP",
    residues,
    topology: "circular" as const,
  };

  it("tiles the source exactly with its kept and removed arcs", () => {
    const outcome = resolveVectorPreparation({
      source,
      selection: { kind: "range", start: 2758, end: 3347 },
      declared: "replace-region",
    });
    if (!outcome.ok) throw new Error(outcome.message);
    const caption = vectorPreviewCaption(outcome.facts, source);
    const annotation = vectorPreviewAnnotation(outcome.facts, length);
    const covered =
      annotation.kept.reduce((sum, arc) => sum + (arc.end - arc.start), 0) +
      annotation.removed.reduce((sum, arc) => sum + (arc.end - arc.start), 0);
    expect(covered).toBe(length);
    expect(annotation.kept.length + annotation.removed.length).toBeGreaterThanOrEqual(2);
    expect(caption.plannedLength).toBe(outcome.facts.retainedLength);
    expect(caption.plannedLength + caption.removedLength).toBe(length);
    // The caption sentence is the model's, not a second composition.
    expect(caption.sentence).toBe(describeVectorPreparation(outcome.facts));
  });

  it("reports primer coordinates exactly as the Vector tab's remap does", () => {
    const design = {
      forward: {
        name: "vector_forward",
        sequence: "ACGTACGTACGTACGTACGT",
        bindingStart: 0,
        bindingEnd: 20,
        tmCelsius: 61.2,
      },
      reverse: {
        name: "vector_reverse",
        sequence: "TGCATGCATGCATGCATGCA",
        bindingStart: 7215,
        bindingEnd: 7235,
        tmCelsius: 60.4,
      },
      amplicon: { residues, length },
    };
    const origin = 2846;
    const footprints = vectorPrimerFootprints(design, {
      origin,
      sourceLength: length,
      orientation: "+",
    });
    const forward = originalSpanLabel(
      originalSpan(origin, length, design.forward.bindingStart, design.forward.bindingEnd),
      length,
    );
    const reverse = originalSpanLabel(
      originalSpan(origin, length, design.reverse.bindingStart, design.reverse.bindingEnd),
      length,
    );
    expect(footprints.map((footprint) => footprint.label)).toEqual([forward, reverse]);
    // The footprints are drawable on the source, so their arcs stay in range.
    for (const footprint of footprints) {
      for (const arc of footprint.arcs) {
        expect(arc.start).toBeGreaterThanOrEqual(0);
        expect(arc.end).toBeLessThanOrEqual(length);
        expect(arc.start).toBeLessThan(arc.end);
      }
    }
    expect(design.amplicon.length).toBe(length);
  });

  it("marks the same binding footprints the row editor reports", () => {
    const pair: AssemblyPrimerPairView = {
      forward: {
        name: "insert_forward",
        sequence: "GGGGGGGGGGGGGGGGGGGGACGTACGTACGTACGTACGT",
        bindingRegion: "ACGTACGTACGTACGTACGT",
        tail: "G".repeat(20),
        siteExtension: "",
        overlapLength: 20,
        tmCelsius: 60,
        overlapTmCelsius: 50,
        gcPercent: 50,
        bindingStart: 100,
        bindingEnd: 120,
      },
      reverse: {
        name: "insert_reverse",
        sequence: "CCCCCCCCCCCCCCCCCCCCACGTACGTACGTACGTACGT",
        bindingRegion: "ACGTACGTACGTACGTACGT",
        tail: "C".repeat(20),
        siteExtension: "",
        overlapLength: 20,
        tmCelsius: 60,
        overlapTmCelsius: 50,
        gcPercent: 50,
        bindingStart: 20,
        bindingEnd: 40,
      },
    };
    const highlighted = primerHighlightSpans(pair);
    expect(highlighted.forward).toEqual([{ start: 100, end: 120 }]);
    expect(highlighted.reverse).toEqual([{ start: 20, end: 40 }]);
    // The panel's source line is the same remap applied to the same span.
    const row = inspectPrimer(pair.forward, "forward", {
      source: { origin: 0, length: 500 },
    });
    expect(row.sourceText).toBe("source 101–120");
    expect(row.bindingSpans).toEqual(highlighted.forward);
  });
});
