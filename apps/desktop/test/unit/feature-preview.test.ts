import { describe, expect, it } from "vitest";
import { moleculeDocumentFromDraft, type MoleculeDocument } from "@slapgene/core";

import { featurePreviewFor } from "../../src/renderer/src/feature-preview";

function document(): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: "preview-source",
    name: "Preview source",
    molecule: "dna",
    topology: "circular",
    residues: "ACGT".repeat(25),
    features: [],
    primers: [],
  });
}

const STYLE = {
  name: "CDS",
  type: "CDS",
  strand: "reverse",
  color: "#aa3355",
} as const;

describe("featurePreviewFor", () => {
  it("projects a slice covering the outer span and rebases the segments", () => {
    const preview = featurePreviewFor(
      document(),
      [
        { start: 11, end: 20 },
        { start: 31, end: 40 },
      ],
      STYLE,
    );
    expect(preview).not.toBeNull();
    if (preview === null) return;
    expect(preview.spanLength).toBe(30);
    expect(preview.segmentCount).toBe(2);
    expect(preview.splicedLength).toBe(20);
    expect(preview.document.residues.length).toBe(30);
    expect(preview.document.topology).toBe("linear");
    const feature = preview.document.features[0];
    expect(feature?.name).toBe("CDS");
    expect(feature?.strand).toBe("reverse");
    expect(feature?.color).toBe("#aa3355");
    expect(feature?.location).toEqual({
      kind: "joined",
      segments: [
        { start: 0, end: 10 },
        { start: 20, end: 30 },
      ],
    });
  });

  it("sorts the draft and keeps a single segment single", () => {
    const preview = featurePreviewFor(
      document(),
      [
        { start: 31, end: 40 },
        { start: 5, end: 9 },
      ],
      { ...STYLE, name: "  ", type: "  ", color: "  " },
    );
    expect(preview).not.toBeNull();
    if (preview === null) return;
    expect(preview.spanLength).toBe(36);
    expect(preview.segmentCount).toBe(2);
    const feature = preview.document.features[0];
    expect(feature?.name).toBe("Feature");
    expect(feature?.type).toBe("misc_feature");
    expect(feature?.color).toBeNull();
    expect(feature?.location.kind).toBe("joined");
  });

  it("draws one contiguous segment and its inclusive length", () => {
    const preview = featurePreviewFor(document(), [{ start: 5, end: 9 }], STYLE);
    expect(preview?.spanLength).toBe(5);
    expect(preview?.splicedLength).toBe(5);
    expect(preview?.document.features[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 0, end: 5 }],
    });
  });

  it("clamps oversized text and drops an oversized colour instead of failing", () => {
    const preview = featurePreviewFor(document(), [{ start: 5, end: 9 }], {
      name: "n".repeat(2_000),
      type: "t".repeat(2_000),
      strand: "forward",
      color: "#".repeat(100),
    });
    expect(preview).not.toBeNull();
    if (preview === null) return;
    const feature = preview.document.features[0];
    expect(feature?.name).toHaveLength(1_024);
    expect(feature?.type).toHaveLength(1_024);
    expect(feature?.color).toBeNull();
  });

  it("refuses an incomplete or out-of-range draft instead of guessing", () => {
    for (const segments of [
      [{ start: 0, end: 5 }],
      [{ start: 5, end: 4 }],
      [{ start: 5, end: 101 }],
      [{ start: 5.5, end: 9 }],
      [],
    ]) {
      expect(featurePreviewFor(document(), segments, STYLE)).toBeNull();
    }
  });

  it("refuses a missing or non-DNA document", () => {
    expect(featurePreviewFor(null, [{ start: 1, end: 4 }], STYLE)).toBeNull();
    const protein = moleculeDocumentFromDraft({
      documentId: "protein",
      name: "Protein",
      molecule: "protein",
      topology: "linear",
      residues: "MKAV",
      features: [],
      primers: [],
    });
    expect(featurePreviewFor(protein, [{ start: 1, end: 2 }], STYLE)).toBeNull();
  });
});
