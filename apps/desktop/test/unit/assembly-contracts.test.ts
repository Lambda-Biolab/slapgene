import { describe, expect, it } from "vitest";

import type { Span } from "@slapgene/core";
import type { GibsonPcrPrimer } from "@slapgene/science";

import type { ReadinessReason } from "../../src/renderer/src/assembly-readiness";
import {
  ASSEMBLY_CONTRACT_VERSION,
  asReadinessRemedy,
  assemblyInputSignature,
  buildAssemblyInputSnapshot,
  firstRemedy,
  inputChanged,
  type AssemblyInputPart,
  type AssemblySnapshotInput,
  type PreparedPrimer,
} from "../../src/renderer/src/assembly-contracts";
import type { ResolvedCut, VectorPreparation } from "../../src/renderer/src/vector-preparation";

/**
 * The GP0 serialization/invalidation contract.
 *
 * These tests pin the one rule the parallel lanes depend on: a stored answer is
 * valid only for the signature of the molecule-affecting input that produced
 * it. They also pin that the readiness remedy keeps the shipped reason fields.
 */

const CUT: ResolvedCut = {
  enzyme: "EcoRI",
  cut: 2859,
  recognition: 2855,
  strand: "+",
  label: "EcoRI (2860)",
};

const RANGE: Span = { kind: "range", start: 2758, end: 3347 };
const CARET: Span = { kind: "caret", start: 120, end: 120 };

function part(overrides: Partial<AssemblyInputPart> = {}): AssemblyInputPart {
  return {
    occurrenceId: "vector-0",
    role: "vector",
    sourceDocumentId: "doc-vector",
    sourceRevision: 4,
    span: RANGE,
    orientation: "+",
    topology: "circular",
    method: "restriction",
    preparation: { kind: "single-cut", cut: CUT },
    annealingTargetTmCelsius: 60,
    primers: { forward: "ACGTACGT", reverse: "TGCATGCA" },
    ...overrides,
  };
}

function insert(overrides: Partial<AssemblyInputPart> = {}): AssemblyInputPart {
  return {
    occurrenceId: "insert-0",
    role: "insert",
    sourceDocumentId: "doc-insert",
    sourceRevision: 1,
    span: CARET,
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
    parts: [part(), insert()],
    ...overrides,
  };
}

function signatureOf(overrides: Partial<AssemblySnapshotInput> = {}): string {
  return assemblyInputSignature(snapshotInput(overrides));
}

function partSignature(overrides: Partial<AssemblyInputPart>): string {
  return signatureOf({ parts: [part(overrides), insert()] });
}

describe("assemblyInputSignature", () => {
  it("is deterministic for the same input", () => {
    expect(signatureOf()).toBe(signatureOf());
  });

  it("is independent of object construction order inside a preparation", () => {
    const one = signatureOf({
      parts: [
        part({
          preparation: {
            kind: "single-cut",
            cut: {
              enzyme: "EcoRI",
              cut: 2859,
              recognition: 2855,
              strand: "+",
              label: "EcoRI (2860)",
            },
          },
        }),
        insert(),
      ],
    });
    const two = signatureOf({
      parts: [
        part({
          preparation: {
            kind: "single-cut",
            cut: {
              label: "EcoRI (2860)",
              strand: "+",
              cut: 2859,
              recognition: 2855,
              enzyme: "EcoRI",
            },
          },
        }),
        insert(),
      ],
    });
    expect(one).toBe(two);
  });

  it("ignores display-only preparation labels", () => {
    expect(partSignature({ preparation: { kind: "single-cut", cut: CUT } })).toBe(
      partSignature({
        preparation: { kind: "single-cut", cut: { ...CUT, label: "EcoRI (different label)" } },
      }),
    );
  });

  it("changes with every molecule-affecting field", () => {
    const base = signatureOf();
    const variants: Partial<AssemblySnapshotInput>[] = [
      { mode: "hifi" },
      { requestedTopology: "linear" },
      { overlapBases: 21 },
      { parts: [part(), insert({ orientation: "-" })] },
      { parts: [part(), insert({ topology: "circular" })] },
      { parts: [part(), insert({ method: "direct" })] },
      { parts: [insert(), part()] },
    ];
    for (const variant of variants) {
      expect(signatureOf(variant)).not.toBe(base);
    }
  });

  it("changes with source identity, revision, span, orientation, preparation and primers", () => {
    const base = partSignature({});
    const variants: Partial<AssemblyInputPart>[] = [
      { occurrenceId: "vector-1" },
      { role: "insert" },
      { sourceDocumentId: "doc-other" },
      { sourceRevision: 5 },
      { span: { kind: "range", start: 2758, end: 3346 } },
      { span: { kind: "caret", start: 0, end: 0 } },
      { span: null },
      { orientation: "-" },
      { topology: "linear" },
      { method: "pcr" },
      { preparation: null },
      { preparation: { kind: "whole", topology: "circular" } },
      { annealingTargetTmCelsius: 56 },
      { primers: null },
      { primers: { forward: "ACGTACGA", reverse: "TGCATGCA" } },
    ];
    for (const variant of variants) {
      expect(partSignature(variant)).not.toBe(base);
    }
  });

  it("treats each preparation kind by its own coordinates", () => {
    const preparations: VectorPreparation[] = [
      { kind: "whole", topology: "circular" },
      { kind: "direct-linear" },
      { kind: "insertion-point", position: 120 },
      { kind: "replace-region", removed: { kind: "range", start: 10, end: 20 } },
      { kind: "replace-between-cuts", first: CUT, second: { ...CUT, enzyme: "BamHI", cut: 400 } },
      { kind: "pcr-whole", junction: { position: 3, kind: "cut" } },
    ];
    const signatures = new Set(preparations.map((preparation) => partSignature({ preparation })));
    expect(signatures.size).toBe(preparations.length);
  });
});

describe("buildAssemblyInputSnapshot", () => {
  it("stamps the contract version and its own signature", () => {
    const snapshot = buildAssemblyInputSnapshot(snapshotInput());
    expect(snapshot.contractVersion).toBe(ASSEMBLY_CONTRACT_VERSION);
    expect(snapshot.signature).toBe(assemblyInputSignature(snapshotInput()));
    expect(snapshot.parts).toHaveLength(2);
  });

  it("invalidates an answer only when the molecule changes", () => {
    const previous = buildAssemblyInputSnapshot(snapshotInput());
    expect(inputChanged(previous, snapshotInput())).toBe(false);
    expect(inputChanged(previous, snapshotInput({ overlapBases: 40 }))).toBe(true);
  });
});

describe("readiness remedy", () => {
  const reason: ReadinessReason = {
    code: "assembly.wizard.vector-primers-required",
    message: "The vector is opened by PCR but no primer pair is designed",
    tab: "vector",
    nextAction: "Design the two vector PCR primers",
  };

  it("keeps every shipped reason field and adds the focus target", () => {
    expect(asReadinessRemedy(reason)).toEqual({
      code: reason.code,
      message: reason.message,
      tab: reason.tab,
      nextAction: reason.nextAction,
      target: null,
    });
    expect(
      asReadinessRemedy(reason, { kind: "primer-design", occurrenceId: "vector-0" }).target,
    ).toEqual({ kind: "primer-design", occurrenceId: "vector-0" });
  });

  it("publishes exactly one blocker, the first in the given order", () => {
    const first = asReadinessRemedy(reason);
    const second = asReadinessRemedy({ ...reason, code: "assembly.wizard.other", tab: "product" });
    expect(firstRemedy([null, first, second])).toBe(first);
    expect(firstRemedy([null, null])).toBeNull();
  });
});

describe("cross-lane aliases", () => {
  it("keeps the science primer as the one prepared-primer shape", () => {
    const primer: GibsonPcrPrimer = {
      name: "insert-F",
      sequence: "AAAACCCCGGGG",
      bindingRegion: "CCCCGGGG",
      templateBinding: "CCCCGGGG",
      tail: "AAAA",
      strand: "+",
      bindingStart: 100,
      bindingEnd: 108,
      annealedLength: 8,
      tmCelsius: 56.2,
      overlapTmCelsius: 48.1,
      gcPercent: 50,
    };
    const prepared: PreparedPrimer = primer;
    expect(prepared.bindingStart).toBe(100);
    expect(prepared.tail).toBe("AAAA");
  });
});
