import { describe, expect, it } from "vitest";

import {
  DEFAULT_MAP_DISPLAY,
  DEFAULT_MAP_ENZYMES,
  DEFAULT_VIEW_OPTIONS,
  DISPLAY_MENU_ITEMS,
  centeredScrollLeft,
  enzymeFilterOptions,
  hiddenLayers,
  mapPanelForOrientation,
  mapPanelForTopology,
  panelGeometry,
  panelVisibility,
  readOnlyPanelPresentation,
  sameEnzymeSelection,
} from "../src/view-config.js";

describe("linear view scroll reveal", () => {
  it("centres a target inside the scrollable range", () => {
    expect(centeredScrollLeft(1200, 400, 3000)).toBe(1000);
    expect(centeredScrollLeft(2100, 400, 3000)).toBe(1900);
  });

  it("clamps at both ends and tolerates a viewport wider than the row", () => {
    expect(centeredScrollLeft(20, 400, 3000)).toBe(0);
    expect(centeredScrollLeft(2990, 400, 3000)).toBe(2600);
    expect(centeredScrollLeft(100, 800, 400)).toBe(0);
  });
});

describe("adapter-owned panel geometry", () => {
  it("shows the map ruler, restriction ticks, features and primers", () => {
    const visibility = panelVisibility("circular");
    expect(visibility).toMatchObject({
      features: true,
      primers: true,
      cutsites: true,
      axis: true,
      axisNumbers: true,
      translations: false,
      orfs: false,
      cdsFeatureTranslations: false,
    });
    expect(panelGeometry("circular").editorProps).toMatchObject({
      withRotateCircularView: true,
      withZoomCircularView: true,
      showCicularViewInternalLabels: false,
    });
    expect(panelGeometry("circular").annotationLabelVisibility.cutsites).toBe(true);
  });

  it("draws both sequence strands, the ruler and only core translations", () => {
    const visibility = panelVisibility("sequence");
    expect(visibility).toMatchObject({
      sequence: true,
      reverseSequence: true,
      fivePrimeThreePrimeHints: true,
      axis: true,
      axisNumbers: true,
      cutsites: true,
      cutsitesInSequence: true,
      translations: true,
      aminoAcidNumbers: true,
      cdsFeatureTranslations: false,
      features: true,
      primers: true,
    });
    expect(panelGeometry("sequence").annotationLabelVisibility).toMatchObject({
      features: true,
      primers: true,
      cutsites: true,
    });
  });

  it("keeps the linear row on the same feature, primer and cutsite rules", () => {
    const map = panelVisibility("circular");
    const rail = panelVisibility("rail");
    for (const layer of ["features", "primers", "cutsites", "axis", "axisNumbers", "parts"]) {
      expect(rail[layer]).toBe(map[layer]);
    }
    expect(rail["translations"]).toBe(false);
    expect(rail["cdsFeatureTranslations"]).toBe(false);
    expect(panelGeometry("rail").editorProps).toMatchObject({ withZoomLinearView: true });
  });

  it("reports every hidden layer so deviations stay visible", () => {
    expect(hiddenLayers("circular")).toEqual(
      expect.arrayContaining(["cdsFeatureTranslations", "orfs", "translations"]),
    );
    expect(hiddenLayers("sequence")).toEqual(
      expect.arrayContaining(["cdsFeatureTranslations", "orfs"]),
    );
  });

  it("configures a curated, unique 6-base enzyme filter instead of every single cutter", () => {
    expect(DEFAULT_MAP_ENZYMES.length).toBeGreaterThanOrEqual(60);
    expect(new Set(DEFAULT_MAP_ENZYMES).size).toBe(DEFAULT_MAP_ENZYMES.length);
    expect(DEFAULT_MAP_ENZYMES).toEqual(expect.arrayContaining(["KpnI", "NdeI", "SacII"]));
    expect(DEFAULT_MAP_ENZYMES).not.toContain("AluI");
    expect(enzymeFilterOptions()[0]).toEqual({ value: "AatII" });
    expect(enzymeFilterOptions()).toHaveLength(DEFAULT_MAP_ENZYMES.length);
  });

  it("builds the OVE filter payload for an explicit selection, including an empty one", () => {
    expect(enzymeFilterOptions(["EcoRI", "BamHI"])).toEqual([
      { value: "EcoRI" },
      { value: "BamHI" },
    ]);
    // An empty selection draws nothing; it never falls back to the adapter default.
    expect(enzymeFilterOptions([])).toEqual([]);
  });
});

describe("read-only panel presentation", () => {
  it("seeds the geometry profile and carries typography onto interactive maps", () => {
    const circular = readOnlyPanelPresentation({
      panel: "circular",
      name: "pVector",
      mapEnzymes: ["EcoRI"],
    });
    expect(circular.editorProps).toMatchObject({
      withRotateCircularView: true,
      withZoomCircularView: true,
      showCicularViewInternalLabels: false,
      labelSize: 8,
    });
    expect(circular.viewProps).toMatchObject({
      withRotateCircularView: true,
      withZoomCircularView: true,
      labelSize: 7,
      nameFontSizeCircularView: 14,
    });
    // The read-only view keeps its historical inside-label default unless the
    // caller opts into full outer labels.
    expect(Object.hasOwn(circular.viewProps, "showCicularViewInternalLabels")).toBe(false);
    expect(circular.annotationVisibility).toMatchObject({
      cutsites: true,
      features: true,
      primers: true,
      dnaColors: false,
    });
    expect(circular.annotationLabelVisibility).toMatchObject({
      cutsites: true,
      features: true,
      primers: true,
    });

    const rail = readOnlyPanelPresentation({ panel: "rail", name: "fragment" });
    expect(rail.viewProps).toMatchObject({ withZoomLinearView: true });
    expect(rail.editorProps).toMatchObject({ withZoomLinearView: true });
    const sequence = readOnlyPanelPresentation({ panel: "sequence", name: "fragment" });
    expect(sequence.viewProps).toEqual({});
    expect(sequence.editorProps).toEqual({});
  });

  it("keeps passive mounts non-interactive while retaining the label profile", () => {
    const circular = readOnlyPanelPresentation({
      panel: "circular",
      name: "pVector",
      interactive: false,
      fullOuterAnnotationLabels: true,
    });
    expect(circular.viewProps).not.toHaveProperty("withRotateCircularView");
    expect(circular.viewProps).not.toHaveProperty("withZoomCircularView");
    expect(circular.viewProps).toMatchObject({
      showCicularViewInternalLabels: false,
      labelSize: 7,
      nameFontSizeCircularView: 14,
    });
    // The store seed still carries the geometry profile.
    expect(circular.editorProps).toMatchObject({
      withRotateCircularView: true,
      withZoomCircularView: true,
    });
    const rail = readOnlyPanelPresentation({ panel: "rail", interactive: false });
    expect(rail.viewProps).not.toHaveProperty("withZoomLinearView");
  });

  it("draws map enzymes only for a real non-empty selection and honours every display flag", () => {
    expect(
      readOnlyPanelPresentation({ panel: "circular", mapEnzymes: ["EcoRI"] }).annotationVisibility,
    ).toMatchObject({
      cutsites: true,
    });
    expect(
      readOnlyPanelPresentation({ panel: "circular", mapEnzymes: [] }).annotationVisibility,
    ).toMatchObject({ cutsites: false, cutsitesInSequence: false });
    expect(
      readOnlyPanelPresentation({ panel: "circular", mapEnzymes: [] }).annotationLabelVisibility,
    ).toMatchObject({ cutsites: false });
    // No selection supplied leaves the profile alone; no enzyme search runs.
    expect(readOnlyPanelPresentation({ panel: "circular" }).annotationVisibility.cutsites).toBe(
      true,
    );
    expect(
      readOnlyPanelPresentation({
        panel: "sequence",
        mapEnzymes: ["EcoRI"],
        display: {
          ...DEFAULT_MAP_DISPLAY,
          showFeatures: false,
          showColors: true,
          showLocations: false,
        },
      }).annotationVisibility,
    ).toMatchObject({
      cutsites: true,
      cutsitesInSequence: true,
      features: false,
      dnaColors: true,
      axisNumbers: false,
    });
    const hidden = readOnlyPanelPresentation({
      panel: "circular",
      mapEnzymes: ["EcoRI"],
      display: { ...DEFAULT_MAP_DISPLAY, showEnzymes: false, showFeatures: false },
    });
    expect(hidden.annotationVisibility).toMatchObject({ cutsites: false, features: false });
    expect(hidden.annotationLabelVisibility).toMatchObject({ cutsites: false, features: false });
    // A caller's partial label override updates without touching the profile.
    expect(
      readOnlyPanelPresentation({
        panel: "circular",
        annotationLabelVisibility: { features: false, primers: true },
      }).annotationLabelVisibility,
    ).toMatchObject({ features: false, primers: true, cutsites: true });
  });

  it("never mutates its inputs when resolving a presentation", () => {
    const display = Object.freeze({ ...DEFAULT_MAP_DISPLAY, showColors: true });
    const viewOptions = Object.freeze({ ...DEFAULT_VIEW_OPTIONS });
    const annotationVisibility = Object.freeze({ features: false });
    const annotationLabelVisibility = Object.freeze({ primers: false });
    const enzymes = Object.freeze(["EcoRI", "BamHI"]);
    const presentation = readOnlyPanelPresentation({
      panel: "circular",
      name: "pVector",
      display,
      viewOptions,
      annotationVisibility,
      annotationLabelVisibility,
      mapEnzymes: enzymes,
    });
    expect(display).toEqual({ ...DEFAULT_MAP_DISPLAY, showColors: true });
    expect(viewOptions).toEqual({ ...DEFAULT_VIEW_OPTIONS });
    expect(annotationVisibility).toEqual({ features: false });
    expect(annotationLabelVisibility).toEqual({ primers: false });
    expect(enzymes).toEqual(["EcoRI", "BamHI"]);
    expect(presentation.annotationVisibility).toMatchObject({ features: false, dnaColors: true });
    expect(presentation.annotationLabelVisibility).toMatchObject({
      primers: false,
      features: true,
    });
  });

  it("compares enzyme selections by value for updates", () => {
    expect(sameEnzymeSelection(undefined, undefined)).toBe(true);
    expect(sameEnzymeSelection([], [])).toBe(true);
    expect(sameEnzymeSelection(["EcoRI", "BamHI"], ["EcoRI", "BamHI"])).toBe(true);
    expect(sameEnzymeSelection(["EcoRI", "BamHI"], ["BamHI", "EcoRI"])).toBe(false);
    expect(sameEnzymeSelection(["EcoRI"], ["EcoRI", "BamHI"])).toBe(false);
    expect(sameEnzymeSelection(undefined, [])).toBe(false);
    expect(sameEnzymeSelection([], undefined)).toBe(false);
  });
});

describe("map panel selection", () => {
  it("mounts the circular panel for a plasmid and LinearView for a linear molecule", () => {
    expect(mapPanelForTopology("circular")).toBe("circular");
    expect(mapPanelForTopology("linear")).toBe("rail");
  });

  it("refuses an unknown topology instead of silently drawing a circle", () => {
    expect(() => mapPanelForTopology("branched" as never)).toThrow(/Unknown topology/u);
  });

  it("lets the circular/linear choice override the topology", () => {
    // A circular plasmid shown as a linear map, and the reverse.
    expect(mapPanelForTopology("circular", "linear")).toBe("rail");
    expect(mapPanelForTopology("linear", "circular")).toBe("circular");
    expect(mapPanelForOrientation("circular")).toBe("circular");
    expect(mapPanelForOrientation("linear")).toBe("rail");
  });

  it("refuses an unknown orientation instead of falling back to a circle", () => {
    expect(() => mapPanelForOrientation("row" as never)).toThrow(/Unknown map orientation/u);
    // The topology is validated first, so an unknown one is still refused.
    expect(() => mapPanelForTopology("branched" as never, "circular")).toThrow(/Unknown topology/u);
  });
});

describe("persisted view toggles", () => {
  const allOff = {
    showFeatureLabels: false,
    showCutsiteLabels: false,
    showReverseStrand: false,
  } as const;

  it("reproduces the pinned render with the default options on every panel", () => {
    for (const panel of ["circular", "sequence", "rail"] as const) {
      expect(panelGeometry(panel)).toEqual(panelGeometry(panel, DEFAULT_VIEW_OPTIONS));
      expect(panelGeometry(panel).annotationLabelVisibility).toMatchObject({
        features: true,
        cutsites: true,
      });
    }
    expect(panelVisibility("circular")["reverseSequence"]).toBe(false);
    expect(panelVisibility("sequence")["reverseSequence"]).toBe(true);
    expect(panelVisibility("rail")["reverseSequence"]).toBe(false);
  });

  it("maps both label toggles onto the OVE label visibility records", () => {
    for (const panel of ["circular", "sequence", "rail"] as const) {
      const geometry = panelGeometry(panel, allOff);
      expect(geometry.annotationLabelVisibility).toMatchObject({
        features: false,
        cutsites: false,
        // Groups the documentation does not expose stay on the pinned profile.
        primers: true,
        parts: false,
      });
      // The toggle changes labels only: the arcs and cut ticks stay visible.
      expect(geometry.annotationVisibility["features"]).toBe(true);
      expect(geometry.annotationVisibility["cutsites"]).toBe(true);
    }
  });

  it("maps the complement strand toggle onto the sequence panel only", () => {
    expect(panelVisibility("sequence", allOff)["reverseSequence"]).toBe(false);
    expect(panelGeometry("sequence", allOff).annotationVisibility["reverseSequence"]).toBe(false);
    // The map and the linear row keep their single-strand layout.
    expect(
      panelVisibility("circular", { ...DEFAULT_VIEW_OPTIONS, showReverseStrand: true })[
        "reverseSequence"
      ],
    ).toBe(false);
    expect(
      panelVisibility("rail", { ...DEFAULT_VIEW_OPTIONS, showReverseStrand: true })[
        "reverseSequence"
      ],
    ).toBe(false);
  });

  it("keeps the editor and panel props independent of the toggles", () => {
    expect(panelGeometry("circular", allOff).editorProps).toEqual(
      panelGeometry("circular").editorProps,
    );
    expect(panelGeometry("rail", allOff).panelProps).toEqual(panelGeometry("rail").panelProps);
  });

  it("reports the hidden layers of the resolved configuration", () => {
    expect(hiddenLayers("sequence", allOff)).toEqual(expect.arrayContaining(["reverseSequence"]));
    expect(hiddenLayers("sequence")).not.toContain("reverseSequence");
    // The map already hides the complement strand in its pinned profile, so the
    // toggle cannot add it back.
    expect(hiddenLayers("circular")).toContain("reverseSequence");
    expect(hiddenLayers("circular", allOff)).toContain("reverseSequence");
  });
});

describe("Display menu mapping", () => {
  const mapDisplay = (overrides: Partial<typeof DEFAULT_MAP_DISPLAY>) => ({
    ...DEFAULT_MAP_DISPLAY,
    ...overrides,
  });

  it("reproduces today's render with the default checks", () => {
    for (const panel of ["circular", "sequence", "rail"] as const) {
      expect(panelGeometry(panel, DEFAULT_VIEW_OPTIONS, DEFAULT_MAP_DISPLAY)).toEqual(
        panelGeometry(panel),
      );
    }
    expect(panelVisibility("circular", DEFAULT_VIEW_OPTIONS, DEFAULT_MAP_DISPLAY)).toMatchObject({
      cutsites: true,
      features: true,
      primers: true,
      orfs: false,
      dnaColors: false,
    });
  });

  it("sends each check to its own OVE visibility key", () => {
    expect(
      panelVisibility("circular", DEFAULT_VIEW_OPTIONS, mapDisplay({ showEnzymes: false })),
    ).toMatchObject({ cutsites: false, features: true, primers: true });
    expect(
      panelVisibility("circular", DEFAULT_VIEW_OPTIONS, mapDisplay({ showFeatures: false })),
    ).toMatchObject({ features: false, cutsites: true, primers: true });
    expect(
      panelVisibility("circular", DEFAULT_VIEW_OPTIONS, mapDisplay({ showPrimers: false })),
    ).toMatchObject({ primers: false, features: true, cutsites: true });
    expect(
      panelVisibility(
        "circular",
        DEFAULT_VIEW_OPTIONS,
        mapDisplay({ showTranslationsAndOrfs: true }),
      ),
    ).toMatchObject({ orfs: true });
    expect(
      panelVisibility("circular", DEFAULT_VIEW_OPTIONS, mapDisplay({ showColors: true })),
    ).toMatchObject({ dnaColors: true });
  });

  it("hides the matching label group with its layer", () => {
    const geometry = panelGeometry(
      "circular",
      DEFAULT_VIEW_OPTIONS,
      mapDisplay({ showEnzymes: false, showFeatures: false, showPrimers: false }),
    );
    expect(geometry.annotationLabelVisibility).toMatchObject({
      cutsites: false,
      features: false,
      primers: false,
    });
  });

  it("never turns on a layer the panel profile does not draw", () => {
    const sequence = panelVisibility(
      "sequence",
      DEFAULT_VIEW_OPTIONS,
      mapDisplay({ showEnzymes: false, showFeatures: false, showPrimers: false }),
    );
    expect(sequence["translations"]).toBe(true); // sequence profile keeps its lanes
    const circular = panelVisibility(
      "circular",
      DEFAULT_VIEW_OPTIONS,
      mapDisplay({ showEnzymes: true }),
    );
    // The map's single-strand profile and its no-translation-lane choice stand.
    expect(circular["reverseSequence"]).toBe(false);
    expect(circular["translations"]).toBe(false);
  });

  it("maps every menu item to a real visibility target", () => {
    const unsupported = DISPLAY_MENU_ITEMS.filter((item) => item.unsupportedReason !== null);
    expect(unsupported).toEqual([]);
    for (const item of DISPLAY_MENU_ITEMS) {
      expect(item.oveTarget).toMatch(/^annotationVisibility\./u);
    }
    expect(DISPLAY_MENU_ITEMS.map((item) => item.label)).toEqual([
      "Show Enzymes",
      "Show Features",
      "Show Primers",
      "Show Translations and ORFs",
      "Show Colors",
      "Show Locations",
    ]);
  });
});
