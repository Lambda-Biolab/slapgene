import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  DEFAULT_MAP_DISPLAY,
  DEFAULT_VIEW_OPTIONS,
  type MapDisplayOptions,
  type OveSequenceData,
} from "@slapgene/ove-adapter";

import {
  ViewerControls,
  defaultOrientationFor,
  defaultViewerControls,
  displayFieldFor,
  displayMenuEntries,
  menuIndexAfter,
  setViewerControls,
  subscribeViewerControls,
  toggleDisplayOption,
  viewerControlsFor,
} from "../../src/renderer/src/components/PlasmidViewControls";
import {
  ASSEMBLY_PREVIEW_UNSUPPORTED_DISPLAY,
  STATIC_PREVIEW_UNSUPPORTED_DISPLAY,
  applyPreviewOrientation,
  previewAnnotationVisibility,
} from "../../src/renderer/src/components/StaticMapPreview";

function display(overrides: Partial<MapDisplayOptions> = {}): MapDisplayOptions {
  return { ...DEFAULT_MAP_DISPLAY, ...overrides };
}

describe("per-view controls", () => {
  it("starts a map in the orientation its topology asks for", () => {
    expect(defaultOrientationFor("circular")).toBe("circular");
    expect(defaultOrientationFor("linear")).toBe("linear");
    expect(defaultViewerControls("linear")).toEqual({
      orientation: "linear",
      display: DEFAULT_MAP_DISPLAY,
    });
  });

  it("keeps the chosen orientation and checks across a remount", () => {
    const key = "doc-remount::map";
    expect(viewerControlsFor(key, "circular").orientation).toBe("circular");
    setViewerControls(key, "circular", {
      orientation: "linear",
      display: display({ showEnzymes: false, showColors: true }),
    });
    // A remount reads the same session state, not the topology default.
    const remounted = viewerControlsFor(key, "circular");
    expect(remounted.orientation).toBe("linear");
    expect(remounted.display.showEnzymes).toBe(false);
    expect(remounted.display.showColors).toBe(true);
  });

  it("notifies subscribers once for a real change and not at all for a no-op", () => {
    const key = "doc-notify::map";
    const listener = vi.fn();
    const unsubscribe = subscribeViewerControls(key, listener);
    const current = viewerControlsFor(key, "circular");
    setViewerControls(key, "circular", current);
    expect(listener).not.toHaveBeenCalled();
    setViewerControls(key, "circular", { ...current, orientation: "linear" });
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    setViewerControls(key, "circular", { ...current, orientation: "circular" });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("follows a topology edit until the user chooses, then keeps the choice", () => {
    const key = "doc-topology::map";
    expect(viewerControlsFor(key, "circular").orientation).toBe("circular");
    // Linearizing the document still switches the map, as before the control.
    expect(viewerControlsFor(key, "linear").orientation).toBe("linear");
    // A display-only change must not pin the orientation.
    setViewerControls(key, "linear", {
      orientation: "linear",
      display: display({ showFeatures: false }),
    });
    expect(viewerControlsFor(key, "circular").orientation).toBe("circular");
    // Choosing an orientation is a view of its own: no later topology edit
    // changes it.
    setViewerControls(key, "circular", {
      orientation: "linear",
      display: display({ showFeatures: false }),
    });
    expect(viewerControlsFor(key, "circular").orientation).toBe("linear");
  });
});

describe("compact orientation control labels", () => {
  it("names the two orientations in text so a compact preview matches the wizard strip", () => {
    // CU11: the Vector/Fragment strip spells out Circular/Horizontal while the
    // Product preview's compact control was glyph-only. The shared control now
    // spells out the same two words wherever it is compact, and keeps the
    // reviewed accessible names for assistive technology.
    const markup = renderToStaticMarkup(
      createElement(ViewerControls, {
        surfaceKey: "compact-orientation-preview",
        topology: "circular",
        compact: true,
      }),
    );
    expect(markup).toContain('class="plasmid-view-controls__segment-label">Circular<');
    expect(markup).toContain('class="plasmid-view-controls__segment-label">Linear<');
    expect(markup).toContain('aria-label="Circular map"');
    expect(markup).toContain('aria-label="Linear map"');
  });

  it("keeps the full-size map chrome glyph-only", () => {
    const markup = renderToStaticMarkup(
      createElement(ViewerControls, {
        surfaceKey: "full-size-orientation-preview",
        topology: "circular",
      }),
    );
    expect(markup).not.toContain("plasmid-view-controls__segment-label");
  });
});

describe("per-document display", () => {
  it("shares Display checks across panels and keeps orientation per surface", () => {
    const documentId = "doc-shared-display";
    const map = `${documentId}::map`;
    const sequence = `${documentId}::sequence`;
    setViewerControls(
      map,
      "circular",
      { orientation: "circular", display: display({ showFeatures: false }) },
      documentId,
    );
    expect(viewerControlsFor(map, "circular", documentId).display.showFeatures).toBe(false);
    expect(viewerControlsFor(sequence, "linear", documentId).display.showFeatures).toBe(false);
    // The sequence keeps its own orientation.
    expect(viewerControlsFor(sequence, "linear", documentId).orientation).toBe("linear");
    // Another document is untouched.
    expect(viewerControlsFor("doc-other::map", "circular", "doc-other").display.showFeatures).toBe(
      true,
    );
  });
});

describe("Display menu model", () => {
  it("maps every item to one check", () => {
    expect(displayFieldFor("enzymes")).toBe("showEnzymes");
    expect(displayFieldFor("features")).toBe("showFeatures");
    expect(displayFieldFor("primers")).toBe("showPrimers");
    expect(displayFieldFor("translationsAndOrfs")).toBe("showTranslationsAndOrfs");
    expect(displayFieldFor("colors")).toBe("showColors");
    expect(displayFieldFor("locations")).toBe("showLocations");
    expect(toggleDisplayOption(DEFAULT_MAP_DISPLAY, "locations").showLocations).toBe(false);
  });

  it("flips one check without touching the others", () => {
    const next = toggleDisplayOption(display({ showColors: false }), "colors");
    expect(next.showColors).toBe(true);
    expect(next.showEnzymes).toBe(true);
    expect(next.showFeatures).toBe(true);
  });

  it("renders the reviewed list with every item live", () => {
    const entries = displayMenuEntries(DEFAULT_MAP_DISPLAY);
    expect(entries.map((entry) => entry.label)).toEqual([
      "Show Enzymes",
      "Show Features",
      "Show Primers",
      "Show Translations and ORFs",
      "Show Colors",
      "Show Locations",
    ]);
    expect(entries.filter((entry) => entry.unsupportedReason !== null)).toHaveLength(0);
    expect(entries.find((entry) => entry.key === "locations")?.checked).toBe(true);
    expect(entries.find((entry) => entry.key === "enzymes")?.checked).toBe(true);
    expect(entries.find((entry) => entry.key === "translationsAndOrfs")?.checked).toBe(false);
  });

  it("lets a host add its own disabled reason", () => {
    const entries = displayMenuEntries(DEFAULT_MAP_DISPLAY, {
      enzymes: "This preview has no enzyme selection.",
    });
    const enzymes = entries.find((entry) => entry.key === "enzymes");
    expect(enzymes?.unsupportedReason).toBe("This preview has no enzyme selection.");
    // A live item keeps no reason of its own.
    const locations = displayMenuEntries(DEFAULT_MAP_DISPLAY).find(
      (entry) => entry.key === "locations",
    );
    expect(locations?.unsupportedReason).toBeNull();
  });

  it("wraps in both directions and skips disabled items", () => {
    const entries = displayMenuEntries(DEFAULT_MAP_DISPLAY);
    // Six live items.
    expect(menuIndexAfter(entries, 0, "next")).toBe(1);
    expect(menuIndexAfter(entries, 4, "next")).toBe(5);
    expect(menuIndexAfter(entries, 0, "previous")).toBe(5);
    expect(menuIndexAfter(entries, 3, "first")).toBe(0);
    expect(menuIndexAfter(entries, 3, "last")).toBe(5);
    expect(
      menuIndexAfter(
        entries.map(() => ({ unsupportedReason: "inert" })),
        0,
        "next",
      ),
    ).toBe(-1);
  });
});

describe("static preview under the shared controls", () => {
  const sequenceData = {
    circular: true,
    sequence: "ACGTACGT",
    size: 8,
  } as unknown as OveSequenceData;

  it("flips only the circular flag for the chosen orientation", () => {
    const linear = applyPreviewOrientation(sequenceData, "linear");
    expect(linear.circular).toBe(false);
    expect(linear.sequence).toBe(sequenceData.sequence);
    expect(applyPreviewOrientation(sequenceData, "circular")).toBe(sequenceData);
    expect(applyPreviewOrientation(sequenceData)).toBe(sequenceData);
  });

  it("maps the checks onto the preview's real layers without enabling absent ones", () => {
    expect(previewAnnotationVisibility()).toMatchObject({
      features: true,
      primers: true,
      cutsites: false,
      orfs: false,
      dnaColors: false,
    });
    // A static map draws no sequence row and no ORF search, so request-only
    // checks stay off rather than turning on an inert layer.
    expect(
      previewAnnotationVisibility(
        display({ showFeatures: false, showPrimers: false, showColors: true }),
      ),
    ).toMatchObject({ features: false, primers: false, dnaColors: false });
    expect(previewAnnotationVisibility(display({ showTranslationsAndOrfs: true }))).toMatchObject({
      orfs: false,
    });
    // Enzymes are real only when the caller supplies real enzyme names.
    expect(
      previewAnnotationVisibility(display(), { mapEnzymes: ["EcoRI", "BamHI"] }),
    ).toMatchObject({ cutsites: true });
    expect(previewAnnotationVisibility(display(), { mapEnzymes: [] })).toMatchObject({
      cutsites: false,
    });
  });

  it("disables every preview check with no layer to draw, by name", () => {
    const entries = displayMenuEntries(DEFAULT_MAP_DISPLAY, STATIC_PREVIEW_UNSUPPORTED_DISPLAY);
    expect(
      entries.filter((entry) => entry.unsupportedReason !== null).map((entry) => entry.key),
    ).toEqual(["enzymes", "translationsAndOrfs", "colors"]);
    // The disabled checks keep their reason visible in the menu.
    for (const key of ["enzymes", "translationsAndOrfs", "colors"] as const) {
      const entry = entries.find((candidate) => candidate.key === key);
      expect(entry?.unsupportedReason, key).toContain("preview");
    }
    // The base preview draws ruler numbers, so Locations stays live there.
    expect(
      entries.find((candidate) => candidate.key === "locations")?.unsupportedReason,
    ).toBeNull();
    // The preview itself does not change the adapter's key mapping.
    expect(DEFAULT_VIEW_OPTIONS.showCutsiteLabels).toBe(true);
  });

  it("names Locations on the assembly preview, whose CSS hides the ruler", () => {
    const entries = displayMenuEntries(DEFAULT_MAP_DISPLAY, ASSEMBLY_PREVIEW_UNSUPPORTED_DISPLAY);
    expect(
      entries.filter((entry) => entry.unsupportedReason !== null).map((entry) => entry.key),
    ).toEqual(["enzymes", "translationsAndOrfs", "colors", "locations"]);
    expect(entries.find((candidate) => candidate.key === "locations")?.unsupportedReason).toContain(
      "ruler numbers",
    );
  });
});
