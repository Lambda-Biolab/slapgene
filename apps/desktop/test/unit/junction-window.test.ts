/**
 * The annotated window the Junctions panel draws around a fusion point.
 *
 * All arithmetic is plain product coordinates; the fixture product is 200 bp
 * with its fusion at 50 (or at the origin for the closing junction).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { moleculeDocumentFromDraft, type Feature, type Primer } from "@slapgene/core";

import type { DnaEnd } from "@slapgene/science";

import type { JunctionEvidenceProjection } from "../../src/renderer/src/assembly-contracts";
import type { GibsonProductJunction } from "../../src/renderer/src/assembly-workspace-model";
import { junctionWindowView } from "../../src/renderer/src/components/wizard/junction-window";
import { JunctionPanelSurface } from "../../src/renderer/src/components/wizard/JunctionPanelSurface";

const RESIDUES = "ACGT".repeat(50); // 200 bp

function feature(name: string, start: number, end: number): Feature {
  return {
    id: `f-${name}`,
    name,
    type: "CDS",
    strand: "forward",
    location: { kind: "single", segments: [{ start, end }] },
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

function primer(name: string, start: number, end: number): Primer {
  return {
    id: `p-${name}`,
    name,
    sequence: "ACGTACGTACGTACGTACGT",
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: "2026-11-22T00:00:00.000Z",
    metadata: { binding: { start, end, strand: "forward" } },
  };
}

function product(features: readonly Feature[], primers: readonly Primer[]) {
  return moleculeDocumentFromDraft({
    documentId: "product",
    name: "Product",
    molecule: "dna",
    topology: "circular",
    residues: RESIDUES,
    features,
    primers,
  });
}

function junction(overrides: Partial<GibsonProductJunction> = {}): GibsonProductJunction {
  return {
    id: "junction-0",
    index: 0,
    position: 50,
    positionLabel: "+50",
    overlapLength: 40,
    tmCelsius: 60,
    overlap: "ACGT".repeat(10),
    leftLabel: "A",
    rightLabel: "B",
    windows: [{ start: 20, end: 80 }],
    sequence: "",
    ...overrides,
  };
}

const BLUNT: DnaEnd = { kind: "blunt", sequence: "" };

/**
 * A literal CU06 evidence projection over the fixture's own slices; only the
 * fields under test vary. The shared interval [40,80) is narrower than the
 * default display window [20,80), so the two can never be confused.
 */
function evidence(overrides: Partial<JunctionEvidenceProjection> = {}): JunctionEvidenceProjection {
  return {
    candidateKey: "candidate-circular",
    junctionKey: "junction-0",
    status: "resolved",
    fusionBoundary: 80,
    closure: false,
    wraps: false,
    evidence: {
      kind: "homology",
      sequence: RESIDUES.slice(40, 80),
      length: 40,
      interval: { start: 40, end: 80, wraps: false },
    },
    overlapTm: { kind: "model", celsius: 61.5, model: "fixture-model" },
    sides: [
      { occurrenceId: "vector-occurrence", preparedStart: 0, preparedEnd: 8, wraps: false },
      { occurrenceId: "insert-occurrence", preparedStart: 8, preparedEnd: 16, wraps: false },
    ],
    // This fixture has no producer authority for oriented terminal sides or a
    // compatibility verdict, so both stay explicitly absent.
    terminalSides: [],
    compatible: null,
    ...overrides,
  };
}

describe("junction window", () => {
  it("cuts a linear window around an internal fusion point", () => {
    const view = junctionWindowView(
      product([feature("MID", 40, 70)], [primer("P", 30, 50)]),
      junction(),
      30,
    );
    expect(view).not.toBeNull();
    if (view === null) return;
    expect(view.productStart).toBe(20);
    expect(view.closure).toBe(false);
    expect(view.sequence).toBe(RESIDUES.slice(20, 80));
    expect(view.boundary).toBe(30);
    expect(view.homology).toEqual([{ start: 0, end: 60 }]);
    expect(view.features).toEqual([
      {
        kind: "feature",
        name: "MID",
        sourceId: "f-MID",
        start: 20,
        end: 50,
        strand: "+",
        productStart: 40,
        productEnd: 70,
      },
    ]);
    expect(view.primers).toEqual([
      {
        kind: "primer",
        name: "P",
        sourceId: "p-P",
        start: 10,
        end: 30,
        strand: "+",
        productStart: 30,
        productEnd: 50,
      },
    ]);
    expect(view.document.residues).toBe(view.sequence);
    expect(view.document.topology).toBe("linear");
  });

  it("joins the product end and start for the closing junction", () => {
    const view = junctionWindowView(
      product([], []),
      junction({
        position: 0,
        positionLabel: "+0",
        windows: [
          { start: 170, end: 200 },
          { start: 0, end: 30 },
        ],
      }),
      30,
    );
    expect(view).not.toBeNull();
    if (view === null) return;
    expect(view.productStart).toBe(170);
    expect(view.closure).toBe(true);
    expect(view.sequence).toBe(`${RESIDUES.slice(170)}${RESIDUES.slice(0, 30)}`);
    expect(view.boundary).toBe(30);
    expect(view.homology).toEqual([{ start: 0, end: 60 }]);
  });

  it("omits annotations that do not meet the window", () => {
    const view = junctionWindowView(product([feature("FAR", 120, 140)], []), junction(), 30);
    expect(view?.features).toEqual([]);
  });

  it("keeps duplicate display names distinct by source identity", () => {
    const first = feature("DUP", 40, 60);
    const second: Feature = { ...feature("DUP", 44, 64), id: "f-dup-second", color: "#ff0000" };
    const view = junctionWindowView(product([first, second], []), junction(), 30);
    expect(view?.features).toEqual([
      {
        kind: "feature",
        name: "DUP",
        sourceId: "f-DUP",
        start: 20,
        end: 40,
        strand: "+",
        productStart: 40,
        productEnd: 60,
      },
      {
        kind: "feature",
        name: "DUP",
        sourceId: "f-dup-second",
        start: 24,
        end: 44,
        strand: "+",
        productStart: 44,
        productEnd: 64,
      },
    ]);
    // Each window feature keeps its own source's provenance; a name lookup
    // would have collapsed both rows onto the first match.
    expect(view?.document.features.map((entry) => entry.color)).toEqual([null, "#ff0000"]);
  });

  it("resolves duplicate primer names to their own source primers", () => {
    const second: Primer = { ...primer("P", 34, 54), id: "p-p-second", sequence: "T".repeat(20) };
    const view = junctionWindowView(product([], [primer("P", 30, 50), second]), junction(), 30);
    expect(view?.primers).toEqual([
      {
        kind: "primer",
        name: "P",
        sourceId: "p-P",
        start: 10,
        end: 30,
        strand: "+",
        productStart: 30,
        productEnd: 50,
      },
      {
        kind: "primer",
        name: "P",
        sourceId: "p-p-second",
        start: 14,
        end: 34,
        strand: "+",
        productStart: 34,
        productEnd: 54,
      },
    ]);
    expect(view?.document.primers.map((entry) => entry.sequence)).toEqual([
      "ACGTACGTACGTACGTACGT",
      "TTTTTTTTTTTTTTTTTTTT",
    ]);
  });

  it("clamps a short circular window to one copy of the product", () => {
    // A 100 bp product with a 90 bp flank would read its tail and head flanks
    // over the same bases; the window keeps at most one copy instead.
    const short = moleculeDocumentFromDraft({
      documentId: "short-product",
      name: "Short",
      molecule: "dna",
      topology: "circular",
      residues: RESIDUES.slice(0, 100),
    });
    const view = junctionWindowView(
      short,
      junction({
        position: 0,
        positionLabel: "+0",
        windows: [
          { start: 10, end: 100 },
          { start: 0, end: 90 },
        ],
      }),
      90,
    );
    expect(view?.closure).toBe(true);
    expect(view?.sequence).toHaveLength(100);
    expect(view?.sequence).toBe(`${RESIDUES.slice(10, 100)}${RESIDUES.slice(0, 10)}`);
    // The origin stays the exact displayed boundary: tail length, not a guess.
    expect(view?.boundary).toBe(90);
    expect(view?.productStart).toBe(10);
  });

  it("reads the whole short product once when the flank exceeds it", () => {
    const tiny = moleculeDocumentFromDraft({
      documentId: "tiny-product",
      name: "Tiny",
      molecule: "dna",
      topology: "circular",
      residues: RESIDUES.slice(0, 50),
    });
    const view = junctionWindowView(
      tiny,
      junction({
        position: 0,
        positionLabel: "+0",
        windows: [{ start: 0, end: 50 }],
        evidence: evidence({
          fusionBoundary: 0,
          closure: true,
          wraps: true,
          evidence: { kind: "homology", sequence: "", length: 0, interval: null },
        }),
      }),
      90,
    );
    expect(view?.closure).toBe(true);
    // One copy of the 50 bp product, not 90+90 bases of overlap.
    expect(view?.sequence).toBe(RESIDUES.slice(0, 50));
    // The origin is the window's first base, and no interval is placed, so the
    // highlight is empty rather than guessed from the display window.
    expect(view?.boundary).toBe(0);
    expect(view?.homology).toEqual([]);
  });

  it("has no window when the junction position is unknown", () => {
    expect(junctionWindowView(product([], []), junction({ position: null }), 30)).toBeNull();
  });

  it("never modifies the product document it windows", () => {
    const doc = product([feature("MID", 40, 70)], [primer("P", 30, 50)]);
    const before = structuredClone(doc);
    const view = junctionWindowView(doc, junction(), 30);
    expect(doc).toEqual(before);
    expect(doc.residues).toBe(RESIDUES);
    if (view === null) throw new Error("expected a window");
    // The window document's annotations are copies, never the source objects.
    expect(view.document.features[0]).not.toBe(doc.features[0]);
    expect(view.document.primers[0]).not.toBe(doc.primers[0]);
  });

  it("retains every visible piece of an annotation meeting both window sides", () => {
    // The closure window is [170,200)+[0,30); the segment [5,195) meets both
    // product ranges, so each clipped piece is retained with the source
    // identity instead of the first match silently dropping one piece.
    const closing = junction({
      position: 0,
      positionLabel: "+0",
      windows: [
        { start: 170, end: 200 },
        { start: 0, end: 30 },
      ],
    });
    const view = junctionWindowView(product([feature("SPAN", 5, 195)], []), closing, 30);
    expect(view?.closure).toBe(true);
    expect(view?.features).toEqual([
      {
        kind: "feature",
        name: "SPAN",
        sourceId: "f-SPAN",
        start: 0,
        end: 25,
        strand: "+",
        productStart: 5,
        productEnd: 195,
      },
      {
        kind: "feature",
        name: "SPAN",
        sourceId: "f-SPAN",
        start: 35,
        end: 60,
        strand: "+",
        productStart: 5,
        productEnd: 195,
      },
    ]);
    // The window document carries both pieces as distinct display features.
    expect(view?.document.features).toHaveLength(2);
    // The same invariant holds for a primer binding that meets both sides.
    const primerView = junctionWindowView(product([], [primer("BOTH", 5, 195)]), closing, 30);
    expect(primerView?.primers).toEqual([
      {
        kind: "primer",
        name: "BOTH",
        sourceId: "p-BOTH",
        start: 0,
        end: 25,
        strand: "+",
        productStart: 5,
        productEnd: 195,
      },
      {
        kind: "primer",
        name: "BOTH",
        sourceId: "p-BOTH",
        start: 35,
        end: 60,
        strand: "+",
        productStart: 5,
        productEnd: 195,
      },
    ]);
  });

  it("preserves source metadata when replacing only the displayed binding", () => {
    const annotated: Primer = {
      ...primer("P", 30, 50),
      metadata: { binding: { start: 30, end: 50, strand: "forward" }, note: "keep me" },
    };
    const view = junctionWindowView(product([], [annotated]), junction(), 30);
    expect(view?.document.primers[0]?.metadata).toEqual({
      note: "keep me",
      binding: { start: 10, end: 30, strand: "forward" },
    });
  });

  it("labels a closing window as the product end plus start, not one out-of-range span", () => {
    const html = renderToStaticMarkup(
      createElement(JunctionPanelSurface, {
        junctions: [
          junction({
            index: 1,
            position: 0,
            positionLabel: "+0",
            windows: [
              { start: 170, end: 200 },
              { start: 0, end: 30 },
            ],
          }),
        ],
        topology: "circular",
        productDocument: product([], []),
        productLength: 200,
        testIdPrefix: "assembly",
        heading: null,
        cdsContext: null,
        schematic: null,
        selectedId: "junction-0",
        detailOpen: true,
        selectedItem: null,
        onOpenJunction: () => {},
        onBack: () => {},
        onStep: () => {},
        onSelectItem: () => {},
      }),
    );
    expect(html).toContain("Window product 171–200 + 1–30");
    expect(html).toContain("fusion at origin (base 1)");
    expect(html).not.toContain("171–230");
  });

  it("states one valid interval for a whole-product closure instead of an empty span", () => {
    // A 50 bp product with the default 90 bp flank closes with an empty tail
    // interval; the facts must show the one valid product interval and keep
    // the origin explicit, not print "1–0 + 1–50".
    const tiny = moleculeDocumentFromDraft({
      documentId: "tiny-panel-product",
      name: "Tiny",
      molecule: "dna",
      topology: "circular",
      residues: RESIDUES.slice(0, 50),
    });
    const html = renderToStaticMarkup(
      createElement(JunctionPanelSurface, {
        junctions: [
          junction({
            position: 0,
            positionLabel: "+0",
            windows: [{ start: 0, end: 50 }],
            evidence: evidence({
              fusionBoundary: 0,
              closure: true,
              wraps: true,
              evidence: { kind: "homology", sequence: "", length: 0, interval: null },
            }),
          }),
        ],
        topology: "circular",
        productDocument: tiny,
        productLength: 50,
        testIdPrefix: "assembly",
        heading: null,
        cdsContext: null,
        schematic: null,
        selectedId: "junction-0",
        detailOpen: true,
        selectedItem: null,
        onOpenJunction: () => {},
        onBack: () => {},
        onStep: () => {},
        onSelectItem: () => {},
      }),
    );
    expect(html).toContain("Window product 1–50 · fusion at origin (base 1)");
    expect(html).not.toContain("1–0 +");
  });
});

describe("junction window evidence precedence", () => {
  it("highlights the exact shared interval from the evidence, not the display windows", () => {
    const view = junctionWindowView(
      product([], []),
      junction({ windows: [{ start: 20, end: 80 }], evidence: evidence() }),
      30,
    );
    expect(view?.closure).toBe(false);
    // The window is [20,80); the exact shared interval [40,80) maps to
    // [20,60), while the grown display window would have claimed [0,60).
    expect(view?.homology).toEqual([{ start: 20, end: 60 }]);
  });

  it("reports no homology when the evidence carries no placed interval", () => {
    const unplaced = junctionWindowView(
      product([], []),
      junction({
        evidence: evidence({
          evidence: { kind: "homology", sequence: "ACGT", length: 4, interval: null },
        }),
      }),
      30,
    );
    expect(unplaced?.homology).toEqual([]);
    const physicalEnds = junctionWindowView(
      product([], []),
      junction({
        evidence: evidence({
          evidence: { kind: "physical-ends", left: BLUNT, right: BLUNT },
        }),
      }),
      30,
    );
    expect(physicalEnds?.homology).toEqual([]);
    const unavailable = junctionWindowView(
      product([], []),
      junction({
        evidence: evidence({
          evidence: { kind: "unavailable", reason: "the end chemistry is not published" },
        }),
      }),
      30,
    );
    expect(unavailable?.homology).toEqual([]);
  });

  it("does not infer a closure from display windows when the evidence cannot tell", () => {
    const view = junctionWindowView(
      product([], []),
      junction({
        position: 50,
        // Two display windows would have inferred a closure under the legacy
        // heuristic; the attached evidence's null closure is not an authority.
        windows: [
          { start: 20, end: 80 },
          { start: 0, end: 30 },
        ],
        evidence: evidence({ closure: null, wraps: null }),
      }),
      30,
    );
    expect(view?.closure).toBe(false);
    // The window stays linear around the published position, and the highlight
    // is the evidence's exact interval, never the display windows.
    expect(view?.productStart).toBe(20);
    expect(view?.sequence).toBe(RESIDUES.slice(20, 80));
    expect(view?.homology).toEqual([{ start: 20, end: 60 }]);
  });

  it("takes the explicit closure and wrapping shared interval from the evidence", () => {
    const view = junctionWindowView(
      product([], []),
      junction({
        position: 0,
        positionLabel: "+0",
        // A single display window, but the evidence says this is the closing
        // join with a shared interval that wraps the origin.
        windows: [{ start: 170, end: 200 }],
        evidence: evidence({
          fusionBoundary: 0,
          closure: true,
          wraps: true,
          evidence: {
            kind: "homology",
            sequence: `${RESIDUES.slice(180)}${RESIDUES.slice(0, 20)}`,
            length: 40,
            interval: { start: 180, end: 20, wraps: true },
          },
        }),
      }),
      30,
    );
    expect(view?.closure).toBe(true);
    expect(view?.sequence).toBe(`${RESIDUES.slice(170)}${RESIDUES.slice(0, 30)}`);
    expect(view?.boundary).toBe(30);
    // The wrapping interval [180,200)+[0,20) maps to [10,30)+[30,50) in the
    // window [170,200)+[0,30), merged across the origin.
    expect(view?.homology).toEqual([{ start: 10, end: 50 }]);
  });
});
