import { describe, expect, it } from "vitest";

import type { Span } from "@slapgene/core";

import {
  assemblyInputSignature,
  type AssemblyInputPart,
  type AssemblySnapshotInput,
} from "../../src/renderer/src/assembly-contracts";
import type { AssemblyFragmentDraft, AssemblyOptions } from "../../src/renderer/src/assembly-model";
import { assemblyPlanKey } from "../../src/renderer/src/assembly-plan-key";

/** The plan key's input, taken from its own signature so the test cannot drift. */
type PlanInput = Parameters<typeof assemblyPlanKey>[0];

/**
 * The assembly plan key contract.
 *
 * The plan key is the content identity of one computed plan. These tests pin
 * that the extraction is behaviour-preserving (byte-identical to the inline
 * request signature the wizard published before `assembly-plan-key.ts`
 * existed) and that the plan key and the provenance key
 * (`assemblyInputSignature`) stay in genuinely different domains: a rename
 * moves the plan key and cannot move provenance, a source revision moves
 * provenance and cannot move the plan key.
 */

const VECTOR_RESIDUES = "ATGCTAGCTAGCATG";
const INSERT_RESIDUES = "GATCGATCGATCG";

function vectorDraft(overrides: Partial<AssemblyFragmentDraft> = {}): AssemblyFragmentDraft {
  return {
    key: "row-vector",
    name: "pUC19",
    residues: VECTOR_RESIDUES,
    topology: "circular",
    ...overrides,
  };
}

function insertDraft(overrides: Partial<AssemblyFragmentDraft> = {}): AssemblyFragmentDraft {
  return {
    key: "row-insert",
    name: "Insert",
    residues: INSERT_RESIDUES,
    topology: "linear",
    preparation: "design",
    ...overrides,
  };
}

/** The drafts one Gibson request carries: the vector first, then the insert. */
function gibsonDrafts(): readonly AssemblyFragmentDraft[] {
  return [vectorDraft(), insertDraft()];
}

const GIBSON_OPTIONS: AssemblyOptions = {
  overlap: 20,
  circular: false,
  directOverlapMinimum: 15,
};

const GOLDEN_GATE_OPTIONS: AssemblyOptions = {
  enzyme: "BsaI",
  insertOrientation: "forward",
};

function planInput(overrides: Partial<PlanInput> = {}): PlanInput {
  return {
    mode: "gibson",
    drafts: gibsonDrafts(),
    options: GIBSON_OPTIONS,
    resolvedOverlapSemantics: "v1-arm",
    ...overrides,
  };
}

const SPAN: Span = { kind: "range", start: 10, end: 110 };

function vectorPart(overrides: Partial<AssemblyInputPart> = {}): AssemblyInputPart {
  return {
    occurrenceId: "vector-0",
    role: "vector",
    sourceDocumentId: "doc-vector",
    sourceRevision: 4,
    span: SPAN,
    orientation: "+",
    topology: "circular",
    method: "restriction",
    preparation: { kind: "whole", topology: "circular" },
    annealingTargetTmCelsius: 60,
    primers: null,
    ...overrides,
  };
}

function insertPart(overrides: Partial<AssemblyInputPart> = {}): AssemblyInputPart {
  return {
    occurrenceId: "insert-0",
    role: "insert",
    sourceDocumentId: "doc-insert",
    sourceRevision: 1,
    span: { kind: "caret", start: 0, end: 0 },
    orientation: "+",
    topology: "linear",
    method: "pcr",
    preparation: null,
    annealingTargetTmCelsius: 60,
    primers: { forward: "AAAACCCC", reverse: "GGGGTTTT" },
    ...overrides,
  };
}

function snapshotInput(overrides: Partial<AssemblySnapshotInput> = {}): AssemblySnapshotInput {
  return {
    mode: "gibson",
    requestedTopology: "circular",
    overlapBases: 20,
    parts: [vectorPart(), insertPart()],
    ...overrides,
  };
}

describe("assemblyPlanKey", () => {
  it("is byte-identical to the inline request signature it replaced", () => {
    const inputs: readonly PlanInput[] = [
      planInput(),
      planInput({ mode: "golden-gate", options: GOLDEN_GATE_OPTIONS }),
      planInput({ mode: "hifi", options: { overlap: 40, circular: false } }),
      planInput({
        mode: "in-fusion",
        drafts: [insertDraft()],
        resolvedOverlapSemantics: "v2-shared",
      }),
    ];
    for (const input of inputs) {
      expect(assemblyPlanKey(input)).toBe(
        JSON.stringify([input.mode, input.drafts, input.options, input.resolvedOverlapSemantics]),
      );
    }
  });

  it("pins the exact serialization of the Gibson fixture", () => {
    expect(assemblyPlanKey(planInput())).toBe(
      '["gibson",[{"key":"row-vector","name":"pUC19","residues":"ATGCTAGCTAGCATG","topology":"circular"},' +
        '{"key":"row-insert","name":"Insert","residues":"GATCGATCGATCG","topology":"linear","preparation":"design"}],' +
        '{"overlap":20,"circular":false,"directOverlapMinimum":15},"v1-arm"]',
    );
  });

  it("is deterministic for the same input", () => {
    expect(assemblyPlanKey(planInput())).toBe(assemblyPlanKey(planInput()));
  });

  it("moves with every plan-content field", () => {
    const base = assemblyPlanKey(planInput());
    const variants: PlanInput[] = [
      planInput({ mode: "hifi" }),
      planInput({ drafts: [vectorDraft(), insertDraft({ name: "Insert (renamed)" })] }),
      planInput({ drafts: [vectorDraft(), insertDraft({ residues: "GGGG" })] }),
      planInput({ options: { overlap: 21, circular: false, directOverlapMinimum: 15 } }),
      planInput({ options: { overlap: 20, circular: true, directOverlapMinimum: 15 } }),
      planInput({ mode: "golden-gate", options: GOLDEN_GATE_OPTIONS }),
      planInput({ resolvedOverlapSemantics: "v2-shared" }),
    ];
    for (const variant of variants) {
      expect(assemblyPlanKey(variant)).not.toBe(base);
    }
  });

  it("keeps the two keys in different domains", () => {
    const provenance = assemblyInputSignature(snapshotInput());

    // A source revision is provenance, not content: moving a part to another
    // revision of the same document moves the provenance key, while the plan
    // key cannot move at all, because its input carries no source revision.
    const moved = assemblyInputSignature(
      snapshotInput({ parts: [vectorPart({ sourceRevision: 5 }), insertPart()] }),
    );
    expect(moved).not.toBe(provenance);
    const revision4 = planInput();
    const revision5 = planInput({ drafts: gibsonDrafts() });
    expect(assemblyPlanKey(revision5)).toBe(assemblyPlanKey(revision4));

    // A display name is plan content, not provenance: renaming a draft moves
    // the plan key, while provenance cannot move, because the snapshot carries
    // no name at all.
    const renamed = planInput({
      drafts: [vectorDraft(), insertDraft({ name: "Insert (renamed)" })],
    });
    expect(assemblyPlanKey(renamed)).not.toBe(assemblyPlanKey(planInput()));
    expect(assemblyInputSignature(snapshotInput())).toBe(provenance);
  });
});
