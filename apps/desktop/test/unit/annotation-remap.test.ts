import type { Feature } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  remapGibsonFeatures,
  type GibsonRotatedFeatureWindow,
  type GibsonSliceFeatureWindow,
} from "../../src/renderer/src/annotation-remap";

function feature(
  id: string,
  name: string,
  segments: readonly { readonly start: number; readonly end: number }[],
  kind: "single" | "joined" | "circular-wrap" = segments.length === 1 ? "single" : "joined",
): Feature {
  return {
    id,
    name,
    type: kind === "circular-wrap" ? "misc_feature" : "CDS",
    strand: "forward",
    location: { kind, segments },
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

function rotated(overrides: Partial<GibsonRotatedFeatureWindow> = {}): GibsonRotatedFeatureWindow {
  return {
    kind: "rotated",
    role: "vector",
    documentId: "doc-vector",
    features: [],
    productStart: 0,
    windowLength: 200,
    productLength: 260,
    sourceLength: 200,
    rotation: 63,
    reversed: false,
    ...overrides,
  };
}

function slice(overrides: Partial<GibsonSliceFeatureWindow> = {}): GibsonSliceFeatureWindow {
  return {
    kind: "window",
    role: "insert",
    documentId: "doc-insert",
    features: [],
    productStart: 200,
    windowLength: 60,
    productLength: 260,
    sourceStart: 20,
    sourceEnd: 80,
    reversed: false,
    ...overrides,
  };
}

describe("Gibson feature remap", () => {
  it("moves the vector feature by the cut rotation and the CDS into the insert", () => {
    const outcome = remapGibsonFeatures(
      [
        rotated({ features: [feature("vec-marker", "VEC_MARKER", [{ start: 0, end: 20 }])] }),
        slice({ features: [feature("cds", "INSERT_CDS", [{ start: 20, end: 80 }])] }),
      ],
      260,
      "circular",
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.features.map((entry) => entry.name)).toEqual(["VEC_MARKER", "INSERT_CDS"]);
    expect(outcome.features[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 137, end: 157 }],
    });
    expect(outcome.features[1]?.location).toEqual({
      kind: "single",
      segments: [{ start: 200, end: 260 }],
    });
    // Product-local ids: two sources with the same feature id cannot collide.
    expect(outcome.features.map((entry) => entry.id)).toEqual([
      "gibson:vector:doc-vector:vec-marker",
      "gibson:insert:doc-insert:cds",
    ]);
    expect(outcome.excluded).toEqual([]);
  });

  it("collapses a rotated source wrap that became one contiguous interval", () => {
    const outcome = remapGibsonFeatures(
      [
        rotated({
          features: [
            feature(
              "wrap",
              "origin feature",
              [
                { start: 190, end: 200 },
                { start: 0, end: 10 },
              ],
              "circular-wrap",
            ),
          ],
        }),
      ],
      260,
      "circular",
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.features[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 127, end: 147 }],
    });
  });

  it("keeps a full-molecule vector annotation on the vector's own span", () => {
    const outcome = remapGibsonFeatures(
      [rotated({ features: [feature("whole", "whole vector", [{ start: 0, end: 200 }])] })],
      260,
      "circular",
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.features[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 0, end: 200 }],
    });
  });

  it("keeps a feature that crosses the vector/insert fusion junction as a clipped partial", () => {
    // The rotation cut at 63 falls inside this feature and the vector keeps
    // source 63..200 + 0..13, so only the feature's source 63..70 piece survives.
    const outcome = remapGibsonFeatures(
      [
        rotated({
          windowLength: 150,
          features: [feature("split", "split gene", [{ start: 55, end: 70 }])],
        }),
      ],
      260,
      "circular",
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.features[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 0, end: 7 }],
    });
    expect(outcome.features[0]?.qualifiers.at(-1)?.value).toContain("clipped");
    expect(outcome.partial).toEqual([
      { id: "split", name: "split gene", role: "vector", reason: "crosses-junction" },
    ]);
  });

  it("excludes a feature wholly outside the window instead of clipping it", () => {
    const outcome = remapGibsonFeatures(
      [
        slice({
          features: [
            feature("outside", "flank feature", [{ start: 90, end: 100 }]),
            feature("inside", "kept feature", [{ start: 30, end: 40 }]),
          ],
        }),
      ],
      260,
      "circular",
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.features.map((entry) => entry.name)).toEqual(["kept feature"]);
    expect(outcome.excluded).toEqual([
      {
        id: "outside",
        name: "flank feature",
        role: "insert",
        reason: "outside-window",
      },
    ]);
    expect(outcome.features[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 210, end: 220 }],
    });
  });

  it("keeps a joined feature's inside segments as a joined location", () => {
    const outcome = remapGibsonFeatures(
      [
        slice({
          features: [
            feature(
              "joined",
              "two-exon feature",
              [
                { start: 30, end: 40 },
                { start: 50, end: 60 },
              ],
              "joined",
            ),
          ],
        }),
      ],
      260,
      "circular",
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.features[0]?.location).toEqual({
      kind: "joined",
      segments: [
        { start: 210, end: 220 },
        { start: 230, end: 240 },
      ],
    });
  });

  it("keeps the inside segment of a joined feature and reports the lost exon as partial", () => {
    const outcome = remapGibsonFeatures(
      [
        slice({
          features: [
            feature(
              "joined",
              "two-exon feature",
              [
                { start: 30, end: 40 },
                { start: 90, end: 100 },
              ],
              "joined",
            ),
          ],
        }),
      ],
      260,
      "circular",
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.features[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 210, end: 220 }],
    });
    expect(outcome.features[0]?.qualifiers.at(-1)?.value).toContain("clipped");
    expect(outcome.partial).toEqual([
      {
        id: "joined",
        name: "two-exon feature",
        role: "insert",
        reason: "segment-outside-window",
      },
    ]);
  });

  it("keeps a circular-wrap feature with one arm in the removed vector arc", () => {
    // The vector keeps source 100..200 + 0..50; source 60..70 is removed. The
    // wrap feature's high piece is in the removed arc and its low piece is in
    // the kept arc, so the low piece survives as a partial single.
    const outcome = remapGibsonFeatures(
      [
        rotated({
          features: [
            feature(
              "removed-wrap",
              "removed-arc feature",
              [
                { start: 60, end: 70 },
                { start: 10, end: 20 },
              ],
              "circular-wrap",
            ),
          ],
          windowLength: 150,
          rotation: 100,
        }),
      ],
      260,
      "circular",
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.features[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 110, end: 120 }],
    });
    expect(outcome.features[0]?.qualifiers.at(-1)?.value).toContain("clipped");
    expect(outcome.partial).toEqual([
      {
        id: "removed-wrap",
        name: "removed-arc feature",
        role: "vector",
        reason: "segment-outside-window",
      },
    ]);
  });

  it("clips a whole-molecule vector feature to the kept arc instead of refusing", () => {
    // The whole source is not wholly inside a window that removed 50 bases; the
    // surviving 150 bases are kept and the annotation is marked partial.
    const outcome = remapGibsonFeatures(
      [
        rotated({
          features: [feature("whole", "whole vector", [{ start: 0, end: 200 }])],
          windowLength: 150,
          rotation: 0,
        }),
      ],
      260,
      "circular",
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.features[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 0, end: 150 }],
    });
    expect(outcome.features[0]?.qualifiers.at(-1)?.value).toContain("clipped");
    expect(outcome.partial).toEqual([
      { id: "whole", name: "whole vector", role: "vector", reason: "crosses-junction" },
    ]);
  });

  it("mirrors and strand-flips a reversed insert window", () => {
    const outcome = remapGibsonFeatures(
      [
        slice({
          features: [{ ...feature("f", "reversed", [{ start: 20, end: 30 }]), strand: "forward" }],
          reversed: true,
        }),
      ],
      260,
      "circular",
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.features[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 250, end: 260 }],
    });
    expect(outcome.features[0]?.strand).toBe("reverse");
  });

  it("writes a sorted circular-wrap for a window that crosses the product origin", () => {
    const outcome = remapGibsonFeatures(
      [
        {
          kind: "window",
          role: "insert",
          documentId: "doc-last",
          features: [feature("wrap", "origin feature", [{ start: 2, end: 8 }])],
          productStart: 95,
          windowLength: 10,
          productLength: 100,
          sourceStart: 0,
          sourceEnd: 10,
          reversed: false,
        },
      ],
      100,
      "circular",
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.features[0]?.location).toEqual({
      kind: "circular-wrap",
      segments: [
        { start: 97, end: 100 },
        { start: 0, end: 3 },
      ],
    });
  });

  it("refuses a reversed vector rather than guessing the mirrored coordinates", () => {
    const outcome = remapGibsonFeatures(
      [
        rotated({
          reversed: true,
          features: [feature("v", "marker", [{ start: 0, end: 20 }])],
        }),
      ],
      260,
      "circular",
    );
    expect(outcome).toMatchObject({
      ok: false,
      code: "assembly.gibson.feature-remap-unsupported",
    });
  });

  it("refuses two source features that would share one product id", () => {
    const outcome = remapGibsonFeatures(
      [
        slice({
          features: [
            feature("dup", "first", [{ start: 20, end: 30 }]),
            feature("dup", "second", [{ start: 40, end: 50 }]),
          ],
        }),
      ],
      260,
      "circular",
    );
    expect(outcome).toMatchObject({ ok: false, code: "assembly.gibson.feature-id" });
  });

  it("refuses a wrap that cannot be expressed on a linear product", () => {
    const outcome = remapGibsonFeatures(
      [
        {
          kind: "window",
          role: "insert",
          documentId: "doc-last",
          features: [feature("wrap", "origin feature", [{ start: 2, end: 8 }])],
          productStart: 95,
          windowLength: 10,
          productLength: 100,
          sourceStart: 0,
          sourceEnd: 10,
          reversed: false,
        },
      ],
      100,
      "linear",
    );
    expect(outcome).toMatchObject({
      ok: false,
      code: "assembly.gibson.feature-unrepresentable",
    });
  });

  it("places a vector and two insert windows, flipping the reversed fragment's strand", () => {
    const productLength = 380;
    const outcome = remapGibsonFeatures(
      [
        rotated({
          features: [feature("vec-marker", "VEC_MARKER", [{ start: 0, end: 20 }])],
          productLength,
        }),
        slice({
          partName: "A",
          documentId: "doc-a",
          features: [feature("a-cds", "A_CDS", [{ start: 20, end: 80 }])],
          productStart: 200,
          windowLength: 60,
          productLength,
          sourceStart: 20,
          sourceEnd: 80,
        }),
        slice({
          partName: "B",
          documentId: "doc-b",
          features: [feature("b-cds", "B_CDS", [{ start: 30, end: 50 }])],
          productStart: 260,
          windowLength: 60,
          productLength,
          sourceStart: 20,
          sourceEnd: 80,
          reversed: true,
        }),
      ],
      productLength,
      "circular",
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.features.map((entry) => entry.name)).toEqual(["VEC_MARKER", "A_CDS", "B_CDS"]);
    expect(outcome.features.map((entry) => entry.location)).toEqual([
      { kind: "single", segments: [{ start: 137, end: 157 }] },
      { kind: "single", segments: [{ start: 200, end: 260 }] },
      { kind: "single", segments: [{ start: 290, end: 310 }] },
    ]);
    // The product-local id format is unchanged for every part.
    expect(outcome.features.map((entry) => entry.id)).toEqual([
      "gibson:vector:doc-vector:vec-marker",
      "gibson:insert:doc-a:a-cds",
      "gibson:insert:doc-b:b-cds",
    ]);
    expect(outcome.features.map((entry) => entry.strand)).toEqual([
      "forward",
      "forward",
      "reverse",
    ]);
  });

  it("names the fragment on a clipped partial feature", () => {
    const outcome = remapGibsonFeatures(
      [
        slice({
          partName: "Fragment 2",
          documentId: "doc-b",
          features: [feature("cross", "SPLIT", [{ start: 10, end: 30 }])],
          productStart: 260,
          windowLength: 60,
          productLength: 320,
          sourceStart: 20,
          sourceEnd: 80,
        }),
      ],
      320,
      "circular",
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.features[0]?.name).toBe("SPLIT");
    expect(outcome.features[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 260, end: 270 }],
    });
    expect(outcome.partial).toEqual([
      {
        id: "cross",
        name: "SPLIT",
        role: "insert",
        partName: "Fragment 2",
        reason: "crosses-junction",
      },
    ]);
  });

  it("records the part name on an excluded feature", () => {
    const outcome = remapGibsonFeatures(
      [
        slice({
          partName: "Fragment 2",
          documentId: "doc-b",
          features: [feature("flank", "FLANK", [{ start: 90, end: 100 }])],
          productStart: 260,
          windowLength: 60,
          productLength: 320,
          sourceStart: 20,
          sourceEnd: 80,
        }),
      ],
      320,
      "circular",
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.excluded).toEqual([
      {
        id: "flank",
        name: "FLANK",
        role: "insert",
        partName: "Fragment 2",
        reason: "outside-window",
      },
    ]);
  });
});
