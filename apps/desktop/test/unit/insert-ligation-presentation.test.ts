import { describe, expect, it } from "vitest";

import type { CloningLigationAnalysis } from "../../src/renderer/src/cloning-ligation-model";
import {
  cutMarkers,
  declaredOverview,
  insertSourceHint,
  junctionFacts,
  junctionPositionLabel,
  preparedDnaFacts,
  productJunctionHighlights,
  productJunctionMarkers,
  productJunctionSelectionHighlight,
  productJunctions,
  replacedArcHighlight,
  replacedRegion,
  restrictionReadiness,
} from "../../src/renderer/src/insert-ligation-presentation";

/**
 * These cases fix the restriction workspace's presentation contract: which arc
 * the two checked cuts mark, which cut points the map draws, the declared parts
 * and their order, the readiness vocabulary, and the honest result graph. They
 * construct the analysis literally because the helpers only read what the model
 * already published; no science runs here and none is re-derived.
 */
type AnalysisInsert = CloningLigationAnalysis["inserts"][number];

function insert(overrides: Partial<AnalysisInsert> = {}): AnalysisInsert {
  return {
    rowId: "insert-1",
    documentId: "doc-insert",
    documentName: "pInsert",
    orientation: "forward",
    length: 720,
    leftEndLabel: "5' AATT",
    rightEndLabel: "5' GATC",
    sourceFragment: null,
    ...overrides,
  };
}

function analysis(overrides: Partial<CloningLigationAnalysis> = {}): CloningLigationAnalysis {
  return {
    mode: "insert-fragment",
    cuts: [],
    vector: null,
    inserts: [],
    product: null,
    junctions: [],
    junctionEnds: [],
    payload: null,
    name: null,
    history: null,
    features: null,
    refusal: null,
    ...overrides,
  };
}

const CUTS = [
  { id: "EcoRI:1200", enzyme: "EcoRI", cut: 1200, position: 1201 },
  { id: "BamHI:1500", enzyme: "BamHI", cut: 1500, position: 1501 },
];

describe("replacedArcHighlight and cutMarkers", () => {
  it("marks exactly the arc from the first checked cut to the second", () => {
    expect(replacedArcHighlight(CUTS, ["EcoRI:1200", "BamHI:1500"], 5420)).toEqual([
      {
        spans: [{ start: 1200, end: 1500 }],
        token: "--og-color-accent",
        className: "cloning-preview--replace",
      },
    ]);
  });

  it("wraps the marked arc past the origin in check order", () => {
    expect(replacedArcHighlight(CUTS, ["BamHI:1500", "EcoRI:1200"], 5420)).toEqual([
      {
        spans: [{ start: 1500, end: 5420 + 1200 }],
        token: "--og-color-accent",
        className: "cloning-preview--replace",
      },
    ]);
  });

  it("marks no arc until two distinct known cuts resolve", () => {
    expect(replacedArcHighlight(CUTS, ["EcoRI:1200"], 5420)).toEqual([]);
    expect(replacedArcHighlight(CUTS, ["EcoRI:1200", "BamHI:1500", "EcoRI:1200"], 5420)).toEqual(
      [],
    );
    expect(replacedArcHighlight(CUTS, ["EcoRI:1200", "missing"], 5420)).toEqual([]);
    expect(replacedArcHighlight(CUTS, ["EcoRI:1200", "EcoRI:1200"], 5420)).toEqual([]);
    expect(replacedArcHighlight(CUTS, ["EcoRI:1200", "BamHI:1500"], 0)).toEqual([]);
  });

  it("draws one point mark per published cut with the shared token", () => {
    expect(cutMarkers(CUTS)).toEqual([
      { position: 1200, token: "--og-color-warning-text", className: "cloning-preview--cut" },
      { position: 1500, token: "--og-color-warning-text", className: "cloning-preview--cut" },
    ]);
  });

  it("emphasizes selected preparation cuts with stable identity, coordinate label and callout priority", () => {
    const markers = cutMarkers(CUTS, ["BamHI:1500"]);
    expect(markers[0]).toEqual({
      position: 1200,
      token: "--og-color-warning-text",
      className: "cloning-preview--cut",
    });
    expect(markers[1]).toEqual({
      position: 1500,
      token: "--og-color-warning-text",
      className: "cloning-preview--cut",
      id: "BamHI:1500",
      label: "BamHI · 1,501",
      priority: true,
      priorityRank: 0,
      kind: "site",
      selected: false,
    });
  });

  it("folds a raw circular cut and wrapped arc into the molecule coordinates", () => {
    const circularCuts = [
      { id: "BsaI:-5", enzyme: "BsaI", cut: -5, position: 68 },
      { id: "BsaI:25", enzyme: "BsaI", cut: 25, position: 26 },
    ];
    expect(cutMarkers(circularCuts)).toEqual([
      { position: 67, token: "--og-color-warning-text", className: "cloning-preview--cut" },
      { position: 25, token: "--og-color-warning-text", className: "cloning-preview--cut" },
    ]);
    expect(replacedArcHighlight(circularCuts, ["BsaI:-5", "BsaI:25"], 72)).toEqual([
      {
        spans: [{ start: 67, end: 97 }],
        token: "--og-color-accent",
        className: "cloning-preview--replace",
      },
    ]);
  });

  it("reports the selected region's span and length from the two ordered cuts", () => {
    expect(replacedRegion(CUTS, ["EcoRI:1200", "BamHI:1500"], 5420)).toEqual({
      span: { start: 1200, end: 1500 },
      length: 300,
    });
    expect(replacedRegion(CUTS, ["BamHI:1500", "EcoRI:1200"], 5420)).toEqual({
      span: { start: 1500, end: 5420 + 1200 },
      length: 5420 - 300,
    });
    expect(replacedRegion(CUTS, ["EcoRI:1200"], 5420)).toBeNull();
    expect(replacedRegion(CUTS, ["EcoRI:1200", "missing"], 5420)).toBeNull();
  });
});

describe("restriction product junctions", () => {
  const RESIDUES = "ACGT".repeat(40);
  const READY = analysis({
    vector: {
      name: "pVector",
      length: 120,
      cutsLabel: "EcoRI 1 + BamHI 41",
      leftEndLabel: "5' AATT",
      rightEndLabel: "5' GATC",
    },
    inserts: [insert({ documentName: "pInsert", length: 40 })],
    product: { residues: RESIDUES, length: RESIDUES.length, topology: "circular" },
    junctionEnds: [
      {
        leftEnd: { kind: "5'", sequence: "AATT" },
        rightEnd: { kind: "5'", sequence: "AATT" },
        closing: false,
        offset: 120,
      },
      {
        leftEnd: { kind: "5'", sequence: "GATC" },
        rightEnd: { kind: "5'", sequence: "GATC" },
        closing: true,
        offset: null,
      },
    ],
  });

  // eslint-disable-next-line complexity -- one assertion block lists every published field of the join view
  it("maps published physical ends, offsets, closure and product windows only", () => {
    const junctions = productJunctions(READY);
    expect(junctions).toHaveLength(2);
    expect(junctions[0]).toMatchObject({
      id: "junction-0",
      index: 0,
      position: 120,
      positionLabel: "+120",
      overlapLength: null,
      tmCelsius: null,
      overlap: "",
      leftLabel: "pVector",
      rightLabel: "pInsert",
      windows: [{ start: 90, end: 150 }],
    });
    expect(junctions[0]?.evidence?.evidence).toEqual({
      kind: "physical-ends",
      left: { kind: "5'", sequence: "AATT" },
      right: { kind: "5'", sequence: "AATT" },
    });
    expect(junctions[0]?.evidence?.closure).toBe(false);
    expect(junctions[0]?.evidence?.fusionBoundary).toBe(120);
    expect(junctions[0]?.evidence?.compatible).toBe(true);
    expect(
      junctions[0]?.evidence?.terminalSides.map((side) => [
        side.partName,
        side.occurrenceId,
        side.partEnd,
      ]),
    ).toEqual([
      ["pVector", "vector", "right"],
      ["pInsert", "insert-1", "left"],
    ]);
    expect(junctions[1]).toMatchObject({
      id: "junction-1",
      index: 1,
      position: 0,
      positionLabel: "+0",
      leftLabel: "pInsert",
      rightLabel: "pVector",
      windows: [
        { start: 130, end: 160 },
        { start: 0, end: 30 },
      ],
    });
    expect(junctions[1]?.evidence?.closure).toBe(true);
    expect(junctions[1]?.evidence?.fusionBoundary).toBeNull();
    expect(junctions[1]?.evidence?.compatible).toBe(true);
    expect(
      junctions[1]?.evidence?.terminalSides.map((side) => [side.partName, side.partEnd]),
    ).toEqual([
      ["pInsert", "right"],
      ["pVector", "left"],
    ]);
    expect(junctions[1]?.sequence).toContain("|");
  });

  it("keeps linear joins internal with no closure window", () => {
    const linear = analysis({
      ...READY,
      mode: "linear-ligation",
      vector: null,
      product: { residues: RESIDUES, length: RESIDUES.length, topology: "linear" },
      inserts: [insert({ length: 120 }), insert({ rowId: "insert-2", documentName: "pSecond" })],
      junctionEnds: [READY.junctionEnds[0]!],
    });
    const junctions = productJunctions(linear);
    expect(junctions).toHaveLength(1);
    expect(junctions[0]).toMatchObject({
      position: 120,
      positionLabel: "at 121",
      windows: [{ start: 90, end: 150 }],
    });
  });

  it("publishes no joins for a refused plan", () => {
    expect(
      productJunctions(
        analysis({
          ...READY,
          product: null,
          refusal: { code: "science.ligation.incompatible-ends", message: "mismatch" },
        }),
      ),
    ).toEqual([]);
  });

  it("builds identified map markers and display windows without shared homology", () => {
    const junctions = productJunctions(READY);
    expect(productJunctionMarkers(junctions)).toEqual([
      {
        position: 120,
        token: "--og-color-warning-text",
        className: "cloning-preview--junction",
        id: "junction-0",
        label: "J1",
      },
      {
        position: 0,
        token: "--og-color-warning-text",
        className: "cloning-preview--junction",
        id: "junction-1",
        label: "J2",
      },
    ]);
    expect(productJunctionMarkers(junctions, "junction-1")).toEqual([
      {
        position: 120,
        token: "--og-color-warning-text",
        className: "cloning-preview--junction",
        id: "junction-0",
        label: "J1",
      },
      {
        position: 0,
        token: "--og-color-warning-text",
        className: "cloning-preview--junction",
        id: "junction-1",
        label: "J2",
        priority: true,
      },
    ]);
    const all = productJunctionHighlights(junctions, "junction-0");
    expect(all).toHaveLength(2);
    expect(all[0]).toMatchObject({
      token: "--og-color-warning-text",
      className: "cloning-preview--junction-window",
    });
    expect(all[0]?.spans).toEqual([
      { start: 90, end: 150 },
      { start: 130, end: 160 },
      { start: 0, end: 30 },
    ]);
    expect(all[1]).toEqual({
      spans: [{ start: 90, end: 150 }],
      token: "--og-color-accent",
      className: "cloning-preview--junction-selected",
    });
    expect(productJunctionSelectionHighlight(junctions, "junction-1")).toEqual([
      {
        spans: [
          { start: 130, end: 160 },
          { start: 0, end: 30 },
        ],
        token: "--og-color-accent",
        className: "cloning-preview--junction-selected",
      },
    ]);
  });
});

describe("insertSourceHint", () => {
  it("offers no hint when a two-cut fragment is available", () => {
    expect(
      insertSourceHint({
        cuts: CUTS,
        fragments: [
          {
            key: "EcoRI:1200>BamHI:1500",
            firstCutId: "EcoRI:1200",
            secondCutId: "BamHI:1500",
            start: 1200,
            end: 1500,
            length: 300,
            cutsLabel: "EcoRI (1,201) → BamHI (1,501)",
            spanLabel: "1,201–1,500",
            leftEndLabel: "5' AATT",
            rightEndLabel: "5' GATC",
          },
        ],
        wholeLength: 5420,
        refusal: null,
      }),
    ).toBeNull();
  });

  it("states the whole-source fallback when no two-cut fragment exists", () => {
    expect(
      insertSourceHint({ cuts: [], fragments: [], wholeLength: 240, refusal: null }),
    ).toContain("whole source is inserted");
    expect(
      insertSourceHint({ cuts: [CUTS[0]!], fragments: [], wholeLength: 240, refusal: null }),
    ).toContain("needs two usable cuts");
    expect(
      insertSourceHint({
        cuts: CUTS,
        fragments: [],
        wholeLength: 240,
        refusal: null,
      }),
    ).toContain("do not bound a two-cut fragment");
  });

  it("carries the digest's own refusal message verbatim", () => {
    expect(
      insertSourceHint({
        cuts: [],
        fragments: [],
        wholeLength: 240,
        refusal: { code: "science.digest.empty-template", message: "Digest requires a template" },
      }),
    ).toBe("Digest requires a template");
  });
});

describe("declaredOverview", () => {
  it("puts the kept vector first, then the inserts in declared order", () => {
    const parts = declaredOverview(
      "insert-fragment",
      analysis({
        vector: {
          name: "pVector",
          length: 5120,
          cutsLabel: "EcoRI 1,201 + BamHI 1,501",
          leftEndLabel: "5' AATT",
          rightEndLabel: "5' GATC",
        },
        inserts: [
          insert(),
          insert({
            rowId: "insert-2",
            documentName: "pSecond",
            orientation: "reverse",
            length: 21,
          }),
        ],
      }),
    );
    expect(parts.map((part) => [part.role, part.name, part.orientation, part.length])).toEqual([
      ["Vector", "pVector", null, 5120],
      ["Fragment 1", "pInsert", "+", 720],
      ["Fragment 2", "pSecond", "-", 21],
    ]);
    expect(parts[0]?.detail).toBe("EcoRI 1,201 + BamHI 1,501");
    expect(parts[0]?.ends).toEqual({ left: "5' AATT", right: "5' GATC" });
    expect(parts[1]?.detail).toBe("5' AATT → 5' GATC");
    expect(parts[1]?.ends).toEqual({ left: "5' AATT", right: "5' GATC" });
  });

  it("keeps an unresolved vector or fragment as an honest absence", () => {
    const parts = declaredOverview("insert-fragment", analysis());
    expect(parts.map((part) => [part.role, part.name, part.length])).toEqual([
      ["Vector", "Not opened yet", null],
      ["Fragment", "Not selected yet", null],
    ]);
    expect(parts[0]?.ends).toBeNull();
    expect(parts[1]?.ends).toBeNull();
  });

  it("offers no vector part in linear mode", () => {
    const parts = declaredOverview(
      "linear-ligation",
      analysis({ mode: "linear-ligation", inserts: [insert()] }),
    );
    expect(parts.map((part) => part.role)).toEqual(["Fragment 1"]);
  });
});

describe("restrictionReadiness", () => {
  it("is ready exactly when the model published a payload", () => {
    expect(
      restrictionReadiness(
        analysis({
          payload: {
            name: "cloned",
            residues: "AT",
            topology: "circular",
          } as unknown as CloningLigationAnalysis["payload"],
        }),
      ),
    ).toBe("ready");
  });

  it("treats an incomplete plan as pending, keeping its own message", () => {
    expect(
      restrictionReadiness(
        analysis({
          refusal: { code: "cloning.ligation.cut-count", message: "Select exactly two cuts" },
        }),
      ),
    ).toBe("pending");
    expect(
      restrictionReadiness(
        analysis({
          refusal: { code: "cloning.ligation.no-inserts", message: "Add at least one insert" },
        }),
      ),
    ).toBe("pending");
  });

  it("keeps a science refusal as refused and never promotes an unknown code", () => {
    expect(
      restrictionReadiness(
        analysis({
          refusal: {
            code: "science.ligation.incompatible-ends",
            message: "The prepared ends do not join",
          },
        }),
      ),
    ).toBe("refused");
    expect(
      restrictionReadiness(
        analysis({ refusal: { code: "cloning.ligation.no-vector", message: "No vector" } }),
      ),
    ).toBe("refused");
    expect(restrictionReadiness(analysis())).toBe("pending");
  });
});

describe("preparedDnaFacts", () => {
  it("names the kept vector arc and the single resolved insert with their published lengths", () => {
    expect(
      preparedDnaFacts(
        analysis({
          vector: {
            name: "pVector",
            length: 5120,
            cutsLabel: "EcoRI/BamHI",
            leftEndLabel: "5' AATT",
            rightEndLabel: "5' GATC",
          },
          inserts: [insert({ length: 720 })],
        }),
      ),
    ).toEqual([
      { key: "backbone", label: "Retained backbone", value: "5,120 bp" },
      { key: "insert-1", label: "Insert", value: "720 bp" },
    ]);
  });

  it("numbers several inserts in the model's declared order", () => {
    const rows = preparedDnaFacts(
      analysis({
        vector: {
          name: "pVector",
          length: 5120,
          cutsLabel: "EcoRI/BamHI",
          leftEndLabel: "5' AATT",
          rightEndLabel: "5' GATC",
        },
        inserts: [insert({ rowId: "a", length: 260 }), insert({ rowId: "b", length: 764 })],
      }),
    );
    expect(rows.map((row) => [row.label, row.value])).toEqual([
      ["Retained backbone", "5,120 bp"],
      ["Insert 1", "260 bp"],
      ["Insert 2", "764 bp"],
    ]);
  });

  it("claims no preparation before the vector resolves", () => {
    expect(preparedDnaFacts(analysis({ inserts: [insert()] }))).toEqual([]);
  });
});

describe("junctionFacts", () => {
  it("lists the internal join and the circular closing join from the published ends", () => {
    expect(
      junctionFacts(
        analysis({
          junctionEnds: [
            {
              leftEnd: { kind: "5'", sequence: "AATT" },
              rightEnd: { kind: "5'", sequence: "AATT" },
              closing: false,
              offset: 2665,
            },
            {
              leftEnd: { kind: "5'", sequence: "AATT" },
              rightEnd: { kind: "5'", sequence: "AATT" },
              closing: true,
              offset: null,
            },
          ],
        }),
      ),
    ).toEqual([
      {
        key: "junction-0",
        label: "J1",
        position: 2665,
        closing: false,
        leftEnd: "5' AATT",
        rightEnd: "5' AATT",
      },
      {
        key: "junction-1",
        label: "J2",
        position: null,
        closing: true,
        leftEnd: "5' AATT",
        rightEnd: "5' AATT",
      },
    ]);
  });

  it("names blunt ends as blunt and claims no join for a refused plan", () => {
    expect(
      junctionFacts(
        analysis({
          junctionEnds: [
            {
              leftEnd: { kind: "blunt", sequence: "" },
              rightEnd: { kind: "blunt", sequence: "" },
              closing: false,
              offset: 100,
            },
          ],
        }),
      )[0],
    ).toMatchObject({ label: "J1", position: 100, leftEnd: "blunt", rightEnd: "blunt" });
    expect(junctionFacts(analysis())).toEqual([]);
  });
});

describe("junctionPositionLabel", () => {
  it("labels the closing join from the published boolean, not an absent offset", () => {
    const facts = junctionFacts(
      analysis({
        junctionEnds: [
          {
            leftEnd: { kind: "5'", sequence: "AATT" },
            rightEnd: { kind: "5'", sequence: "AATT" },
            closing: false,
            offset: 2665,
          },
          {
            leftEnd: { kind: "5'", sequence: "AATT" },
            rightEnd: { kind: "5'", sequence: "AATT" },
            closing: true,
            offset: null,
          },
        ],
      }),
    );
    const [closed, open] = facts;
    expect(closed).toBeDefined();
    expect(open).toBeDefined();
    if (closed === undefined || open === undefined) return;
    expect(junctionPositionLabel(closed)).toBe("at 2,666 (offset 2,665)");
    expect(junctionPositionLabel(open)).toBe("at 1 (circular closing join)");
  });

  it("never calls a non-closing join with no offset a closure", () => {
    expect(
      junctionPositionLabel({
        key: "junction-0",
        label: "J1",
        position: null,
        closing: false,
        leftEnd: "5' AATT",
        rightEnd: "5' AATT",
      }),
    ).toBe("position not published");
  });
});
