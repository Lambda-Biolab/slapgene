/**
 * GX11 independent oracles: circular donors, physical ends and PCR
 * intermediates (contract §9 rows 1, 2 and 7).
 *
 * Expected residues and coordinates come from
 * `test/fixtures/gibson-gx/oracles.ts`, which imports no production planner.
 * The tests drive the shipped public surfaces; a failure is a behavioral
 * failure of the surface, not a fixture mismatch.
 */
import { describe, expect, it } from "vitest";

import { planGibsonVectorPcr, planInsertPcr } from "@slapgene/science";

import {
  assemblyInputSignature,
  buildAssemblyInputSnapshot,
} from "../../src/renderer/src/assembly-contracts";
import {
  planFragment,
  planVector,
  type FragmentPlanRequest,
  type VectorPlanRequest,
} from "../../src/renderer/src/assembly-wizard-model";
import { circularTerminalRefusal } from "../../src/renderer/src/components/assembly/assembly-refusals";
import {
  CIRCULAR_DONOR_80,
  CIRCULAR_DONOR_ROTATED_23,
  CLOSING_INTENTS,
  GX10_EXPECTED,
  INSERT_FORWARD_TAIL_20,
  INSERT_PCR_TEMPLATE,
  INSERT_REVERSE_TAIL_20,
  REVERSE_WRAPPED_PRODUCT_80,
  VECTOR_PCR_JUNCTION,
  VECTOR_PCR_TEMPLATE,
  VECTOR_RETAINED_300,
  WRAPPED_REGION_40,
  fixtureConflicts,
} from "../fixtures/gibson-gx/oracles";

function donorRequest(
  residues: string,
  overrides: Partial<VectorPlanRequest> = {},
): VectorPlanRequest {
  return {
    source: {
      documentId: `donor-${residues.slice(0, 6)}`,
      name: "intact circular donor",
      residues,
      topology: "circular",
    },
    region: "selection",
    selection: { kind: "range", start: 9, end: 41 },
    position: null,
    linearise: false,
    orientation: "+",
    ...overrides,
  };
}

describe("GX11 fixture arithmetic (preparation)", () => {
  it("has no self-contradictory derived values", () => {
    expect(fixtureConflicts()).toEqual([]);
  });
});

describe("GX1: intact circular donor is preparation-needed under both rotations and intents", () => {
  for (const [rotationName, residues] of [
    ["origin at base 1", CIRCULAR_DONOR_80],
    ["origin at base 24", CIRCULAR_DONOR_ROTATED_23],
  ] as const) {
    for (const intent of CLOSING_INTENTS) {
      it(`${rotationName}, ${intent} intent: no prepared linear ends may be implied`, () => {
        // ARRANGE: an intact circle with an internal design range and no
        // declared preparation. Both output intents must reach the same gate.
        const request = donorRequest(residues, {
          region: "whole",
          selection: null,
          linearise: intent === "linear",
        });

        // ACT
        const outcome = planVector(request);

        // ASSERT: a rotation (or a typed range) is not a physical opening.
        // A linear output intent must be refused by name; keeping the whole
        // source circular is allowed but may never publish prepared ends.
        if (intent === "linear") {
          expect(outcome.ok, `${rotationName}: a circle cannot be opened by an intent flag`).toBe(
            false,
          );
          if (!outcome.ok) {
            expect(outcome.code).toMatch(/circular|prepar/u);
            expect(outcome.message).toMatch(/prepare|PCR|restrict/u);
          }
          return;
        }
        expect(outcome.ok, `${rotationName}: a whole circular source stays a valid source`).toBe(
          true,
        );
        if (outcome.ok) {
          expect(outcome.part.topology).toBe("circular");
          expect(outcome.part.physicalEnds ?? "none").toBe("none");
        }
      });
    }
  }

  it("treats both origin rotations identically", () => {
    const first = planVector(donorRequest(CIRCULAR_DONOR_80, { region: "whole", selection: null }));
    const second = planVector(
      donorRequest(CIRCULAR_DONOR_ROTATED_23, { region: "whole", selection: null }),
    );
    expect(first.ok).toBe(second.ok);
    if (!first.ok && !second.ok) {
      expect(first.code).toBe(second.code);
    }
  });
});

describe("GX2: a typed source range alone supplies no physical ends", () => {
  it("refuses an internal arc selected on a circular source", () => {
    const outcome = planVector(donorRequest(CIRCULAR_DONOR_80));
    expect(outcome.ok, "a selection gesture must not be published as a cut fragment").toBe(false);
    if (!outcome.ok) {
      expect(outcome.message).toMatch(/prepare|PCR|restrict/u);
    }
  });

  it("refuses a typed interval on a linear source as a physical fragment", () => {
    const outcome = circularTerminalRefusal({
      rows: [
        {
          rowKey: "linear-1",
          name: "linear source selection",
          sourceMode: "direct",
        } as never,
      ],
      planned: [
        {
          plan: {
            part: {
              topology: "linear",
              sourceTopology: "linear",
              physicalEnds: "design-region",
            },
          },
        },
      ],
      circularOnly: false,
    });
    expect(outcome).not.toBeNull();
    if (outcome !== null) {
      expect(outcome.code).toBe("assembly.wizard.preparation-required");
      expect(outcome.message).toMatch(/PCR|prepare|declare/u);
    }
  });

  it("keeps a PCR template row blocked until an amplicon is supplied", () => {
    const request: FragmentPlanRequest = {
      rowKey: "insert-1",
      name: "insert",
      source: {
        documentId: "insert-source",
        name: "insert source",
        residues: "ACGT".repeat(30),
        topology: "linear",
      },
      pasted: null,
      region: "selection",
      selection: { kind: "range", start: 0, end: 39 },
      orientation: "+",
      sourceMode: "template",
      amplicon: null,
    };
    const outcome = planFragment(request);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.code).toBe("assembly.wizard.primers-required");
  });

  it("already refuses an explicit direct use of a circular source by name", () => {
    const outcome = planVector(
      donorRequest(CIRCULAR_DONOR_80, {
        region: "whole",
        selection: null,
        linearization: "direct",
      }),
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.code).toBe("assembly.wizard.direct-requires-linear");
  });
});

describe("GX10: PCR intermediates and save/reopen carry exact facts", () => {
  it("plans whole-vector PCR at the named junction with a wrapped footprint", () => {
    const outcome = planGibsonVectorPcr({
      template: { residues: VECTOR_PCR_TEMPLATE, topology: "circular" },
      retained: VECTOR_RETAINED_300,
      removed: null,
      junction: VECTOR_PCR_JUNCTION,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.plan.kind).toBe("whole-vector-pcr");
    expect(outcome.plan.junction).toBe(GX10_EXPECTED.vectorJunction);
    expect(outcome.plan.retainedLength).toBe(GX10_EXPECTED.vectorRetainedLength);
    // The retained molecule is the source rotated at the opening position.
    expect(outcome.plan.amplicon.residues).toBe(VECTOR_RETAINED_300);
    expect(outcome.plan.amplicon.length).toBe(300);
    // A reverse primer ending before the opening must wrap past the origin.
    expect(outcome.plan.amplicon.wraps).toBe(GX10_EXPECTED.vectorWraps);
    expect(outcome.plan.amplicon.sourceStart).toBe(VECTOR_PCR_JUNCTION);
  });

  it("plans a reverse, origin-spanning insert with the exact 80 bp product", () => {
    const outcome = planInsertPcr({
      template: { residues: INSERT_PCR_TEMPLATE, topology: "circular" },
      region: { start: 295, end: 35 },
      orientation: "-",
      forwardTail: INSERT_FORWARD_TAIL_20,
      reverseTail: INSERT_REVERSE_TAIL_20,
      expected: REVERSE_WRAPPED_PRODUCT_80,
    });
    expect(
      outcome.ok,
      !outcome.ok ? `reverse/wrap PCR refused: ${outcome.code}: ${outcome.message}` : "",
    ).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.plan.orientation).toBe("-");
    expect(outcome.plan.amplicon.residues).toBe(REVERSE_WRAPPED_PRODUCT_80);
    expect(outcome.plan.amplicon.length).toBe(GX10_EXPECTED.reverseInsertLength);
    expect(outcome.plan.amplicon.wraps).toBe(true);
    expect(outcome.plan.amplicon.sourceStart).toBe(295);
    expect(outcome.plan.amplicon.sourceEnd).toBe(35);
    expect(WRAPPED_REGION_40).toHaveLength(GX10_EXPECTED.wrappedRegionLength);
  });

  it("keeps a saved and reopened snapshot under the same input signature", () => {
    const input = {
      mode: "gibson" as const,
      requestedTopology: "circular" as const,
      overlapBases: 40,
      parts: [
        {
          occurrenceId: "vector-1",
          role: "vector" as const,
          sourceDocumentId: "doc-vector",
          sourceRevision: 3,
          span: { kind: "range" as const, start: 0, end: 600 },
          orientation: "+" as const,
          topology: "linear" as const,
          method: "direct" as const,
          preparation: null,
          annealingTargetTmCelsius: 60,
          primers: null,
        },
        {
          occurrenceId: "insert-1",
          role: "insert" as const,
          sourceDocumentId: "doc-insert",
          sourceRevision: 7,
          span: { kind: "range" as const, start: 0, end: 39 },
          orientation: "+" as const,
          topology: "linear" as const,
          method: "pcr" as const,
          preparation: null,
          annealingTargetTmCelsius: 60,
          primers: { forward: "AAAA", reverse: "TTTT" },
        },
      ],
    };
    const snapshot = buildAssemblyInputSnapshot(input);
    const reopened = JSON.parse(JSON.stringify(snapshot)) as typeof snapshot;
    expect(assemblyInputSignature(reopened)).toBe(snapshot.signature);
    expect(
      assemblyInputSignature({
        ...input,
        parts: [
          input.parts[0]!,
          {
            ...input.parts[1]!,
            primers: { forward: "AAAAC", reverse: "TTTT" },
          },
        ],
      }),
    ).not.toBe(snapshot.signature);
  });
});
