/**
 * The Gibson presentation model against the frozen readiness contract.
 *
 * The fixtures have the user's target shape: a 2,445 bp circular vector whose
 * 89–796 region is replaced by inverse PCR (1,737 bp retained) and a 2,151 bp
 * linear insert. Every value is typed by `assembly-readiness.ts`, so a change
 * to the contract fails this file before a component can drift.
 */
import { describe, expect, it } from "vitest";

import {
  resolveReadiness,
  type AssemblyReadiness,
  type PreparationReadiness,
  type ReadinessReason,
  type ReadinessRemedy,
  type ReadinessInput,
} from "../../src/renderer/src/assembly-readiness";
import type {
  PartPlanOutcome,
  PlannedAmplicon,
  PlannedPart,
} from "../../src/renderer/src/assembly-wizard-model";
import type { VectorPreparationFacts } from "../../src/renderer/src/vector-preparation";
import {
  ampliconIdentityText,
  expectedFragmentLength,
  fragmentSourceModeText,
  preparationFacts,
  preparationRequiresPcr,
  primerPairText,
  primerSequenceSplit,
  productReadinessSummary,
  readinessNextAction,
  readinessTitle,
} from "../../src/renderer/src/components/wizard/gibson-readiness-model";

const VECTOR_LENGTH = 2445;
const RETAINED = 1737;
/** 0-based half-open span of the replaced region: 89–796, 708 bp. */
const REMOVED = { kind: "range" as const, start: 88, end: 796 };
/** The retained arc wraps the origin: 797–2,445 then 1–88. */
const AMPLICON_SPAN = { start: 796, end: 88 };

function preparation(overrides: Partial<PreparationReadiness> = {}): PreparationReadiness {
  return {
    sourceDocumentId: "vector-pIDMv5K",
    sourceRevision: 3,
    topology: "circular",
    removed: REMOVED,
    retainedLength: RETAINED,
    requiresPcr: true,
    primerDesign: {
      forward: {
        name: "vec-F",
        sequence: "ACGTTGCAAGGCCTTAAGGC",
        bindingStart: 776,
        bindingEnd: 796,
        tmCelsius: 61.2,
        gcPercent: 55,
      },
      reverse: {
        name: "vec-R",
        sequence: "TTGGCCAAGGTTCGAACCTT",
        bindingStart: 88,
        bindingEnd: 108,
        tmCelsius: 60.4,
        gcPercent: 50,
      },
      amplicon: { residues: "A".repeat(RETAINED), length: RETAINED },
    },
    amplicon: {
      residues: "A".repeat(RETAINED),
      length: RETAINED,
      start: AMPLICON_SPAN.start,
      end: AMPLICON_SPAN.end,
      sourceLength: RETAINED,
    },
    ampliconIdentity: "matches",
    overlaps: [{ name: "luc2 insert", valid: true, detail: "30 bp terminal homology" }],
    ...overrides,
  };
}

function facts(): VectorPreparationFacts {
  return {
    preparation: { kind: "replace-region", removed: REMOVED },
    mechanism: "pcr",
    removed: REMOVED,
    kept: [
      { kind: "range", start: 796, end: VECTOR_LENGTH },
      { kind: "range", start: 0, end: 88 },
    ],
    retainedLength: RETAINED,
    junction: { position: 796, kind: "region" },
    requiresPcr: true,
    cuts: [],
    digestEnds: [],
    sitePolicies: [],
  };
}

function vectorPlan(): PartPlanOutcome {
  return {
    ok: true,
    part: {
      rowKey: "vector",
      name: "pIDMv5K-J23100-aeBlue-B1006",
      residues: "A".repeat(RETAINED),
      topology: "linear",
      orientation: "+",
      origin: 796,
      length: RETAINED,
    },
    facts: facts(),
  };
}

const BLOCKED: ReadinessRemedy = {
  code: "assembly.vector.primers-required",
  message: "The vector PCR pair is not designed yet",
  tab: "vector",
  nextAction: "Design the two vector PCR primers",
  target: null,
};

const ERROR: ReadinessRemedy = {
  code: "assembly.gibson.overlap-missing",
  message: "The insert has no terminal homology with the retained backbone",
  tab: "fragments",
  nextAction: "Give the insert pair two homology tails",
  target: null,
};

function blockedReadiness(): AssemblyReadiness {
  return {
    phase: "blocked",
    preparation: preparation({
      primerDesign: null,
      amplicon: null,
      ampliconIdentity: "missing",
    }),
    reason: BLOCKED,
  };
}

function calculatingReadiness(): AssemblyReadiness {
  return {
    phase: "calculating",
    preparation: preparation(),
    reason: {
      code: "assembly.wizard.calculating",
      message: "The current assembly plan is still being validated",
      tab: "product",
      nextAction: "Wait for the product calculation to finish",
      target: null,
    },
  };
}

function errorReadiness(): AssemblyReadiness {
  return { phase: "error", preparation: preparation(), reason: ERROR };
}

function readyReadiness(): AssemblyReadiness {
  return { phase: "ready", preparation: preparation() };
}

function input(overrides: Partial<ReadinessInput> = {}): ReadinessInput {
  return {
    preparation: preparation(),
    calculating: false,
    error: null,
    blocked: null,
    createReady: true,
    ...overrides,
  };
}

describe("Gibson readiness fixtures > resolveReadiness", () => {
  it("keeps the four fixture phases distinct and ordered", () => {
    expect(blockedReadiness().phase).toBe("blocked");
    expect(calculatingReadiness().phase).toBe("calculating");
    expect(errorReadiness().phase).toBe("error");
    expect(readyReadiness().phase).toBe("ready");
  });

  it("resolves ready when nothing blocks and create is validated", () => {
    expect(resolveReadiness(input()).phase).toBe("ready");
  });

  it("resolves blocked before calculating", () => {
    expect(resolveReadiness(input({ blocked: BLOCKED, calculating: true })).phase).toBe("blocked");
  });

  it("resolves calculating while the plan is being computed", () => {
    expect(resolveReadiness(input({ calculating: true })).phase).toBe("calculating");
  });

  it("resolves error before every other phase", () => {
    const resolved = resolveReadiness(input({ error: ERROR, blocked: BLOCKED, calculating: true }));
    expect(resolved.phase).toBe("error");
  });
});

describe("Gibson readiness > labels", () => {
  it("names each phase", () => {
    expect(readinessTitle("blocked")).toBe("Blocked");
    expect(readinessTitle("calculating")).toBe("Calculating");
    expect(readinessTitle("ready")).toBe("Ready");
    expect(readinessTitle("error")).toBe("Error");
  });

  it("names the owning step in the next action", () => {
    expect(readinessNextAction(ERROR)).toContain("Open the Fragment step");
    expect(readinessNextAction(BLOCKED)).toContain("Open the Vector step");
  });

  it("does not send a user to the tab their sentence already names", () => {
    const reason: ReadinessReason = {
      ...BLOCKED,
      nextAction: "Design the two vector PCR primers on the Vector tab",
    };
    expect(readinessNextAction(reason)).toBe("Design the two vector PCR primers on the Vector tab");
  });

  it("adds the owning step only when the pinned cell is on another tab", () => {
    const reason: ReadinessReason = {
      code: "assembly.wizard.vector-pcr-identity",
      message: "The vector PCR product does not match the retained backbone",
      tab: "vector",
      nextAction: "Redesign the vector PCR primers so their product equals the retained backbone",
    };
    expect(readinessNextAction(reason, "vector")).toBe(reason.nextAction);
    expect(readinessNextAction(reason, "fragments")).toBe(
      `${reason.nextAction} Open the Vector step.`,
    );
    expect(readinessNextAction(reason, "product")).toBe(
      `${reason.nextAction} Open the Vector step.`,
    );
  });
});

describe("Gibson preparation > requiresPcr authority", () => {
  it("reads the readiness preparation first", () => {
    expect(preparationRequiresPcr(null, readyReadiness())).toBe(true);
  });

  it("reads the plan facts when readiness is not supplied", () => {
    expect(preparationRequiresPcr(vectorPlan())).toBe(true);
  });

  it("is false when neither readiness nor facts require PCR", () => {
    const plan: PartPlanOutcome = {
      ok: true,
      part: {
        rowKey: "vector",
        name: "linear vector",
        residues: "ACGT",
        topology: "linear",
        orientation: "+",
        origin: 0,
        length: 4,
      },
      facts: {
        ...facts(),
        preparation: { kind: "direct-linear" },
        mechanism: "none",
        removed: null,
        junction: null,
        requiresPcr: false,
      },
    };
    expect(preparationRequiresPcr(plan)).toBe(false);
  });

  it("lets the readiness answer override the plan facts", () => {
    const direct = { ...readyReadiness(), preparation: preparation({ requiresPcr: false }) };
    expect(preparationRequiresPcr(vectorPlan(), direct)).toBe(false);
  });
});

describe("Gibson preparation > facts", () => {
  const rows = preparationFacts({
    plan: vectorPlan(),
    readiness: readyReadiness(),
    sourceName: "pIDMv5K-J23100-aeBlue-B1006.dna",
    sourceLength: VECTOR_LENGTH,
    sourceTopology: "circular",
  });
  const value = (key: string): string => rows.find((row) => row.key === key)?.value ?? "";

  it("names the source, topology and length", () => {
    expect(value("source")).toBe("pIDMv5K-J23100-aeBlue-B1006.dna · circular · 2,445 bp");
  });

  it("reports the removed region and the retained backbone", () => {
    expect(value("removed")).toBe("89–796 (708 bp)");
    expect(value("retained")).toBe("1,737 bp");
  });

  it("reports the inverse-PCR requirement and the matching amplicon", () => {
    expect(value("pcr")).toContain("Required");
    expect(value("amplicon")).toBe(
      "1,737 bp across the origin (797–88) · Matches the retained backbone",
    );
  });

  it("names a whole-vector amplicon by its whole molecule and opening position", () => {
    const rows = preparationFacts({
      plan: vectorPlan(),
      readiness: {
        phase: "ready",
        preparation: preparation({
          amplicon: {
            residues: "A".repeat(VECTOR_LENGTH),
            length: VECTOR_LENGTH,
            start: 500,
            end: 500,
            sourceLength: VECTOR_LENGTH,
          },
        }),
      },
      sourceName: "pIDMv5K",
      sourceLength: VECTOR_LENGTH,
      sourceTopology: "circular",
    });
    const amplicon = rows.find((row) => row.key === "amplicon")?.value ?? "";
    expect(amplicon).toBe(
      "2,445 bp from the whole molecule at position 501 · Matches the retained backbone",
    );
  });

  it("falls back to the plan facts before readiness is wired", () => {
    const fallback = preparationFacts({
      plan: vectorPlan(),
      sourceName: "pIDMv5K",
      sourceLength: VECTOR_LENGTH,
      sourceTopology: "circular",
    });
    const row = (key: string): string => fallback.find((entry) => entry.key === key)?.value ?? "";
    expect(row("removed")).toBe("89–796 (708 bp)");
    expect(row("retained")).toBe("1,737 bp");
    expect(row("pcr")).toContain("Required");
    expect(row("amplicon")).toBe("Not designed yet");
  });

  it("uses the contract's amplicon identity sentences", () => {
    expect(ampliconIdentityText("not-required")).toBe("No vector amplicon is required");
    expect(ampliconIdentityText("missing")).toBe("Not designed yet");
    expect(ampliconIdentityText("matches")).toBe("Matches the retained backbone");
    expect(ampliconIdentityText("differs")).toBe("Differs from the retained backbone");
  });
});

describe("Gibson primer presentation", () => {
  it("splits the 5' tail from the 3' annealing bases", () => {
    expect(primerSequenceSplit("AAAACCCCGGGGTTTT", 4)).toEqual({
      tail: "AAAA",
      annealing: "CCCCGGGGTTTT",
    });
  });

  it("treats a pair with no tail as all annealing", () => {
    expect(primerSequenceSplit("ACGTACGT", 0)).toEqual({ tail: "", annealing: "ACGTACGT" });
  });

  it("clamps a tail longer than the primer", () => {
    expect(primerSequenceSplit("ACGT", 99)).toEqual({ tail: "ACGT", annealing: "" });
  });

  it("names both primers of the designed vector pair", () => {
    expect(primerPairText(preparation().primerDesign)).toBe("vec-F + vec-R · amplicon 1,737 bp");
    expect(primerPairText(null)).toBe("No vector primer pair yet");
  });
});

describe("Gibson fragment presentation", () => {
  const part = (length: number): PlannedPart => ({
    rowKey: "insert",
    name: "CAGA12-Luc2",
    residues: "A".repeat(length),
    topology: "linear",
    orientation: "+",
    origin: 0,
    length,
  });
  const amplicon = (length: number): PlannedAmplicon => ({
    residues: "A".repeat(length),
    length,
    start: 0,
    end: length,
    sourceLength: length,
  });

  it("prefers the designed amplicon length over the planned part", () => {
    expect(expectedFragmentLength(part(2151), amplicon(2181))).toBe(2181);
  });

  it("falls back to the planned part and leaves an unknown length unset", () => {
    expect(expectedFragmentLength(part(2151), null)).toBe(2151);
    expect(expectedFragmentLength(null, null)).toBeNull();
  });

  it("distinguishes a template insert from a direct one", () => {
    expect(fragmentSourceModeText("template")).toContain("Template PCR");
    expect(fragmentSourceModeText("direct")).toContain("Used directly");
  });

  it("describes a wrapped removal and no removal", () => {
    const removedOf = (span: PreparationReadiness["removed"]): string => {
      const rows = preparationFacts({
        plan: vectorPlan(),
        readiness: { phase: "ready", preparation: preparation({ removed: span }) },
        sourceName: "pIDMv5K",
        sourceLength: VECTOR_LENGTH,
        sourceTopology: "circular",
      });
      return rows.find((row) => row.key === "removed")?.value ?? "";
    };
    expect(removedOf({ kind: "range", start: 700, end: 50 })).toContain("across the origin");
    expect(removedOf(null)).toBe("Nothing removed");
  });
});

describe("ready product readiness facts", () => {
  it("states published length, topology and compatible junction count", () => {
    const terminalJunctions = [{}, {}] as never;
    expect(
      productReadinessSummary({
        residues: "A".repeat(400),
        length: 400,
        topology: "circular",
        composition: [],
        junctions: [],
        terminalJunctions,
      }),
    ).toEqual({
      length: 400,
      topology: "circular",
      joins: 2,
      compatibility: "Circular · 2 compatible junctions",
    });
    expect(
      productReadinessSummary({
        residues: "A".repeat(300),
        length: 300,
        topology: "linear",
        composition: [],
        junctions: [],
        terminalJunctions: [{}] as never,
      })?.compatibility,
    ).toBe("Linear · 1 compatible junction");
    expect(productReadinessSummary(null)).toBeNull();
  });
});
