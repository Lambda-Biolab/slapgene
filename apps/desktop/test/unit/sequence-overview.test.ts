import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  moleculeDocumentFromDraft,
  type Feature,
  type MoleculeDocument,
  type Primer,
} from "@slapgene/core";
import { prepareDocumentProjection } from "@slapgene/ove-adapter";
import { runPrimerBindingSites } from "@slapgene/science";
import { describe, expect, it, vi } from "vitest";

import { SequenceMiniMap } from "../../src/renderer/src/components/SequenceMiniMap";
import { decorateSequenceLabels } from "../../src/renderer/src/components/sequence-label-decoration";
import {
  OVERVIEW_METRICS,
  overviewBarLabelPadding,
  overviewHeightBudget,
  overviewLayout,
} from "../../src/renderer/src/components/sequence-overview-model";
import { overviewRangeLabel } from "../../src/renderer/src/components/sequence-overview-range";

vi.mock("@slapgene/science", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@slapgene/science")>();
  return {
    ...actual,
    runPrimerBindingSites: vi.fn(actual.runPrimerBindingSites),
  };
});

const {
  OVERVIEW_AXIS_HEIGHT,
  OVERVIEW_FEATURE_LANE_HEIGHT,
  OVERVIEW_LANE_MARGIN_TOP,
  OVERVIEW_MAX_HEIGHT,
  OVERVIEW_PRIMER_LANE_HEIGHT,
} = OVERVIEW_METRICS;

const STRESS_LENGTH = 3600;
const STRESS_RESIDUES = "ACGT".repeat(STRESS_LENGTH / 4);

function feature(
  id: string,
  name: string,
  start: number,
  end: number,
  options: {
    readonly strand?: "forward" | "reverse";
    readonly kind?: Feature["location"]["kind"];
    readonly segments?: readonly { readonly start: number; readonly end: number }[];
  } = {},
): Feature {
  const segments = options.segments ?? [{ start, end }];
  const kind = options.kind ?? (segments.length === 1 ? "single" : ("joined" as const));
  return {
    id,
    name,
    type: "misc_feature",
    strand: options.strand ?? "forward",
    location: { kind, segments },
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

function primer(
  id: string,
  name: string,
  start: number,
  end: number,
  strand: "forward" | "reverse",
): Primer {
  return {
    id,
    name,
    sequence: STRESS_RESIDUES.slice(start, end),
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata: { binding: { start, end, strand } },
  };
}

/**
 * 30 features: nested, coincident, duplicate-name, reverse, joined, wrap and
 * long unbroken labels, plus disjoint intervals that reuse a lower lane and
 * overlapping primers that need separate forward/reverse primer lanes.
 */
function stressDocument() {
  const features: readonly Feature[] = [
    feature("stress-1", "VeryLongUnbrokenStressFeatureLabelThatCannotBreakAcrossTheRow", 0, 400),
    feature("stress-2", "DuplicateStressName", 0, 400),
    feature("stress-3", "DuplicateStressName", 0, 400),
    feature("stress-4", "Nested Forward", 50, 350),
    feature("stress-5", "Nested Reverse", 100, 300, { strand: "reverse" }),
    feature("stress-6", "Nested C", 120, 280),
    feature("stress-7", "Nested D", 140, 260, { strand: "reverse" }),
    feature("stress-8", "Nested E", 160, 240),
    feature("stress-9", "Nested F", 180, 220),
    feature("stress-10", "Tiny Nested G", 200, 210),
    feature("stress-11", "DuplicateStressName", 0, 400),
    feature("stress-12", "Disjoint One", 401, 700),
    feature("stress-13", "Disjoint Coincident", 401, 700),
    feature("stress-14", "Disjoint Two", 750, 1000),
    feature("stress-15", "Disjoint Three", 1050, 1300),
    feature("stress-16", "Reverse Tail", 1500, 1800, { strand: "reverse" }),
    feature("stress-17", "DuplicateForwardName", 1500, 1800),
    feature("stress-18", "DuplicateForwardName", 1550, 1750),
    feature("stress-19", "Nested Cluster A", 1900, 2200),
    feature("stress-20", "Nested Cluster B", 1950, 2250),
    feature("stress-21", "Nested Cluster C", 2000, 2300, { strand: "reverse" }),
    feature("stress-22", "Nested Cluster D", 2050, 2350),
    feature("stress-23", "Nested Cluster E", 2100, 2400),
    feature("stress-24", "Nested Cluster F", 2150, 2450),
    feature("stress-25", "Nested Cluster G", 2200, 2500),
    feature("stress-26", "Origin Wrap Stress Feature", 3550, 50, {
      kind: "circular-wrap",
      segments: [
        { start: 3550, end: 3600 },
        { start: 0, end: 50 },
      ],
    }),
    feature("stress-27", "Joined Stress Feature", 2650, 2950, {
      kind: "joined",
      segments: [
        { start: 2650, end: 2700 },
        { start: 2900, end: 2950 },
      ],
    }),
    feature("stress-28", "Terminal A", 3200, 3400),
    feature("stress-29", "Terminal B", 3250, 3450, { strand: "reverse" }),
    feature("stress-30", "AnotherVeryLongUnbrokenStressFeatureLabelWithoutBreaks", 3350, 3550),
  ];
  return moleculeDocumentFromDraft({
    documentId: "doc-stress-overview",
    name: "Stress overview fixture",
    molecule: "dna",
    topology: "circular",
    residues: STRESS_RESIDUES,
    features,
    primers: [
      primer("primer-f1", "Forward A", 0, 12, "forward"),
      primer("primer-f2", "Forward B", 4, 16, "forward"),
      primer("primer-r1", "Reverse A", 396, 408, "reverse"),
      primer("primer-r2", "Reverse B", 400, 412, "reverse"),
    ],
  });
}

function coincidentFeaturesDocument(count: number) {
  const features = Array.from({ length: count }, (_, index) =>
    feature(`dense-${String(index)}`, `Dense feature ${String(index)}`, 0, 400),
  );
  return moleculeDocumentFromDraft({
    documentId: "doc-dense-overview",
    name: "Dense overview fixture",
    molecule: "dna",
    topology: "circular",
    residues: STRESS_RESIDUES,
    features,
  });
}

function expectedLaneHeight(layout: {
  readonly visibleFeatureLanes: number;
  readonly visibleForwardPrimerLanes: number;
  readonly visibleReversePrimerLanes: number;
}): number {
  const lane = (lanes: number, pitch: number): number =>
    lanes === 0 ? 0 : OVERVIEW_LANE_MARGIN_TOP + lanes * pitch;
  return (
    lane(layout.visibleFeatureLanes, OVERVIEW_FEATURE_LANE_HEIGHT) +
    lane(layout.visibleForwardPrimerLanes, OVERVIEW_PRIMER_LANE_HEIGHT) +
    lane(layout.visibleReversePrimerLanes, OVERVIEW_PRIMER_LANE_HEIGHT) +
    OVERVIEW_AXIS_HEIGHT +
    2
  );
}

describe("sequence overview lane layout", () => {
  it("assigns separate lanes to overlapping features and reuses free lanes", () => {
    const document = stressDocument();
    const layout = overviewLayout(document, overviewHeightBudget(1000));
    expect(layout.features).toHaveLength(30);
    expect(layout.features.map((entry) => entry.feature.id)).toEqual(
      document.features.map((entry) => entry.id),
    );
    // Coincident ranges get distinct lanes and keep document order.
    expect(layout.features.slice(0, 3).map((entry) => entry.lane)).toEqual([0, 1, 2]);
    // A later disjoint interval (401..700) reuses lane 0.
    expect(layout.features[11]?.feature.id).toBe("stress-12");
    expect(layout.features[11]?.lane).toBe(0);
    // The coincident disjoint pair still lands on separate lanes.
    expect(layout.features[12]?.lane).toBe(1);
    // Nested/reverse/wrap entries all receive a stable lane.
    for (const entry of layout.features) {
      expect(Number.isInteger(entry.lane)).toBe(true);
      expect(entry.lane).toBeGreaterThanOrEqual(0);
    }
    expect(layout.featureLaneCount).toBeGreaterThan(layout.visibleFeatureLanes);
    expect(layout.visibleFeatureLanes).toBe(6);
  });

  it("discloses duplicate names by occurrence and preserves reverse and wrap labels", () => {
    const layout = overviewLayout(stressDocument(), overviewHeightBudget(1000));
    expect(layout.features[1]).toMatchObject({
      duplicateName: true,
      occurrence: 1,
      rangeLabel: "1..400",
    });
    expect(layout.features[2]).toMatchObject({
      duplicateName: true,
      occurrence: 2,
      rangeLabel: "1..400",
    });
    expect(layout.features[10]).toMatchObject({ duplicateName: true, occurrence: 3 });
    expect(layout.features[4]?.feature.strand).toBe("reverse");
    expect(layout.features[16]).toMatchObject({ duplicateName: true, occurrence: 1 });
    expect(layout.features[17]).toMatchObject({ duplicateName: true, occurrence: 2 });
    const wrap = layout.features[25];
    expect(wrap?.rangeLabel).toBe("3551..3600 + 1..50");
    expect(wrap?.feature.location.kind).toBe("circular-wrap");
    expect(overviewRangeLabel([{ start: 0, end: 4 }])).toBe("1..4");
    expect(overviewRangeLabel([{ start: 4, end: 5 }])).toBe("5");
  });

  it("keeps overlapping primers on independent forward and reverse lanes", () => {
    const layout = overviewLayout(stressDocument(), overviewHeightBudget(1000));
    expect(layout.primers).toHaveLength(4);
    const forward = layout.primers.filter((entry) => entry.strand === "forward");
    const reverse = layout.primers.filter((entry) => entry.strand === "reverse");
    expect(forward.map((entry) => entry.lane)).toEqual([0, 1]);
    expect(reverse.map((entry) => entry.lane)).toEqual([0, 1]);
    expect(layout.forwardPrimerLaneCount).toBe(2);
    expect(layout.reversePrimerLaneCount).toBe(2);
    expect(layout.visibleForwardPrimerLanes).toBe(2);
    expect(layout.visibleReversePrimerLanes).toBe(2);
  });

  it("fits lanes to the available viewport height without stale chrome padding", () => {
    const document = stressDocument();
    expect(overviewHeightBudget(640)).toBe(122);
    expect(overviewHeightBudget(800)).toBe(152);
    expect(overviewHeightBudget(900)).toBe(171);
    expect(overviewHeightBudget(1000)).toBe(190);
    expect(overviewHeightBudget(2000)).toBe(OVERVIEW_MAX_HEIGHT);

    const compact = overviewLayout(document, overviewHeightBudget(640));
    expect(compact.lanesOverflow).toBe(true);
    expect(compact.visibleFeatureLanes).toBe(3);
    expect(compact.visibleForwardPrimerLanes).toBe(2);
    expect(compact.visibleReversePrimerLanes).toBe(1);
    expect(compact.height).toBe(expectedLaneHeight(compact));
    expect(compact.height).toBeLessThanOrEqual(overviewHeightBudget(640));

    const desktop = overviewLayout(document, overviewHeightBudget(1000));
    expect(desktop.lanesOverflow).toBe(true);
    expect(desktop.visibleFeatureLanes).toBe(6);
    expect(desktop.height).toBe(expectedLaneHeight(desktop));
    expect(desktop.height).toBe(183);
    expect(desktop.height).toBeLessThanOrEqual(OVERVIEW_MAX_HEIGHT);
  });

  it("shows every coincident feature lane when the available height holds them", () => {
    const dense = coincidentFeaturesDocument(11);
    const tall = overviewLayout(dense, overviewHeightBudget(1000));
    expect(tall.featureLaneCount).toBe(11);
    expect(tall.visibleFeatureLanes).toBe(11);
    expect(tall.lanesOverflow).toBe(false);
    expect(tall.height).toBe(expectedLaneHeight(tall));
    expect(tall.height).toBe(184);

    const medium = overviewLayout(coincidentFeaturesDocument(16), overviewHeightBudget(800));
    expect(medium.featureLaneCount).toBe(16);
    expect(medium.visibleFeatureLanes).toBe(8);
    expect(medium.lanesOverflow).toBe(true);
    expect(medium.height).toBe(expectedLaneHeight(medium));
    expect(medium.height).toBe(139);

    const compact = overviewLayout(coincidentFeaturesDocument(16), overviewHeightBudget(640));
    expect(compact.visibleFeatureLanes).toBe(6);
    expect(compact.height).toBe(expectedLaneHeight(compact));
    expect(compact.height).toBe(109);
    expect(compact.height).toBeLessThanOrEqual(128);
  });

  it("retains the full disclosure of every lane when the strip is bounded", () => {
    const layout = overviewLayout(stressDocument(), overviewHeightBudget(800));
    expect(layout.lanesOverflow).toBe(true);
    expect(layout.height).toBeLessThanOrEqual(OVERVIEW_MAX_HEIGHT);
    expect(layout.height).toBe(expectedLaneHeight(layout));
    expect(layout.features).toHaveLength(30);
    expect(layout.primers).toHaveLength(4);
  });
});

describe("sequence overview shared projection snapshot", () => {
  const MOTIF = "ACAGGAAACGCTTCGCTCGC";

  function motifDocument(prefix: string): MoleculeDocument {
    return moleculeDocumentFromDraft({
      documentId: "doc-shared-overview",
      name: "Shared overview fixture",
      molecule: "dna",
      topology: "circular",
      residues: `${prefix}${"G".repeat(20)}${MOTIF}${"G".repeat(40)}`,
      primers: [
        {
          id: "primer-shared",
          name: "Shared primer",
          sequence: MOTIF,
          notes: "",
          color: null,
          phosphorylated5Prime: false,
          dateAdded: null,
          metadata: { snapgene: { bindingSite: { location: "20-39", boundStrand: "0" } } },
        },
      ],
    });
  }

  it("matches direct resolution and invalidates a snapshot with different content", () => {
    const base = motifDocument("");
    const edited = motifDocument("TTTT");
    expect(edited.documentId).toBe(base.documentId);
    expect(edited.revision).toBe(base.revision);

    const basePrepared = prepareDocumentProjection(base);
    const editedPrepared = prepareDocumentProjection(edited);
    const directEdited = overviewLayout(edited, overviewHeightBudget(1000));
    expect(directEdited.primers[0]?.binding).toEqual({ start: 24, end: 44 });
    expect(
      overviewLayout(base, overviewHeightBudget(1000), basePrepared).primers[0]?.binding,
    ).toEqual({
      start: 20,
      end: 40,
    });
    expect(overviewLayout(edited, overviewHeightBudget(1000), editedPrepared)).toEqual(
      directEdited,
    );
    // A stale snapshot from the same id/revision must not leak into edited content.
    expect(overviewLayout(edited, overviewHeightBudget(1000), basePrepared)).toEqual(directEdited);
  });

  it("uses a prepared snapshot instead of repeating the binding search", () => {
    const calls = vi.mocked(runPrimerBindingSites);
    const edited = motifDocument("TTTT");
    calls.mockClear();
    const prepared = prepareDocumentProjection(edited);
    expect(calls).toHaveBeenCalledTimes(1);
    const withSnapshot = overviewLayout(edited, overviewHeightBudget(1000), prepared);
    expect(calls).toHaveBeenCalledTimes(1);
    const withoutSnapshot = overviewLayout(edited, overviewHeightBudget(1000));
    expect(calls).toHaveBeenCalledTimes(2);
    expect(withSnapshot).toEqual(withoutSnapshot);
  });
});

describe("sequence overview bar label containment", () => {
  it("clamps padding inside narrow bars instead of widening their box", () => {
    // Regression: an 8.7px wrap arm received 2px + 14px padding, so
    // box-sizing: border-box resolved its used width to 16px and overlapped
    // the adjacent same-lane label.
    expect(overviewBarLabelPadding(8.7, "forward")).toEqual({ left: 2, right: 0 });
    expect(overviewBarLabelPadding(8.7, "reverse")).toEqual({ left: 0, right: 2 });
    expect(overviewBarLabelPadding(4, "forward")).toEqual({ left: 2, right: 0 });
  });

  it("keeps the arrow inset on wide bars in each strand direction", () => {
    expect(overviewBarLabelPadding(100, "forward")).toEqual({ left: 2, right: 14 });
    expect(overviewBarLabelPadding(100, "reverse")).toEqual({ left: 14, right: 2 });
  });

  it("never lets horizontal padding exceed the measured bar width", () => {
    let sawArrowInset = false;
    for (const strand of ["forward", "reverse"] as const) {
      for (let tenths = 0; tenths <= 400; tenths += 1) {
        const width = tenths / 10;
        const padding = overviewBarLabelPadding(width, strand);
        expect(padding.left).toBeGreaterThanOrEqual(0);
        expect(padding.right).toBeGreaterThanOrEqual(0);
        expect(padding.left + padding.right).toBeLessThanOrEqual(width);
        if (padding.left === 14 || padding.right === 14) sawArrowInset = true;
      }
    }
    expect(sawArrowInset).toBe(true);
  });
});

describe("sequence overview row wrapper height", () => {
  it("takes natural content height instead of OVE's hidden-chrome subtraction", () => {
    const css = readFileSync(
      path.resolve(__dirname, "../../src/renderer/src/components/sequence-minimap.css"),
      "utf8",
    );
    const selector = ".sequence-minimap .sequence-minimap__preview .veLinearView .veRowItemWrapper";
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "u").exec(css);
    expect(match, "missing overview row wrapper CSS rule").not.toBeNull();
    const rule = match?.[1] ?? "";
    expect(rule).toContain("height: auto !important");
    expect(rule).toContain("overflow: hidden");
  });
});

describe("sequence overview accessible annotation list", () => {
  it("renders every stable feature and primer identity with full names and selection state", () => {
    const document = stressDocument();
    const markup = renderToStaticMarkup(
      createElement(SequenceMiniMap, {
        document,
        viewport: { start: 0, end: 400 },
        selectionSpans: [],
        selectedFeatureId: "stress-3",
        onSeek: () => undefined,
      }),
    );

    expect(markup).toContain('data-feature-count="30"');
    expect(markup).toContain('data-primer-count="4"');
    expect(markup).toContain('data-visible-feature-lanes="6"');
    expect(markup).toContain('data-lanes-overflow="true"');
    expect(markup).toContain('data-overview-height="183"');
    expect(markup).toContain('data-lane-budget="190"');
    expect(markup).toContain('data-testid="sequence-minimap-bar-labels"');
    expect(markup).toContain('data-selected-feature="stress-3"');
    expect(markup).toContain('data-testid="sequence-minimap-selected"');
    expect(markup).toContain("Selected: DuplicateStressName (#2) · 1..400");
    expect(markup).toContain("All annotations (30 features, 4 primers)");
    expect(markup).toContain("VeryLongUnbrokenStressFeatureLabelThatCannotBreakAcrossTheRow");
    expect(markup).toContain("AnotherVeryLongUnbrokenStressFeatureLabelWithoutBreaks");
    expect(markup).toContain("Origin Wrap Stress Feature");
    expect(markup).toContain("3551..3600 + 1..50");
    expect(markup).toContain("Nested Reverse");
    expect(markup).toContain("reverse");
    for (const item of document.features) {
      expect(markup).toContain(`data-feature-id="${item.id}"`);
    }
    for (const item of document.primers) {
      expect(markup).toContain(`data-primer-id="${item.id}"`);
    }
    expect(markup.match(/data-testid="sequence-minimap-feature-item"/gu)).toHaveLength(30);
    expect(markup.match(/data-testid="sequence-minimap-primer-item"/gu)).toHaveLength(4);
    expect(markup.match(/aria-current="true"/gu)).toHaveLength(1);
  });
});

describe("sequence panel label decoration", () => {
  it("repairs the fork's literal undefined primer class and names each label", () => {
    class FakeLabel {
      readonly classList = {
        tokens: new Set<string>(["undefined", "veLabelText"]),
        contains(token: string): boolean {
          return this.tokens.has(token);
        },
        remove(token: string): void {
          this.tokens.delete(token);
        },
        add(token: string): void {
          this.tokens.add(token);
        },
      };
      tabIndex: number | undefined;
      textContent = "Primer name";
      readonly style: Record<string, string> = { left: "17px" };
      closest(): { getBoundingClientRect: () => { width: number } } {
        return { getBoundingClientRect: () => ({ width: 200 }) };
      }
      private readonly attributes = new Map<string, string>([
        ["title", " Primer - Primer name - Start: 1 End: 10"],
      ]);
      hasAttribute(name: string): boolean {
        return name === "tabindex" ? this.tabIndex !== undefined : this.attributes.has(name);
      }
      getAttribute(name: string): string | null {
        return this.attributes.get(name) ?? null;
      }
      setAttribute(name: string, value: string): void {
        this.attributes.set(name, value);
      }
    }
    const label = new FakeLabel();
    const root = {
      querySelectorAll: (selector: string): FakeLabel[] => {
        expect(selector).toContain('.ove-surface[data-panel="sequence"]');
        return [label];
      },
    } as unknown as ParentNode;
    decorateSequenceLabels(root);
    expect(label.classList.tokens.has("undefined")).toBe(false);
    expect(label.classList.tokens.has("vePrimerLabel")).toBe(true);
    expect(label.tabIndex).toBe(0);
    expect(label.getAttribute("aria-label")).toBe("Primer - Primer name - Start: 1 End: 10");
    expect(label.style["maxWidth"]).toBe("183px");
  });
});
