import { describe, expect, it } from "vitest";
import { rangeSpan } from "@slapgene/core";
import type { Feature } from "@slapgene/core";
import {
  CLEAVAGE_QUALIFIER,
  EMPTY_METADATA_DRAFT,
  MAX_FEATURE_NAME_LENGTH,
  MAX_FEATURE_TYPE_LENGTH,
  MAX_QUALIFIER_KEY_LENGTH,
  MAX_QUALIFIERS_PER_FEATURE,
  METADATA_QUALIFIERS,
  SLIPPAGE_QUALIFIER,
  STANDARD_FEATURE_TYPES,
  additionLocationFromSelection,
  buildAddFeatureOperation,
  buildAddedFeature,
  buildMetadataQualifiers,
  buildRemoveFeatureOperation,
  buildUpdateFeatureOperation,
  buildUpdatedFeature,
  formatUiLocation,
  formatUiRange,
  isSingleRangeLocation,
  isTranslatedFeature,
  locationFromEditedSegments,
  locationFromUiRange,
  locationFromUiSegments,
  locationsEqual,
  mergeUiSegments,
  normaliseFeatureColor,
  normaliseFeatureName,
  normaliseFeatureStrand,
  normaliseFeatureType,
  parseQualifierRows,
  readFeatureMetadata,
  splitUiSegment,
  totalLocationLength,
  uiRangeFromLocation,
  uiSegmentsFromLocation,
  wrapLocationFromUiRange,
  type FeatureEditDraft,
} from "../../src/renderer/src/feature-edit-model";

const DOCUMENT = { length: 2_686, topology: "circular" as const };

function draft(overrides: Partial<FeatureEditDraft> = {}): FeatureEditDraft {
  const location = { kind: "single" as const, segments: [{ start: 0, end: 20 }] };
  return {
    name: "pUC19 probe",
    type: "misc_feature",
    strand: "forward",
    location,
    color: "#3366cc",
    qualifiers: [{ key: "note", value: "authored" }],
    baseLocation: location,
    documentResidues: "A".repeat(2_686),
    ...overrides,
  };
}

const EXISTING: Feature = {
  id: "snapgene:feature:1",
  name: "source",
  type: "source",
  strand: "forward",
  location: { kind: "single", segments: [{ start: 0, end: 2_686 }] },
  color: "#0b17bd",
  qualifiers: [{ key: "organism", value: "Cloning vector pUC19c" }],
  originNodeId: "event-1",
  metadata: { snapgene: { recentId: "1" } },
};

describe("feature location mapping", () => {
  it("maps the displayed 1-based inclusive range to 0-based half-open core segments", () => {
    const converted = locationFromUiRange({ start: 1, end: 1 }, DOCUMENT.length, "linear");
    expect(converted).toEqual({
      ok: true,
      location: { kind: "single", segments: [{ start: 0, end: 1 }] },
    });
    const middle = locationFromUiRange({ start: 101, end: 200 }, DOCUMENT.length, "circular");
    expect(middle).toEqual({
      ok: true,
      location: { kind: "single", segments: [{ start: 100, end: 200 }] },
    });
  });

  it("round-trips the whole molecule in both directions", () => {
    const converted = locationFromUiRange({ start: 1, end: 2_686 }, DOCUMENT.length, "circular");
    expect(converted.ok).toBe(true);
    if (!converted.ok) return;
    expect(converted.location.segments).toEqual([{ start: 0, end: 2_686 }]);
    expect(uiRangeFromLocation(converted.location)).toEqual({ start: 1, end: 2_686 });

    const lastBase = locationFromUiRange({ start: 2_686, end: 2_686 }, DOCUMENT.length, "linear");
    expect(lastBase.ok).toBe(true);
    if (!lastBase.ok) return;
    expect(lastBase.location.segments).toEqual([{ start: 2_685, end: 2_686 }]);
    expect(uiRangeFromLocation(lastBase.location)).toEqual({ start: 2_686, end: 2_686 });
  });

  it("refuses non-integer, below-one, reversed and out-of-range positions by name", () => {
    expect(locationFromUiRange({ start: 1.5, end: 10 }, DOCUMENT.length, "linear")).toMatchObject({
      ok: false,
      code: "feature-edit.location-not-integer",
    });
    expect(
      locationFromUiRange({ start: Number.NaN, end: 10 }, DOCUMENT.length, "linear"),
    ).toMatchObject({ ok: false, code: "feature-edit.location-not-integer" });
    expect(locationFromUiRange({ start: 0, end: 10 }, DOCUMENT.length, "linear")).toMatchObject({
      ok: false,
      code: "feature-edit.location-below-one",
    });
    expect(locationFromUiRange({ start: 20, end: 10 }, DOCUMENT.length, "linear")).toMatchObject({
      ok: false,
      code: "feature-edit.location-reversed",
      message: "The end 10 is before the start 20.",
    });
    expect(locationFromUiRange({ start: 1, end: 2_687 }, DOCUMENT.length, "linear")).toMatchObject({
      ok: false,
      code: "feature-edit.location-out-of-range",
      message: "The range 1–2687 is outside the document (2686 bp).",
    });
  });

  it("builds the two segments of a wrap for an origin-crossing range on a circular document", () => {
    const converted = locationFromUiRange({ start: 2_600, end: 50 }, DOCUMENT.length, "circular");
    expect(converted).toEqual({
      ok: true,
      location: {
        kind: "circular-wrap",
        segments: [
          { start: 2_599, end: 2_686 },
          { start: 0, end: 50 },
        ],
      },
    });
    if (!converted.ok) return;
    expect(totalLocationLength(converted.location)).toBe(87 + 50);
    expect(formatUiLocation(converted.location)).toBe("wrap(2600–2686, 1–50)");
    expect(uiSegmentsFromLocation(converted.location)).toEqual([
      { start: 2_600, end: 2_686 },
      { start: 1, end: 50 },
    ]);
  });

  it("refuses a wrap shape with a named code instead of inventing segments", () => {
    expect(locationFromUiSegments([], DOCUMENT.length, "circular")).toMatchObject({
      ok: false,
      code: "feature-edit.no-segment",
    });
    expect(wrapLocationFromUiRange({ start: 50, end: 60 }, DOCUMENT.length)).toMatchObject({
      ok: false,
      code: "feature-edit.not-a-wrap",
    });
    expect(wrapLocationFromUiRange({ start: 2_687, end: 10 }, DOCUMENT.length)).toMatchObject({
      ok: false,
      code: "feature-edit.location-out-of-range",
    });
    expect(wrapLocationFromUiRange({ start: 0, end: 10 }, DOCUMENT.length)).toMatchObject({
      ok: false,
      code: "feature-edit.location-below-one",
    });
  });

  it("reports a join and a wrap as non-single and gives them no editable range", () => {
    const joined = {
      kind: "joined" as const,
      segments: [
        { start: 10, end: 20 },
        { start: 40, end: 50 },
      ],
    };
    const wrap = {
      kind: "circular-wrap" as const,
      segments: [
        { start: 2_600, end: 2_686 },
        { start: 0, end: 50 },
      ],
    };
    expect(isSingleRangeLocation(joined)).toBe(false);
    expect(isSingleRangeLocation(wrap)).toBe(false);
    expect(uiRangeFromLocation(joined)).toBeNull();
    expect(uiRangeFromLocation(wrap)).toBeNull();
    expect(locationsEqual(joined, { ...joined })).toBe(true);
    expect(locationsEqual(joined, wrap)).toBe(false);
  });
});

describe("multi-segment locations", () => {
  it("builds a join from ordered 1-based inclusive segments", () => {
    const built = locationFromUiSegments(
      [
        { start: 1, end: 30 },
        { start: 61, end: 90 },
        { start: 150, end: 170 },
      ],
      DOCUMENT.length,
      "circular",
    );
    expect(built).toEqual({
      ok: true,
      location: {
        kind: "joined",
        segments: [
          { start: 0, end: 30 },
          { start: 60, end: 90 },
          { start: 149, end: 170 },
        ],
      },
    });
    if (!built.ok) return;
    expect(totalLocationLength(built.location)).toBe(30 + 30 + 21);
    expect(formatUiLocation(built.location)).toBe("join(1–30, 61–90, 150–170)");
    expect(uiSegmentsFromLocation(built.location)).toEqual([
      { start: 1, end: 30 },
      { start: 61, end: 90 },
      { start: 150, end: 170 },
    ]);
  });

  it("builds a wrap only for the canonical origin-meeting order on a circular document", () => {
    expect(
      locationFromUiSegments(
        [
          { start: 2_650, end: 2_686 },
          { start: 1, end: 20 },
        ],
        DOCUMENT.length,
        "circular",
      ),
    ).toEqual({
      ok: true,
      location: {
        kind: "circular-wrap",
        segments: [
          { start: 2_649, end: 2_686 },
          { start: 0, end: 20 },
        ],
      },
    });
    // The ascending order is a join, not a wrap: the dialog never reorders it.
    expect(
      locationFromUiSegments(
        [
          { start: 1, end: 20 },
          { start: 2_650, end: 2_686 },
        ],
        DOCUMENT.length,
        "circular",
      ),
    ).toMatchObject({ ok: true, location: { kind: "joined" } });
  });

  it("refuses duplicates, overlaps, decreasing segments and out-of-range bounds by name", () => {
    const duplicate = locationFromUiSegments(
      [
        { start: 1, end: 30 },
        { start: 61, end: 90 },
        { start: 1, end: 30 },
      ],
      DOCUMENT.length,
      "circular",
    );
    expect(duplicate).toMatchObject({ ok: false, code: "feature-edit.segment-duplicate" });

    const overlap = locationFromUiSegments(
      [
        { start: 1, end: 30 },
        { start: 25, end: 60 },
      ],
      DOCUMENT.length,
      "circular",
    );
    expect(overlap).toMatchObject({ ok: false, code: "feature-edit.segment-overlap" });
    if (overlap.ok) return;
    expect(overlap.message).toContain("Segment 2 starts at 25");
    expect(overlap.message).toContain("segment 1 ends at 30");

    const decreasing = locationFromUiSegments(
      [
        { start: 61, end: 90 },
        { start: 1, end: 30 },
      ],
      DOCUMENT.length,
      "circular",
    );
    expect(decreasing).toMatchObject({ ok: false, code: "feature-edit.segment-overlap" });

    expect(
      locationFromUiSegments([{ start: 1, end: 2_687 }], DOCUMENT.length, "circular"),
    ).toMatchObject({ ok: false, code: "feature-edit.segment-out-of-range" });
    expect(
      locationFromUiSegments([{ start: 20, end: 10 }], DOCUMENT.length, "circular"),
    ).toMatchObject({ ok: false, code: "feature-edit.segment-reversed" });
    expect(
      locationFromUiSegments([{ start: 0, end: 10 }], DOCUMENT.length, "circular"),
    ).toMatchObject({ ok: false, code: "feature-edit.segment-below-one" });
    expect(
      locationFromUiSegments([{ start: 1.5, end: 10 }], DOCUMENT.length, "circular"),
    ).toMatchObject({ ok: false, code: "feature-edit.segment-not-integer" });
  });

  it("refuses a wrap whose two segments overlap instead of duplicating residues", () => {
    // The two segments meet at the origin, but the leading segment starts at or
    // before the trailing segment ends, so the wrap would cover those residues
    // twice. It is an overlap, not a wrap.
    const wholeMoleculeAndTrailing = locationFromUiSegments(
      [
        { start: 1, end: DOCUMENT.length },
        { start: 1, end: 20 },
      ],
      DOCUMENT.length,
      "circular",
    );
    expect(wholeMoleculeAndTrailing).toMatchObject({
      ok: false,
      code: "feature-edit.segment-overlap",
    });

    const overlappingWrap = locationFromUiSegments(
      [
        { start: 10, end: DOCUMENT.length },
        { start: 1, end: 20 },
      ],
      DOCUMENT.length,
      "circular",
    );
    expect(overlappingWrap).toMatchObject({
      ok: false,
      code: "feature-edit.segment-overlap",
    });
  });

  it("keeps a multi-segment location on exactly one update command", () => {
    const joined = {
      kind: "joined" as const,
      segments: [
        { start: 0, end: 30 },
        { start: 60, end: 90 },
      ],
    };
    const updated = buildUpdatedFeature(EXISTING, {
      ...draft(),
      location: joined,
      baseLocation: EXISTING.location,
    });
    expect(buildUpdateFeatureOperation(updated)).toEqual({
      kind: "update-feature",
      featureId: EXISTING.id,
      feature: updated,
    });
    expect(updated.location).toEqual(joined);
    expect(updated.qualifiers).toEqual([{ key: "note", value: "authored" }]);
  });
});

describe("translated-feature metadata", () => {
  it("treats a CDS and any feature with a translation as translated", () => {
    expect(isTranslatedFeature({ type: "CDS", qualifiers: [] })).toBe(true);
    expect(isTranslatedFeature({ type: "cds", qualifiers: [] })).toBe(true);
    expect(
      isTranslatedFeature({
        type: "misc_feature",
        qualifiers: [{ key: "translation", value: "MKV" }],
      }),
    ).toBe(true);
    expect(
      isTranslatedFeature({ type: "misc_feature", qualifiers: [{ key: "note", value: "x" }] }),
    ).toBe(false);
  });

  it("encodes slippage and cleavage as qualifiers and reads them back unchanged", () => {
    const built = buildMetadataQualifiers(
      { slippage: { position: 40, shift: -1 }, cleavages: [120, 60, 60] },
      DOCUMENT.length,
    );
    expect(built).toEqual({
      ok: true,
      qualifiers: [
        { key: SLIPPAGE_QUALIFIER, value: "position 40, shift -1" },
        { key: CLEAVAGE_QUALIFIER, value: "60, 120" },
      ],
    });
    if (!built.ok) return;
    const read = readFeatureMetadata(built.qualifiers);
    expect(read.draft).toEqual({ slippage: { position: 40, shift: -1 }, cleavages: [60, 120] });
    expect(read.consumedKeys).toEqual([SLIPPAGE_QUALIFIER, CLEAVAGE_QUALIFIER]);
    expect(METADATA_QUALIFIERS).toEqual([SLIPPAGE_QUALIFIER, CLEAVAGE_QUALIFIER]);
    expect(buildMetadataQualifiers(EMPTY_METADATA_DRAFT, DOCUMENT.length)).toEqual({
      ok: true,
      qualifiers: [],
    });
  });

  it("leaves an unparseable metadata value visible instead of dropping it", () => {
    const read = readFeatureMetadata([
      { key: SLIPPAGE_QUALIFIER, value: "40" },
      { key: CLEAVAGE_QUALIFIER, value: "later" },
    ]);
    expect(read.draft).toEqual({ slippage: null, cleavages: [] });
    expect(read.consumedKeys).toEqual([]);
  });

  it("refuses an out-of-document slippage or cleavage position by name", () => {
    expect(
      buildMetadataQualifiers(
        { slippage: { position: 0, shift: 1 }, cleavages: [] },
        DOCUMENT.length,
      ),
    ).toMatchObject({ ok: false, code: "feature-edit.slippage-position" });
    expect(
      buildMetadataQualifiers(
        { slippage: { position: 40, shift: 2 as 1 }, cleavages: [] },
        DOCUMENT.length,
      ),
    ).toMatchObject({ ok: false, code: "feature-edit.slippage-shift" });
    expect(
      buildMetadataQualifiers({ slippage: null, cleavages: [2_687] }, DOCUMENT.length),
    ).toMatchObject({ ok: false, code: "feature-edit.cleavage-position" });
  });
});

describe("add location from the selection", () => {
  it("uses exactly the one selected range, converted to 1-based inclusive", () => {
    expect(additionLocationFromSelection([rangeSpan(0, 2_686)], 2_686, "circular")).toEqual({
      ok: true,
      location: { kind: "single", segments: [{ start: 0, end: 2_686 }] },
    });
    expect(additionLocationFromSelection([rangeSpan(30, 60)], 2_686, "circular")).toEqual({
      ok: true,
      location: { kind: "single", segments: [{ start: 30, end: 60 }] },
    });
  });

  it("refuses an empty selection and a caret without inventing a location", () => {
    for (const spans of [[], [{ kind: "caret" as const, start: 7, end: 7 }]]) {
      const result = additionLocationFromSelection(spans, 2_686, "circular");
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.code).toBe("feature-edit.no-range-selection");
      expect(result.message).toContain("never invents one");
    }
  });

  it("builds one ordered join from disjoint selected ranges, not their outer bounds", () => {
    // The selection arrives in the order the views built it; the join is in
    // document order regardless.
    const result = additionLocationFromSelection(
      [rangeSpan(1_200, 1_300), rangeSpan(30, 100), rangeSpan(400, 420)],
      2_686,
      "circular",
    );
    expect(result).toEqual({
      ok: true,
      location: {
        kind: "joined",
        segments: [
          { start: 30, end: 100 },
          { start: 400, end: 420 },
          { start: 1_200, end: 1_300 },
        ],
      },
    });
    if (!result.ok) return;
    expect(formatUiLocation(result.location)).toBe("join(31–100, 401–420, 1201–1300)");
    expect(totalLocationLength(result.location)).toBe(70 + 20 + 100);
  });

  it("keeps the wrap shape when the two selected ranges meet at the circular origin", () => {
    const result = additionLocationFromSelection(
      [rangeSpan(2_600, 2_686), rangeSpan(0, 40)],
      2_686,
      "circular",
    );
    expect(result).toEqual({
      ok: true,
      location: {
        kind: "circular-wrap",
        segments: [
          { start: 2_600, end: 2_686 },
          { start: 0, end: 40 },
        ],
      },
    });
  });

  it("refuses overlapping, duplicate and out-of-range selected ranges by name", () => {
    expect(
      additionLocationFromSelection([rangeSpan(10, 60), rangeSpan(40, 80)], 2_686, "circular"),
    ).toMatchObject({ ok: false, code: "feature-edit.segment-overlap" });
    expect(
      additionLocationFromSelection([rangeSpan(10, 20), rangeSpan(10, 20)], 2_686, "circular"),
    ).toMatchObject({ ok: false, code: "feature-edit.segment-duplicate" });
    expect(
      additionLocationFromSelection([rangeSpan(2_600, 2_700)], 2_686, "circular"),
    ).toMatchObject({ ok: false, code: "feature-edit.segment-out-of-range" });
  });
});

describe("feature draft validation", () => {
  it("requires a trimmed, bounded, control-free name", () => {
    expect(normaliseFeatureName("  pUC19 probe  ")).toEqual({
      ok: true,
      value: "pUC19 probe",
    });
    expect(normaliseFeatureName("   ")).toMatchObject({
      ok: false,
      message: "Enter a feature name.",
    });
    expect(normaliseFeatureName("x".repeat(MAX_FEATURE_NAME_LENGTH + 1))).toMatchObject({
      ok: false,
    });
    expect(normaliseFeatureName("bad\u0000name")).toMatchObject({ ok: false });
  });

  it("accepts a standard or custom type token and refuses spaces and a bad first character", () => {
    for (const type of STANDARD_FEATURE_TYPES) {
      expect(normaliseFeatureType(type), type).toEqual({ ok: true, value: type });
    }
    expect(normaliseFeatureType("  my_custom-type.v2  ")).toEqual({
      ok: true,
      value: "my_custom-type.v2",
    });
    expect(normaliseFeatureType("misc feature")).toMatchObject({ ok: false });
    expect(normaliseFeatureType("-leading")).toMatchObject({ ok: false });
    expect(normaliseFeatureType("")).toMatchObject({ ok: false });
    expect(normaliseFeatureType("x".repeat(MAX_FEATURE_TYPE_LENGTH + 1))).toMatchObject({
      ok: false,
    });
  });

  it("accepts only the two core strand values", () => {
    expect(normaliseFeatureStrand("forward")).toEqual({ ok: true, strand: "forward" });
    expect(normaliseFeatureStrand("reverse")).toEqual({ ok: true, strand: "reverse" });
    for (const value of ["", "Forward", "plus", "1", "both"]) {
      expect(normaliseFeatureStrand(value), value).toMatchObject({ ok: false });
    }
  });

  it("normalises a hex colour and refuses a non-hex value", () => {
    expect(normaliseFeatureColor("")).toEqual({ ok: true, color: null });
    expect(normaliseFeatureColor("#ABC")).toEqual({ ok: true, color: "#aabbcc" });
    expect(normaliseFeatureColor(" #3366CC ")).toEqual({ ok: true, color: "#3366cc" });
    for (const value of ["red", "#12", "#12345", "#gggggg", "3366cc"]) {
      expect(normaliseFeatureColor(value), value).toMatchObject({ ok: false });
    }
  });

  it("parses qualifier rows, dropping only a completely empty row", () => {
    expect(
      parseQualifierRows([
        { key: " note ", value: "kept exactly " },
        { key: "", value: "   " },
        { key: "gene", value: "" },
      ]),
    ).toEqual({
      ok: true,
      qualifiers: [
        { key: "note", value: "kept exactly " },
        { key: "gene", value: "" },
      ],
    });
    expect(parseQualifierRows([])).toEqual({ ok: true, qualifiers: [] });
  });

  it("refuses a value without a key, a duplicate key, and the core bounds", () => {
    expect(parseQualifierRows([{ key: "  ", value: "orphan" }])).toMatchObject({
      ok: false,
      message: "Qualifier 1 has a value but no key; enter a key or clear the row.",
    });
    const duplicate = parseQualifierRows([
      { key: "note", value: "one" },
      { key: "note", value: "two" },
    ]);
    expect(duplicate).toMatchObject({ ok: false });
    if (duplicate.ok) return;
    expect(duplicate.message).toContain('Duplicate qualifier key "note"');
    expect(
      parseQualifierRows([{ key: "k".repeat(MAX_QUALIFIER_KEY_LENGTH + 1), value: "" }]),
    ).toMatchObject({ ok: false });
    expect(
      parseQualifierRows(
        Array.from({ length: MAX_QUALIFIERS_PER_FEATURE + 1 }, (_value, index) => ({
          key: `key${String(index)}`,
          value: "",
        })),
      ),
    ).toMatchObject({ ok: false });
  });

  it("preserves a repeated qualifier key an imported feature already carried", () => {
    // GenBank permits repeated /note qualifiers, so an edit must be able to
    // keep them while still refusing a newly introduced duplicate.
    const existing = [
      { key: "note", value: "alpha" },
      { key: "gene", value: "g1" },
      { key: "note", value: "beta" },
    ];
    expect(parseQualifierRows(existing, existing)).toEqual({ ok: true, qualifiers: existing });
    const added = parseQualifierRows([...existing, { key: "note", value: "gamma" }], existing);
    expect(added).toMatchObject({ ok: false });
    if (added.ok) return;
    expect(added.message).toContain('Duplicate qualifier key "note"');
    expect(added.message).toContain("imported feature already repeated");
  });
});

describe("feature command shapes", () => {
  it("builds an added feature with a null origin and empty metadata", () => {
    const feature = buildAddedFeature(draft(), "ove-feature-1");
    expect(feature).toEqual({
      id: "ove-feature-1",
      name: "pUC19 probe",
      type: "misc_feature",
      strand: "forward",
      location: { kind: "single", segments: [{ start: 0, end: 20 }] },
      color: "#3366cc",
      qualifiers: [{ key: "note", value: "authored" }],
      originNodeId: null,
      metadata: {},
    });
  });

  it("keeps identity, origin node and retained metadata on an update", () => {
    const updated = buildUpdatedFeature(EXISTING, {
      ...draft(),
      name: "source renamed",
      type: "rep_origin",
      strand: "reverse",
      color: "#ff8800",
      qualifiers: [],
      location: EXISTING.location,
      baseLocation: EXISTING.location,
    });
    expect(updated.id).toBe(EXISTING.id);
    expect(updated.originNodeId).toBe("event-1");
    expect(updated.metadata).toEqual({ snapgene: { recentId: "1" } });
    expect(updated.name).toBe("source renamed");
    expect(updated.type).toBe("rep_origin");
    expect(updated.strand).toBe("reverse");
    expect(updated.color).toBe("#ff8800");
    expect(updated.qualifiers).toEqual([]);
    expect(updated.location).toEqual(EXISTING.location);
  });

  it("emits exactly one add, update or remove command", () => {
    const feature = buildAddedFeature(draft(), "ove-feature-1");
    expect(buildAddFeatureOperation(feature)).toEqual({ kind: "add-feature", feature });
    expect(buildUpdateFeatureOperation(feature)).toEqual({
      kind: "update-feature",
      featureId: "ove-feature-1",
      feature,
    });
    expect(buildRemoveFeatureOperation("ove-feature-1")).toEqual({
      kind: "remove-feature",
      featureId: "ove-feature-1",
    });
  });

  it("formats the dialog range with 1-based inclusive endpoints", () => {
    expect(formatUiRange({ start: 1, end: 2_686 })).toBe("1–2686");
    expect(formatUiRange({ start: 101, end: 200 })).toBe("101–200");
  });
});

describe("edited multi-segment locations", () => {
  it("keeps a reverse join in its recorded transcription order", () => {
    expect(
      locationFromEditedSegments(
        [
          { start: 91, end: 120 },
          { start: 31, end: 60 },
        ],
        240,
        "circular",
      ),
    ).toEqual({
      ok: true,
      location: {
        kind: "joined",
        segments: [
          { start: 90, end: 120 },
          { start: 30, end: 60 },
        ],
      },
    });
  });

  it("keeps a low-first circular wrap a wrap in the recorded arm order", () => {
    expect(
      locationFromEditedSegments(
        [
          { start: 1, end: 5 },
          { start: 231, end: 240 },
        ],
        240,
        "circular",
      ),
    ).toEqual({
      ok: true,
      location: {
        kind: "circular-wrap",
        segments: [
          { start: 0, end: 5 },
          { start: 230, end: 240 },
        ],
      },
    });
    expect(
      locationFromEditedSegments(
        [
          { start: 231, end: 240 },
          { start: 1, end: 5 },
        ],
        240,
        "circular",
      ),
    ).toEqual({
      ok: true,
      location: {
        kind: "circular-wrap",
        segments: [
          { start: 230, end: 240 },
          { start: 0, end: 5 },
        ],
      },
    });
  });

  it("refuses a mixed direction or an overlap instead of sorting it", () => {
    const mixed = locationFromEditedSegments(
      [
        { start: 91, end: 120 },
        { start: 1, end: 30 },
        { start: 50, end: 70 },
      ],
      240,
      "circular",
    );
    expect(mixed).toMatchObject({ ok: false, code: "feature-edit.segment-overlap" });

    const overlap = locationFromEditedSegments(
      [
        { start: 1, end: 30 },
        { start: 25, end: 60 },
      ],
      240,
      "circular",
    );
    expect(overlap).toMatchObject({ ok: false, code: "feature-edit.segment-overlap" });
  });
});

describe("segment split and merge", () => {
  it("splits the segment containing the position into two non-empty pieces", () => {
    expect(splitUiSegment([{ start: 4, end: 16 }], 10)).toEqual([
      { start: 4, end: 10 },
      { start: 11, end: 16 },
    ]);
    expect(
      splitUiSegment(
        [
          { start: 4, end: 10 },
          { start: 20, end: 30 },
        ],
        25,
      ),
    ).toEqual([
      { start: 4, end: 10 },
      { start: 20, end: 25 },
      { start: 26, end: 30 },
    ]);
  });

  it("splits a reverse join's arm in transcription order", () => {
    expect(
      splitUiSegment(
        [
          { start: 91, end: 120 },
          { start: 31, end: 60 },
        ],
        100,
      ),
    ).toEqual([
      { start: 101, end: 120 },
      { start: 91, end: 100 },
      { start: 31, end: 60 },
    ]);
  });

  it("refuses a boundary, an outside position or a non-integer", () => {
    const segment = [{ start: 4, end: 16 }];
    for (const position of [3, 4, 16, 17, 10.5]) {
      expect(splitUiSegment(segment, position)).toBeNull();
    }
  });

  it("merges the selected segments into their outer bounds at the first selection", () => {
    const segments = [
      { start: 417, end: 647 },
      { start: 752, end: 886 },
      { start: 1096, end: 1281 },
    ];
    expect(mergeUiSegments(segments, [2, 0])).toEqual([
      { start: 417, end: 1281 },
      { start: 752, end: 886 },
    ]);
    expect(mergeUiSegments(segments, [0, 2])).toEqual([
      { start: 417, end: 1281 },
      { start: 752, end: 886 },
    ]);
    expect(mergeUiSegments(segments, [1, 2])).toEqual([
      { start: 417, end: 647 },
      { start: 752, end: 1281 },
    ]);
  });

  it("merges both arms of a reverse join into one range", () => {
    expect(
      mergeUiSegments(
        [
          { start: 91, end: 120 },
          { start: 31, end: 60 },
        ],
        [0, 1],
      ),
    ).toEqual([{ start: 31, end: 120 }]);
  });

  it("refuses fewer than two segments and out-of-range indices", () => {
    const segments = [{ start: 4, end: 10 }];
    expect(mergeUiSegments(segments, [])).toBeNull();
    expect(mergeUiSegments(segments, [0])).toBeNull();
    expect(mergeUiSegments(segments, [0, 5])).toBeNull();
  });
});
