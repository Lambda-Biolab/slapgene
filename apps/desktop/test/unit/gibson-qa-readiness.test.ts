/**
 * Readiness and action-gate regression for the reported Gibson experiment.
 *
 * `requiresPcr` is the frozen authority: a `replace-region` preparation is a
 * PCR preparation, so the vector pair must be designed even though the UI's
 * linearisation mode is not the literal `"pcr"`. The last test pins the current
 * defect and is expected to flip when the integration lands.
 */
import { describe, expect, it } from "vitest";

import {
  REMOVED_END_ONE_BASED,
  REMOVED_START_ONE_BASED,
  RETAINED_LENGTH,
  oracleVectorAmplicon,
  retainedBackbone,
} from "../fixtures/gibson-parity/experiment";
import {
  resolveReadiness,
  type PreparationReadiness,
  type ReadinessRemedy,
} from "../../src/renderer/src/assembly-readiness";

const REMOVED_SPAN = {
  kind: "range" as const,
  start: REMOVED_START_ONE_BASED - 1,
  end: REMOVED_END_ONE_BASED,
};

function preparation(overrides: Partial<PreparationReadiness> = {}): PreparationReadiness {
  return {
    sourceDocumentId: "doc-vector",
    sourceRevision: 1,
    topology: "circular",
    removed: REMOVED_SPAN,
    retainedLength: RETAINED_LENGTH,
    requiresPcr: true,
    primerDesign: null,
    amplicon: null,
    ampliconIdentity: "missing",
    overlaps: [{ name: "insert", valid: true, detail: "40 bp at each junction" }],
    ...overrides,
  };
}

const BLOCKED: ReadinessRemedy = {
  code: "assembly.wizard.vector-pcr-identity",
  message: `The vector opens by PCR (${String(
    RETAINED_LENGTH,
  )} bp kept) but no vector PCR product was supplied`,
  tab: "vector",
  nextAction: "Design the vector PCR primers",
  target: { kind: "primer-design", occurrenceId: "vector" },
};

describe("the preparation view of the reported experiment", () => {
  it("blocks, naming the missing vector amplicon, until PCR is designed", () => {
    const outcome = resolveReadiness({
      preparation: preparation(),
      calculating: false,
      error: null,
      blocked: BLOCKED,
      createReady: false,
    });
    expect(outcome.phase).toBe("blocked");
    if (outcome.phase === "ready") return;
    expect(outcome.reason.code).toBe("assembly.wizard.vector-pcr-identity");
    expect(outcome.reason.tab).toBe("vector");
    expect(outcome.preparation.retainedLength).toBe(RETAINED_LENGTH);
    expect(outcome.preparation.requiresPcr).toBe(true);
  });

  it("is ready only when the amplicon matches and the payload validates", () => {
    const amplicon = {
      residues: oracleVectorAmplicon(),
      length: RETAINED_LENGTH,
      start: REMOVED_END_ONE_BASED,
      end: REMOVED_END_ONE_BASED,
      sourceLength: RETAINED_LENGTH,
    };
    const ready = resolveReadiness({
      preparation: preparation({
        amplicon,
        ampliconIdentity: "matches",
        primerDesign: {
          forward: {
            name: "vector_forward",
            sequence: retainedBackbone().slice(0, 20),
            tmCelsius: 60,
            gcPercent: 50,
            bindingStart: 0,
            bindingEnd: 20,
          },
          reverse: {
            name: "vector_reverse",
            sequence: retainedBackbone().slice(-20),
            tmCelsius: 60,
            gcPercent: 50,
            bindingStart: RETAINED_LENGTH - 20,
            bindingEnd: RETAINED_LENGTH,
          },
          amplicon: { residues: amplicon.residues, length: amplicon.length },
        },
      }),
      calculating: false,
      error: null,
      blocked: null,
      createReady: true,
    });
    expect(ready.phase).toBe("ready");

    // The contract's ordering rule: a calculation in flight is never ready,
    // even when the last preparation published a matching identity.
    const calculating = resolveReadiness({
      preparation: preparation({ amplicon, ampliconIdentity: "matches" }),
      calculating: true,
      error: null,
      blocked: null,
      createReady: true,
    });
    expect(calculating.phase).toBe("calculating");
  });

  it("lets a current error outrank a blocked prerequisite", () => {
    const outcome = resolveReadiness({
      preparation: preparation(),
      calculating: false,
      error: {
        code: "assembly.wizard.vector-pcr-length-mismatch",
        message: "The vector PCR pair amplified 1,733 bp, not the planned 1,737 bp",
        tab: "vector",
        nextAction: "Design the vector PCR primers again",
        target: null,
      },
      blocked: BLOCKED,
      createReady: false,
    });
    expect(outcome.phase).toBe("error");
  });
});

/**
 * The action module is renderer code (React and DOM). This suite runs under the
 * node test config, so it imports the one pure function through a computed
 * specifier: the node typecheck must not pull the JSX/DOM graph into its
 * program, while Vitest's Vite transform still executes the real module.
 */
type VectorPairGate = (args: {
  readonly amplifyVector: boolean;
  /** The authoritative fact, never the Vector tab's radio. */
  readonly requiresPcr: boolean;
  readonly hasVectorDesign: boolean;
  readonly targetTm: number;
  readonly design: (targetTm: number) => Promise<{ readonly ok: boolean }>;
  readonly clearDesign: () => void;
}) => Promise<{ readonly ok: boolean }>;

async function vectorPairGate(): Promise<VectorPairGate> {
  const path = "../../src/renderer/src/components/assembly/assembly-derivations";
  const loaded = (await import(path)) as { readonly ensureVectorPair: VectorPairGate };
  return loaded.ensureVectorPair;
}

describe("vector pair design gate", () => {
  /**
   * The contract pinned independently of the UI: `replace-region` reports
   * `requiresPcr`, and the gate must design on that fact.
   */
  it("designs the vector pair for a replace-region PCR preparation", async () => {
    const ensureVectorPair = await vectorPairGate();
    let designs = 0;
    const outcome = await ensureVectorPair({
      amplifyVector: false,
      requiresPcr: true,
      hasVectorDesign: false,
      targetTm: 60,
      design: async () => {
        designs += 1;
        return { ok: true };
      },
      clearDesign: () => undefined,
    });
    expect(outcome.ok).toBe(true);
    expect(
      designs,
      "replace-region is a PCR preparation: ensureVectorPair must design the pair instead of clearing it",
    ).toBe(1);
  });

  it("does not resurrect a stale pair on the direct path", async () => {
    const ensureVectorPair = await vectorPairGate();
    let cleared = 0;
    let designs = 0;
    await ensureVectorPair({
      amplifyVector: false,
      requiresPcr: false,
      hasVectorDesign: true,
      targetTm: 60,
      design: async () => {
        designs += 1;
        return { ok: true };
      },
      clearDesign: () => {
        cleared += 1;
      },
    });
    expect(designs).toBe(0);
    expect(cleared).toBe(1);
  });
});
