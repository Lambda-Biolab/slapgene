import type { MoleculeDocument } from "@slapgene/core";
import { parseMoleculeDocument } from "@slapgene/core";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  ENZYME_HIGHLIGHT_GOLD,
  ENZYME_HIGHLIGHT_REFUSAL_CODE,
  enzymeHighlightRefusal,
  projectEnzymeHighlights,
} from "../src/enzyme-highlights.js";
import { projectDocument } from "../src/projection.js";

function loadFixture(name: "annotated-circular"): MoleculeDocument {
  const raw: unknown = JSON.parse(
    readFileSync(
      new URL(`../../core/test/fixtures/${name}.document.json`, import.meta.url),
      "utf8",
    ),
  );
  const parsed = parseMoleculeDocument(raw);
  if (!parsed.ok) {
    throw new Error(
      `fixture ${name} failed core validation: ${JSON.stringify(parsed.diagnostics)}`,
    );
  }
  return parsed.value;
}

const HIGHLIGHTS = [
  { id: "EcoRI:1:396:397", enzyme: "EcoRI", cutPosition: 397, strand: 1 as const },
  { id: "BamHI:-1:10:12", enzyme: "BamHI", cutPosition: 13, strand: -1 as const },
];

describe("enzyme site highlight projection", () => {
  it("carries the per-site state and refuses the gold label by name", () => {
    const document = loadFixture("annotated-circular");
    const before = {
      residues: document.residues,
      revision: document.revision,
      features: document.features.length,
      editMarkers: document.editMarkers.length,
    };
    const result = projectDocument(document, {
      surfaceId: "map",
      enzymeHighlights: HIGHLIGHTS,
    });

    expect(result.enzymeHighlights).not.toBeNull();
    const highlights = result.enzymeHighlights;
    if (highlights === null) {
      throw new Error("expected enzyme highlights");
    }
    expect(highlights.requested).toEqual(HIGHLIGHTS);
    expect(highlights.gold).toBe(ENZYME_HIGHLIGHT_GOLD);
    expect(highlights.rendered).toEqual([]);
    expect(highlights.diagnostics).toHaveLength(1);
    const diagnostic = highlights.diagnostics[0];
    if (diagnostic === undefined) {
      throw new Error("expected one enzyme highlight diagnostic");
    }
    expect(diagnostic.code).toBe(ENZYME_HIGHLIGHT_REFUSAL_CODE);
    expect(diagnostic.severity).toBe("warning");
    expect(diagnostic.documentId).toBe(document.documentId);
    expect(diagnostic.surfaceId).toBe("map");
    // Both projections are named, with the pinned file:line evidence.
    expect(diagnostic.message).toContain("Map and Sequence");
    expect(diagnostic.message).toContain("CircularView/Cutsites.js:43");
    expect(diagnostic.message).toContain("RowItem/Labels.js:293");
    expect(diagnostic.message).toContain("cutsitesSelector.js:71-82");
    expect(diagnostic.message).toContain("temporaryAnnotations.js:8-19");
    expect(diagnostic.message).toContain("2 sites");

    // Projection is a view: residues, revision and History are untouched.
    expect(result.document.residues).toBe(before.residues);
    expect(result.document.revision).toBe(before.revision);
    expect(result.document.features).toHaveLength(before.features);
    expect(result.document.editMarkers).toHaveLength(before.editMarkers);
  });

  it("emits no refusal and no state when the mount carries no highlights", () => {
    const document = loadFixture("annotated-circular");
    const result = projectDocument(document, { surfaceId: "sequence" });
    expect(result.enzymeHighlights).toBeNull();
    expect(result.diagnostics).toEqual([]);
  });

  it("reports once for the whole set, not once per site", () => {
    const document = loadFixture("annotated-circular");
    const result = projectDocument(document, {
      surfaceId: "sequence",
      enzymeHighlights: HIGHLIGHTS,
    });
    expect(
      result.diagnostics.filter((entry) => entry.code === ENZYME_HIGHLIGHT_REFUSAL_CODE),
    ).toHaveLength(1);
    // An empty set produces neither state nor refusal in the standalone helper.
    expect(
      projectEnzymeHighlights([], { documentId: "doc", surfaceId: "map" }).diagnostics,
    ).toEqual([]);
    expect(enzymeHighlightRefusal([])).toBe("");
  });
});
