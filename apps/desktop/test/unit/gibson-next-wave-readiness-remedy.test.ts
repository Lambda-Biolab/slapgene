/**
 * GP3 — one readiness remedy, the owning tab, the stable code, no ready blocker.
 *
 * Independent derivation
 * ----------------------
 * One 20 bp circular vector; removing the 4 bp `[2, 6)` leaves 16 bp. All
 * readiness expectations are literal arithmetic on that molecule, not a
 * science answer.
 *
 * The missing-primer case is a one-row template plan on a direct linear vector.
 * The only way to design that insert pair is `Choose Overlapping PCR Primers…`,
 * which lives on the Product tab, so the owning tab is `product` and the next
 * action must name it. The current derivation says `fragments`; that is the red
 * assertion.
 *
 * The vector-primer remedy is the stable
 * `assembly.wizard.vector-primers-required` code on the Vector tab. A ready
 * phase carries no blocker at all.
 */
import { describe, expect, it } from "vitest";

import { VECTOR_PRIMERS_REQUIRED_CODE } from "../../src/renderer/src/assembly-readiness";
import { planVector, type VectorPlanRequest } from "../../src/renderer/src/assembly-wizard-model";
import type { VectorPrimerDesign } from "../../src/renderer/src/assembly-model";
import type { CreatePlan } from "../../src/renderer/src/components/assembly/assembly-helpers";
import {
  assemblyReadinessOf,
  preparationReadinessOf,
} from "../../src/renderer/src/components/assembly/assembly-derivations";

const SRC = "ACGTTGCAAGTCCTAGGCTA";
const RETAINED_AFTER_REPLACEMENT = 16;

function request(overrides: Partial<VectorPlanRequest> = {}): VectorPlanRequest {
  return {
    source: { documentId: "doc-vec", name: "vector", residues: SRC, topology: "circular" },
    region: "whole",
    selection: null,
    position: null,
    linearise: false,
    orientation: "+",
    ...overrides,
  };
}

function replacementPlan(): ReturnType<typeof planVector> {
  return planVector(
    request({
      linearization: "replace-region",
      selection: { kind: "range", start: 2, end: 6 },
    }),
  );
}

function directLinearPlan(): ReturnType<typeof planVector> {
  return planVector(
    request({
      linearization: "direct",
      source: {
        documentId: "doc-lin",
        name: "linear vector",
        residues: SRC,
        topology: "linear",
      },
    }),
  );
}

function design(residues: string): VectorPrimerDesign {
  return {
    forward: {
      name: "vector F",
      sequence: "ACGTTGCAAGTCCTAGGCTA",
      bindingStart: 0,
      bindingEnd: 20,
      tmCelsius: 60,
      gcPercent: 50,
    },
    reverse: {
      name: "vector R",
      sequence: "TAGCCTAGGACTTGCAACGT",
      bindingStart: 0,
      bindingEnd: 20,
      tmCelsius: 60,
      gcPercent: 50,
    },
    amplicon: { residues, length: residues.length },
  };
}

const READY_CREATE = {
  ok: true,
  payload: {},
  pcrCreations: [],
  features: undefined,
  primers: undefined,
  excluded: [],
} as unknown as CreatePlan;

function preparation(plan: ReturnType<typeof planVector>, vectorDesign: VectorPrimerDesign | null) {
  return preparationReadinessOf({
    source: {
      documentId: plan.ok ? (plan.part.source?.documentId ?? "doc-vec") : "doc-vec",
      revision: 0,
      topology: plan.ok ? plan.part.topology : "circular",
    },
    plan,
    primerDesign: vectorDesign,
    overlaps: [],
  });
}

function args(
  prepared: ReturnType<typeof preparation>,
  plan: ReturnType<typeof planVector>,
  overrides: Partial<Parameters<typeof assemblyReadinessOf>[0]> = {},
): Parameters<typeof assemblyReadinessOf>[0] {
  return {
    preparation: prepared,
    hasVectorSource: true,
    plan,
    templateRows: 0,
    designedTemplateRows: 0,
    overlapValid: true,
    hasProduct: true,
    productChoice: { count: 1, selectedLength: SRC.length },
    calculating: false,
    outcome: { ok: true, mode: "gibson", products: [{} as never], warnings: [] },
    createPlan: READY_CREATE,
    ...overrides,
  };
}

describe("GP3 readiness remedy", () => {
  it("publishes exactly one blocker for a missing template pair", () => {
    const plan = directLinearPlan();
    const result = assemblyReadinessOf(
      args(preparation(plan, null), plan, {
        templateRows: 1,
        designedTemplateRows: 0,
      }),
    );
    expect(result.phase).toBe("blocked");
    if (result.phase === "ready") return;
    expect(result.reason.code).toBe("assembly.wizard.primers-required");
    // The pair is designed on the Product tab; the blocker must open it.
    expect(result.reason.tab).toBe("product");
    expect(result.reason.nextAction).toContain("Product");
    // One remedy only: the result carries a single reason object, not a list.
    expect(Array.isArray(result.reason)).toBe(false);
  });

  it("keeps the vector-primer code stable on the Vector tab", () => {
    const plan = replacementPlan();
    const prepared = preparation(plan, null);
    expect(prepared.requiresPcr).toBe(true);
    expect(prepared.retainedLength).toBe(RETAINED_AFTER_REPLACEMENT);
    const result = assemblyReadinessOf(args(prepared, plan));
    expect(result.phase).toBe("blocked");
    if (result.phase === "ready") return;
    expect(result.reason.code).toBe(VECTOR_PRIMERS_REQUIRED_CODE);
    expect(VECTOR_PRIMERS_REQUIRED_CODE).toBe("assembly.wizard.vector-primers-required");
    expect(result.reason.tab).toBe("vector");
    expect(Array.isArray(result.reason)).toBe(false);
  });

  it("sends a missing vector source to the source control on the Vector tab", () => {
    const plan = replacementPlan();
    const result = assemblyReadinessOf(
      args(preparation(plan, null), plan, { hasVectorSource: false }),
    );
    expect(result.phase).toBe("blocked");
    if (result.phase === "ready") return;
    expect(result.reason.code).toBe("assembly.wizard.vector-source-missing");
    expect(result.reason.tab).toBe("vector");
  });

  it("publishes no blocker at all in the ready phase", () => {
    const plan = replacementPlan();
    const prepared = preparation(plan, design(plan.ok ? plan.part.residues : SRC));
    const result = assemblyReadinessOf(args(prepared, plan));
    expect(result.phase).toBe("ready");
    expect("reason" in result).toBe(false);
  });

  it("lets a current error outrank a blocked prerequisite, still one reason", () => {
    const plan = directLinearPlan();
    const result = assemblyReadinessOf(
      args(preparation(plan, null), plan, {
        templateRows: 1,
        designedTemplateRows: 0,
        outcome: {
          ok: false,
          mode: "gibson",
          code: "science.gibson-assembly.no-circular-product",
          message: "no overlap",
        },
      }),
    );
    expect(result.phase).toBe("error");
    if (result.phase === "ready") return;
    expect(result.reason.code).toBe("science.gibson-assembly.no-circular-product");
    expect(Array.isArray(result.reason)).toBe(false);
  });

  it("blocks a second Assemble over the plan whose product was just created", () => {
    const plan = replacementPlan();
    const prepared = preparation(plan, design(plan.ok ? plan.part.residues : SRC));
    // The same plan is ready while nothing has been created from it.
    expect(assemblyReadinessOf(args(prepared, plan)).phase).toBe("ready");
    const created = assemblyReadinessOf(args(prepared, plan, { alreadyCreated: true }));
    expect(created.phase).toBe("blocked");
    if (created.phase === "ready") return;
    expect(created.reason.code).toBe("assembly.wizard.product-created");
    expect(created.reason.tab).toBe("product");
    expect(created.reason.nextAction).toContain("Change the assembly design");
    // One remedy only: the result carries a single reason object, not a list.
    expect(Array.isArray(created.reason)).toBe(false);
  });
});
