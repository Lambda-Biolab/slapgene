/**
 * The orchestrator's canonical readiness derivation.
 *
 * These are hand-computed plans over one 20 bp circular vector, so every
 * expectation is arithmetic on the literals below, not a science answer. The
 * science path itself is covered by the lane tests; this file pins the one
 * readiness value the shell renders.
 */
import { describe, expect, it } from "vitest";

import { VECTOR_PRIMERS_REQUIRED_CODE } from "../../src/renderer/src/assembly-readiness";
import { planVector, type VectorPlanRequest } from "../../src/renderer/src/assembly-wizard-model";
import type { VectorPrimerDesign } from "../../src/renderer/src/assembly-model";
import type { CreatePlan } from "../../src/renderer/src/components/assembly/assembly-helpers";
import {
  assemblyReadinessOf,
  candidatesForTopology,
  initialRowSeq,
  initialRows,
  preparationReadinessOf,
  vectorOverlapsOf,
} from "../../src/renderer/src/components/assembly/assembly-derivations";
import type {
  FragmentRow,
  RowDesign,
} from "../../src/renderer/src/components/assembly/assembly-helpers";

/** One 20 bp circular source. Remove 2-6 (4 bp) leaves 16 bp. */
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

function replacementPlan() {
  const plan = planVector(
    request({
      linearization: "replace-region",
      selection: { kind: "range", start: 2, end: 6 },
    }),
  );
  if (!plan.ok) throw new Error(plan.message);
  return plan;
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

function row(overrides: Partial<FragmentRow> = {}): FragmentRow {
  return {
    rowKey: "row-1",
    kind: "document",
    documentId: "doc-insert",
    name: "Insert",
    pastedResidues: "",
    region: "whole",
    selection: null,
    orientation: "+",
    sourceMode: "direct",
    design: null,
    ...overrides,
  };
}

describe("preparation readiness", () => {
  it("reads requiresPcr and the removed span from the resolved facts", () => {
    const plan = replacementPlan();
    const preparation = preparationReadinessOf({
      source: { documentId: "doc-vec", revision: 0, topology: "circular" },
      plan,
      primerDesign: null,
      overlaps: [],
    });
    expect(preparation.requiresPcr).toBe(true);
    expect(preparation.removed).toEqual({ kind: "range", start: 2, end: 6 });
    expect(preparation.retainedLength).toBe(RETAINED_AFTER_REPLACEMENT);
    expect(preparation.ampliconIdentity).toBe("missing");
  });

  it("reports the source arc the inverse-PCR amplicon covers", () => {
    const plan = replacementPlan();
    const preparation = preparationReadinessOf({
      source: { documentId: "doc-vec", revision: 0, topology: "circular" },
      plan,
      primerDesign: design(plan.part.residues),
      overlaps: [],
    });
    // Remove 2-6: the kept complement is [6, 20) + [0, 2), so the product
    // starts at source position 6 and returns across the origin to 2.
    expect(preparation.amplicon).toEqual({
      residues: plan.part.residues,
      length: RETAINED_AFTER_REPLACEMENT,
      start: 6,
      end: 2,
      sourceLength: RETAINED_AFTER_REPLACEMENT,
    });
  });

  it("marks an equal-length but different amplicon as differing", () => {
    const plan = replacementPlan();
    const planned = plan.part.residues;
    const different = `${planned.slice(0, -1)}${planned.endsWith("A") ? "C" : "A"}`;
    const preparation = preparationReadinessOf({
      source: { documentId: "doc-vec", revision: 0, topology: "circular" },
      plan,
      primerDesign: design(different),
      overlaps: [],
    });
    expect(different.length).toBe(planned.length);
    expect(different).not.toBe(planned);
    expect(preparation.ampliconIdentity).toBe("differs");
  });

  it("matches only the byte-identical amplicon", () => {
    const plan = replacementPlan();
    const preparation = preparationReadinessOf({
      source: { documentId: "doc-vec", revision: 0, topology: "circular" },
      plan,
      primerDesign: design(plan.part.residues),
      overlaps: [],
    });
    expect(preparation.ampliconIdentity).toBe("matches");
  });

  it("reports no PCR requirement for a direct linearisation", () => {
    const plan = planVector(
      request({
        linearization: "direct",
        source: { documentId: "doc-lin", name: "linear vector", residues: SRC, topology: "linear" },
      }),
    );
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const preparation = preparationReadinessOf({
      source: { documentId: "doc-lin", revision: 0, topology: "linear" },
      plan,
      primerDesign: null,
      overlaps: [],
    });
    expect(preparation.requiresPcr).toBe(false);
    expect(preparation.ampliconIdentity).toBe("not-required");
  });
});

describe("blocked readiness", () => {
  function blockedReason(
    input: Parameters<typeof assemblyReadinessOf>[0],
  ): { readonly code: string; readonly tab: string; readonly nextAction: string } | null {
    const result = assemblyReadinessOf(input);
    return result.phase === "ready" ? null : result.reason;
  }

  function argsFor(
    plan: ReturnType<typeof replacementPlan>,
  ): Parameters<typeof assemblyReadinessOf>[0] {
    return {
      preparation: preparationReadinessOf({
        source: { documentId: "doc-vec", revision: 0, topology: "circular" },
        plan,
        primerDesign: null,
        overlaps: [],
      }),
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
    };
  }

  it("names the Vector tab and the unified next action for a missing inverse-PCR pair", () => {
    const reason = blockedReason(argsFor(replacementPlan()));
    expect(reason?.code).toBe(VECTOR_PRIMERS_REQUIRED_CODE);
    expect(reason?.tab).toBe("vector");
    expect(reason?.nextAction).toBe("Design the required vector and template PCR primers");
  });

  it("blocks on a differing amplicon before the fragment step", () => {
    const plan = replacementPlan();
    const base = argsFor(plan);
    const reason = blockedReason({
      ...base,
      preparation: preparationReadinessOf({
        source: { documentId: "doc-vec", revision: 0, topology: "circular" },
        plan,
        primerDesign: design(`${plan.part.residues.slice(0, -1)}A`),
        overlaps: [],
      }),
    });
    expect(reason?.code).toBe("assembly.wizard.vector-pcr-identity");
  });

  it("names the Fragments tab when a template row has no pair", () => {
    const plan = planVector(
      request({
        linearization: "direct",
        source: { documentId: "doc-lin", name: "linear vector", residues: SRC, topology: "linear" },
      }),
    );
    if (!plan.ok) throw new Error(plan.message);
    const reason = blockedReason({
      ...argsFor(replacementPlan()),
      plan,
      preparation: preparationReadinessOf({
        source: { documentId: "doc-lin", revision: 0, topology: "linear" },
        plan,
        primerDesign: null,
        overlaps: [],
      }),
      templateRows: 1,
      designedTemplateRows: 0,
    });
    expect(reason?.code).toBe("assembly.wizard.primers-required");
    // GP3: the pair is designed on the Product tab, not the Fragments tab.
    expect(reason?.tab).toBe("product");
  });
});

describe("assembly readiness", () => {
  const plan = replacementPlan();

  function readiness(overrides: Partial<Parameters<typeof assemblyReadinessOf>[0]> = {}) {
    const preparation =
      overrides.preparation ??
      preparationReadinessOf({
        source: { documentId: "doc-vec", revision: 0, topology: "circular" },
        plan,
        primerDesign: design(plan.part.residues),
        overlaps: [],
      });
    return assemblyReadinessOf({
      preparation,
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
    });
  }

  it("is ready only with a matching amplicon and a valid create projection", () => {
    expect(readiness().phase).toBe("ready");
  });

  it("is blocked while the vector preparation is calculating", () => {
    const result = readiness({ calculating: true });
    expect(result.phase).toBe("calculating");
  });

  it("treats a science refusal as the current error", () => {
    const result = readiness({
      outcome: {
        ok: false,
        mode: "gibson",
        code: "science.gibson.no-product",
        message: "no overlap",
      },
    });
    expect(result.phase).toBe("error");
    if (result.phase !== "ready") {
      expect(result.reason.code).toBe("science.gibson.no-product");
      expect(result.reason.tab).toBe("product");
    }
  });

  it("treats a failed create projection as an error", () => {
    const result = readiness({
      createPlan: { ok: false, message: "a feature crosses the junction" },
    });
    expect(result.phase).toBe("error");
    if (result.phase !== "ready") {
      expect(result.reason.code).toBe("assembly.wizard.create-invalid");
    }
  });
});

describe("vector overlaps", () => {
  it("reports short tails against the declared minimum", () => {
    const designed = {
      pair: {
        forward: { tail: "ACGT" },
        reverse: { tail: "ACGTACGTACGTACGTACGT" },
      },
      amplicon: {
        residues: SRC,
        length: SRC.length,
        start: 0,
        end: SRC.length,
        sourceLength: SRC.length,
      },
      origin: "designed",
      refusal: null,
      circularAssembly: true,
    } as unknown as RowDesign;
    const overlaps = vectorOverlapsOf({
      rows: [row({ sourceMode: "template", design: designed })],
      circularOnly: true,
      minimum: 10,
    });
    expect(overlaps).toHaveLength(2);
    expect(overlaps[0]?.valid).toBe(false);
    expect(overlaps[0]?.detail).toContain("4 bp");
    expect(overlaps[1]?.valid).toBe(true);
  });
});

describe("single-insert initialization", () => {
  it("opens the one-insert entry on exactly one empty slot", () => {
    const rows = initialRows("single", true);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ rowKey: "row-1", documentId: "", kind: "document" });
    expect(initialRowSeq("single", true)).toBe(1);
  });

  it("keeps the multi entry on its two rows", () => {
    expect(initialRows("multi", true)).toHaveLength(2);
    expect(initialRowSeq("multi", true)).toBe(2);
  });

  it("does not add rows for a non-terminal-homology entry", () => {
    expect(initialRows("single", false)).toHaveLength(0);
    expect(initialRowSeq("single", false)).toBe(0);
  });
});

describe("declared product topology", () => {
  it("filters candidates to the declared topology", () => {
    const products = [{ topology: "linear" as const }, { topology: "circular" as const }];
    expect(candidatesForTopology(products, "linear").map((product) => product.topology)).toEqual([
      "linear",
    ]);
    expect(candidatesForTopology(products, "circular").map((product) => product.topology)).toEqual([
      "circular",
    ]);
  });

  it("reports a missing candidate of the requested topology as the current error", () => {
    const plan = replacementPlan();
    const preparation = preparationReadinessOf({
      source: { documentId: "doc-vec", revision: 0, topology: "circular" },
      plan,
      primerDesign: design(plan.part.residues),
      overlaps: [],
    });
    const result = assemblyReadinessOf({
      preparation,
      hasVectorSource: true,
      plan,
      templateRows: 0,
      designedTemplateRows: 0,
      overlapValid: true,
      hasProduct: true,
      productChoice: { count: 1, selectedLength: SRC.length },
      calculating: false,
      planError: {
        code: "assembly.product.topology-unavailable",
        message: "The science found no linear product for this plan",
      },
      outcome: { ok: true, mode: "gibson", products: [{} as never], warnings: [] },
      createPlan: READY_CREATE,
    });
    expect(result.phase).toBe("error");
    if (result.phase !== "ready") {
      expect(result.reason.code).toBe("assembly.product.topology-unavailable");
    }
  });
});
