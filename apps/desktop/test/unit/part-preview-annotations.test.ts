import { describe, expect, it } from "vitest";
import { moleculeDocumentFromDraft, type Feature, type MoleculeDocument } from "@slapgene/core";

import { fragmentPreviewFeatures } from "../../src/renderer/src/components/assembly/part-preview-annotations";
import type { PlannedAmplicon, PlannedPart } from "../../src/renderer/src/assembly-wizard-model";

function feature(
  id: string,
  segments: readonly { readonly start: number; readonly end: number }[],
  strand: "forward" | "reverse" = "forward",
): Feature {
  return {
    id,
    name: id,
    type: "CDS",
    strand,
    location:
      segments.length === 1
        ? { kind: "single", segments: [segments[0] as { start: number; end: number }] }
        : { kind: "joined", segments },
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

function source(): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: "source",
    name: "Source",
    molecule: "dna",
    topology: "linear",
    residues: "ACGT".repeat(25),
    features: [
      feature("F1", [{ start: 10, end: 30 }]),
      feature(
        "F2",
        [
          { start: 50, end: 70 },
          { start: 80, end: 90 },
        ],
        "reverse",
      ),
    ],
    primers: [],
  });
}

function wrappedFeature(
  id: string,
  segments: readonly [
    { readonly start: number; readonly end: number },
    { readonly start: number; readonly end: number },
  ],
): Feature {
  return {
    id,
    name: id,
    type: "CDS",
    strand: "forward",
    location: { kind: "circular-wrap", segments },
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

function part(overrides: Partial<PlannedPart>): PlannedPart {
  return {
    rowKey: "row-0",
    name: "Fragment",
    residues: "ACGT".repeat(25),
    topology: "linear",
    orientation: "+",
    origin: 0,
    length: 100,
    ...overrides,
  };
}

function featureIds(features: readonly Feature[]): string[] {
  return features.map((entry) => entry.id);
}

describe("fragmentPreviewFeatures", () => {
  const amplicon: PlannedAmplicon = {
    residues: "",
    length: 100,
    start: 20,
    end: 80,
    sourceLength: 60,
  };

  it("offsets the template by the forward primer tail in a PCR part", () => {
    const features = fragmentPreviewFeatures({
      part: part({ amplicon }),
      source: source(),
      amplicon,
      forwardTailLength: 20,
    });
    expect(featureIds(features)).toEqual(["F1", "F2"]);
    expect(features[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 20, end: 30 }],
    });
    // F2's second arm is outside the amplified region and is dropped.
    expect(features[1]?.location).toEqual({
      kind: "single",
      segments: [{ start: 50, end: 70 }],
    });
  });

  it("mirrors coordinates and strand for a reverse-oriented part", () => {
    const features = fragmentPreviewFeatures({
      part: part({ amplicon, orientation: "-" }),
      source: source(),
      amplicon,
      forwardTailLength: 20,
    });
    expect(features[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 70, end: 80 }],
    });
    expect(features[0]?.strand).toBe("reverse");
    expect(features[1]?.strand).toBe("forward");
  });

  it("maps a direct source region without a tail offset", () => {
    const features = fragmentPreviewFeatures({
      part: part({
        length: 40,
        source: {
          documentId: "source",
          span: { kind: "range", start: 30, end: 70 },
          preparation: null,
        },
      }),
      source: source(),
      amplicon: null,
      forwardTailLength: 0,
    });
    expect(featureIds(features)).toEqual(["F2"]);
    expect(features[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 20, end: 40 }],
    });
  });

  it("keeps an origin-spanning source feature as a circular wrap on a circular part", () => {
    const circular = moleculeDocumentFromDraft({
      documentId: "source",
      name: "Source",
      molecule: "dna",
      topology: "circular",
      residues: "ACGT".repeat(25),
      features: [
        wrappedFeature("W", [
          { start: 90, end: 100 },
          { start: 0, end: 10 },
        ]),
      ],
      primers: [],
    });
    const features = fragmentPreviewFeatures({
      part: part({
        topology: "circular",
        source: {
          documentId: "source",
          span: { kind: "range", start: 0, end: 100 },
          preparation: null,
        },
      }),
      source: circular,
      amplicon: null,
      forwardTailLength: 0,
    });
    expect(features[0]?.location).toEqual({
      kind: "circular-wrap",
      segments: [
        { start: 0, end: 10 },
        { start: 90, end: 100 },
      ],
    });
  });

  it("keeps the wrap when a circular part is reverse-oriented", () => {
    const circular = moleculeDocumentFromDraft({
      documentId: "source",
      name: "Source",
      molecule: "dna",
      topology: "circular",
      residues: "ACGT".repeat(25),
      features: [
        wrappedFeature("W", [
          { start: 90, end: 100 },
          { start: 0, end: 10 },
        ]),
      ],
      primers: [],
    });
    const features = fragmentPreviewFeatures({
      part: part({
        topology: "circular",
        orientation: "-",
        source: {
          documentId: "source",
          span: { kind: "range", start: 0, end: 100 },
          preparation: null,
        },
      }),
      source: circular,
      amplicon: null,
      forwardTailLength: 0,
    });
    expect(features[0]?.location).toEqual({
      kind: "circular-wrap",
      segments: [
        { start: 90, end: 100 },
        { start: 0, end: 10 },
      ],
    });
    expect(features[0]?.strand).toBe("reverse");
  });

  it("keeps a whole molecule used directly in its own coordinates", () => {
    const features = fragmentPreviewFeatures({
      part: part({ source: { documentId: "source", span: null, preparation: null } }),
      source: source(),
      amplicon: null,
      forwardTailLength: 0,
    });
    expect(featureIds(features)).toEqual(["F1", "F2"]);
    expect(features[1]?.location.kind).toBe("joined");
  });

  it("draws nothing without a source or a known region", () => {
    expect(
      fragmentPreviewFeatures({
        part: part({}),
        source: null,
        amplicon: null,
        forwardTailLength: 0,
      }),
    ).toEqual([]);
    expect(
      fragmentPreviewFeatures({
        part: part({ length: 50 }),
        source: source(),
        amplicon: null,
        forwardTailLength: 0,
      }),
    ).toEqual([]);
  });
});
