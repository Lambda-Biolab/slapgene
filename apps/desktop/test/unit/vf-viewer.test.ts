/**
 * VF01 viewer presentation: compact workspace controls, label naming and map
 * title fitting. The control assertions drive the real SelectableWorkspace
 * render through createElement. The renderer test project checks the browser
 * types used by the OVE adapter.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { moleculeDocumentFromDraft, type MoleculeDocument } from "@slapgene/core";

import { staticMapLabelPresentation } from "../../src/renderer/src/components/static-map-label";
import { readOnlyMountIdentity } from "../../src/renderer/src/components/read-only-mount";
import {
  workspaceDisplayEntries,
  workspaceDisplayVisibility,
  workspaceEnzymeNames,
  workspaceEnzymeReason,
  workspaceHasDenseSites,
  workspaceMapSites,
  workspaceSelectedSiteKeys,
} from "../../src/renderer/src/components/wizard/workspace-view";
import {
  DEFAULT_MAP_DISPLAY,
  mapPresentationTypography,
  type MapDisplayOptions,
} from "../../../../packages/ove-adapter/src/view-config";
import type { OveSequenceData } from "../../../../packages/ove-adapter/src/projection";

interface WorkspaceSite {
  readonly key: string;
  readonly label: string;
  readonly span: { readonly start: number; readonly end: number };
  readonly detail: string;
}

interface DisplayEntry {
  readonly key: string;
  readonly label: string;
  readonly unsupportedReason: string | null;
  readonly checked: boolean;
}

interface WorkspaceProps {
  readonly document: MoleculeDocument | null;
  readonly selection: null;
  readonly onSelectionChange: () => void;
  readonly onSelectionRefused: () => void;
  readonly sites: readonly WorkspaceSite[];
  readonly sitesReason: string | null;
  readonly title: string;
  readonly testId: string;
  readonly preparationSiteKeys?: readonly string[] | undefined;
}

interface WorkspaceModule {
  readonly SelectableWorkspace: ComponentType<WorkspaceProps>;
  readonly workspaceLayerVisibility: (
    view: "map" | "sequence",
    layer: "features-primers" | "features" | "primers" | "translations" | "none",
  ) => Readonly<Record<string, boolean>>;
}

interface ControlsModule {
  readonly setViewerControls: (
    key: string,
    topology: "linear" | "circular",
    next: { readonly orientation: "circular" | "linear"; readonly display: MapDisplayOptions },
    displayKey?: string,
  ) => void;
  readonly menuIndexAfter: (
    entries: readonly { readonly unsupportedReason: string | null }[],
    current: number,
    move: "next" | "previous" | "first" | "last",
  ) => number;
}

let workspace: WorkspaceModule;
let controls: ControlsModule;

beforeAll(async () => {
  workspace = (await vi.importActual(
    "../../src/renderer/src/components/wizard/SelectableWorkspace",
  )) as unknown as WorkspaceModule;
  controls = (await vi.importActual(
    "../../src/renderer/src/components/PlasmidViewControls",
  )) as unknown as ControlsModule;
});

function openingTagForTestId(markup: string, testId: string): string {
  const at = markup.indexOf(`data-testid="${testId}"`);
  expect(at, `no ${testId}`).toBeGreaterThan(-1);
  const open = markup.lastIndexOf("<", at);
  const close = markup.indexOf(">", at);
  expect(close, `unterminated ${testId}`).toBeGreaterThan(open);
  return markup.slice(open, close + 1);
}

describe("viewer toolbar controls", () => {
  const workspaceHtml = (): string =>
    renderToStaticMarkup(
      createElement(workspace.SelectableWorkspace, {
        document: null,
        selection: null,
        onSelectionChange: (): void => undefined,
        onSelectionRefused: (): void => undefined,
        sites: [],
        sitesReason: "no enzyme selection",
        title: "Vector · SYNPUC19CV",
        testId: "assembly-vector-workspace",
      }),
    );

  it("renders compact graphical shape controls with distinct accessible names and tooltips", () => {
    const html = workspaceHtml();
    const circular = openingTagForTestId(html, "assembly-vector-workspace-display-circular");
    const horizontal = openingTagForTestId(html, "assembly-vector-workspace-display-horizontal");
    expect(circular).toContain('aria-label="Circular map"');
    expect(circular).toContain('title="Draw this source as a circular map"');
    expect(horizontal).toContain('aria-label="Horizontal map"');
    expect(horizontal).toContain('title="Draw this source as a horizontal map"');
    // Icon-only buttons carry no second visible copy of their accessible name.
    expect(html).not.toContain(">Circular</button>");
    expect(html).not.toContain(">Horizontal</button>");
    // Both buttons are real buttons with their unique aria names.
    expect(circular).toContain('type="button"');
    expect(horizontal).toContain('type="button"');
    expect(circular).not.toBe(horizontal);
  });

  it("shows the source identity in the strip without repeating the map name", () => {
    const html = workspaceHtml();
    const title = openingTagForTestId(html, "assembly-vector-workspace-title");
    expect(title).toContain("assembly-workspace__title");
    expect(title).not.toContain("visually-hidden");
    expect(html).toContain("Vector · SYNPUC19CV");
  });

  it("gives Fit and the shared Display control keyboard-operable descriptions", () => {
    const html = workspaceHtml();
    const fit = openingTagForTestId(html, "assembly-vector-workspace-fit");
    expect(fit).toContain('type="button"');
    expect(fit).toContain('title="Fit map to the canvas"');
    expect(fit).toContain('aria-label="Fit"');
    expect(html).toMatch(/data-testid="assembly-vector-workspace-fit"><svg/u);
    expect(html).not.toContain('value="translations"');
    // VF05 (docs/ui/cloning-ui-contract.md, Molecular workspace): the workspace
    // uses the shared Display menu instead of a combined layer select; the main
    // viewer control is the reference.
    const layers = openingTagForTestId(html, "assembly-vector-workspace-display-layers");
    expect(layers).toContain("<button");
    expect(layers).toContain('type="button"');
    expect(layers).toContain('aria-haspopup="menu"');
    expect(layers).toContain('aria-expanded="false"');
    expect(layers).toContain('title="Choose which annotations the map draws"');
    expect(html).toMatch(
      /data-testid="assembly-vector-workspace-display-layers"[^>]*>Display<span/u,
    );
    expect(html).toContain('data-display-layer="features-primers"');
    expect(html).toContain('data-display-features="true"');
    expect(html).toContain('data-display-primers="true"');
    expect(html).toContain('data-display-translations="false"');
  });
});

describe("workspace display layers and shared view state", () => {
  const display = (overrides: Partial<MapDisplayOptions> = {}): MapDisplayOptions => ({
    ...DEFAULT_MAP_DISPLAY,
    ...overrides,
  });

  const renderWorkspace = (
    document: MoleculeDocument | null,
    testId: string,
    sites: readonly WorkspaceSite[] = [],
    sitesReason = "no enzyme selection",
  ): string =>
    renderToStaticMarkup(
      createElement(workspace.SelectableWorkspace, {
        document,
        selection: null,
        onSelectionChange: (): void => undefined,
        onSelectionRefused: (): void => undefined,
        sites,
        sitesReason,
        title: "Vector · render source",
        testId,
      }),
    );

  const sourceDocument = (documentId: string): MoleculeDocument =>
    moleculeDocumentFromDraft({
      documentId,
      name: `${documentId} source`,
      molecule: "dna",
      topology: "circular",
      residues: "ACGT".repeat(15),
    });

  it("emits one preparation callout per cut and labels the legend as preparation", () => {
    const sites: readonly WorkspaceSite[] = [
      { key: "MboI:276", label: "MboI", span: { start: 276, end: 277 }, detail: "cut 277" },
      { key: "MboI:417", label: "MboI", span: { start: 417, end: 418 }, detail: "cut 418" },
      { key: "MboI:1372", label: "MboI", span: { start: 1372, end: 1373 }, detail: "cut 1373" },
    ];
    const html = renderToStaticMarkup(
      createElement(workspace.SelectableWorkspace, {
        document: moleculeDocumentFromDraft({
          documentId: "doc-prep",
          name: "pUC19",
          molecule: "dna",
          topology: "circular",
          residues: "ACGT".repeat(400),
        }),
        selection: null,
        onSelectionChange: (): void => undefined,
        onSelectionRefused: (): void => undefined,
        sites,
        sitesReason: null,
        title: "Vector · pUC19",
        testId: "vr01-workspace",
        preparationSiteKeys: ["MboI:276", "MboI:417"],
      }),
    );
    const workspaceTag = openingTagForTestId(html, "vr01-workspace");
    expect(workspaceTag).toContain('data-selected-sites=""');
    const canvasTag = openingTagForTestId(html, "vr01-workspace-canvas");
    expect(canvasTag).toContain('data-marker-count="0"');
    expect(html).toContain('data-site-marker-count="2"');
    expect(html).toContain("MboI · 277 · preparation");
    expect(html).toContain("MboI · 418 · preparation");
    expect(html).toContain('data-priority-rank="0"');
    expect(html).not.toContain("MboI · 277 · selected");
    expect(html).not.toContain("MboI · 418 · selected");
    const selectedItems = html.match(/data-site-key="MboI:276"[^>]*data-selected="true"/gu) ?? [];
    expect(selectedItems).toHaveLength(0);
  });

  it("maps every supported workspace layer through the adapter profile", () => {
    const map = workspaceDisplayVisibility("map", display(), { hasEnzymes: true });
    expect(map).toMatchObject({
      features: true,
      primers: true,
      cutsites: true,
      cutsitesInSequence: false,
      translations: false,
      orfs: false,
      axis: true,
      axisNumbers: true,
      dnaColors: false,
    });
    const sequence = workspaceDisplayVisibility(
      "sequence",
      display({
        showFeatures: false,
        showPrimers: false,
        showTranslationsAndOrfs: true,
        showEnzymes: false,
        showColors: true,
        showLocations: false,
      }),
      { hasEnzymes: true },
    );
    expect(sequence).toMatchObject({
      features: false,
      primers: false,
      cutsites: false,
      cutsitesInSequence: false,
      translations: true,
      orfs: false,
      axisNumbers: false,
      dnaColors: true,
    });
    // The map never draws a translation lane, even when the stored check is on.
    expect(
      workspaceDisplayVisibility("map", display({ showTranslationsAndOrfs: true }), {
        hasEnzymes: true,
      }),
    ).toMatchObject({ translations: false, orfs: false });
    expect(workspaceDisplayVisibility("map", display(), { hasEnzymes: true })).toMatchObject({
      cutsites: true,
      cutsitesInSequence: false,
    });
    expect(workspaceDisplayVisibility("map", display(), { hasEnzymes: false })).toMatchObject({
      cutsites: false,
      cutsitesInSequence: false,
    });
    expect(workspaceDisplayVisibility("sequence", display(), { hasEnzymes: false })).toMatchObject({
      cutsites: false,
      cutsitesInSequence: false,
    });
  });

  it("derives enzyme names from supplied site rows and names empty selections", () => {
    const sites: readonly WorkspaceSite[] = [
      { key: "SmaI:63", label: "SmaI (64)", span: { start: 63, end: 64 }, detail: "cut 64" },
      { key: "SmaI:691", label: "SmaI (692)", span: { start: 691, end: 692 }, detail: "cut 692" },
      { key: "EcoRI:10", label: "EcoRI", span: { start: 10, end: 11 }, detail: "cut 11" },
      { key: "EcoRI:20", label: "EcoRI", span: { start: 20, end: 21 }, detail: "cut 21" },
    ];
    const before = JSON.stringify(sites);
    expect(workspaceEnzymeNames(sites)).toEqual(["SmaI", "EcoRI"]);
    expect(workspaceEnzymeNames([])).toEqual([]);
    expect(JSON.stringify(sites)).toBe(before);
    expect(workspaceEnzymeReason([], "choose the enzyme")).toBe("choose the enzyme");
    expect(workspaceEnzymeReason([], null)).toBe(
      "No enzyme sites are published for this document.",
    );
    expect(workspaceEnzymeReason(sites, "ignored")).toBeNull();
    // Each occurrence keeps a stable key and unique coordinate label even when
    // the enzyme name repeats; selection maps to the same key.
    const mapSites = workspaceMapSites(sites);
    expect(mapSites.map((site) => site.key)).toEqual(sites.map((site) => site.key));
    expect(mapSites.map((site) => site.label)).toEqual([
      "SmaI · 64",
      "SmaI · 692",
      "EcoRI · 11",
      "EcoRI · 21",
    ]);
    // Preparation cuts are marked as preparation priority, never as an
    // ordinary selected enzyme site.
    const prepared = workspaceMapSites(sites, ["EcoRI:20"]);
    expect(prepared.find((site) => site.key === "EcoRI:20")).toMatchObject({
      priority: "preparation",
      selected: false,
    });
    expect(prepared.find((site) => site.key === "EcoRI:10")?.priority).toBeUndefined();
    expect(workspaceHasDenseSites(sites)).toBe(true);
    expect(
      workspaceSelectedSiteKeys(sites, { kind: "range", start: 63, end: 64 }, ["EcoRI:20"]),
    ).toEqual(["EcoRI:20", "SmaI:63"]);
    expect(JSON.stringify(sites)).toBe(before);
  });

  const displayEntry = (entries: readonly DisplayEntry[], key: string): DisplayEntry => {
    const entry = entries.find((candidate) => candidate.key === key);
    if (entry === undefined) throw new Error(`missing Display entry ${key}`);
    return entry;
  };

  it("keeps every shared Display item with honest reasons and keyboard order", () => {
    const entries = workspaceDisplayEntries(display(), "map", { hasEnzymes: true });
    expect(entries.map((entry) => entry.key)).toEqual([
      "enzymes",
      "features",
      "primers",
      "translationsAndOrfs",
      "colors",
      "locations",
    ]);
    expect(displayEntry(entries, "enzymes")).toMatchObject({
      unsupportedReason: null,
      checked: true,
    });
    expect(displayEntry(entries, "translationsAndOrfs").unsupportedReason).toContain(
      "Sequence view",
    );
    for (const key of ["features", "primers", "colors", "locations"]) {
      expect(displayEntry(entries, key).unsupportedReason, key).toBeNull();
    }

    const noEnzymes = workspaceDisplayEntries(
      display({ showColors: true, showLocations: false }),
      "sequence",
      { hasEnzymes: false, enzymesReason: "choose the enzyme" },
    );
    expect(displayEntry(noEnzymes, "enzymes").unsupportedReason).toBe("choose the enzyme");
    expect(displayEntry(noEnzymes, "enzymes").checked).toBe(true);
    expect(displayEntry(noEnzymes, "translationsAndOrfs").unsupportedReason).toBeNull();
    expect(displayEntry(noEnzymes, "colors").checked).toBe(true);
    expect(displayEntry(noEnzymes, "locations").checked).toBe(false);
    // Keyboard focus starts on the first enabled item, skipping the disabled enzyme item.
    const firstIndex = controls.menuIndexAfter(noEnzymes, -1, "first");
    expect(noEnzymes[firstIndex]?.key).toBe("features");
    const previousIndex = controls.menuIndexAfter(noEnzymes, firstIndex, "previous");
    expect(noEnzymes[previousIndex]?.key).toBe("locations");
  });

  it("renders supplied enzyme sites without mutating the document or site rows", () => {
    const source = sourceDocument("workspace-sites-source");
    const sites: readonly WorkspaceSite[] = [
      { key: "EcoRI:10", label: "EcoRI", span: { start: 10, end: 11 }, detail: "cut 11" },
    ];
    const documentBefore = JSON.stringify(source);
    const sitesBefore = JSON.stringify(sites);
    const html = renderWorkspace(source, "assembly-vector-workspace", sites, "");
    const root = openingTagForTestId(html, "assembly-vector-workspace");
    expect(root).toContain('data-display-enzymes="true"');
    expect(root).toContain('data-display-colors="false"');
    expect(root).toContain('data-display-locations="true"');
    expect(JSON.stringify(source)).toBe(documentBefore);
    expect(JSON.stringify(sites)).toBe(sitesBefore);
  });

  it("keeps readOnlyMountIdentity stable and never mutates the projected snapshot", () => {
    const snapshot = {
      id: "doc-identity",
      name: "identity fixture",
      sequence: "ACGTACGT",
      size: 8,
      circular: true,
      isProtein: false,
      isRna: false,
      isOligo: false,
      isSingleStrandedDNA: false,
      features: [],
      primers: [],
      translations: [],
      parts: [],
    } as unknown as OveSequenceData;
    const before = JSON.stringify(snapshot);
    const mapKey = readOnlyMountIdentity("surface:map", snapshot);
    expect(readOnlyMountIdentity("surface:map", snapshot)).toBe(mapKey);
    expect(mapKey.startsWith("surface:map:")).toBe(true);
    expect(readOnlyMountIdentity("surface:sequence", snapshot)).not.toBe(mapKey);
    expect(JSON.stringify(snapshot)).toBe(before);
  });

  it("renders independent layer state and keeps per-source view settings across step ids", () => {
    const source = sourceDocument("workspace-render-source");
    controls.setViewerControls(
      `workspace:${source.documentId}`,
      source.topology,
      {
        orientation: "linear",
        display: display({
          showFeatures: false,
          showTranslationsAndOrfs: true,
          showEnzymes: false,
          showColors: true,
          showLocations: false,
        }),
      },
      source.documentId,
    );
    const vector = renderWorkspace(source, "assembly-vector-workspace");
    const vectorRoot = openingTagForTestId(vector, "assembly-vector-workspace");
    expect(vectorRoot).toContain('data-display-style="horizontal"');
    expect(vectorRoot).toContain('data-display-features="false"');
    expect(vectorRoot).toContain('data-display-primers="true"');
    expect(vectorRoot).toContain('data-display-translations="true"');
    expect(vectorRoot).toContain('data-display-enzymes="false"');
    expect(vectorRoot).toContain('data-display-colors="true"');
    expect(vectorRoot).toContain('data-display-locations="false"');
    expect(vectorRoot).toContain('data-display-layer="primers"');
    expect(openingTagForTestId(vector, "assembly-vector-workspace-display-circular")).toContain(
      'aria-pressed="false"',
    );

    // The Fragment step remounts the same source workspace under its own test
    // id and reads the same session preferences.
    const fragment = renderWorkspace(source, "assembly-fragment-workspace");
    const fragmentRoot = openingTagForTestId(fragment, "assembly-fragment-workspace");
    expect(fragmentRoot).toContain('data-display-style="horizontal"');
    expect(fragmentRoot).toContain('data-display-features="false"');
    expect(fragmentRoot).toContain('data-display-primers="true"');
    expect(fragmentRoot).toContain('data-display-translations="true"');
    expect(fragmentRoot).toContain('data-display-enzymes="false"');
    expect(fragmentRoot).toContain('data-display-colors="true"');
    expect(fragmentRoot).toContain('data-display-locations="false"');
    expect(fragmentRoot).toContain('data-display-layer="primers"');

    // Another document keeps its own defaults.
    const other = sourceDocument("workspace-render-other");
    const otherHtml = renderWorkspace(other, "assembly-vector-workspace");
    const otherRoot = openingTagForTestId(otherHtml, "assembly-vector-workspace");
    expect(otherRoot).toContain('data-display-style="circular"');
    expect(otherRoot).toContain('data-display-features="true"');
    expect(otherRoot).toContain('data-display-primers="true"');
    expect(otherRoot).toContain('data-display-translations="false"');
    expect(otherRoot).toContain('data-display-enzymes="true"');
    expect(otherRoot).toContain('data-display-colors="false"');
    expect(otherRoot).toContain('data-display-locations="true"');
    expect(otherRoot).toContain('data-display-layer="features-primers"');
  });

  it("keeps every existing finite layer value compatible", () => {
    expect(workspace.workspaceLayerVisibility("map", "features-primers")).toMatchObject({
      features: true,
      primers: true,
      translations: false,
    });
    expect(workspace.workspaceLayerVisibility("map", "features")).toMatchObject({
      features: true,
      primers: false,
      translations: false,
    });
    expect(workspace.workspaceLayerVisibility("map", "primers")).toMatchObject({
      features: false,
      primers: true,
      translations: false,
    });
    expect(workspace.workspaceLayerVisibility("sequence", "translations")).toMatchObject({
      features: false,
      primers: false,
      translations: true,
    });
    expect(workspace.workspaceLayerVisibility("map", "none")).toMatchObject({
      features: false,
      primers: false,
      translations: false,
    });
  });
});

describe("viewer map title fitting", () => {
  it("keeps a readable circular title size instead of shrinking long names", () => {
    const titleSize = (name: string) =>
      mapPresentationTypography("circular", name).nameFontSizeCircularView;
    expect(titleSize("pVector")).toBe(14);
    expect(titleSize("SYNPUC19CV")).toBe(12);
    expect(titleSize("pIB2-SEC13-mEGFP")).toBe(12);
    expect(titleSize("annotated_preservation")).toBe(12);
    expect(titleSize("a-very-long-plasmid-name-here")).toBe(12);
    expect(titleSize("annotated_preservation")).toBeGreaterThanOrEqual(12);
  });

  it("applies compact preview typography only to the circular map", () => {
    expect(mapPresentationTypography("circular", "pIB2-SEC13-mEGFP")).toEqual({
      labelSize: 7,
      nameFontSizeCircularView: 12,
    });
    expect(mapPresentationTypography("rail", "pIB2-SEC13-mEGFP")).toEqual({});
    expect(mapPresentationTypography("sequence", "pIB2-SEC13-mEGFP")).toEqual({});
  });

  it("truncates the circular map title on one line instead of breaking mid-name", () => {
    const css = readFileSync(
      path.resolve(__dirname, "../../src/renderer/src/components/viewer-map.css"),
      "utf8",
    );
    expect(css).toContain("display: block !important");
    expect(css).toContain("white-space: nowrap !important");
    expect(css).toContain("text-overflow: ellipsis !important");
    expect(css).toContain("word-break: normal !important");
    expect(css).not.toContain("text-wrap: balance");
  });
});

describe("static map label presentation", () => {
  it("does not repeat a length or name the label already carries", () => {
    expect(
      staticMapLabelPresentation("SYNPUC19CV · 2,686 bp · circular", 2686, "circular"),
    ).toEqual({
      showLength: false,
      accessibleLabel: "Map of SYNPUC19CV · 2,686 bp · circular",
    });
    expect(
      staticMapLabelPresentation("annotated_preservation · 240 bp · circular", 240, "circular"),
    ).toEqual({
      showLength: false,
      accessibleLabel: "Map of annotated_preservation · 240 bp · circular",
    });
  });

  it("keeps the separate length when the label is only a name", () => {
    expect(staticMapLabelPresentation("backbone", 44, "linear")).toEqual({
      showLength: true,
      accessibleLabel: "Map of backbone: 44 bp linear",
    });
  });
});
