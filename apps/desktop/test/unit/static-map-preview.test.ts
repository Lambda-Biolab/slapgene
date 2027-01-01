import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DEFAULT_MAP_DISPLAY, prepareDocumentProjection } from "@slapgene/ove-adapter";
import { moleculeDocumentFromDraft, type Feature, type MoleculeDocument } from "@slapgene/core";
import { runPrimerBindingSites } from "@slapgene/science";
import { describe, expect, it, vi, afterEach } from "vitest";

import { SequenceMiniMap } from "../../src/renderer/src/components/SequenceMiniMap";
import {
  StaticMapPreview,
  projectStaticMap,
  highlightSelectionRanges,
  previewAnnotationLabelVisibility,
  previewAnnotationVisibility,
  staticPreviewUnsupportedDisplay,
  STATIC_PREVIEW_UNSUPPORTED_DISPLAY,
} from "../../src/renderer/src/components/StaticMapPreview";
import {
  circularContentExtents,
  computeCircularFitScale,
  fittedLinearHeight,
  isCircularRotationMutation,
  isNeutralRotationMutation,
  layoutRectFromVisual,
  previewFitEnabled,
  staticMapLabelPresentation,
  unscaledVisualMeasurement,
  verticalContentSpan,
  visibleAxisLabelIndices,
  visualTransformScale,
} from "../../src/renderer/src/components/static-map-label";
import { createCircularRotationGuard } from "../../src/renderer/src/components/circular-rotation-guard";

vi.mock("@slapgene/science", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@slapgene/science")>();
  return {
    ...actual,
    runPrimerBindingSites: vi.fn(actual.runPrimerBindingSites),
  };
});

const CIRCULAR_ROTATION_QUIET_MS = 400;
import {
  cutSiteMarkers,
  isDenseSiteSet,
  selectionLayersForHighlightGroups,
  selectionLayersForMarkers,
  siteCalloutLabel,
  type StaticMapSite,
} from "../../src/renderer/src/components/map-selection-layers";
import { MapSiteLegend } from "../../src/renderer/src/components/map-marker-callouts";
import { SelectableWorkspace } from "../../src/renderer/src/components/wizard/SelectableWorkspace";
import {
  setViewerControls,
  viewerControlsFor,
} from "../../src/renderer/src/components/PlasmidViewControls";
import { contrastRatio, tokenValue } from "../../../../packages/ui/src/tokens";

function dna(topology: "linear" | "circular", residues = "ACGTACGT"): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: "doc-static",
    name: "Static fixture",
    molecule: "dna",
    topology,
    residues,
  });
}

describe("static map preview", () => {
  it("marks a circular DNA document circular so OVE mounts the circular view", () => {
    const projection = projectStaticMap(dna("circular"));
    expect(projection.ok).toBe(true);
    if (!projection.ok) return;
    expect(projection.sequenceData.circular).toBe(true);
    expect(projection.sequenceData.size).toBe(8);
  });

  it("marks a linear DNA document linear so OVE mounts LinearView", () => {
    const projection = projectStaticMap(dna("linear"));
    expect(projection.ok).toBe(true);
    if (!projection.ok) return;
    expect(projection.sequenceData.circular).toBe(false);
  });

  it("refuses a non-DNA document by name instead of projecting it", () => {
    const protein = moleculeDocumentFromDraft({
      documentId: "doc-protein",
      name: "Protein fixture",
      molecule: "protein",
      topology: "linear",
      residues: "MKT",
    });
    const projection = projectStaticMap(protein);
    expect(projection.ok).toBe(false);
    if (projection.ok) return;
    expect(projection.code).toBe("static-map.non-dna");
    expect(projection.reason).toContain("protein document");
    expect(projection.reason).toContain("DNA");
  });

  it("reports a projection failure with the adapter's diagnostic", () => {
    const invalid = dna("linear", "ACGTZ");
    const projection = projectStaticMap(invalid);
    expect(projection.ok).toBe(false);
    if (projection.ok) return;
    expect(projection.code).toBe("static-map.projection-failed");
    expect(projection.reason.length).toBeGreaterThan(0);
  });
});

describe("static map preview shared projection snapshot", () => {
  const MOTIF = "ACAGGAAACGCTTCGCTCGC";

  function primerDocument(prefix: string): MoleculeDocument {
    return moleculeDocumentFromDraft({
      documentId: "doc-shared-preview",
      name: "Shared preview fixture",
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

  it("matches direct projection and ignores a stale snapshot for edited content", () => {
    const base = primerDocument("");
    const edited = primerDocument("TTTT");
    expect(edited.documentId).toBe(base.documentId);
    expect(edited.revision).toBe(base.revision);

    const basePrepared = prepareDocumentProjection(base);
    const baseProjection = projectStaticMap(base, "static-shared", basePrepared);
    expect(baseProjection.ok).toBe(true);
    if (!baseProjection.ok) return;
    expect(baseProjection.sequenceData.primers[0]).toMatchObject({ start: 20, end: 39 });

    const directEdited = projectStaticMap(edited, "static-shared");
    expect(directEdited.ok).toBe(true);
    if (!directEdited.ok) return;
    expect(directEdited.sequenceData.primers[0]).toMatchObject({ start: 24, end: 43 });
    expect(projectStaticMap(edited, "static-shared", prepareDocumentProjection(edited))).toEqual(
      directEdited,
    );
    expect(projectStaticMap(edited, "static-shared", basePrepared)).toEqual(directEdited);
  });

  it("uses a prepared snapshot instead of repeating the binding search", () => {
    const calls = vi.mocked(runPrimerBindingSites);
    const edited = primerDocument("TTTT");
    calls.mockClear();
    const prepared = prepareDocumentProjection(edited);
    expect(calls).toHaveBeenCalledTimes(1);
    const withSnapshot = projectStaticMap(edited, "static-shared", prepared);
    expect(calls).toHaveBeenCalledTimes(1);
    const withoutSnapshot = projectStaticMap(edited, "static-shared");
    expect(calls).toHaveBeenCalledTimes(2);
    expect(withSnapshot).toEqual(withoutSnapshot);
  });
});

function denseOverviewDocument(): MoleculeDocument {
  const features: readonly Feature[] = Array.from({ length: 18 }, (_, index) => ({
    id: `dense-${String(index)}`,
    name:
      index === 0
        ? "UnbrokenDenseFeatureLabelWithoutSpacesForTheOverview"
        : `Dense feature ${String(index)}`,
    type: "misc_feature",
    strand: "forward",
    location: {
      kind: "single",
      segments: [{ start: index * 5, end: index * 5 + 120 }],
    },
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  }));
  return moleculeDocumentFromDraft({
    documentId: "doc-dense-overview",
    name: "Dense overview fixture",
    molecule: "dna",
    topology: "circular",
    residues: "ACGT".repeat(600),
    features,
  });
}

function cssRule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "u").exec(css);
  expect(match, `missing overview CSS rule for ${selector}`).not.toBeNull();
  return match?.[1] ?? "";
}

function cssPx(rule: string, property: string): number {
  const match = new RegExp(`${property}:\\s*(\\d+)px`, "u").exec(rule);
  expect(match, `missing ${property} in overview CSS rule`).not.toBeNull();
  return Number(match?.[1] ?? Number.NaN);
}

describe("sequence overview dense features", () => {
  it("suppresses external label rows in the overview strip", () => {
    const markup = renderToStaticMarkup(
      createElement(SequenceMiniMap, {
        document: denseOverviewDocument(),
        viewport: { start: 0, end: 600 },
        selectionSpans: [],
        onSeek: () => undefined,
      }),
    );

    expect(markup).toContain('data-testid="sequence-minimap"');
    expect(markup).toContain('aria-label="Sequence overview: click a feature or position');
    expect(markup).toContain('data-label-groups="0"');
  });

  it("bounds the overview lanes dynamically and keeps the viewport indicator contrasted", () => {
    const css = readFileSync(
      path.resolve(__dirname, "../../src/renderer/src/components/sequence-minimap.css"),
      "utf8",
    );
    const workspaceCss = readFileSync(
      path.resolve(__dirname, "../../src/renderer/src/components/sequence-workspace.css"),
      "utf8",
    );
    const featureRule = cssRule(
      css,
      ".sequence-minimap .sequence-minimap__preview .veRowViewFeaturesContainer",
    );
    const primerRule = cssRule(
      css,
      ".sequence-minimap .sequence-minimap__preview .veRowViewPrimersContainer",
    );
    const axisRule = cssRule(css, ".sequence-minimap .sequence-minimap__preview .veRowViewAxis");
    const headerRule = cssRule(
      css,
      ".sequence-minimap__preview .static-map-preview__canvas div:has(+ .veLinearView)",
    );
    const viewportRule = cssRule(css, ".sequence-minimap__preview .sequence-minimap__viewport");
    const barLabelRule = cssRule(css, ".sequence-minimap__bar-label");
    const labelRule = cssRule(
      css,
      '.ove-surface[data-panel="sequence"] .veRowViewLabelsContainer .veLabelText:not(.veCutsiteLabel)',
    );
    const workspaceBodyRule = cssRule(workspaceCss, ".view-panel--sequence .view-panel__body");
    const workspacePanelRule = cssRule(workspaceCss, ".view-panel--sequence");
    const workspaceListRule = cssRule(
      workspaceCss,
      ".view-panel--sequence .sequence-minimap__list",
    );

    expect(featureRule).toContain("overflow: hidden");
    expect(featureRule).toContain("max-height: var(--sequence-minimap-feature-max-height");
    expect(primerRule).toContain("overflow: hidden");
    expect(primerRule).toContain("max-height: var(--sequence-minimap-primer-max-height");
    expect(axisRule).toContain("margin-top: 1px");
    expect(headerRule).toContain("display: none !important");
    expect(cssPx(viewportRule, "min-width")).toBeGreaterThanOrEqual(2);
    expect(viewportRule).toContain("opacity: 1");
    expect(viewportRule).toContain("box-shadow");
    // The overview bar labels are readable 10px labels, not the old 6px strip
    // metric, and there is no global measurement probe override.
    expect(cssPx(barLabelRule, "font-size")).toBeGreaterThanOrEqual(10);
    expect(barLabelRule).toContain("text-overflow: ellipsis");
    expect(css).not.toContain("body > .ve-monospace-font");
    expect(css).not.toContain("5.5px");
    // Main Sequence external labels use the fork's 10px/6px-per-char placement
    // metric so OVE's collision lanes match rendered glyphs.
    expect(cssPx(labelRule, "font-size")).toBe(10);
    expect(cssPx(labelRule, "line-height")).toBe(15);
    expect(cssPx(labelRule, "height")).toBe(15);
    expect(labelRule).toContain("font-family: var(--og-font-mono)");
    expect(labelRule).toContain("text-overflow: ellipsis");
    expect(labelRule).toContain("overflow: hidden");
    expect(labelRule).toContain("max-width: 100%");
    // The sequence workspace keeps a usable row body when the overview list opens.
    expect(workspacePanelRule).toContain("overflow-y: auto");
    expect(workspaceBodyRule).toContain("min-height");
    expect(workspaceListRule).toContain("max-height");
  });
});

describe("static map display capabilities", () => {
  it("updates label visibility from the shared display profile and caller suppression", () => {
    const display = { ...DEFAULT_MAP_DISPLAY, showFeatures: false, showPrimers: true };
    expect(previewAnnotationLabelVisibility(display)).toMatchObject({
      features: false,
      primers: true,
      cutsites: false,
    });
    expect(previewAnnotationLabelVisibility(display, { primers: false })).toMatchObject({
      features: false,
      primers: false,
    });
    expect(
      previewAnnotationLabelVisibility(display, undefined, { mapEnzymes: ["EcoRI"] }),
    ).toMatchObject({ cutsites: true });
    expect(
      previewAnnotationLabelVisibility(display, { cutsites: true }, { mapEnzymes: [] }),
    ).toMatchObject({ cutsites: false });
  });

  it("keeps enzyme, color and translation checks honest for the real panel layers", () => {
    const display = {
      ...DEFAULT_MAP_DISPLAY,
      showColors: true,
      showTranslationsAndOrfs: true,
      showEnzymes: true,
    };
    const withoutEnzymes = previewAnnotationVisibility(display, { panel: "circular" });
    expect(withoutEnzymes).toMatchObject({
      features: true,
      primers: true,
      cutsites: false,
      dnaColors: false,
      orfs: false,
      sequence: false,
    });
    const withEnzymes = previewAnnotationVisibility(display, {
      panel: "rail",
      mapEnzymes: ["EcoRI"],
    });
    expect(withEnzymes).toMatchObject({ cutsites: true, cutsitesInSequence: false });
    // A caller who hides enzymes still turns off the supplied selection.
    expect(
      previewAnnotationVisibility({ ...display, showEnzymes: false }, { mapEnzymes: ["EcoRI"] }),
    ).toMatchObject({ cutsites: false });
  });

  it("names unavailable Display items and makes supplied enzymes live", () => {
    expect(STATIC_PREVIEW_UNSUPPORTED_DISPLAY.enzymes).toContain("no enzyme selection");
    const withoutEnzymes = staticPreviewUnsupportedDisplay({ hideLocations: true });
    expect(withoutEnzymes.enzymes).toBe(STATIC_PREVIEW_UNSUPPORTED_DISPLAY.enzymes);
    expect(withoutEnzymes.colors).toBe(STATIC_PREVIEW_UNSUPPORTED_DISPLAY.colors);
    expect(withoutEnzymes.translationsAndOrfs).toBe(
      STATIC_PREVIEW_UNSUPPORTED_DISPLAY.translationsAndOrfs,
    );
    expect(withoutEnzymes.locations).toContain("ruler numbers");
    const withEnzymes = staticPreviewUnsupportedDisplay({
      hasEnzymes: true,
      hideLocations: true,
    });
    expect(withEnzymes.enzymes).toBeUndefined();
    expect(withEnzymes.colors).toBeDefined();
    const emptyEnzymes = staticPreviewUnsupportedDisplay({
      hasEnzymes: false,
      enzymesReason: "No enzyme sites are supplied for this preview.",
    });
    expect(emptyEnzymes.enzymes).toBe("No enzyme sites are supplied for this preview.");
  });
});

describe("static map preview fit activation", () => {
  it("skips the unused linear minimap fit while keeping observed frames and other previews", () => {
    expect(previewFitEnabled(true, 800, "linear", true, false)).toBe(false);
    expect(previewFitEnabled(true, 800, "linear", true, true)).toBe(true);
    expect(previewFitEnabled(true, 800, "linear", false, false)).toBe(true);
    expect(previewFitEnabled(true, 800, "circular", true, false)).toBe(true);
    expect(previewFitEnabled(false, 800, "linear", false, false)).toBe(false);
    expect(previewFitEnabled(true, 0, "linear", false, false)).toBe(false);
  });
});

describe("static map transformed measurement", () => {
  it("divides out a zoomed-out ancestor transform", () => {
    // Layout width 100 at scale 0.8 measures 80 visual px; a 60 visual px
    // height is 75 layout px.
    expect(visualTransformScale(80, 100)).toBeCloseTo(0.8, 10);
    expect(unscaledVisualMeasurement(60, 80, 100)).toBeCloseTo(75, 10);
  });

  it("divides out a zoomed-in ancestor transform", () => {
    // The History graph zooms its canvas to 1.5625; a linear frame that is
    // 158 layout px tall measures 246.875 visual px and must stay 158.
    const scale = 1.5625;
    const layoutWidth = 320;
    const visualWidth = layoutWidth * scale;
    expect(visualTransformScale(visualWidth, layoutWidth)).toBeCloseTo(scale, 10);
    expect(unscaledVisualMeasurement(158 * scale, visualWidth, layoutWidth)).toBeCloseTo(158, 10);
  });

  it("preserves fractional visual dimensions at scale 1", () => {
    // offsetWidth rounds 123.5 to 124; an untransformed preview keeps 123.5.
    expect(visualTransformScale(123.5, 124)).toBe(1);
    expect(unscaledVisualMeasurement(123.5, 123.5, 124)).toBe(123.5);
    expect(unscaledVisualMeasurement(123.5, 124, 124)).toBe(123.5);
  });

  it("falls back to the visual size when layout width is zero", () => {
    expect(visualTransformScale(160, 0)).toBe(1);
    expect(unscaledVisualMeasurement(160, 160, 0)).toBe(160);
    expect(unscaledVisualMeasurement(0, 0, 100)).toBe(0);
  });

  it("maps circular content back to layout pixels under zoomed-out and zoomed-in ancestors", () => {
    const layoutOrigin = { left: 40, top: 24 };
    const layoutBox = { left: 70, top: 54, width: 220, height: 140 };
    for (const scale of [0.8, 1.5625]) {
      const visualOrigin = { left: 130, top: 90, width: 400 * scale, height: 300 * scale };
      const visualBox = {
        left: visualOrigin.left + (layoutBox.left - layoutOrigin.left) * scale,
        top: visualOrigin.top + (layoutBox.top - layoutOrigin.top) * scale,
        width: layoutBox.width * scale,
        height: layoutBox.height * scale,
      };
      expect(visualTransformScale(visualOrigin.width, 400)).toBeCloseTo(scale, 10);
      const measured = layoutRectFromVisual(visualBox, visualOrigin, scale);
      expect(measured.left).toBeCloseTo(layoutBox.left - layoutOrigin.left, 10);
      expect(measured.top).toBeCloseTo(layoutBox.top - layoutOrigin.top, 10);
      expect(measured.width).toBeCloseTo(layoutBox.width, 10);
      expect(measured.height).toBeCloseTo(layoutBox.height, 10);
      const extents = circularContentExtents([measured], 200, 150);
      expect(
        computeCircularFitScale(extents, { width: 400, height: 300, margin: 4 }, 1),
      ).toBeCloseTo((400 / 2 - 4) / (200 - measured.left), 10);
    }
  });

  it("preserves fractional circular boxes at scale 1 layout widths", () => {
    const visualOrigin = { left: 11.5, top: 7.25, width: 123.5, height: 98.5 };
    const scale = visualTransformScale(123.5, 124);
    expect(scale).toBe(1);
    const measured = layoutRectFromVisual(
      { left: 21.5, top: 13.25, width: 43.5, height: 21.25 },
      visualOrigin,
      scale,
    );
    expect(measured).toEqual({ left: 10, top: 6, width: 43.5, height: 21.25 });
  });

  it("measures and fits circular previews with the ancestor transform scale", () => {
    const source = readFileSync(
      path.resolve(__dirname, "../../src/renderer/src/components/StaticMapPreview.tsx"),
      "utf8",
    );
    expect(source).toMatch(/useContainerWidth\(containerRef, true\)/u);
    expect(source).toMatch(/useFilledHeight\(containerRef, fill, chromeHeight, true\)/u);
    expect(source).toMatch(
      /const scale = visualTransformScale\(origin\.width, canvas\.offsetWidth\);\s*const rects = measuredCircularContent\(canvas, origin, scale\);/u,
    );
    expect(source).toMatch(/circularContentCenter\(canvas, origin, scale\)/u);
    expect(source).toMatch(/measuredTopInset\(canvas, scale\)/u);
  });

  it("renders circular preview markup at scale 1 with the existing public props", () => {
    const markup = renderToStaticMarkup(
      createElement(StaticMapPreview, {
        document: dna("circular", "ACGT".repeat(20)),
        label: "Circular fixture",
        testId: "circular-public-props",
        hideLabel: true,
        fullOuterAnnotationLabels: true,
        shrinkLinearToContent: true,
      }),
    );
    expect(markup).toContain(
      'class="static-map-preview static-map-preview--circular" data-testid="circular-public-props"',
    );
    expect(markup).toContain('data-site-dense="false"');
    expect(markup).toContain('data-site-labels="ove"');
  });
});

describe("VR01 map fit and label integrity", () => {
  const STYLES_DIR = path.resolve(__dirname, "../../src/renderer/src/components");
  const VIEWER_CSS = readFileSync(path.join(STYLES_DIR, "viewer-map.css"), "utf8");
  const PRODUCT_CSS = readFileSync(path.join(STYLES_DIR, "wizard/product-preview.css"), "utf8");
  const CALLOUT_CSS = readFileSync(path.join(STYLES_DIR, "map-marker-callouts.css"), "utf8");
  const WORKSPACE_CSS = readFileSync(
    path.join(STYLES_DIR, "wizard/selectable-workspace.css"),
    "utf8",
  );

  it("fits measured circular content to both axes and keeps a top control safe inset", () => {
    const extents = circularContentExtents(
      [
        { left: 170, top: 120, width: 260, height: 160 },
        { left: 120, top: 170, width: 60, height: 60 },
      ],
      300,
      200,
    );
    expect(extents).toEqual({ left: 180, right: 130, top: 80, bottom: 80 });
    const fitted = computeCircularFitScale(
      extents,
      { width: 600, height: 400, topInset: 40, margin: 4 },
      1,
    );
    // The measured extents are already at scale 1: top safe half-height is
    // 160 px, bottom 196 px, left/right 296 px. The left extent limits the fit.
    expect(fitted).toBeCloseTo(296 / 180, 6);
    expect(fitted).toBeGreaterThan(1);
    const scaledExtents = {
      left: extents.left * fitted,
      right: extents.right * fitted,
      top: extents.top * fitted,
      bottom: extents.bottom * fitted,
    };
    expect(scaledExtents.left).toBeLessThanOrEqual(600 / 2 - 4 + 0.5);
    expect(scaledExtents.right).toBeLessThanOrEqual(600 / 2 - 4 + 0.5);
    expect(scaledExtents.top).toBeLessThanOrEqual(400 / 2 - 40 - 4 + 0.5);
    expect(scaledExtents.bottom).toBeLessThanOrEqual(400 / 2 - 4 + 0.5);
    expect(
      computeCircularFitScale(
        scaledExtents,
        { width: 600, height: 400, topInset: 40, margin: 4 },
        fitted,
      ),
    ).toBe(fitted);
    // Empty content does not change the applied scale.
    expect(
      computeCircularFitScale(
        { left: 0, right: 0, top: 0, bottom: 0 },
        { width: 600, height: 400 },
        1.2,
      ),
    ).toBe(1.2);
  });

  it("grows a linear canvas to its measured content height without shrinking the base", () => {
    expect(fittedLinearHeight(128, 186.4, { padding: 2 })).toBe(189);
    expect(fittedLinearHeight(220, 150, { padding: 2 })).toBe(220);
    expect(
      verticalContentSpan([
        { left: 0, top: 10, width: 100, height: 30 },
        { left: 0, top: 55, width: 100, height: 15 },
        { left: 0, top: 100, width: 0, height: 0 },
      ]),
    ).toBe(60);
    expect(verticalContentSpan([])).toBe(0);
  });

  it("keeps only non-colliding linear ruler labels with a readable minimum gap", () => {
    const narrow = [
      { left: 0, top: 0, width: 6, height: 11 },
      { left: 6, top: 0, width: 11.6, height: 11 },
      { left: 12.2, top: 0, width: 17.1, height: 11 },
      { left: 21.1, top: 0, width: 17.1, height: 11 },
      { left: 30.1, top: 0, width: 17.1, height: 11 },
    ];
    expect([...visibleAxisLabelIndices(narrow, 2)]).toEqual([0, 2]);
    const spaced = narrow.map((rect, index) => ({
      ...rect,
      left: index * 28,
      width: 17.1,
    }));
    expect([...visibleAxisLabelIndices(spaced, 2)]).toEqual([0, 1, 2, 3, 4]);
    // Exact threshold: a 2 px gap is kept, 1 px collides.
    const boundary = [
      { left: 0, top: 0, width: 10, height: 11 },
      { left: 12, top: 0, width: 10, height: 11 },
      { left: 23, top: 0, width: 10, height: 11 },
      { left: 0, top: 11, width: 10, height: 11 },
      { left: 0, top: 0, width: 0, height: 0 },
    ];
    expect([...visibleAxisLabelIndices(boundary, 2)].sort((left, right) => left - right)).toEqual([
      0, 1, 3, 4,
    ]);
  });

  it("keeps the site priority order deterministic: preparation, junction/selected, selected enzyme, incidental", () => {
    const sites: readonly StaticMapSite[] = [
      { key: "EcoRI:10", enzyme: "EcoRI", position: 10, coordinate: 11 },
      { key: "MboI:20", enzyme: "MboI", position: 20, coordinate: 21, priority: "preparation" },
      { key: "MboI:30", enzyme: "MboI", position: 30, coordinate: 31 },
    ];
    const markers = cutSiteMarkers(sites, ["EcoRI:10"], 100);
    expect(markers.map((marker) => marker.label)).toEqual(["EcoRI · 11", "MboI · 21"]);
    expect(markers.map((marker) => marker.priorityRank)).toEqual([2, 0]);
    // A preparation cut is its own priority state, not a selected enzyme site.
    expect(markers.map((marker) => marker.selected)).toEqual([true, false]);
    expect(markers.every((marker) => marker.kind === "site")).toBe(true);
    // Incidental sites are not turned into carets; every occurrence remains in
    // the accessible legend with distinct coordinates.
    expect(isDenseSiteSet(sites)).toBe(true);
    const legend = renderToStaticMarkup(
      createElement(MapSiteLegend, {
        sites,
        selectedSiteKeys: ["EcoRI:10"],
        onSiteSelect: () => undefined,
        testId: "vr01-map",
      }),
    );
    expect(legend).toContain('data-testid="vr01-map-site-legend"');
    expect(legend).toContain("Enzyme sites (3 across 2 enzymes)");
    expect(legend).toContain("MboI · 21 · preparation");
    expect(legend).toContain("MboI · 31");
    expect(legend).toContain("EcoRI · 11 · selected");
    expect(legend).toContain('aria-current="true"');
    expect(legend).toContain("<button");
    expect(legend).toContain('aria-pressed="true"');
    expect(legend).toContain('data-site-key="EcoRI:10"');
    expect(legend).not.toContain('data-site-key="MboI:30" data-selected="true"');
    expect(siteCalloutLabel({ key: "x", enzyme: "BsaI", position: 0 })).toBe("BsaI · 1");
    // Input sites are never mutated.
    expect(sites[0]?.key).toBe("EcoRI:10");
  });

  it("keeps the dense site legend off for ordinary sparse maps", () => {
    const sparse = renderToStaticMarkup(
      createElement(MapSiteLegend, {
        sites: [
          { key: "EcoRI:10", enzyme: "EcoRI", position: 10 },
          { key: "BamHI:20", enzyme: "BamHI", position: 20 },
        ],
      }),
    );
    expect(sparse).toBe("");
  });

  it("discloses dense site labels and keeps selected occurrences marked on the map surface", () => {
    const sites: readonly StaticMapSite[] = Array.from({ length: 8 }, (_, index) => ({
      key: `MboI:${String(index * 4)}`,
      enzyme: "MboI",
      position: index * 4,
      coordinate: index * 4 + 1,
    }));
    const markup = renderToStaticMarkup(
      createElement(StaticMapPreview, {
        document: dna("circular", "ACGT".repeat(30)),
        label: "MboI dense map",
        testId: "vr01-preview",
        mapEnzymes: ["MboI"],
        sites,
        selectedSiteKeys: ["MboI:8"],
      }),
    );
    expect(markup).toContain('data-site-count="8"');
    expect(markup).toContain('data-site-dense="true"');
    expect(markup).toContain('data-site-labels="disclosed"');
    expect(markup).toContain('data-site-marker-count="1"');
    expect(markup).toContain('data-selected-sites="MboI:8"');
  });

  it("keeps the full title in the header presentation when the ring title is too small", () => {
    const label = "Product · Very long product name that cannot fit in the ring foreignObject";
    const presentation = staticMapLabelPresentation(label, 2986, "circular");
    expect(presentation.accessibleLabel).toBe(`Map of ${label}: 2986 bp circular`);
    expect(presentation.showLength).toBe(true);
    expect(presentation.accessibleLabel).toContain("Very long product name");
  });

  it("uses AA-contrast tokens for cut-site labels and overrides grouped tspan inline fills", () => {
    // The representative tokens clear 4.5:1 on each theme's real canvas.
    expect(
      contrastRatio(
        tokenValue("--og-color-danger", "light"),
        tokenValue("--og-color-ove-surface", "light"),
      ),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(
        tokenValue("--og-color-ove-text", "dark"),
        tokenValue("--og-color-ove-surface", "dark"),
      ),
    ).toBeGreaterThanOrEqual(4.5);
    const lightBlock = VIEWER_CSS.slice(
      VIEWER_CSS.indexOf(".static-map-preview .veCircularView .veLabels text.veCutsiteLabel"),
      VIEWER_CSS.indexOf(".bp3-dark .static-map-preview"),
    );
    const darkBlock = VIEWER_CSS.slice(VIEWER_CSS.indexOf(".bp3-dark .static-map-preview"));
    expect(lightBlock).toContain("fill: var(--og-color-danger) !important");
    expect(lightBlock).toContain("color: var(--og-color-danger) !important");
    expect(darkBlock).toContain("fill: var(--og-color-ove-text) !important");
    expect(darkBlock).toContain("color: var(--og-color-ove-text) !important");
    const selectorLines = (css: string) =>
      css.split("\n").map((line) => {
        const trimmed = line.trim();
        if (trimmed.endsWith("{")) return trimmed.slice(0, -1).trim();
        return trimmed.replace(/,$/, "");
      });
    const lightSelectors = selectorLines(lightBlock);
    const darkSelectors = selectorLines(darkBlock);
    // Pinned OVE circular cut labels use `veCutsite veCircularViewCutsite`
    // (single label `text`, grouped labels `tspan`), not `veCutsiteLabel`.
    for (const selector of [
      ".static-map-preview .veCircularView .veLabels text.veCutsite",
      ".static-map-preview .veCircularView .veLabels tspan.veCutsite",
      ".static-map-preview .veLinearView .veCutsiteLabel",
      ".assembly-workspace .veCircularView .veLabels text.veCutsite",
      ".assembly-workspace .veCircularView .veLabels tspan.veCutsite",
      ".assembly-workspace .veLinearView .veCutsiteLabel",
    ]) {
      expect(lightSelectors).toContain(selector);
      expect(darkSelectors).toContain(`.bp3-dark ${selector}`);
    }
    expect(VIEWER_CSS).toContain("tspan.veCircularViewLabelText");
    expect(VIEWER_CSS).toContain("overflow: visible !important");
  });

  it("pins the measured fit, title fallback, no-inner-scroller and selected-state CSS", () => {
    expect(VIEWER_CSS).toContain("transform: scale(var(--map-fit-scale, 1))");
    expect(VIEWER_CSS).toContain("height: auto !important");
    expect(VIEWER_CSS).toContain("overflow: visible !important");
    expect(VIEWER_CSS).toContain(".static-map-preview .static-map-preview__name");
    expect(VIEWER_CSS).toContain("overflow-wrap: anywhere");
    expect(PRODUCT_CSS).toContain(".assembly-preview .static-map-preview .veLabelText");
    expect(PRODUCT_CSS).not.toContain(".assembly-preview .veLabelText");
    expect(PRODUCT_CSS).toContain(".gibson-preview__legend-item--selected");
    expect(PRODUCT_CSS).toContain(".assembly-preview:has(.static-map-preview--linear)");
    expect(PRODUCT_CSS).toContain(
      ".assembly-preview .assembly-workspace__host .veCircularView > .react-draggable {\n  pointer-events: auto;",
    );
    expect(PRODUCT_CSS).toContain(".assembly-preview .assembly-workspace__host .veLinearView,");
    expect(PRODUCT_CSS).toContain(".assembly-preview .assembly-workspace__host .ove-slider,");
    expect(CALLOUT_CSS).toContain(".map-marker-callout--selected");
    expect(CALLOUT_CSS).toContain(".map-marker-callout--site");
    expect(WORKSPACE_CSS).toContain('data-workspace-topology="linear"');
    // VR01 correction: the main viewer is covered by the same measured fit,
    // full-title, contrast, leader and single-external-label rules, and the
    // fit transform stays off the interactive circular controls.
    expect(VIEWER_CSS).toContain(".ove-surface");
    expect(VIEWER_CSS).toMatch(
      /\.ove-surface\s+\.veCircularView\s+\.veLabels\s+text\.veCircularViewLabelText/u,
    );
    expect(VIEWER_CSS).toMatch(/\.ove-surface\s+\.veLinearView\s+\.veLabelText/u);
    expect(VIEWER_CSS).toContain(".circularViewSvg");
    // The hidden click-area circle and ruler numerals are map chrome, never
    // pointer targets that can intercept a marker or label gesture.
    const chromeRules = VIEWER_CSS.slice(
      VIEWER_CSS.indexOf("/* Map chrome is not a pointer target"),
      VIEWER_CSS.indexOf("/* Fit scaling moves the drawing SVG"),
    );
    expect(chromeRules).toContain(".veHiddenAxis");
    expect(chromeRules).toContain(".veAnnotations-axisNumbers");
    expect(chromeRules).toContain("pointer-events: none;");
    expect(VIEWER_CSS).not.toContain(
      ".assembly-workspace__canvas .veCircularView {\n  transform: scale(",
    );
    expect(VIEWER_CSS).toContain(".veLinearView .veRowViewFeaturesContainer text.veLabelText");
    expect(VIEWER_CSS).toContain("opacity: 1 !important");
    expect(VIEWER_CSS).toContain("var(--og-color-ove-axis)");
    expect(VIEWER_CSS).toContain("stroke: var(--og-color-ove-text) !important");
    expect(VIEWER_CSS).toContain("vePolygonCaretHandle");
    expect(WORKSPACE_CSS).toContain("map-site-legend[open]");
    expect(WORKSPACE_CSS).toContain("min-height: 380px !important");
    expect(WORKSPACE_CSS).toContain('data-workspace-topology="circular"');
    expect(WORKSPACE_CSS).toContain("circularViewSvg");
    expect(PRODUCT_CSS).toContain(
      ".product-inspector__panel--map:has(.static-map-preview--linear)",
    );
    expect(PRODUCT_CSS).toContain("overflow: visible;");
    expect(PRODUCT_CSS).toContain("min-height: auto;");
  });

  it("keeps map highlight layers theme-aware and at least 3:1 in both themes", () => {
    const layers = selectionLayersForHighlightGroups(
      [
        {
          spans: [{ start: 2, end: 8 }],
          token: "--og-color-accent",
          className: "cloning-preview--replace",
        },
      ],
      20,
    );
    type Layer = {
      readonly color?: string;
      readonly style?: Readonly<Record<string, string | number>>;
    };
    const layer = layers[0] as Layer | undefined;
    expect(layer?.color).toBe("var(--og-color-accent, #0a66d8)");
    const markerLayers = selectionLayersForMarkers(
      [
        {
          position: 3,
          token: "--og-color-warning-text",
          className: "gibson-preview--junction",
          id: "junction-0",
          label: "J1",
        },
      ],
      20,
      { onMarkerSelect: () => undefined, scope: "fit" },
    );
    expect((markerLayers.layers[0] as Layer | undefined)?.color).toBe(
      "var(--og-color-warning-text, #7a5a13)",
    );
    const opacity = Number(layer?.style?.["opacity"] ?? 0.3);
    expect(opacity).toBeGreaterThanOrEqual(0.75);
    const composite = (foreground: string, background: string, alpha: number): string => {
      const parse = (value: string): readonly number[] => {
        const hex = value.replace(/^#/u, "");
        return [0, 2, 4].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
      };
      const fg = parse(foreground);
      const bg = parse(background);
      return `#${fg
        .map((channel, index) =>
          Math.round(channel * alpha + (bg[index] ?? 0) * (1 - alpha))
            .toString(16)
            .padStart(2, "0"),
        )
        .join("")}`;
    };
    for (const theme of ["light", "dark"] as const) {
      for (const token of [
        "--og-color-accent",
        "--og-color-danger",
        "--og-color-success",
        "--og-color-warning-text",
      ]) {
        const surface = tokenValue("--og-color-ove-surface", theme);
        const rendered = composite(tokenValue(token, theme), surface, opacity);
        expect(
          contrastRatio(rendered, surface),
          `${token} in ${theme} renders at ${rendered} on ${surface}`,
        ).toBeGreaterThanOrEqual(3);
      }
    }
  });
});

describe("circular rotation fit filtering", () => {
  interface FakeTarget {
    closest(selector: string): unknown;
    matches(selector: string): boolean;
  }
  function mutation(
    target: FakeTarget,
    attributeName: string | null,
    type: "attributes" | "childList" = "attributes",
  ): MutationRecord {
    return { target, attributeName, type } as unknown as MutationRecord;
  }
  const plain: FakeTarget = { closest: () => null, matches: () => false };

  it("ignores rotate slider/control chrome, label reflow and leader-line changes", () => {
    const slider: FakeTarget = {
      closest: (selector) => (selector.includes(".ove-slider") ? {} : null),
      matches: () => false,
    };
    const sliderButton: FakeTarget = {
      closest: (selector) => (selector.includes(".veRotateCircularSlider") ? {} : null),
      matches: () => false,
    };
    const label: FakeTarget = {
      closest: (selector) => (selector.includes(".veLabels") ? {} : null),
      matches: () => false,
    };
    const leader: FakeTarget = {
      closest: () => null,
      matches: (selector) => selector.includes("polyline.veLabelLine"),
    };
    const svg: FakeTarget = {
      closest: () => null,
      matches: (selector) => selector === ".circularViewSvg",
    };
    const firstGroup: FakeTarget = {
      closest: () => null,
      matches: (selector) => selector === ".circularViewSvg g",
    };
    const foreign: FakeTarget = {
      closest: () => null,
      matches: (selector) => selector === "foreignObject",
    };
    expect(isCircularRotationMutation(mutation(slider, "style"))).toBe(true);
    expect(isCircularRotationMutation(mutation(sliderButton, "style"))).toBe(true);
    expect(isCircularRotationMutation(mutation(label, "points"))).toBe(true);
    expect(isCircularRotationMutation(mutation(label, null, "childList"))).toBe(true);
    expect(isCircularRotationMutation(mutation(leader, "points"))).toBe(true);
    expect(isCircularRotationMutation(mutation(svg, "class"))).toBe(true);
    expect(isCircularRotationMutation(mutation(firstGroup, "style"))).toBe(true);
    expect(isCircularRotationMutation(mutation(firstGroup, "transform"))).toBe(true);
    expect(isCircularRotationMutation(mutation(foreign, "transform"))).toBe(true);
    const neutralGroup = {
      ...firstGroup,
      getAttribute: (name: string) => (name === "style" ? "transform: rotate(360deg);" : null),
    };
    const movedGroup = {
      ...firstGroup,
      getAttribute: (name: string) => (name === "style" ? "transform: rotate(99deg);" : null),
    };
    const neutralForeign = {
      ...foreign,
      getAttribute: (name: string) => (name === "transform" ? "rotate(-360)" : null),
    };
    expect(isNeutralRotationMutation(mutation(neutralGroup, "style"))).toBe(true);
    expect(isNeutralRotationMutation(mutation(movedGroup, "style"))).toBe(false);
    expect(isNeutralRotationMutation(mutation(neutralForeign, "transform"))).toBe(true);
  });

  it("keeps ordinary map content mutations observable", () => {
    expect(isCircularRotationMutation(mutation(plain, "d"))).toBe(false);
    expect(isCircularRotationMutation(mutation(plain, "fill"))).toBe(false);
    expect(isCircularRotationMutation(mutation(plain, null, "childList"))).toBe(false);
  });
});

describe("selectable workspace host extensions", () => {
  const noop = (): void => undefined;
  function workspace(node: Parameters<typeof SelectableWorkspace>[0]): string {
    return renderToStaticMarkup(createElement(SelectableWorkspace, node));
  }

  it("hides its own view tabs and title while keeping the shared toolbar", () => {
    const html = workspace({
      document: dna("circular", "ACGT".repeat(20)),
      selection: null,
      onSelectionChange: noop,
      onSelectionRefused: noop,
      sites: [],
      sitesReason: null,
      title: "Host workspace",
      testId: "host-workspace",
      hideViewTabs: true,
      hideTitle: true,
    });
    expect(html).toContain('data-testid="host-workspace"');
    expect(html).toContain('data-testid="host-workspace-fit"');
    expect(html).toContain('data-testid="host-workspace-display-circular"');
    expect(html).toContain('data-testid="host-workspace-display-horizontal"');
    expect(html).toContain('data-testid="host-workspace-display-layers"');
    expect(html).not.toContain('data-testid="host-workspace-map"');
    expect(html).not.toContain('data-testid="host-workspace-sequence"');
    expect(html).not.toContain('data-testid="host-workspace-title"');
  });

  it("renders controlled site facts, explicit enzyme names and canvas compatibility attrs", () => {
    const sites: readonly StaticMapSite[] = Array.from({ length: 8 }, (_, index) => ({
      key: `EcoRI:${String(index * 4)}`,
      enzyme: "EcoRI",
      position: index * 4,
      coordinate: index * 4 + 1,
    }));
    const html = workspace({
      document: dna("circular", "ACGT".repeat(30)),
      selection: null,
      onSelectionChange: noop,
      onSelectionRefused: noop,
      sites: [],
      sitesReason: null,
      title: "Controlled workspace",
      testId: "controlled-workspace",
      mapEnzymes: ["EcoRI"],
      mapSites: sites,
      selectedSiteKeys: ["EcoRI:4"],
      canvasDataAttributes: {
        "product-length": 120,
        "preview-topology": "circular",
        "not valid!": 1,
      },
    });
    expect(html).toContain('data-site-count="8"');
    expect(html).toContain('data-site-dense="true"');
    expect(html).toContain('data-selected-sites="EcoRI:4"');
    expect(html).toContain('data-product-length="120"');
    expect(html).toContain('data-preview-topology="circular"');
    expect(html).not.toContain("not valid!");
    const legend =
      /<details[^>]*data-testid="controlled-workspace-site-legend"[\s\S]*?<\/details>/u.exec(
        html,
      )?.[0] ?? "";
    expect(legend).toContain("EcoRI");
    expect(legend).not.toContain("<button");
  });

  it("wires the controlled site legend button only when the caller supplies a selection action", () => {
    const sites: readonly StaticMapSite[] = Array.from({ length: 8 }, (_, index) => ({
      key: `EcoRI:${String(index * 4)}`,
      enzyme: "EcoRI",
      position: index * 4,
      coordinate: index * 4 + 1,
    }));
    const html = workspace({
      document: dna("circular", "ACGT".repeat(30)),
      selection: null,
      onSelectionChange: noop,
      onSelectionRefused: noop,
      sites: [],
      sitesReason: null,
      title: "Interactive legend workspace",
      testId: "interactive-legend-workspace",
      mapEnzymes: ["EcoRI"],
      mapSites: sites,
      onSiteSelect: noop,
    });
    const legend =
      /<details[^>]*data-testid="interactive-legend-workspace-site-legend"[\s\S]*?<\/details>/u.exec(
        html,
      )?.[0] ?? "";
    expect(legend).toContain("<button");
    expect(legend).toContain('type="button"');
  });

  it("keeps a preview-keyed controls session independent from the document session", () => {
    const document = dna("circular", "ACGT".repeat(20));
    setViewerControls("preview:host-key", "circular", {
      orientation: "linear",
      display: DEFAULT_MAP_DISPLAY,
    });
    const documentSession = viewerControlsFor(`workspace:${document.documentId}`, "circular");
    expect(documentSession.orientation).toBe("circular");
    const locked = workspace({
      document,
      selection: null,
      onSelectionChange: noop,
      onSelectionRefused: noop,
      sites: [],
      sitesReason: null,
      title: "Preview session",
      testId: "host-key",
      hideViewTabs: true,
      hideTitle: true,
      controlsKey: "preview:host-key",
    });
    expect(locked).toContain('data-display-style="horizontal"');
    const shared = workspace({
      document: dna("circular", "ACGT".repeat(20)),
      selection: null,
      onSelectionChange: noop,
      onSelectionRefused: noop,
      sites: [],
      sitesReason: null,
      title: "Document session",
      testId: "document-key",
    });
    expect(shared).toContain('data-display-style="circular"');
  });

  it("renders optional host header content inside the workspace root", () => {
    const html = workspace({
      document: dna("circular", "ACGT".repeat(20)),
      selection: null,
      onSelectionChange: noop,
      onSelectionRefused: noop,
      sites: [],
      sitesReason: null,
      title: "Header workspace",
      testId: "header-workspace",
      header: createElement("span", { className: "host-header" }, "Host identity"),
    });
    const rootStart = html.indexOf('data-testid="header-workspace"');
    const headerIndex = html.indexOf("Host identity");
    const canvasIndex = html.indexOf('data-testid="header-workspace-canvas"');
    expect(headerIndex).toBeGreaterThan(rootStart);
    expect(headerIndex).toBeLessThan(canvasIndex);
  });

  it("applies controlled orientation and display overrides", () => {
    const html = workspace({
      document: dna("circular", "ACGT".repeat(20)),
      selection: null,
      onSelectionChange: noop,
      onSelectionRefused: noop,
      sites: [],
      sitesReason: null,
      title: "Overridden workspace",
      testId: "override-workspace",
      orientationOverride: "linear",
      displayOverride: { ...DEFAULT_MAP_DISPLAY, showFeatures: false },
    });
    expect(html).toContain('data-display-style="horizontal"');
    expect(html).toContain('data-display-features="false"');
  });
});

describe("circular rotation guard", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  interface GuardTarget {
    closest(selector: string): unknown;
    matches(selector: string): boolean;
    getAttribute(name: string): string | null;
    classList: { contains(token: string): boolean };
  }
  function guardTarget(options: {
    readonly insideSvg?: boolean;
    readonly control?: boolean;
    readonly matches?: (selector: string) => boolean;
    readonly style?: string;
    readonly hiddenClass?: boolean;
  }): GuardTarget {
    return {
      closest: (selector) => {
        if (options.control === true && selector.includes(".ove-slider")) return {};
        if (options.insideSvg === true && selector.includes(".circularViewSvg")) return {};
        return null;
      },
      matches: (selector) => options.matches?.(selector) ?? false,
      getAttribute: (name) => (name === "style" ? (options.style ?? null) : null),
      classList: {
        contains: (token) => options.hiddenClass === true && token === "veHideLabels",
      },
    };
  }
  function rotationHost(style: string | null): Element {
    return {
      querySelector: (selector: string) =>
        selector.includes(".circularViewSvg") && style !== null
          ? { getAttribute: (name: string) => (name === "style" ? style : null) }
          : null,
    } as unknown as Element;
  }
  function record(
    node: GuardTarget,
    attributeName: string | null,
    type: "attributes" | "childList" = "attributes",
  ): MutationRecord {
    return { target: node, attributeName, type } as unknown as MutationRecord;
  }

  it("stays active for a quiet window after a rotation signal even when labels stay visible", () => {
    vi.useFakeTimers();
    const hidden = false;
    const onDeferredFit = vi.fn();
    const guard = createCircularRotationGuard({
      isRotationChromeVisible: () => hidden,
      onDeferredFit,
    });
    const slider = guardTarget({ control: true });
    const inside = guardTarget({ insideSvg: true });
    const outside = guardTarget({});

    // Arrow click or zoomed rotation: slider style changes with labels visible.
    expect(guard.observeMutations([record(slider, "style")])).toBe(false);
    expect(guard.isActive()).toBe(true);
    expect(guard.shouldDeferLayoutFit()).toBe(true);

    // An unclassified mutation inside the SVG during the window is transient.
    expect(guard.observeMutations([record(inside, "d")])).toBe(false);
    // A mutation outside the SVG is still a real content trigger.
    expect(guard.observeMutations([record(outside, "d")])).toBe(true);

    vi.advanceTimersByTime(CIRCULAR_ROTATION_QUIET_MS - 1);
    expect(guard.isActive()).toBe(true);
    // Each rotation signal refreshes the quiet window.
    expect(guard.observeMutations([record(slider, "style")])).toBe(false);
    vi.advanceTimersByTime(CIRCULAR_ROTATION_QUIET_MS - 1);
    expect(guard.isActive()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(guard.isActive()).toBe(false);
    expect(onDeferredFit).not.toHaveBeenCalled();
  });

  it("does not open the quiet window for OVE's initial neutral rotation render", () => {
    const hidden = false;
    const onDeferredFit = vi.fn();
    const guard = createCircularRotationGuard({
      isRotationChromeVisible: () => hidden,
      onDeferredFit,
    });
    const neutralGroup = guardTarget({
      insideSvg: true,
      matches: (selector) => selector === ".circularViewSvg g",
      style: "transform: rotate(360deg);",
    });
    const svg = guardTarget({
      matches: (selector) => selector === ".circularViewSvg",
      hiddenClass: false,
    });
    const slider = guardTarget({ control: true });

    expect(
      guard.observeMutations(
        [record(neutralGroup, "style"), record(svg, "class"), record(slider, "style")],
        rotationHost("transform: rotate(360deg);"),
      ),
    ).toBe(false);
    expect(guard.isActive()).toBe(false);
    expect(guard.shouldDeferLayoutFit()).toBe(false);
  });

  it("opens the quiet window for slider chrome at the neutral starting angle", () => {
    const hidden = false;
    const onDeferredFit = vi.fn();
    const guard = createCircularRotationGuard({
      isRotationChromeVisible: () => hidden,
      onDeferredFit,
    });
    const slider = guardTarget({ control: true });

    expect(
      guard.observeMutations([record(slider, "style")], rotationHost("transform: rotate(360deg);")),
    ).toBe(false);
    expect(guard.isActive()).toBe(true);
  });

  it("opens the quiet window for a non-neutral rotation transform and refreshes from chrome", () => {
    const hidden = false;
    const onDeferredFit = vi.fn();
    const guard = createCircularRotationGuard({
      isRotationChromeVisible: () => hidden,
      onDeferredFit,
    });
    const movedGroup = guardTarget({
      insideSvg: true,
      matches: (selector) => selector === ".circularViewSvg g",
      style: "transform: rotate(99deg);",
    });
    const slider = guardTarget({ control: true });

    expect(
      guard.observeMutations(
        [record(movedGroup, "style"), record(slider, "style")],
        rotationHost("transform: rotate(99deg);"),
      ),
    ).toBe(false);
    expect(guard.isActive()).toBe(true);
    expect(guard.shouldDeferLayoutFit()).toBe(true);
  });

  it("defers a layout fit while chrome hides labels and flushes once quiet and visible", () => {
    vi.useFakeTimers();
    let hidden = true;
    const onDeferredFit = vi.fn();
    const guard = createCircularRotationGuard({
      isRotationChromeVisible: () => hidden,
      onDeferredFit,
    });
    const svg = guardTarget({ matches: (selector) => selector === ".circularViewSvg" });
    expect(guard.shouldDeferLayoutFit()).toBe(true);
    guard.deferPendingFit();

    // Removing veHideLabels is itself a rotation signal that opens the window.
    hidden = false;
    expect(guard.observeMutations([record(svg, "class")])).toBe(false);
    expect(onDeferredFit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(CIRCULAR_ROTATION_QUIET_MS);
    expect(onDeferredFit).toHaveBeenCalledTimes(1);
  });

  it("keeps a deferred fit pending while labels remain hidden, then flushes on the next settle", () => {
    vi.useFakeTimers();
    let hidden = true;
    const onDeferredFit = vi.fn();
    const guard = createCircularRotationGuard({
      isRotationChromeVisible: () => hidden,
      onDeferredFit,
    });
    const svg = guardTarget({ matches: (selector) => selector === ".circularViewSvg" });
    guard.deferPendingFit();
    expect(guard.observeMutations([record(svg, "class")])).toBe(false);
    vi.advanceTimersByTime(CIRCULAR_ROTATION_QUIET_MS);
    expect(onDeferredFit).not.toHaveBeenCalled();

    hidden = false;
    expect(guard.observeMutations([record(svg, "class")])).toBe(false);
    vi.advanceTimersByTime(CIRCULAR_ROTATION_QUIET_MS);
    expect(onDeferredFit).toHaveBeenCalledTimes(1);
  });

  it("ignores the host's own fit style writes and drops pending work on dispose", () => {
    vi.useFakeTimers();
    const onDeferredFit = vi.fn();
    const guard = createCircularRotationGuard({
      isRotationChromeVisible: () => false,
      onDeferredFit,
    });
    const host = guardTarget({});
    expect(guard.observeMutations([record(host, "style")], host as unknown as Element)).toBe(false);
    expect(guard.isActive()).toBe(false);

    const slider = guardTarget({ control: true });
    expect(guard.observeMutations([record(slider, "style")])).toBe(false);
    guard.deferPendingFit();
    guard.dispose();
    expect(guard.isActive()).toBe(false);
    vi.advanceTimersByTime(CIRCULAR_ROTATION_QUIET_MS * 4);
    expect(onDeferredFit).not.toHaveBeenCalled();
    expect(guard.observeMutations([record(slider, "style")])).toBe(false);
  });
});

describe("viewer performance guards", () => {
  it("does not re-apply the mount delta in the same commit as a fresh read-only mount", () => {
    const source = readFileSync(
      path.resolve(__dirname, "../../src/renderer/src/components/read-only-mount.ts"),
      "utf8",
    );
    expect(source).toMatch(/const justMounted = mountedKeyRef\.current === mountKey;/u);
    expect(source).toMatch(/if \(delta === null \|\| justMounted\) return;/u);
  });

  it("does not measure map fit while the map surface is hidden", () => {
    const source = readFileSync(
      path.resolve(__dirname, "../../src/renderer/src/components/OveSurface.tsx"),
      "utf8",
    );
    expect(source).toMatch(/enabled: panel === "map" && mountable && visible,/u);
  });
});

describe("static map highlight spans", () => {
  it("turns one half-open span into one inclusive OVE selection range", () => {
    expect(highlightSelectionRanges([{ start: 5, end: 10 }], 20)).toEqual([{ start: 5, end: 9 }]);
  });

  it("splits a circular-wrap span into a leading and a trailing range", () => {
    expect(highlightSelectionRanges([{ start: 18, end: 24 }], 20)).toEqual([
      { start: 18, end: 19 },
      { start: 0, end: 3 },
    ]);
  });

  it("drops empty, reversed and out-of-bounds spans instead of guessing", () => {
    expect(
      highlightSelectionRanges(
        [
          { start: 4, end: 4 },
          { start: 12, end: 8 },
          { start: 25, end: 30 },
        ],
        20,
      ),
    ).toEqual([]);
  });
});
