import { describe, expect, it } from "vitest";
import type { DnaEnd } from "@slapgene/science";

import type { PhysicalCloningCandidate } from "../../src/renderer/src/physical-cloning-model";
import {
  physicalCloningJunctionViews,
  physicalCloningSchematicView,
} from "../../src/renderer/src/physical-cloning-projection";

const THREE_T: DnaEnd = { kind: "3'", sequence: "T" };
const THREE_A: DnaEnd = { kind: "3'", sequence: "A" };
const BLUNT: DnaEnd = { kind: "blunt", sequence: "" };

function candidate(overrides: Partial<PhysicalCloningCandidate> = {}): PhysicalCloningCandidate {
  return {
    index: 0,
    orientation: 1,
    orientationLabel: "forward",
    residues: "AACCGGTTAGCTGATTACAGTA",
    length: 22,
    topology: "circular",
    circular: true,
    composition: [
      { fragment: 0, orientation: 1 },
      { fragment: 1, orientation: 1 },
    ],
    junctions: [
      {
        index: 0,
        position: 12,
        closing: false,
        leftFragment: 0,
        rightFragment: 1,
        leftEnd: THREE_T,
        rightEnd: THREE_A,
      },
      {
        index: 1,
        position: 0,
        closing: true,
        leftFragment: 1,
        rightFragment: 0,
        leftEnd: THREE_A,
        rightEnd: THREE_T,
      },
    ],
    ...overrides,
  };
}

function names() {
  return {
    vectorName: "pVector",
    insertName: "Insert A",
    vectorDocumentId: "doc-vector",
    insertDocumentId: "doc-insert",
  };
}

describe("physical-end junction evidence projection", () => {
  it("carries the actual physical ends, closure and offsets with no homology or Tm", () => {
    const projection = physicalCloningJunctionViews({
      candidateKey: "candidate-key",
      candidate: candidate(),
      ...names(),
    }).map((view) => view.evidence);
    expect(projection).toHaveLength(2);
    const insertion = projection[0];
    expect(insertion).toMatchObject({
      candidateKey: "candidate-key",
      junctionKey: "junction-0",
      status: "resolved",
      fusionBoundary: 12,
      closure: false,
      wraps: null,
      compatible: true,
      evidence: { kind: "physical-ends", left: THREE_T, right: THREE_A },
      overlapTm: {
        kind: "unavailable",
        reason: "No overlap Tm is published for physical-end ligation joins.",
      },
      sides: [],
    });
    expect(insertion?.terminalSides).toEqual([
      {
        occurrenceId: "vector:doc-vector",
        partName: "pVector",
        junctionSide: "left",
        partEnd: "right",
        orientation: "+",
        sequence: "T",
        physicalEnd: THREE_T,
        preparedStart: null,
        preparedEnd: null,
        wraps: null,
      },
      {
        occurrenceId: "insert:doc-insert",
        partName: "Insert A",
        junctionSide: "right",
        partEnd: "left",
        orientation: "+",
        sequence: "A",
        physicalEnd: THREE_A,
        preparedStart: null,
        preparedEnd: null,
        wraps: null,
      },
    ]);
    const closing = projection[1];
    expect(closing).toMatchObject({
      junctionKey: "junction-1",
      fusionBoundary: 0,
      closure: true,
      evidence: { kind: "physical-ends", left: THREE_A, right: THREE_T },
    });
    expect(JSON.stringify(projection)).not.toContain('"homology"');
    expect(JSON.stringify(projection)).not.toContain('"celsius"');
  });

  it("uses reverse orientation and swapped physical ends on a reverse insert candidate", () => {
    const projection = physicalCloningJunctionViews({
      candidateKey: "reverse-key",
      candidate: candidate({
        index: 1,
        orientation: -1,
        orientationLabel: "reverse",
        residues: "AACCGGTTAGCTACTGTAATCA",
        composition: [
          { fragment: 0, orientation: 1 },
          { fragment: 1, orientation: -1 },
        ],
        junctions: [
          {
            index: 0,
            position: 12,
            closing: false,
            leftFragment: 0,
            rightFragment: 1,
            leftEnd: THREE_T,
            rightEnd: THREE_A,
          },
          {
            index: 1,
            position: 0,
            closing: true,
            leftFragment: 1,
            rightFragment: 0,
            leftEnd: THREE_A,
            rightEnd: THREE_T,
          },
        ],
      }),
      ...names(),
    }).map((view) => view.evidence);
    expect(projection[0]?.terminalSides[1]).toMatchObject({
      partName: "Insert A (reverse)",
      orientation: "-",
      sequence: "A",
    });
  });

  it("builds junction views with product sequence context and actual end labels", () => {
    const views = physicalCloningJunctionViews({
      candidateKey: "candidate-key",
      candidate: candidate(),
      ...names(),
    });
    expect(views).toHaveLength(2);
    expect(views[0]).toMatchObject({
      id: "junction-0",
      index: 0,
      position: 12,
      positionLabel: "+12",
      overlapLength: null,
      tmCelsius: null,
      overlap: "",
      leftLabel: "pVector",
      rightLabel: "Insert A",
      windows: [{ start: 0, end: 22 }],
    });
    expect(views[0]?.sequence).toBe("AACCGGTTAGCT|GATTACAGTA");
    expect(views[1]).toMatchObject({
      id: "junction-1",
      position: 0,
      windows: [
        { start: 0, end: 22 },
        { start: 0, end: 22 },
      ],
    });
    expect(views[1]?.sequence).toBe("AACCGGTTAGCTGATTACAGTA|AACCGGTTAGCTGATTACAGTA");
  });

  it("projects the shared ReactionSchematic view with real joins and no Tm copy", () => {
    const view = physicalCloningSchematicView({
      candidate: candidate(),
      vectorName: "pVector",
      insertName: "Insert A",
      vectorLength: 12,
      insertLength: 10,
    });
    expect(view).toMatchObject({
      state: "ready",
      note: null,
      topology: "circular",
      productLength: 22,
    });
    expect(view.contributions).toEqual([
      {
        key: "vector",
        name: "pVector",
        length: 12,
        orientation: "+",
        placement: { start: 0, end: 12 },
      },
      {
        key: "insert",
        name: "Insert A",
        length: 10,
        orientation: "+",
        placement: { start: 12, end: 22 },
      },
    ]);
    expect(view.joins).toEqual([
      {
        key: "junction-0",
        number: 1,
        status: "resolved",
        closure: false,
        afterKey: "vector",
        fusionBoundary: 12,
        detail: "3' T → 3' A",
      },
      {
        key: "junction-1",
        number: 2,
        status: "resolved",
        closure: true,
        afterKey: "insert",
        fusionBoundary: 0,
        detail: "3' A → 3' T",
      },
    ]);
    expect(JSON.stringify(view)).not.toContain("Tm");
  });

  it("marks blunt directional ends and unplaced contributions honestly", () => {
    const directional = candidate({
      orientation: 1,
      orientationLabel: "forward",
      junctions: [
        {
          index: 0,
          position: 0,
          closing: true,
          leftFragment: 1,
          rightFragment: 0,
          leftEnd: BLUNT,
          rightEnd: BLUNT,
        },
        {
          index: 1,
          position: 12,
          closing: false,
          leftFragment: 0,
          rightFragment: 1,
          leftEnd: { kind: "5'", sequence: "GGTG" },
          rightEnd: { kind: "5'", sequence: "CACC" },
        },
      ],
    });
    const view = physicalCloningSchematicView({
      candidate: directional,
      vectorName: "Directional Vector",
      insertName: "Directional Insert",
      vectorLength: 11,
      insertLength: 10,
    });
    expect(view.contributions[0]?.placement).toBeNull();
    expect(view.contributions[1]?.placement).toBeNull();
    expect(view.joins[1]?.detail).toBe("5' GGTG → 5' CACC");
  });
});
