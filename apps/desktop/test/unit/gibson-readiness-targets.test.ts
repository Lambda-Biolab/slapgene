import { describe, expect, it } from "vitest";

import type { AssemblyReadiness } from "../../src/renderer/src/assembly-readiness";
import { assemblyReadinessOf } from "../../src/renderer/src/components/assembly/assembly-derivations";
import type { PreparationReadiness } from "../../src/renderer/src/assembly-readiness";
import type { PartPlanOutcome } from "../../src/renderer/src/assembly-wizard-model";

/**
 * GP3 readiness targets: every blocker names the one element that clears it.
 *
 * The shipped contract already names a code, a message, a tab and a next
 * action. GP3 adds the focusable target; the tab/message contract must not
 * move while it does.
 */

const PREPARATION: PreparationReadiness = {
  sourceDocumentId: "doc-vector",
  sourceRevision: 3,
  topology: "circular",
  removed: null,
  retainedLength: 7235,
  requiresPcr: false,
  primerDesign: null,
  amplicon: null,
  ampliconIdentity: "not-required",
  overlaps: [],
};

const PLAN: PartPlanOutcome = {
  ok: true,
  part: {
    rowKey: "vector",
    name: "Vector",
    residues: "ACGTACGTAC",
    topology: "circular",
    orientation: "+",
    origin: 0,
    length: 10,
  },
};

function reasonOf(
  overrides: Partial<Parameters<typeof assemblyReadinessOf>[0]>,
): AssemblyReadiness {
  return assemblyReadinessOf({
    preparation: PREPARATION,
    hasVectorSource: true,
    plan: PLAN,
    templateRows: 0,
    designedTemplateRows: 0,
    overlapValid: true,
    hasProduct: true,
    productChoice: { count: 1, selectedLength: 10 },
    calculating: false,
    outcome: null,
    createPlan: null,
    ...overrides,
  });
}

function blockedOf(overrides: Partial<Parameters<typeof assemblyReadinessOf>[0]>) {
  const readiness = reasonOf(overrides);
  if (readiness.phase !== "blocked" && readiness.phase !== "error") {
    throw new Error(`expected a blocker, got ${readiness.phase}`);
  }
  return readiness.reason;
}

describe("assemblyReadinessOf targets", () => {
  it("points a missing vector source at the source picker", () => {
    const remedy = blockedOf({ hasVectorSource: false });
    expect(remedy.code).toBe("assembly.wizard.vector-source-missing");
    expect(remedy.target).toEqual({ kind: "source-picker", occurrenceId: "vector" });
  });

  it("keeps the pinned vector-primer code and points at the pair design", () => {
    const remedy = blockedOf({
      preparation: { ...PREPARATION, requiresPcr: true, ampliconIdentity: "missing" },
    });
    expect(remedy.code).toBe("assembly.wizard.vector-primers-required");
    expect(remedy.tab).toBe("vector");
    expect(remedy.target).toEqual({ kind: "primer-design", occurrenceId: "vector" });
  });

  it("points a differing vector amplicon at the pair design", () => {
    const remedy = blockedOf({
      preparation: { ...PREPARATION, requiresPcr: true, ampliconIdentity: "differs" },
    });
    expect(remedy.code).toBe("assembly.wizard.vector-pcr-identity");
    expect(remedy.tab).toBe("vector");
    expect(remedy.target).toEqual({ kind: "primer-design", occurrenceId: "vector" });
  });

  it("points a vector refusal at the control its source names", () => {
    const remedy = blockedOf({
      plan: { ok: false, code: "assembly.vector.empty-vector", message: "No residues" },
    });
    expect(remedy.target).toEqual({ kind: "source-picker", occurrenceId: "vector" });

    const circular = blockedOf({
      plan: { ok: false, code: "assembly.wizard.pcr-requires-circular", message: "Use PCR" },
    });
    expect(circular.target).toEqual({ kind: "action", actionId: "vector-mode", tab: "vector" });

    const cut = blockedOf({
      plan: { ok: false, code: "assembly.wizard.no-cut-site", message: "Choose a cut" },
    });
    expect(cut.target).toEqual({ kind: "action", actionId: "vector-cuts", tab: "vector" });

    const region = blockedOf({
      plan: { ok: false, code: "assembly.wizard.preparation-needed", message: "Prepare" },
    });
    expect(region.target).toEqual({ kind: "action", actionId: "vector-mode", tab: "vector" });
  });

  it("blocks a refused vector-primer edit by its own name over other refusals", () => {
    const remedy = blockedOf({
      vectorEditRefusal: {
        code: "science.gibson-pcr.amplification-failed",
        message: "The edited vector pair does not amplify the original template",
      },
      planError: { code: "assembly.wizard.product-missing", message: "No product" },
    });
    expect(remedy.code).toBe("science.gibson-pcr.amplification-failed");
    expect(remedy.message).toBe("The edited vector pair does not amplify the original template");
    expect(remedy.tab).toBe("vector");
    expect(remedy.target).toEqual({ kind: "primer-design", occurrenceId: "vector" });
  });

  it("points missing fragment pairs at the primer-design action on the Product tab", () => {
    const remedy = blockedOf({ templateRows: 2, designedTemplateRows: 1 });
    expect(remedy.code).toBe("assembly.wizard.primers-required");
    expect(remedy.tab).toBe("product");
    expect(remedy.target).toEqual({ kind: "primer-design", occurrenceId: "fragment" });
  });

  it("points an invalid overlap at its own input", () => {
    const remedy = blockedOf({ overlapValid: false });
    expect(remedy.target).toEqual({ kind: "action", actionId: "overlap-input", tab: "product" });
  });

  it("leaves a missing product as a named blocker with no fake control", () => {
    const remedy = blockedOf({ hasProduct: false });
    expect(remedy.code).toBe("assembly.wizard.product-missing");
    expect(remedy.target).toBeNull();
  });

  it("points an unselected or empty product at the product list", () => {
    expect(blockedOf({ productChoice: { count: 2, selectedLength: null } }).target).toEqual({
      kind: "product-list",
    });
    expect(blockedOf({ productChoice: { count: 1, selectedLength: 0 } }).target).toEqual({
      kind: "product-list",
    });
  });

  it("keeps named science and create refusals without a fake Product control", () => {
    const refusal = blockedOf({
      outcome: {
        ok: false,
        mode: "gibson",
        code: "science.gibson-assembly.no-product",
        message: "No product",
      },
    });
    expect(refusal.target).toBeNull();

    const create = blockedOf({
      createPlan: { ok: false, message: "Features cross a junction" },
    });
    expect(create.code).toBe("assembly.wizard.create-invalid");
    expect(create.target).toBeNull();
  });

  it("publishes the calculating remedy with no target", () => {
    const readiness = reasonOf({ calculating: true });
    if (readiness.phase !== "calculating") throw new Error(`got ${readiness.phase}`);
    expect(readiness.reason.target).toBeNull();
  });

  it("names the fragment row's own controls for a row-shaped plan refusal", () => {
    const remedy = blockedOf({
      planError: {
        code: "assembly.wizard.empty-fragment",
        message: '"Insert" has no residues; choose an open DNA document or paste a sequence',
      },
    });
    expect(remedy.tab).toBe("fragments");
    expect(remedy.target).toEqual({ kind: "source-picker", occurrenceId: "fragment" });
    expect(remedy.nextAction).toContain("paste a sequence");

    const region = blockedOf({
      planError: { code: "assembly.wizard.no-selection", message: "Select a region" },
    });
    expect(region.target).toEqual({ kind: "range-editor", occurrenceId: "fragment" });

    const pair = blockedOf({
      planError: { code: "assembly.wizard.primers-required", message: "Design a pair" },
    });
    expect(pair.tab).toBe("product");
    expect(pair.target).toEqual({ kind: "primer-design", occurrenceId: "fragment" });
  });

  it("publishes no blocker and therefore no target when ready", () => {
    const readiness = assemblyReadinessOf({
      preparation: PREPARATION,
      hasVectorSource: true,
      plan: PLAN,
      templateRows: 0,
      designedTemplateRows: 0,
      overlapValid: true,
      hasProduct: true,
      productChoice: { count: 1, selectedLength: 10 },
      calculating: false,
      outcome: null,
      createPlan: {
        ok: true,
        payload: {} as never,
        pcrCreations: [],
        features: undefined,
        primers: undefined,
        excluded: [],
        partial: [],
        clipped: [],
        identities: [],
        pcrDocuments: [],
        pcrDocumentRefusals: [],
      },
    });
    expect(readiness.phase).toBe("ready");
    expect("reason" in readiness).toBe(false);
  });
});
