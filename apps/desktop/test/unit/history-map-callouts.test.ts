import { moleculeDocumentFromDraft, type Feature, type Primer } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import { historyMapCallouts } from "../../src/renderer/src/history-map-callouts";

const VISIBLE_CALLOUT_LIMIT = 8;

function feature(id: string, name: string, color: string | null): Feature {
  return {
    id,
    name,
    type: "CDS",
    strand: "reverse",
    location: { kind: "single", segments: [{ start: 0, end: 10 }] },
    color,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

function primer(id: string, name: string, color: string | null): Primer {
  return {
    id,
    name,
    sequence: "ACGTACGTAC",
    notes: "",
    color,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata: {},
  };
}

describe("history map callouts", () => {
  it("names every feature and primer in document order with its recorded colour", () => {
    const document = moleculeDocumentFromDraft({
      documentId: "doc-callouts",
      name: "Callout fixture",
      molecule: "dna",
      topology: "circular",
      residues: "ACGTACGTAC",
      features: [feature("f1", "test CDS", "#FF0000"), feature("f2", "   ", null)],
      primers: [primer("p1", "Fwd primer", "#00AA88")],
    });
    expect(historyMapCallouts(document)).toEqual([
      {
        id: "feature:f1",
        kind: "feature",
        label: "test CDS",
        color: "#FF0000",
        title: "CDS feature test CDS (reverse)",
      },
      {
        id: "feature:f2",
        kind: "feature",
        label: "f2",
        color: null,
        title: "CDS feature f2 (reverse)",
      },
      {
        id: "primer:p1",
        kind: "primer",
        label: "Fwd primer",
        color: "#00AA88",
        title: "primer Fwd primer",
      },
    ]);
  });

  it("returns no callouts for an unannotated document", () => {
    const document = moleculeDocumentFromDraft({
      documentId: "doc-empty",
      name: "Empty fixture",
      molecule: "dna",
      topology: "linear",
      residues: "ACGT",
    });
    expect(historyMapCallouts(document)).toEqual([]);
  });

  it("bounds dense annotations deterministically and discloses every hidden identity", () => {
    const features = Array.from({ length: 12 }, (_, index) =>
      feature(`dense-f${String(index + 1)}`, `Dense feature ${String(index + 1)}`, null),
    );
    const primers = Array.from({ length: 5 }, (_, index) =>
      primer(`dense-p${String(index + 1)}`, `Dense primer ${String(index + 1)}`, null),
    );
    const document = moleculeDocumentFromDraft({
      documentId: "doc-dense-callouts",
      name: "Dense callout fixture",
      molecule: "dna",
      topology: "circular",
      residues: "ACGTACGTAC",
      features,
      primers,
    });
    const first = historyMapCallouts(document);
    const second = historyMapCallouts(document);
    expect(second).toEqual(first);
    expect(first).toHaveLength(VISIBLE_CALLOUT_LIMIT + 1);
    const visible = first.filter((callout) => callout.kind !== "truncated");
    const truncated = first.find((callout) => callout.kind === "truncated");
    expect(visible).toHaveLength(VISIBLE_CALLOUT_LIMIT);
    expect(visible.map((callout) => callout.id)).toEqual(
      features.slice(0, VISIBLE_CALLOUT_LIMIT).map((entry) => `feature:${entry.id}`),
    );
    expect(visible.every((callout) => callout.kind === "feature")).toBe(true);
    expect(truncated).toBeDefined();
    const hidden = [...features.slice(VISIBLE_CALLOUT_LIMIT), ...primers];
    expect(truncated?.label).toBe(`+${String(hidden.length)} more annotations`);
    for (const entry of hidden) {
      expect(truncated?.title).toContain(entry.name);
    }
  });

  it("keeps features ahead of primers when the bound truncates", () => {
    const document = moleculeDocumentFromDraft({
      documentId: "doc-priority-callouts",
      name: "Priority callout fixture",
      molecule: "dna",
      topology: "linear",
      residues: "ACGTACGTAC",
      features: [
        feature("pf1", "Primary feature one", null),
        feature("pf2", "Primary feature two", null),
      ],
      primers: Array.from({ length: 8 }, (_, index) =>
        primer(`pp${String(index + 1)}`, `Secondary primer ${String(index + 1)}`, null),
      ),
    });
    const callouts = historyMapCallouts(document);
    expect(callouts.map((callout) => callout.id)).toEqual([
      "feature:pf1",
      "feature:pf2",
      "primer:pp1",
      "primer:pp2",
      "primer:pp3",
      "primer:pp4",
      "primer:pp5",
      "primer:pp6",
      "callout:truncated",
    ]);
    const truncated = callouts.at(-1);
    expect(truncated?.kind).toBe("truncated");
    expect(truncated?.label).toBe("+2 more annotations");
    expect(truncated?.title).toContain("Secondary primer 7");
    expect(truncated?.title).toContain("Secondary primer 8");
  });
});
