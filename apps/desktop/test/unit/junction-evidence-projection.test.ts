import { describe, expect, it } from "vitest";

import type { DnaEnd, LigationJunctionMetadata } from "@slapgene/science";

import type {
  JunctionEvidenceProjection,
  ResolvedJunction,
} from "../../src/renderer/src/assembly-contracts";
import { projectGibsonJunctionEvidence } from "../../src/renderer/src/assembly-workspace-model";
import {
  projectCloningLigationJunctionEvidence,
  type CloningLigationAnalysis,
  type ResolvedInsert,
} from "../../src/renderer/src/cloning-ligation-model";
import { assertDefined } from "./helpers/assertions";

/**
 * CU06/VF06D read-only facade over already published junction results.
 *
 * Every expected value here is a literal identity/offset carried through from
 * the input fixture; nothing calls a solver, digest or ligation to derive an
 * expectation. The Gibson fixtures are literal `ResolvedJunction` facts and the
 * restriction fixtures are literal `CloningLigationAnalysis` junction metadata,
 * so the test pins the projection's identity, the separation of the true overlap
 * interval from the fusion coordinate, the carried physical ends, and the
 * explicit-unavailable / unknown behaviour without inventing chemistry. The
 * producer sees only resolved match facts, so direct/PCR preparation methods do
 * not apply at this layer.
 */

const BLUNT: DnaEnd = { kind: "blunt", sequence: "" };
const FIVE_AATT: DnaEnd = { kind: "5'", sequence: "AATT" };
const FIVE_GATC: DnaEnd = { kind: "5'", sequence: "GATC" };
const THREE_GATC: DnaEnd = { kind: "3'", sequence: "GATC" };

/** A literal resolved Gibson junction; only the fields under test vary. */
function gibsonJunction(overrides: Partial<ResolvedJunction> = {}): ResolvedJunction {
  return {
    index: 0,
    left: {
      occurrenceId: "vector-occurrence",
      preparedStart: 0,
      preparedEnd: 8,
      wraps: false,
      orientation: "+",
    },
    right: {
      occurrenceId: "insert-occurrence",
      preparedStart: 8,
      preparedEnd: 16,
      wraps: false,
      orientation: "+",
    },
    leftName: "pUC19",
    rightName: "insert",
    closure: false,
    homology: { sequence: "ACGTACGT", length: 8 },
    overlapTm: { kind: "model", celsius: 61.5, model: "fixture-model" },
    product: { start: 92, end: 100, wraps: false },
    cautions: [],
    ...overrides,
  };
}

/** A literal prepared-end join of a successful ligation; only the fields under test vary. */
function ligationJoin(overrides: Partial<LigationJunctionMetadata> = {}): LigationJunctionMetadata {
  return {
    leftEnd: FIVE_AATT,
    rightEnd: FIVE_AATT,
    closing: false,
    offset: 2665,
    ...overrides,
  };
}

/** One declared restriction insert; only the identity fields under test vary. */
function ligationInsert(overrides: Partial<ResolvedInsert> = {}): ResolvedInsert {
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

/** A literal restriction analysis carrying only the fields the projection reads. */
function ligationAnalysis(
  junctionEnds: readonly LigationJunctionMetadata[],
  overrides: Partial<CloningLigationAnalysis> = {},
): CloningLigationAnalysis {
  return {
    mode: "insert-fragment",
    cuts: [],
    vector: {
      name: "pVector",
      length: 5120,
      cutsLabel: "EcoRI 1 + BamHI 41",
      leftEndLabel: "5' AATT",
      rightEndLabel: "5' GATC",
    },
    inserts: [ligationInsert()],
    product: { residues: "", length: 0, topology: "circular" },
    // The published offsets are exactly the internal joins' measured offsets.
    junctions: junctionEnds
      .map((join) => join.offset)
      .filter((offset): offset is number => {
        return offset !== null;
      }),
    junctionEnds,
    payload: null,
    name: null,
    history: null,
    features: null,
    refusal: null,
    ...overrides,
  };
}

describe("projectGibsonJunctionEvidence", () => {
  it("carries the true overlap interval and the fusion coordinate as distinct facts", () => {
    const junction = gibsonJunction({
      index: 1,
      closure: false,
      homology: { sequence: "GGTGCCGG", length: 8 },
      product: { start: 92, end: 100, wraps: false },
    });
    const [projected] = projectGibsonJunctionEvidence({
      candidateKey: "candidate-circular",
      junctions: [junction],
    });
    const first = assertDefined(projected, "projected junction");
    expect(first.candidateKey).toBe("candidate-circular");
    expect(first.junctionKey).toBe("junction-1");
    expect(first.status).toBe("resolved");
    expect(first.compatible).toBe(true);
    // The shared interval is the real retained homology window, by identity.
    if (first.evidence.kind !== "homology") throw new Error("expected homology evidence");
    expect(first.evidence.sequence).toBe("GGTGCCGG");
    expect(first.evidence.length).toBe(8);
    expect(first.evidence.interval).toEqual({ start: 92, end: 100, wraps: false });
    // The fusion boundary is the separate Product-tab coordinate: the end of the
    // retained run for an internal join, distinct from the interval's start.
    expect(first.fusionBoundary).toBe(100);
    expect(first.fusionBoundary).not.toBe(first.evidence.interval?.start);
    expect(first.closure).toBe(false);
    expect(first.wraps).toBe(false);
  });

  it("publishes the two oriented terminal sides from an asymmetric science match", () => {
    const junction = gibsonJunction({
      left: {
        occurrenceId: "occ-vector",
        preparedStart: 54,
        preparedEnd: 62,
        wraps: false,
        orientation: "+",
      },
      right: {
        occurrenceId: "occ-insert",
        preparedStart: 7,
        preparedEnd: 15,
        wraps: false,
        orientation: "-",
      },
      leftName: "pVector",
      rightName: "Insert A",
      // Non-palindromic and not equal to any primer tail fixture.
      homology: { sequence: "GGTGCCGG", length: 8 },
      product: { start: 54, end: 62, wraps: false },
    });
    const [projected] = projectGibsonJunctionEvidence({
      candidateKey: "candidate-asymmetric",
      junctions: [junction],
    });
    const first = assertDefined(projected, "asymmetric junction");
    expect(first.compatible).toBe(true);
    expect(first.terminalSides).toEqual([
      {
        occurrenceId: "occ-vector",
        partName: "pVector",
        junctionSide: "left",
        partEnd: "right",
        orientation: "+",
        sequence: "GGTGCCGG",
        physicalEnd: null,
        preparedStart: 54,
        preparedEnd: 62,
        wraps: false,
      },
      {
        occurrenceId: "occ-insert",
        partName: "Insert A",
        junctionSide: "right",
        partEnd: "left",
        orientation: "-",
        sequence: "GGTGCCGG",
        physicalEnd: null,
        preparedStart: 7,
        preparedEnd: 15,
        wraps: false,
      },
    ]);
    expect(Object.keys(first.terminalSides[0] ?? {}).sort()).toEqual([
      "junctionSide",
      "occurrenceId",
      "orientation",
      "partEnd",
      "partName",
      "physicalEnd",
      "preparedEnd",
      "preparedStart",
      "sequence",
      "wraps",
    ]);
  });

  it("places the fusion boundary at the origin for a circular closing join", () => {
    const junction = gibsonJunction({
      index: 2,
      closure: true,
      product: { start: 0, end: 8, wraps: true },
    });
    const [projected] = projectGibsonJunctionEvidence({
      candidateKey: "c",
      junctions: [junction],
    });
    const closing = assertDefined(projected, "closing junction");
    expect(closing.fusionBoundary).toBe(0);
    expect(closing.closure).toBe(true);
    expect(closing.wraps).toBe(true);
    expect(closing.compatible).toBe(true);
    if (closing.evidence.kind !== "homology") throw new Error("expected homology evidence");
    expect(closing.evidence.interval).toEqual({ start: 0, end: 8, wraps: true });
  });

  it("carries the tagged overlap Tm and the prepared spans with orientation by identity", () => {
    const junction = gibsonJunction();
    const [projected] = projectGibsonJunctionEvidence({ candidateKey: "c", junctions: [junction] });
    const first = assertDefined(projected, "junction");
    // The Tm is carried as published, never recomputed.
    expect(first.overlapTm).toEqual({ kind: "model", celsius: 61.5, model: "fixture-model" });
    // The oriented prepared spans are carried by identity.
    expect(first.sides).toEqual([
      {
        occurrenceId: "vector-occurrence",
        preparedStart: 0,
        preparedEnd: 8,
        wraps: false,
        orientation: "+",
      },
      {
        occurrenceId: "insert-occurrence",
        preparedStart: 8,
        preparedEnd: 16,
        wraps: false,
        orientation: "+",
      },
    ]);
  });

  it("reports an unplaced junction with null coordinate and interval, never 0", () => {
    const junction = gibsonJunction({ index: 0, closure: false, product: null });
    const [projected] = projectGibsonJunctionEvidence({
      candidateKey: "candidate-linear",
      junctions: [junction],
    });
    const unplaced = assertDefined(projected, "unplaced junction");
    // Unplaced is null, not the origin 0, and not a guessed coordinate.
    expect(unplaced.fusionBoundary).toBeNull();
    expect(unplaced.wraps).toBeNull();
    if (unplaced.evidence.kind !== "homology") throw new Error("expected homology evidence");
    expect(unplaced.evidence.interval).toBeNull();
    // Still a resolved authoritative match; only the placement is absent.
    expect(unplaced.status).toBe("resolved");
    expect(unplaced.compatible).toBe(true);
    expect(unplaced.closure).toBe(false);
    // The oriented prepared intervals are still carried from the science sides.
    expect(unplaced.terminalSides).toEqual([
      {
        occurrenceId: "vector-occurrence",
        partName: "pUC19",
        junctionSide: "left",
        partEnd: "right",
        orientation: "+",
        sequence: "ACGTACGT",
        physicalEnd: null,
        preparedStart: 0,
        preparedEnd: 8,
        wraps: false,
      },
      {
        occurrenceId: "insert-occurrence",
        partName: "insert",
        junctionSide: "right",
        partEnd: "left",
        orientation: "+",
        sequence: "ACGTACGT",
        physicalEnd: null,
        preparedStart: 8,
        preparedEnd: 16,
        wraps: false,
      },
    ]);
  });

  it("carries a short circular origin-wrapping interval and wrapping side unchanged", () => {
    const junction = gibsonJunction({
      index: 1,
      closure: true,
      left: {
        occurrenceId: "ring-last",
        preparedStart: 36,
        preparedEnd: 2,
        wraps: true,
        orientation: "+",
      },
      right: {
        occurrenceId: "ring-first",
        preparedStart: 0,
        preparedEnd: 4,
        wraps: false,
        orientation: "-",
      },
      leftName: "Ring",
      rightName: "Ring insert",
      homology: { sequence: "TTGC", length: 4 },
      product: { start: 36, end: 2, wraps: true },
    });
    const [projected] = projectGibsonJunctionEvidence({
      candidateKey: "short-ring",
      junctions: [junction],
    });
    const closing = assertDefined(projected, "short ring closing junction");
    expect(closing.wraps).toBe(true);
    expect(closing.fusionBoundary).toBe(0);
    if (closing.evidence.kind !== "homology") throw new Error("expected homology evidence");
    expect(closing.evidence.interval).toEqual({ start: 36, end: 2, wraps: true });
    expect(
      closing.terminalSides.map((side) => [side.preparedStart, side.preparedEnd, side.wraps]),
    ).toEqual([
      [36, 2, true],
      [0, 4, false],
    ]);
  });

  it("keeps duplicate part names distinct by occurrence and scopes identity to the candidate", () => {
    const junction = gibsonJunction({
      left: {
        occurrenceId: "copy-a",
        preparedStart: 0,
        preparedEnd: 8,
        wraps: false,
        orientation: "+",
      },
      right: {
        occurrenceId: "copy-b",
        preparedStart: 0,
        preparedEnd: 8,
        wraps: false,
        orientation: "+",
      },
      leftName: "Insert",
      rightName: "Insert",
    });
    const firstCandidate = projectGibsonJunctionEvidence({
      candidateKey: "candidate-a",
      junctions: [junction],
    });
    const secondCandidate = projectGibsonJunctionEvidence({
      candidateKey: "candidate-b",
      junctions: [junction],
    });
    const first = assertDefined(firstCandidate[0], "first candidate junction");
    const second = assertDefined(secondCandidate[0], "second candidate junction");
    expect(first.junctionKey).toBe("junction-0");
    expect(second.junctionKey).toBe("junction-0");
    expect(first.candidateKey).toBe("candidate-a");
    expect(second.candidateKey).toBe("candidate-b");
    expect(first.terminalSides.map((side) => side.partName)).toEqual(["Insert", "Insert"]);
    expect(first.terminalSides.map((side) => side.occurrenceId)).toEqual(["copy-a", "copy-b"]);
    expect(second.terminalSides).toEqual(first.terminalSides);
  });

  it("projects no junctions when the science published none", () => {
    expect(projectGibsonJunctionEvidence({ candidateKey: "c", junctions: [] })).toEqual([]);
  });
});

describe("projectCloningLigationJunctionEvidence", () => {
  it("carries prepared ends and declared part identities at the measured offsets", () => {
    const inserts = [
      ligationInsert({ rowId: "insert-1", documentName: "pFirst", orientation: "forward" }),
      ligationInsert({ rowId: "insert-2", documentName: "pSecond", orientation: "reverse" }),
      ligationInsert({ rowId: "insert-3", documentName: "pThird", orientation: "forward" }),
      ligationInsert({ rowId: "insert-4", documentName: "pFourth", orientation: "reverse" }),
    ];
    const analysis = ligationAnalysis(
      [
        ligationJoin({
          offset: 2665,
          leftEnd: FIVE_AATT,
          rightEnd: FIVE_AATT,
        }),
        ligationJoin({
          offset: 3900,
          leftEnd: THREE_GATC,
          rightEnd: THREE_GATC,
        }),
        ligationJoin({
          offset: 4200,
          leftEnd: BLUNT,
          rightEnd: BLUNT,
        }),
      ],
      {
        mode: "linear-ligation",
        vector: null,
        inserts,
        product: { residues: "", length: 0, topology: "linear" },
      },
    );
    const projected = projectCloningLigationJunctionEvidence({
      candidateKey: "candidate-restriction",
      analysis,
    });
    expect(projected).toHaveLength(3);
    const first = assertDefined(projected[0], "first junction");
    const second = assertDefined(projected[1], "second junction");
    const third = assertDefined(projected[2], "third junction");
    expect(first.candidateKey).toBe("candidate-restriction");
    expect(first.junctionKey).toBe("junction-0");
    expect(second.junctionKey).toBe("junction-1");
    expect(third.junctionKey).toBe("junction-2");
    // The measured offset is the known fusion position.
    expect(first.fusionBoundary).toBe(2665);
    expect(second.fusionBoundary).toBe(3900);
    expect(third.fusionBoundary).toBe(4200);
    // An internal join is authoritatively not the closing join.
    expect(first.closure).toBe(false);
    expect(second.closure).toBe(false);
    expect(third.closure).toBe(false);
    expect(first.compatible).toBe(true);
    expect(second.compatible).toBe(true);
    expect(third.compatible).toBe(true);
    // The evidence is the prepared ends the science already joined, by identity.
    expect(first.evidence).toEqual({
      kind: "physical-ends",
      left: FIVE_AATT,
      right: FIVE_AATT,
    });
    expect(second.evidence).toEqual({
      kind: "physical-ends",
      left: THREE_GATC,
      right: THREE_GATC,
    });
    expect(third.evidence).toEqual({ kind: "physical-ends", left: BLUNT, right: BLUNT });
    expect(first.terminalSides).toEqual([
      {
        occurrenceId: "insert-1",
        partName: "pFirst",
        junctionSide: "left",
        partEnd: "right",
        orientation: "+",
        sequence: "AATT",
        physicalEnd: FIVE_AATT,
        preparedStart: null,
        preparedEnd: null,
        wraps: null,
      },
      {
        occurrenceId: "insert-2",
        partName: "pSecond",
        junctionSide: "right",
        partEnd: "left",
        orientation: "-",
        sequence: "AATT",
        physicalEnd: FIVE_AATT,
        preparedStart: null,
        preparedEnd: null,
        wraps: null,
      },
    ]);
    expect(second.terminalSides).toEqual([
      {
        occurrenceId: "insert-2",
        partName: "pSecond",
        junctionSide: "left",
        partEnd: "right",
        orientation: "-",
        sequence: "GATC",
        physicalEnd: THREE_GATC,
        preparedStart: null,
        preparedEnd: null,
        wraps: null,
      },
      {
        occurrenceId: "insert-3",
        partName: "pThird",
        junctionSide: "right",
        partEnd: "left",
        orientation: "+",
        sequence: "GATC",
        physicalEnd: THREE_GATC,
        preparedStart: null,
        preparedEnd: null,
        wraps: null,
      },
    ]);
    expect(third.terminalSides).toEqual([
      {
        occurrenceId: "insert-3",
        partName: "pThird",
        junctionSide: "left",
        partEnd: "right",
        orientation: "+",
        sequence: "",
        physicalEnd: BLUNT,
        preparedStart: null,
        preparedEnd: null,
        wraps: null,
      },
      {
        occurrenceId: "insert-4",
        partName: "pFourth",
        junctionSide: "right",
        partEnd: "left",
        orientation: "-",
        sequence: "",
        physicalEnd: BLUNT,
        preparedStart: null,
        preparedEnd: null,
        wraps: null,
      },
    ]);
    // A physical-ends source publishes no shared interval, so wrap stays unknown.
    expect(first.wraps).toBeNull();
    // The status is resolved: this junction now carries authoritative evidence.
    expect(first.status).toBe("resolved");
    expect(second.status).toBe("resolved");
    expect(third.status).toBe("resolved");
  });

  it("reports the explicit circular closing join and its wrapped part order", () => {
    const analysis = ligationAnalysis(
      [
        ligationJoin({ offset: 2665, leftEnd: FIVE_GATC, rightEnd: FIVE_GATC }),
        ligationJoin({
          offset: null,
          closing: true,
          leftEnd: THREE_GATC,
          rightEnd: THREE_GATC,
        }),
      ],
      {
        inserts: [
          ligationInsert({ rowId: "insert-a", documentName: "pInsert", orientation: "reverse" }),
        ],
      },
    );
    const projected = projectCloningLigationJunctionEvidence({ candidateKey: "c", analysis });
    expect(projected).toHaveLength(2);
    const internal = assertDefined(projected[0], "internal junction");
    const closing = assertDefined(projected[1], "closing junction");
    // The internal join is vector -> insert.
    expect(internal.terminalSides.map((side) => [side.partName, side.occurrenceId])).toEqual([
      ["pVector", "vector"],
      ["pInsert", "insert-a"],
    ]);
    expect(internal.terminalSides.map((side) => side.orientation)).toEqual([null, "-"]);
    // The closing join wraps from the last insert back to the first part, the
    // vector, with right/left fragment ends and the validated physical ends.
    expect(closing.closure).toBe(true);
    expect(closing.fusionBoundary).toBeNull();
    expect(closing.compatible).toBe(true);
    expect(closing.terminalSides).toEqual([
      {
        occurrenceId: "insert-a",
        partName: "pInsert",
        junctionSide: "left",
        partEnd: "right",
        orientation: "-",
        sequence: "GATC",
        physicalEnd: THREE_GATC,
        preparedStart: null,
        preparedEnd: null,
        wraps: null,
      },
      {
        occurrenceId: "vector",
        partName: "pVector",
        junctionSide: "right",
        partEnd: "left",
        orientation: null,
        sequence: "GATC",
        physicalEnd: THREE_GATC,
        preparedStart: null,
        preparedEnd: null,
        wraps: null,
      },
    ]);
    expect(closing.evidence.kind).toBe("physical-ends");
  });

  it("keeps duplicate part names distinct by their declared occurrence identity", () => {
    const analysis = ligationAnalysis(
      [ligationJoin({ offset: 100, leftEnd: FIVE_AATT, rightEnd: FIVE_AATT })],
      {
        mode: "linear-ligation",
        vector: null,
        inserts: [
          ligationInsert({ rowId: "row-a", documentName: "pDuplicate" }),
          ligationInsert({ rowId: "row-b", documentName: "pDuplicate", orientation: "reverse" }),
        ],
        product: { residues: "", length: 0, topology: "linear" },
      },
    );
    const [projected] = projectCloningLigationJunctionEvidence({
      candidateKey: "duplicate-names",
      analysis,
    });
    const junction = assertDefined(projected, "duplicate-name junction");
    expect(junction.terminalSides.map((side) => side.partName)).toEqual([
      "pDuplicate",
      "pDuplicate",
    ]);
    expect(junction.terminalSides.map((side) => side.occurrenceId)).toEqual(["row-a", "row-b"]);
    expect(junction.terminalSides.map((side) => side.orientation)).toEqual(["+", "-"]);
  });

  it("leaves overlap Tm unavailable and publishes no prepared sides", () => {
    const analysis = ligationAnalysis([ligationJoin({ offset: 2665 })], {
      mode: "linear-ligation",
      vector: null,
      inserts: [
        ligationInsert({ rowId: "left-insert", documentName: "pLeft" }),
        ligationInsert({ rowId: "right-insert", documentName: "pRight" }),
      ],
      product: { residues: "", length: 0, topology: "linear" },
    });
    const projected = projectCloningLigationJunctionEvidence({ candidateKey: "c", analysis });
    const junction = assertDefined(projected[0], "junction");
    // The Tm is unavailable, never recomputed.
    expect(junction.overlapTm.kind).toBe("unavailable");
    // Nothing is inferred: no homology, no oriented prepared sides.
    expect(junction.evidence.kind).not.toBe("homology");
    expect(junction.sides).toEqual([]);
    expect(junction.terminalSides).toHaveLength(2);
  });

  it("refuses stale offsets when the analysis has no product or is refused", () => {
    const noProduct = ligationAnalysis([ligationJoin({ offset: 2665 })], { product: null });
    expect(
      projectCloningLigationJunctionEvidence({ candidateKey: "c", analysis: noProduct }),
    ).toEqual([]);
    const refused = ligationAnalysis([ligationJoin({ offset: 2665 })], {
      product: null,
      refusal: { code: "science.ligation.incompatible-ends", message: "not cohesive" },
    });
    expect(
      projectCloningLigationJunctionEvidence({ candidateKey: "c", analysis: refused }),
    ).toEqual([]);
  });
});

describe("JunctionEvidenceProjection contract", () => {
  it("keeps fusion boundary nullable and never fabricates a coordinate", () => {
    const projections: readonly JunctionEvidenceProjection[] = [
      ...projectGibsonJunctionEvidence({
        candidateKey: "g",
        junctions: [gibsonJunction(), gibsonJunction({ index: 1, product: null })],
      }),
      ...projectCloningLigationJunctionEvidence({
        candidateKey: "r",
        analysis: ligationAnalysis([
          ligationJoin({ offset: 100 }),
          ligationJoin({ offset: null, closing: true }),
        ]),
      }),
    ];
    expect(projections).toHaveLength(4);
    for (const projection of projections) {
      // fusionBoundary is a coordinate or null; it is never fabricated.
      expect(
        projection.fusionBoundary === null || typeof projection.fusionBoundary === "number",
      ).toBe(true);
      // Every projected join is a resolved science verdict with two sides.
      expect(projection.compatible).toBe(true);
      expect(projection.terminalSides).toHaveLength(2);
      // An unavailable junction never carries a derived homology sequence.
      if (projection.evidence.kind === "unavailable") {
        expect(projection.status).toBe("unavailable");
      }
    }
    // The restriction closing join reports closure with a null boundary.
    const closing = assertDefined(projections[3], "closing projection");
    expect(closing.closure).toBe(true);
    expect(closing.fusionBoundary).toBeNull();
    // The restriction internal join is authoritatively not a closing join.
    const internal = assertDefined(projections[2], "internal projection");
    expect(internal.closure).toBe(false);
  });

  it("keeps a pending or unavailable projection without terminal sides or compatibility", () => {
    const pending: JunctionEvidenceProjection = {
      candidateKey: "pending-candidate",
      junctionKey: "junction-0",
      status: "pending",
      fusionBoundary: null,
      closure: null,
      wraps: null,
      evidence: { kind: "unavailable", reason: "the join has no science result yet" },
      overlapTm: { kind: "unavailable", reason: "no science result" },
      sides: [],
      terminalSides: [],
      compatible: null,
    };
    // No producer authority means no fabricated side (and certainly not one at
    // position zero) and no inferred compatibility verdict.
    expect(pending.terminalSides).toEqual([]);
    expect(pending.compatible).toBeNull();
  });
});
