import type { Feature } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  remapGibsonFeatures,
  type GibsonRotatedFeatureWindow,
  type GibsonSliceFeatureWindow,
} from "../../src/renderer/src/annotation-remap";
import { gibsonCreation } from "../../src/renderer/src/assembly-model";
import { gibsonCreationInput } from "../../src/renderer/src/components/assembly/assembly-creation";

function feature(
  id: string,
  name: string,
  segments: readonly { readonly start: number; readonly end: number }[],
  kind: "single" | "joined" | "circular-wrap" = segments.length === 1 ? "single" : "joined",
  qualifiers: readonly { readonly key: string; readonly value: string }[] = [],
): Feature {
  return {
    id,
    name,
    type: kind === "circular-wrap" ? "misc_feature" : "CDS",
    strand: "forward",
    location: { kind, segments },
    color: null,
    qualifiers,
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
    productLength: 300,
    sourceStart: 20,
    sourceEnd: 80,
    reversed: false,
    ...overrides,
  };
}

describe("annotation resilience: a clipped feature never blocks the product", () => {
  it("keeps a feature clipped at an insert's fusion junction and marks it partial", () => {
    const outcome = remapGibsonFeatures(
      [
        slice({
          partName: "Fragment 2",
          features: [
            feature("split", "SPLIT", [{ start: 10, end: 30 }], "single", [
              { key: "note", value: "authored note" },
            ]),
          ],
        }),
      ],
      300,
      "circular",
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.features).toHaveLength(1);
    expect(outcome.features[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 200, end: 210 }],
    });
    // The authored qualifier survives; the partial mark is appended, not swapped in.
    expect(outcome.features[0]?.qualifiers[0]).toEqual({ key: "note", value: "authored note" });
    expect(outcome.features[0]?.qualifiers.at(-1)?.key).toBe("note");
    expect(outcome.features[0]?.qualifiers.at(-1)?.value).toMatch(/partial.*clipped/iu);
    expect(outcome.excluded).toEqual([]);
    expect(outcome.partial).toEqual([
      {
        id: "split",
        name: "SPLIT",
        role: "insert",
        partName: "Fragment 2",
        reason: "crosses-junction",
      },
    ]);
  });

  it("keeps a multi-segment feature that crosses both of its window's junctions", () => {
    const outcome = remapGibsonFeatures(
      [
        slice({
          partName: "Fragment 2",
          features: [
            feature(
              "broad",
              "BROAD",
              [
                { start: 10, end: 30 },
                { start: 70, end: 90 },
              ],
              "joined",
            ),
          ],
        }),
      ],
      300,
      "circular",
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.features[0]?.location).toEqual({
      kind: "joined",
      segments: [
        { start: 200, end: 210 },
        { start: 250, end: 260 },
      ],
    });
    expect(outcome.features[0]?.qualifiers.at(-1)?.value).toMatch(/partial.*clipped/iu);
    expect(outcome.partial.map((entry) => entry.reason)).toEqual(["crosses-junction"]);
  });

  it("keeps a whole-molecule vector feature clipped to the retained arc", () => {
    const outcome = remapGibsonFeatures(
      [
        rotated({
          windowLength: 150,
          rotation: 0,
          features: [feature("whole", "whole vector", [{ start: 0, end: 200 }])],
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
    expect(outcome.features[0]?.qualifiers.at(-1)?.value).toMatch(/partial.*clipped/iu);
    expect(outcome.partial).toEqual([
      { id: "whole", name: "whole vector", role: "vector", reason: "crosses-junction" },
    ]);
  });

  it("keeps a wrap feature whose other arm fell in the removed arc", () => {
    const outcome = remapGibsonFeatures(
      [
        rotated({
          windowLength: 150,
          rotation: 100,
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
    expect(outcome.partial.map((entry) => entry.reason)).toEqual(["segment-outside-window"]);
  });

  it("splits a feature across the rotation seam without marking it partial when no base is lost", () => {
    // The whole vector is kept: the rotation seam splits the feature into two
    // product intervals, but no residue is clipped, so it is not partial.
    const outcome = remapGibsonFeatures(
      [rotated({ features: [feature("seam", "seam feature", [{ start: 55, end: 70 }])] })],
      260,
      "circular",
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.features[0]?.location).toEqual({
      kind: "joined",
      segments: [
        { start: 0, end: 7 },
        { start: 192, end: 200 },
      ],
    });
    expect(outcome.features[0]?.qualifiers).toEqual([]);
    expect(outcome.partial).toEqual([]);
  });

  it("keeps every surviving piece when a wrap arm shares the feature with another segment", () => {
    // The second segment crosses the product origin; asking core for a wrap
    // pair alone would lose the first segment's 95..97 piece.
    const outcome = remapGibsonFeatures(
      [
        {
          kind: "window",
          role: "insert",
          documentId: "doc-last",
          features: [
            feature(
              "multi",
              "multi-segment",
              [
                { start: 0, end: 2 },
                { start: 4, end: 8 },
              ],
              "joined",
            ),
          ],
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
      kind: "joined",
      segments: [
        { start: 0, end: 3 },
        { start: 95, end: 97 },
        { start: 99, end: 100 },
      ],
    });
    expect(outcome.features[0]?.qualifiers).toEqual([]);
  });

  it("leaves intact features untouched and the partial list empty", () => {
    const outcome = remapGibsonFeatures(
      [slice({ features: [feature("inside", "INSERT_CDS", [{ start: 20, end: 80 }])] })],
      300,
      "circular",
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.features[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 200, end: 260 }],
    });
    expect(outcome.features[0]?.qualifiers).toEqual([]);
    expect(outcome.partial).toEqual([]);
  });

  it("still refuses two source features that would share one product id", () => {
    const outcome = remapGibsonFeatures(
      [
        slice({
          features: [
            feature("dup", "first", [{ start: 20, end: 30 }]),
            feature("dup", "second", [{ start: 40, end: 50 }]),
          ],
        }),
      ],
      300,
      "circular",
    );
    expect(outcome).toMatchObject({ ok: false, code: "assembly.gibson.feature-id" });
  });
});

describe("clipped features in the History node", () => {
  it("carries the partial list into the creation parameters", () => {
    const input = gibsonCreationInput({
      mode: "gibson",
      vectorName: "GIBSON_VEC",
      vectorRegion: null,
      vectorLinearization: "direct",
      cutEnzyme: "",
      site: null,
      vectorPrimers: null,
      pcrJunction: null,
      rows: [],
      planned: [],
      regenerate: () => [],
      productLength: 260,
      productSelection: { index: 0, count: 1 },
      sources: undefined,
      excluded: [],
      partial: [
        {
          id: "split",
          name: "SPLIT",
          role: "insert",
          partName: "Fragment 2",
          reason: "crosses-junction",
        },
      ],
    });
    expect(input.partialFeatures).toMatchObject([
      {
        name: "SPLIT",
        role: "insert",
        partName: "Fragment 2",
        reason: "crosses-junction",
      },
    ]);
    expect(gibsonCreation(input).parameters["partialFeatures"]).toEqual([
      {
        name: "SPLIT",
        role: "insert",
        partName: "Fragment 2",
        reason: "crosses-junction",
      },
    ]);
  });
});
