import { beforeEach, describe, expect, it } from "vitest";

import {
  ENZYME_SITE_ACTION_IDS,
  enzymeSiteHighlights,
  runEnzymeSiteAction,
} from "../../src/renderer/src/enzyme-site-highlight";
import type { EnzymeSiteRow } from "../../src/renderer/src/enzyme-model";

const ECO_ROW: EnzymeSiteRow = {
  id: "EcoRI:1:396:397",
  enzyme: "EcoRI",
  cut: 396,
  cutPosition: 397,
  position: 396,
  siteStartPosition: 396,
  siteEndPosition: 401,
  wrapsOrigin: false,
  recognitionSequence: "GAATTC",
  strand: 1,
  strandLabel: "top",
  overhang: "5'",
  overhangLabel: "5'",
  blocked: false,
};

const BAM_ROW: EnzymeSiteRow = {
  ...ECO_ROW,
  id: "BamHI:1:417:418",
  enzyme: "BamHI",
  cut: 417,
  cutPosition: 418,
  position: 417,
  siteStartPosition: 417,
  siteEndPosition: 422,
  recognitionSequence: "GGATCC",
};

function subscribeCounts(): { readonly count: () => number; readonly stop: () => void } {
  let count = 0;
  const stop = enzymeSiteHighlights.subscribe(() => {
    count += 1;
  });
  return { count: () => count, stop };
}

describe("enzyme site highlight store", () => {
  beforeEach(() => {
    enzymeSiteHighlights.reset();
  });

  it("highlights the selected rows once and keeps the snapshot stable", () => {
    enzymeSiteHighlights.ensureDocument("doc-a");
    enzymeSiteHighlights.registerSites([ECO_ROW, BAM_ROW]);
    enzymeSiteHighlights.setSelection([ECO_ROW.id, BAM_ROW.id]);

    expect(enzymeSiteHighlights.highlightSelected()).toBe(2);
    expect(enzymeSiteHighlights.highlightSelected()).toBe(0);
    const snapshot = enzymeSiteHighlights.getSnapshot();
    expect(snapshot.highlighted.map((site) => site.enzyme)).toEqual(["EcoRI", "BamHI"]);
    expect([...snapshot.highlightedIds].sort()).toEqual([ECO_ROW.id, BAM_ROW.id].sort());
    enzymeSiteHighlights.clearSelection();
    // A repeated no-op call returns the same object so React can bail out.
    const idle = enzymeSiteHighlights.getSnapshot();
    enzymeSiteHighlights.clearSelection();
    expect(enzymeSiteHighlights.getSnapshot()).toBe(idle);
  });

  it("clears per site or entirely and notifies subscribers", () => {
    enzymeSiteHighlights.ensureDocument("doc-a");
    enzymeSiteHighlights.registerSites([ECO_ROW, BAM_ROW]);
    enzymeSiteHighlights.setSelection([ECO_ROW.id, BAM_ROW.id]);
    enzymeSiteHighlights.highlightSelected();
    const counter = subscribeCounts();
    try {
      enzymeSiteHighlights.setSelection([ECO_ROW.id]);
      expect(enzymeSiteHighlights.clearSelectedHighlights()).toBe(1);
      expect(enzymeSiteHighlights.getSnapshot().highlighted.map((site) => site.enzyme)).toEqual([
        "BamHI",
      ]);
      expect(enzymeSiteHighlights.clearAllHighlights()).toBe(1);
      expect(enzymeSiteHighlights.getSnapshot().highlighted).toEqual([]);
      expect(counter.count()).toBeGreaterThanOrEqual(3);
    } finally {
      counter.stop();
    }
  });

  it("drops highlights when the addressed document changes", () => {
    enzymeSiteHighlights.ensureDocument("doc-a");
    enzymeSiteHighlights.registerSites([ECO_ROW]);
    enzymeSiteHighlights.setSelection([ECO_ROW.id]);
    enzymeSiteHighlights.highlightSelected();
    expect(enzymeSiteHighlights.getSnapshot().highlighted).toHaveLength(1);
    enzymeSiteHighlights.ensureDocument("doc-b");
    const snapshot = enzymeSiteHighlights.getSnapshot();
    expect(snapshot.documentId).toBe("doc-b");
    expect(snapshot.highlighted).toEqual([]);
    expect(snapshot.selectedIds).toEqual([]);
  });

  it("runs the typed menu actions and reports unknown ids honestly", () => {
    enzymeSiteHighlights.ensureDocument("doc-a");
    enzymeSiteHighlights.registerSites([ECO_ROW]);
    enzymeSiteHighlights.setSelection([ECO_ROW.id]);

    expect(runEnzymeSiteAction(ENZYME_SITE_ACTION_IDS.noncutters)).toBe(true);
    expect(enzymeSiteHighlights.getSnapshot().noncuttersOpen).toBe(true);
    expect(runEnzymeSiteAction(ENZYME_SITE_ACTION_IDS.highlightSelected)).toBe(true);
    expect(enzymeSiteHighlights.getSnapshot().highlighted).toHaveLength(1);
    expect(runEnzymeSiteAction(ENZYME_SITE_ACTION_IDS.clearSelected)).toBe(true);
    expect(enzymeSiteHighlights.getSnapshot().highlighted).toEqual([]);
    expect(runEnzymeSiteAction(ENZYME_SITE_ACTION_IDS.clearAll)).toBe(true);
    expect(runEnzymeSiteAction("enzymes:not-a-command")).toBe(false);
  });
});
