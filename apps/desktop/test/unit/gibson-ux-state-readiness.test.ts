/**
 * GU7: the Product step's one blocker becomes one operable remedy from the
 * canonical readiness. A missing vector PCR pair keeps the same stable code and
 * target, and with template rows present routes through the one shared primer
 * dialog that designs the vector and template pairs together.
 */
import { describe, expect, it } from "vitest";
import { usesTerminalHomologyWorkflow } from "../../src/renderer/src/assembly-model";
import {
  VECTOR_PRIMERS_REQUIRED_CODE,
  remedyFocusSelectorFor,
  remedyTabFor,
  type AssemblyReadiness,
  type PreparationReadiness,
  type ReadinessRemedy,
  type RemedyTarget,
} from "../../src/renderer/src/assembly-readiness";
import type { PartPlanOutcome } from "../../src/renderer/src/assembly-wizard-model";
import {
  assemblyReadinessOf,
  primerDesignRouteOf,
  productRemedyOf,
} from "../../src/renderer/src/components/assembly/assembly-derivations";

function preparation(overrides: Partial<PreparationReadiness> = {}): PreparationReadiness {
  return {
    sourceDocumentId: "vector",
    sourceRevision: 1,
    topology: "circular",
    removed: null,
    retainedLength: 200,
    requiresPcr: true,
    primerDesign: null,
    amplicon: null,
    ampliconIdentity: "missing",
    overlaps: [],
    ...overrides,
  };
}

const PLAN: PartPlanOutcome = {
  ok: true,
  part: {
    rowKey: "vector",
    name: "pVector",
    residues: "ACGT".repeat(50),
    topology: "linear",
    orientation: "+",
    origin: 0,
    length: 200,
  },
  facts: {
    preparation: { kind: "pcr-whole", junction: { position: 0, kind: "caret" } },
    mechanism: "pcr",
    removed: null,
    kept: [{ kind: "range", start: 0, end: 200 }],
    retainedLength: 200,
    junction: { position: 0, kind: "caret" },
    requiresPcr: true,
    cuts: [],
    digestEnds: [],
    sitePolicies: [],
  },
};

describe("GU7 product remedy", () => {
  it("maps the vector-primers code to the Vector design control by code alone", () => {
    // ARRANGE
    const reason: ReadinessRemedy = {
      code: VECTOR_PRIMERS_REQUIRED_CODE,
      message: "The vector backbone is opened by PCR, but no vector primer pair is designed",
      tab: "vector",
      nextAction: "Design the required vector and template PCR primers",
      target: null,
    };
    const readiness: AssemblyReadiness = { phase: "blocked", preparation: preparation(), reason };
    // ACT
    const remedy = productRemedyOf(readiness);
    // ASSERT
    expect(remedy).toEqual({
      code: VECTOR_PRIMERS_REQUIRED_CODE,
      label: "Design PCR primers",
      target: { kind: "primer-design", occurrenceId: "vector" },
    });
  });

  it("uses the blocker produced by the canonical readiness derivation", () => {
    // ARRANGE
    const readiness = assemblyReadinessOf({
      preparation: preparation(),
      hasVectorSource: true,
      plan: PLAN,
      templateRows: 1,
      designedTemplateRows: 1,
      overlapValid: true,
      hasProduct: true,
      productChoice: { count: 1, selectedLength: 300 },
      calculating: false,
      outcome: null,
      createPlan: null,
    });
    // ACT
    const remedy = productRemedyOf(readiness);
    // ASSERT
    expect(readiness.phase).toBe("blocked");
    if (readiness.phase === "ready") return;
    expect(readiness.reason.code).toBe(VECTOR_PRIMERS_REQUIRED_CODE);
    expect(remedy?.target).toEqual({ kind: "primer-design", occurrenceId: "vector" });
    expect(remedy?.label).toBe("Design PCR primers");
  });

  it("routes every occurrence-bearing target to the step that publishes its control", () => {
    const cases: readonly {
      readonly target: RemedyTarget;
      readonly tab: "vector" | "fragments" | "product";
      readonly selector: string | null;
    }[] = [
      {
        target: { kind: "source-picker", occurrenceId: "vector" },
        tab: "vector",
        selector: "source-picker:vector",
      },
      {
        target: { kind: "range-editor", occurrenceId: "fragment" },
        tab: "fragments",
        selector: "range-editor:fragment",
      },
      {
        target: { kind: "primer-design", occurrenceId: "vector" },
        tab: "vector",
        selector: "primer-design:vector",
      },
      {
        target: { kind: "primer-design", occurrenceId: "fragment" },
        tab: "product",
        selector: "primer-design:fragment",
      },
      { target: { kind: "product-list" }, tab: "product", selector: "product-list" },
      {
        target: { kind: "action", actionId: "overlap", tab: "product" },
        tab: "product",
        selector: "action:overlap",
      },
      { target: { kind: "tab", tab: "vector" }, tab: "vector", selector: null },
    ];
    for (const expected of cases) {
      expect(remedyTabFor(expected.target), JSON.stringify(expected.target)).toBe(expected.tab);
      expect(remedyFocusSelectorFor(expected.target), JSON.stringify(expected.target)).toBe(
        expected.selector,
      );
    }
  });

  it("drops a Product action that would only return to the Product tab", () => {
    const reason: ReadinessRemedy = {
      code: "assembly.wizard.product-missing",
      message: "No assembly product is available for this plan yet",
      tab: "product",
      nextAction: "Complete the vector and fragment inputs so the product is computed",
      target: { kind: "tab", tab: "product" },
    };
    const readiness: AssemblyReadiness = { phase: "blocked", preparation: preparation(), reason };
    expect(productRemedyOf(readiness)).toBeNull();
    expect(
      productRemedyOf({
        ...readiness,
        reason: { ...reason, target: { kind: "tab", tab: "vector" } },
      })?.target,
    ).toEqual({ kind: "tab", tab: "vector" });
  });

  it("shows no phantom remedy when ready or when a code has no focus target", () => {
    // ARRANGE
    const ready: AssemblyReadiness = { phase: "ready", preparation: preparation() };
    const unmapped: AssemblyReadiness = {
      phase: "error",
      preparation: preparation(),
      reason: {
        code: "science.unmapped-failure",
        message: "A failure with no known control",
        tab: "product",
        nextAction: "Adjust the plan",
        target: null,
      },
    };
    // ACT / ASSERT
    expect(productRemedyOf(ready)).toBeNull();
    expect(productRemedyOf(unmapped)).toBeNull();
    expect(productRemedyOf(null)).toBeNull();
  });
});

describe("unified primer-design routing", () => {
  const VECTOR_TARGET: RemedyTarget = { kind: "primer-design", occurrenceId: "vector" };
  const FRAGMENT_TARGET: RemedyTarget = { kind: "primer-design", occurrenceId: "fragment" };

  function route(
    overrides: Partial<Parameters<typeof primerDesignRouteOf>[0]>,
  ): ReturnType<typeof primerDesignRouteOf> {
    return primerDesignRouteOf({
      isTerminalHomology: true,
      target: VECTOR_TARGET,
      hasTemplateRows: true,
      hasVectorDesign: false,
      targetTmCelsius: 58,
      ...overrides,
    });
  }

  it("routes a missing vector remedy to the shared dialog when a template row exists", () => {
    // ARRANGE / ACT / ASSERT
    expect(route({ target: VECTOR_TARGET })).toEqual({ kind: "dialog" });
  });

  it("routes a missing insert remedy to the shared dialog when a template row exists", () => {
    // ARRANGE / ACT / ASSERT
    expect(route({ target: FRAGMENT_TARGET })).toEqual({ kind: "dialog" });
    expect(route({ target: FRAGMENT_TARGET, hasVectorDesign: true })).toEqual({ kind: "dialog" });
  });

  it("keeps the direct vector fallback at the current target when no template row exists", () => {
    // ARRANGE / ACT / ASSERT
    expect(route({ target: VECTOR_TARGET, hasTemplateRows: false, targetTmCelsius: 56 })).toEqual({
      kind: "direct-vector",
      targetTm: 56,
    });
    expect(
      route({ target: VECTOR_TARGET, hasTemplateRows: false, targetTmCelsius: undefined }),
    ).toEqual({ kind: "direct-vector", targetTm: 60 });
  });

  it("keeps direct vector redesign for an existing vector pair", () => {
    // ARRANGE / ACT / ASSERT
    expect(
      route({
        target: VECTOR_TARGET,
        hasTemplateRows: true,
        hasVectorDesign: true,
        targetTmCelsius: 64,
      }),
    ).toEqual({ kind: "direct-vector", targetTm: 64 });
  });

  it("keeps a fragment target on its existing focus path when the dialog cannot open", () => {
    // ARRANGE / ACT / ASSERT
    expect(route({ target: FRAGMENT_TARGET, hasTemplateRows: false })).toEqual({
      kind: "focus-fragment",
    });
  });

  it("covers every terminal-homology mode and keeps In-Fusion single legacy out", () => {
    // ARRANGE / ACT / ASSERT
    expect(usesTerminalHomologyWorkflow("gibson", "single")).toBe(true);
    expect(usesTerminalHomologyWorkflow("gibson", "multi")).toBe(true);
    expect(usesTerminalHomologyWorkflow("gibson", "assemble")).toBe(true);
    expect(usesTerminalHomologyWorkflow("hifi", "single")).toBe(true);
    expect(usesTerminalHomologyWorkflow("hifi", "multi")).toBe(true);
    expect(usesTerminalHomologyWorkflow("hifi", "assemble")).toBe(true);
    expect(usesTerminalHomologyWorkflow("in-fusion", "multi")).toBe(true);
    expect(usesTerminalHomologyWorkflow("in-fusion", "single")).toBe(false);
    expect(usesTerminalHomologyWorkflow("golden-gate", "single")).toBe(false);
    expect(
      route({
        isTerminalHomology: usesTerminalHomologyWorkflow("in-fusion", "single"),
        target: FRAGMENT_TARGET,
        hasTemplateRows: true,
      }),
    ).toBeNull();
  });
});
