import { describe, expect, it } from "vitest";

import {
  preservePanelsWithSelectionLayers,
  replacePanelPreservingOthers,
  type OvePanelEntry,
} from "../src/panel-layers.js";

const LAYERS = [{ start: 4, end: 9 }] as const;

describe("selection layers on the panel list", () => {
  it("keeps an alignment tab that shares the group and updates the map entry", () => {
    const alignment: OvePanelEntry = {
      id: "sanger-run-1",
      type: "alignment",
      name: "pRef vs read.ab1",
      active: true,
      canClose: true,
    };
    const map: OvePanelEntry = {
      id: "circular",
      type: "circular",
      name: "Map",
      active: false,
      canClose: false,
    };

    const next = preservePanelsWithSelectionLayers([[alignment, map]], "circular", LAYERS);

    expect(next).toEqual([[alignment, { ...map, additionalSelectionLayers: LAYERS }]]);
    // The alignment entry is passed through untouched, active flag included.
    expect(next?.[0]?.[0]).toBe(alignment);
    expect(next?.[0]?.[0]?.active).toBe(true);
  });

  it("leaves a map-only group looking exactly like the pre-alignment update", () => {
    const map: OvePanelEntry = { id: "sequence", type: "sequence", active: true, canClose: false };
    const next = preservePanelsWithSelectionLayers([[map]], "sequence", LAYERS);
    expect(next).toEqual([[{ ...map, additionalSelectionLayers: LAYERS }]]);
  });

  it("returns null when the panel is not in the list", () => {
    const alignment: OvePanelEntry = { id: "sanger-run-1", type: "alignment", active: true };
    expect(preservePanelsWithSelectionLayers([[alignment]], "circular", LAYERS)).toBeNull();
    expect(preservePanelsWithSelectionLayers([], "circular", LAYERS)).toBeNull();
  });

  it("attaches an empty layer list rather than dropping the entry", () => {
    const map: OvePanelEntry = { id: "circular", type: "circular", active: true };
    expect(preservePanelsWithSelectionLayers([[map]], "circular", [])).toEqual([
      [{ ...map, additionalSelectionLayers: [] }],
    ]);
  });
});

describe("panel replacement on the panel list", () => {
  it("replaces only the map entry and keeps an active alignment tab", () => {
    const alignment: OvePanelEntry = {
      id: "sanger-run-1",
      type: "alignment",
      name: "pRef vs read.ab1",
      active: true,
      canClose: true,
    };
    const map: OvePanelEntry = {
      id: "circular",
      type: "circular",
      name: "Map",
      active: false,
      canClose: false,
    };
    const rail: OvePanelEntry = { id: "rail", type: "linear", name: "Linear", canClose: false };

    const next = replacePanelPreservingOthers([[alignment, map]], "circular", rail);

    expect(next).toEqual([[alignment, { ...rail, active: false }]]);
    // The alignment entry is passed through untouched, active flag included.
    expect(next?.[0]?.[0]).toBe(alignment);
  });

  it("keeps an active map tab active after the switch", () => {
    const map: OvePanelEntry = { id: "circular", name: "Map", active: true, canClose: false };
    const rail: OvePanelEntry = { id: "rail", name: "Linear", active: true, canClose: false };
    expect(replacePanelPreservingOthers([[map]], "circular", rail)).toEqual([
      [{ ...rail, active: true }],
    ]);
  });

  it("returns null when the panel is not in the list", () => {
    const alignment: OvePanelEntry = { id: "sanger-run-1", active: true };
    expect(replacePanelPreservingOthers([[alignment]], "circular", { id: "rail" })).toBeNull();
    expect(replacePanelPreservingOthers([], "circular", { id: "rail" })).toBeNull();
  });
});
