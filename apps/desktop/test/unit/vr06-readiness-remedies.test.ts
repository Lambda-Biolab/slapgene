/**
 * VR06 readiness/remedy and duplicate-control regression coverage.
 *
 * Pure readiness assertions drive literal plans and fixture outcomes; the
 * static-markup assertions pin the real controls and their focus hooks without
 * claiming a mounted Electron surface. Real execution/focus return is covered
 * by the coordinator Electron specs.
 */
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { moleculeDocumentFromDraft } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  VECTOR_PRIMERS_REQUIRED_CODE,
  remedyFocusSelectorFor,
  remedyLabelFor,
  remedyTabFor,
  remedyTargetFor,
  type AssemblyReadiness,
  type PreparationReadiness,
  type ReadinessRemedy,
} from "../../src/renderer/src/assembly-readiness";
import type { PartPlanOutcome } from "../../src/renderer/src/assembly-wizard-model";
import {
  compositionText,
  rowPlan,
  runRowParts,
  type CreatePlan,
  type FragmentRow,
} from "../../src/renderer/src/components/assembly/assembly-helpers";
import { FragmentRowEditor } from "../../src/renderer/src/components/assembly/fragment-row-editor";
import {
  assemblyReadinessOf,
  gibsonCalloutsFor,
  productRemedyOf,
  selectedProductJunctionsFor,
  vectorOverlapsOf,
} from "../../src/renderer/src/components/assembly/assembly-derivations";
import {
  circularTerminalRefusal,
  duplicateNameRefusal,
  missingTailRefusal,
  refusedRowRefusal,
  staleFlagRefusal,
} from "../../src/renderer/src/components/assembly/assembly-refusals";
import { GibsonReadinessPanel } from "../../src/renderer/src/components/assembly/gibson-readiness";
import {
  VectorStepPanel,
  VectorValidationQuadrant,
} from "../../src/renderer/src/components/assembly/vector-step";
import {
  FragmentsStepPanel,
  fragmentRemedyHostable,
  type FragmentsStepProps,
} from "../../src/renderer/src/components/assembly/fragments-step";
import { ProductTopologyChoice } from "../../src/renderer/src/components/assembly/linear-topology-choice";
import {
  ProductValidationQuadrant,
  ProductsTable,
} from "../../src/renderer/src/components/assembly/product-step";
import {
  disambiguatedDisplayNames,
  goldenGateDigestOptions,
  goldenGateEnzymeOption,
  type AssemblyPrimerPairView,
  type AssemblyProductView,
} from "../../src/renderer/src/assembly-model";
import {
  HistorySourceLegend,
  recordedSourceRows,
} from "../../src/renderer/src/components/HistorySourceLegend";
import type { CreateDocumentPayload } from "../../src/shared/ipc";
import { ProductPreview } from "../../src/renderer/src/components/wizard/ProductPreview";

const SRC = "ACGTTGCAAGTCCTAGGCTA";
const READY_CREATE = {
  ok: true,
  payload: {} as CreateDocumentPayload,
  pcrCreations: [],
  features: undefined,
  primers: undefined,
  excluded: [],
  partial: [],
  clipped: [],
  identities: [],
  pcrDocuments: [],
  pcrDocumentRefusals: [],
} as unknown as CreatePlan;

function preparation(overrides: Partial<PreparationReadiness> = {}): PreparationReadiness {
  return {
    sourceDocumentId: "doc-vec",
    sourceRevision: 1,
    topology: "circular",
    removed: null,
    retainedLength: 20,
    requiresPcr: false,
    primerDesign: null,
    amplicon: null,
    ampliconIdentity: "not-required",
    overlaps: [],
    ...overrides,
  };
}

const PLAN: PartPlanOutcome = {
  ok: true,
  part: {
    rowKey: "vector",
    name: "Vector",
    residues: SRC,
    topology: "linear",
    orientation: "+",
    origin: 0,
    length: SRC.length,
  },
};

function args(overrides: Partial<Parameters<typeof assemblyReadinessOf>[0]> = {}) {
  return {
    preparation: preparation(),
    hasVectorSource: true,
    plan: PLAN,
    templateRows: 0,
    designedTemplateRows: 0,
    overlapValid: true,
    hasProduct: true,
    productChoice: { count: 1, selectedLength: SRC.length },
    calculating: false,
    outcome: null,
    createPlan: READY_CREATE,
    ...overrides,
  };
}

function blockedReason(overrides: Parameters<typeof assemblyReadinessOf>[0]) {
  const result = assemblyReadinessOf(overrides);
  if (result.phase === "ready" || result.phase === "calculating") {
    throw new Error(`expected an error/blocker, got ${result.phase}`);
  }
  return result;
}

function occurrence(html: string, needle: string): number {
  return html.split(needle).length - 1;
}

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

function readiness(reason: ReadinessRemedy): AssemblyReadiness {
  return { phase: "blocked", preparation: preparation(), reason };
}

describe("VR06 typed refusal-to-remedy mapping", () => {
  it("maps each newly wired refusal to its real control and imperative label", () => {
    const cases: readonly {
      readonly overrides: Partial<Parameters<typeof assemblyReadinessOf>[0]>;
      readonly code: string;
      readonly target: Parameters<typeof remedyTabFor>[0];
      readonly tab: "vector" | "fragments" | "product";
      readonly label: string;
      readonly nextAction: RegExp;
    }[] = [
      {
        overrides: {
          planError: {
            code: "assembly.wizard.circular-terminal-row",
            message: "Circular row is not prepared",
            remedyTarget: {
              kind: "action",
              actionId: "fragment-preparation",
              tab: "fragments",
              rowKey: "row-1",
            },
          },
        },
        code: "assembly.wizard.circular-terminal-row",
        target: {
          kind: "action",
          actionId: "fragment-preparation",
          tab: "fragments",
          rowKey: "row-1",
        },
        tab: "fragments",
        label: "Prepare the fragment row",
        nextAction: /PCR template|prepared linear/u,
      },
      {
        overrides: {
          planError: {
            code: "assembly.wizard.preparation-required",
            message: "Selected region is not prepared DNA",
            remedyTarget: {
              kind: "action",
              actionId: "fragment-preparation",
              tab: "fragments",
              rowKey: "row-1",
            },
          },
        },
        code: "assembly.wizard.preparation-required",
        target: {
          kind: "action",
          actionId: "fragment-preparation",
          tab: "fragments",
          rowKey: "row-1",
        },
        tab: "fragments",
        label: "Prepare the fragment row",
        nextAction: /PCR template|prepared linear/u,
      },
      {
        overrides: {
          planError: {
            code: "assembly.wizard.duplicate-fragment",
            message: "Two rows share a name",
            remedyTarget: {
              kind: "action",
              actionId: "fragment-name",
              tab: "fragments",
              rowKey: "row-2",
            },
          },
        },
        code: "assembly.wizard.duplicate-fragment",
        target: {
          kind: "action",
          actionId: "fragment-name",
          tab: "fragments",
          rowKey: "row-2",
        },
        tab: "fragments",
        label: "Rename the duplicate fragment",
        nextAction: /Rename/u,
      },
      {
        overrides: {
          planError: {
            code: "assembly.wizard.tail-missing",
            message: "A tail is empty",
            remedyTarget: { kind: "primer-design", occurrenceId: "fragment" },
          },
        },
        code: "assembly.wizard.tail-missing",
        target: { kind: "primer-design", occurrenceId: "fragment" },
        tab: "product",
        label: "Redesign PCR primers",
        nextAction: /Redesign the PCR primers/u,
      },
      {
        overrides: {
          planError: {
            code: "assembly.wizard.circular-flag-mismatch",
            message: "Primers were designed for the other topology",
            remedyTarget: { kind: "primer-design", occurrenceId: "fragment" },
          },
        },
        code: "assembly.wizard.circular-flag-mismatch",
        target: { kind: "primer-design", occurrenceId: "fragment" },
        tab: "product",
        label: "Redesign PCR primers",
        nextAction: /declared product topology/u,
      },
      {
        overrides: {
          planError: {
            code: "research.refused-row-pair",
            message: "The designed pair would not amplify the insert",
            remedyTarget: { kind: "primer-design", occurrenceId: "fragment" },
          },
        },
        code: "research.refused-row-pair",
        target: { kind: "primer-design", occurrenceId: "fragment" },
        tab: "product",
        label: "Design PCR primers",
        nextAction: /Redesign the PCR primers/u,
      },
      {
        overrides: {
          planError: {
            code: "assembly.product.topology-unavailable",
            message: "No linear product was found",
          },
        },
        code: "assembly.product.topology-unavailable",
        target: { kind: "action", actionId: "product-topology", tab: "fragments" },
        tab: "fragments",
        label: "Choose the product topology",
        nextAction: /other Product topology/u,
      },
      {
        overrides: {
          planError: {
            code: "science.golden-gate-assembly.pcr-then-digest-unsupported",
            message: "PCR-then-digest is unsupported",
          },
        },
        code: "science.golden-gate-assembly.pcr-then-digest-unsupported",
        target: { kind: "action", actionId: "gg-digest", tab: "vector" },
        tab: "vector",
        label: "Choose the supported digestion path",
        nextAction: /Golden Gate digestion/u,
      },
      {
        overrides: {
          outcome: {
            ok: false,
            mode: "golden-gate",
            code: "science.golden-gate-assembly.incompatible-junction",
            message: "Junction 0 is incompatible",
          },
        },
        code: "science.golden-gate-assembly.incompatible-junction",
        target: { kind: "action", actionId: "fragment-order", tab: "fragments" },
        tab: "fragments",
        label: "Reorder or reverse the fragment rows",
        nextAction: /Reorder or reverse/u,
      },
      {
        overrides: {
          planError: {
            code: "assembly.wizard.too-few-parts",
            message: "An assembly needs at least two parts",
          },
        },
        code: "assembly.wizard.too-few-parts",
        target: { kind: "action", actionId: "fragment-add", tab: "fragments" },
        tab: "fragments",
        label: "Add a fragment row",
        nextAction: /Add a fragment row/u,
      },
    ];
    for (const expected of cases) {
      const remedy = blockedReason(args(expected.overrides));
      expect(remedy.reason.code, JSON.stringify(expected.target)).toBe(expected.code);
      expect(remedy.reason.target, expected.code).toEqual(expected.target);
      expect(remedy.reason.tab, expected.code).toBe(expected.tab);
      expect(remedy.reason.nextAction, expected.code).toMatch(expected.nextAction);
      expect(remedyLabelFor(remedy.reason, remedy.reason.target), expected.code).toBe(
        expected.label,
      );
      expect(remedyTabFor(expected.target), expected.code).toBe(expected.tab);
      expect(remedyFocusSelectorFor(expected.target), expected.code).not.toBeNull();
    }
  });

  it("keeps owner-fixed design controls executable targets on their owning panels", () => {
    const vectorRequired = blockedReason(
      args({
        preparation: preparation({ requiresPcr: true, ampliconIdentity: "missing" }),
      }),
    );
    expect(vectorRequired.reason.code).toBe(VECTOR_PRIMERS_REQUIRED_CODE);
    expect(vectorRequired.reason.target).toEqual({
      kind: "primer-design",
      occurrenceId: "vector",
    });
    expect(remedyLabelFor(vectorRequired.reason, vectorRequired.reason.target)).toBe(
      "Design PCR primers",
    );
    expect(productRemedyOf(vectorRequired)).toMatchObject({
      label: "Design PCR primers",
      target: { kind: "primer-design", occurrenceId: "vector" },
    });

    const insertRequired = blockedReason(args({ templateRows: 2, designedTemplateRows: 1 }));
    expect(insertRequired.reason.code).toBe("assembly.wizard.primers-required");
    expect(insertRequired.reason.target).toEqual({
      kind: "primer-design",
      occurrenceId: "fragment",
    });
    expect(productRemedyOf(insertRequired)).toMatchObject({
      label: "Design PCR primers",
      target: { kind: "primer-design", occurrenceId: "fragment" },
    });
  });

  it("maps vector plan refusals to the vector control they name", () => {
    const cases: readonly [string, unknown][] = [
      ["assembly.vector.empty-vector", { kind: "source-picker", occurrenceId: "vector" }],
      [
        "assembly.wizard.pcr-requires-circular",
        { kind: "action", actionId: "vector-mode", tab: "vector" },
      ],
      ["assembly.vector.ambiguous-cut", { kind: "action", actionId: "vector-cuts", tab: "vector" }],
      ["assembly.wizard.no-selection", { kind: "action", actionId: "vector-range", tab: "vector" }],
    ];
    for (const [code, target] of cases) {
      const remedy = blockedReason(
        args({ plan: { ok: false, code, message: `refused: ${code}` } }),
      );
      expect(remedy.reason.target, code).toEqual(target);
    }
  });

  it("does not offer a fake remedy for named science or create refusals", () => {
    const science = blockedReason(
      args({
        outcome: {
          ok: false,
          mode: "gibson",
          code: "science.gibson-assembly.no-product",
          message: "No product",
        },
      }),
    );
    expect(science.reason.code).toBe("science.gibson-assembly.no-product");
    expect(science.reason.message).toBe("No product");
    expect(science.reason.target).toBeNull();
    expect(productRemedyOf(science)).toBeNull();

    const created = blockedReason(args({ alreadyCreated: true }));
    expect(created.reason.code).toBe("assembly.wizard.product-created");
    expect(created.reason.target).toBeNull();

    const missingVector = blockedReason(args({ hasVectorSource: false }));
    expect(missingVector.reason.code).toBe("assembly.wizard.vector-source-missing");
    expect(missingVector.reason.target).toEqual({
      kind: "source-picker",
      occurrenceId: "vector",
    });
    expect(remedyTabFor(missingVector.reason.target!)).toBe("vector");
  });

  it("maps design-policy overlap-invalid to the primer dialog, not an absent input", () => {
    const policy = blockedReason(args({ overlapValid: false, overlapInputEditable: false }));
    expect(policy.reason.code).toBe("assembly.wizard.overlap-invalid");
    expect(policy.reason.target).toEqual({
      kind: "primer-design",
      occurrenceId: "fragment",
    });
    expect(remedyLabelFor(policy.reason, policy.reason.target)).toBe("Fix the overlap policy");
    expect(productRemedyOf(policy)).toMatchObject({
      label: "Fix the overlap policy",
      target: { kind: "primer-design", occurrenceId: "fragment" },
    });

    const advanced = blockedReason(args({ overlapValid: false }));
    expect(advanced.reason.target).toEqual({
      kind: "action",
      actionId: "overlap-input",
      tab: "product",
    });
    expect(remedyLabelFor(advanced.reason, advanced.reason.target)).toBe("Fix the minimum overlap");

    const mixed = blockedReason(
      args({
        templateRows: 1,
        designedTemplateRows: 0,
        overlapValid: false,
        overlapInputEditable: false,
        planError: {
          code: "assembly.wizard.overlap-invalid",
          message: 'The minimum overlap must be a number of base pairs; "" is not',
        },
      }),
    );
    expect(mixed.phase).toBe("error");
    expect(mixed.reason.code).toBe("assembly.wizard.overlap-invalid");
    expect(mixed.reason.target).toEqual({
      kind: "primer-design",
      occurrenceId: "fragment",
    });
    expect(remedyLabelFor(mixed.reason, mixed.reason.target)).toBe("Fix the overlap policy");
  });

  it("preserves the create refusal's own code and keeps create blocked", () => {
    const created = blockedReason(
      args({
        createPlan: { ok: false, message: "The product has no name; type one on the Product tab" },
        createRefusal: {
          code: "assembly.wizard.create-name",
          message: "The product has no name; type one on the Product tab",
        },
      }),
    );
    expect(created.phase).toBe("error");
    expect(created.reason.code).toBe("assembly.wizard.create-name");
    expect(created.reason.target).toBeNull();
    expect(created.reason.nextAction).toContain("product name");

    const fallback = blockedReason(
      args({ createPlan: { ok: false, message: "The payload is invalid" } }),
    );
    expect(fallback.reason.code).toBe("assembly.wizard.create-invalid");
    expect(fallback.reason.target).toBeNull();
  });

  it("keeps a stale design blocker specific and creation disabled until recomputed", () => {
    const stale = blockedReason(
      args({
        templateRows: 1,
        designedTemplateRows: 0,
        staleDesign: true,
      }),
    );
    expect(stale.phase).toBe("blocked");
    expect(stale.reason.code).toBe("assembly.wizard.primers-required");
    expect(stale.reason.message).toMatch(/stale/iu);
    expect(stale.reason.target).toEqual({
      kind: "primer-design",
      occurrenceId: "fragment",
    });
    expect(productRemedyOf(stale)).toMatchObject({
      label: "Design PCR primers",
      target: { kind: "primer-design", occurrenceId: "fragment" },
    });
  });

  it("keeps a genuinely ready plan ready with create enabled", () => {
    const ready = assemblyReadinessOf(args());
    expect(ready.phase).toBe("ready");
    expect("reason" in ready).toBe(false);
  });

  it("maps a replace-region empty range to the visible vector range editor", () => {
    const plan: PartPlanOutcome = {
      ok: false,
      code: "assembly.wizard.empty-replaced-region",
      message:
        "The selected range removes every base, so no vector is left; keep at least one base",
    };
    for (const vectorLinearization of ["replace-region"] as const) {
      const blocked = blockedReason(args({ plan, vectorLinearization }));
      expect(blocked.phase).toBe("blocked");
      expect(blocked.reason.target).toEqual({ kind: "range-editor", occurrenceId: "vector" });
      expect(remedyLabelFor(blocked.reason, blocked.reason.target)).toBe("Edit the vector range");
      expect(blocked.reason.nextAction).toMatch(/range/iu);
      expect(remedyTabFor(blocked.reason.target!)).toBe("vector");

      const error = blockedReason(
        args({
          plan: PLAN,
          planError: { code: plan.code, message: plan.message },
          vectorLinearization,
        }),
      );
      expect(error.phase).toBe("error");
      expect(error.reason.target).toEqual({ kind: "range-editor", occurrenceId: "vector" });
      expect(remedyLabelFor(error.reason, error.reason.target)).toBe("Edit the vector range");
      expect(error.reason.nextAction).toMatch(/range/iu);
    }

    const cut = blockedReason(args({ plan, vectorLinearization: "restriction" }));
    expect(cut.reason.target).toEqual({ kind: "action", actionId: "vector-cuts", tab: "vector" });
    expect(remedyLabelFor(cut.reason, cut.reason.target)).toBe("Choose the vector cut site");
  });

  it("keeps an unanswered plan calculating instead of showing transient product-missing copy", () => {
    const result = assemblyReadinessOf(
      args({
        hasProduct: false,
        productChoice: { count: 0, selectedLength: null },
        calculating: true,
      }),
    );
    expect(result.phase).toBe("calculating");
    if (result.phase === "ready") return;
    expect(result.reason.code).toBe("assembly.wizard.calculating");
    expect(result.reason.message).not.toMatch(/No assembly product/iu);
  });

  it("gives candidate-not-declarable accurate next-action guidance with no fake control", () => {
    const remedy = blockedReason(
      args({
        planError: {
          code: "assembly.wizard.candidate-not-declarable",
          message:
            'The product places "Insert" at position 1, but the declared rows are "Vector" → "Insert"; a reordered product cannot be annotated',
        },
      }),
    );
    expect(remedy.phase).toBe("error");
    expect(remedy.reason.code).toBe("assembly.wizard.candidate-not-declarable");
    expect(remedy.reason.target).toBeNull();
    expect(remedy.reason.nextAction).not.toMatch(/Fix the plan|message names/iu);
    expect(remedy.reason.nextAction).toMatch(/fragment order or orientation/iu);
    expect(remedy.reason.nextAction.endsWith(".")).toBe(true);

    const html = renderToStaticMarkup(
      createElement(GibsonReadinessPanel, {
        readiness: {
          phase: "error",
          preparation: preparation(),
          reason: remedy.reason,
        },
        currentTab: "product",
        testId: "assembly-readiness-product",
      }),
    );
    expect(html).not.toContain('data-testid="assembly-readiness-product-action"');
    expect(html).not.toContain("Fix the plan the message names");
    expect(html).toContain("Open the Fragment step.");
  });
});

describe("VR06 row refusal targets keep occurrence identity", () => {
  it("names the circular row's preparation control by row key", () => {
    const refusal = circularTerminalRefusal({
      rows: [row()],
      planned: [
        {
          plan: {
            part: {
              topology: "circular",
              sourceTopology: "circular",
              physicalEnds: "none",
            },
          },
        },
      ],
      circularOnly: false,
    });
    expect(refusal?.code).toBe("assembly.wizard.circular-terminal-row");
    expect(refusal?.remedyTarget).toEqual({
      kind: "action",
      actionId: "fragment-preparation",
      tab: "fragments",
      rowKey: "row-1",
    });
  });

  it("allows two distinct rows that share a display name", () => {
    const refusal = duplicateNameRefusal(
      [row({ rowKey: "row-1", name: "Insert" }), row({ rowKey: "row-2", name: "Insert" })],
      true,
    );
    expect(refusal).toBeNull();
  });

  it("keeps a refused row pair's own code and points at the primer design", () => {
    const refusal = refusedRowRefusal(
      [
        row({
          sourceMode: "template",
          design: {
            pair: { forward: { tail: "" }, reverse: { tail: "" } },
            amplicon: null,
            refusal: { code: "science.pcr.refused", message: "No pair" },
          } as never,
        }),
      ],
      true,
    );
    expect(refusal).toMatchObject({
      code: "science.pcr.refused",
      message: "No pair",
      remedyTarget: { kind: "primer-design", occurrenceId: "fragment" },
    });
  });

  it("keeps the failing non-active row key on multi-row source and range refusals", () => {
    const document = moleculeDocumentFromDraft({
      documentId: "doc-insert",
      name: "Insert donor",
      molecule: "dna",
      topology: "linear",
      residues: SRC,
    });
    const rows = [
      row({ rowKey: "row-1", documentId: "doc-insert", name: "Insert one" }),
      row({ rowKey: "row-2", documentId: "", name: "Fragment 2" }),
    ];
    const planned = rows.map((entry) => ({
      row: entry,
      plan: rowPlan(entry, [document], () => null),
    }));
    expect(planned[0]?.plan.part).not.toBeNull();
    expect(planned[1]?.plan.error).toMatchObject({
      code: "assembly.wizard.empty-fragment",
      rowKey: "row-2",
    });
    const parts = runRowParts({
      rows,
      planned,
      documents: [document],
      selectionFor: () => null,
      isTerminalHomology: true,
    });
    expect(parts.ok).toBe(false);
    if (parts.ok) return;
    expect(parts).toMatchObject({ code: "assembly.wizard.empty-fragment", rowKey: "row-2" });

    const source = blockedReason(args({ planError: parts }));
    expect(source.phase).toBe("error");
    expect(source.reason.tab).toBe("fragments");
    expect(source.reason.target).toEqual({
      kind: "source-picker",
      occurrenceId: "fragment",
      rowKey: "row-2",
    });
    expect(remedyLabelFor(source.reason, source.reason.target)).toBe("Choose the insert source");

    const range = blockedReason(
      args({
        planError: {
          code: "assembly.wizard.empty-region",
          message: "A caret is an insertion point, not a region; select at least one base",
          rowKey: "row-2",
        },
      }),
    );
    expect(range.reason.target).toEqual({
      kind: "range-editor",
      occurrenceId: "fragment",
      rowKey: "row-2",
    });
    expect(remedyLabelFor(range.reason, range.reason.target)).toBe("Edit the fragment range");
  });

  it("updates stale topology copy and points at redesign, not the retired checkbox", () => {
    const refusal = staleFlagRefusal(
      [
        row({
          sourceMode: "template",
          design: {
            pair: { forward: { tail: "" }, reverse: { tail: "" } },
            amplicon: { residues: SRC, length: SRC.length },
            circularAssembly: true,
          } as never,
        }),
      ],
      true,
      false,
    );
    expect(refusal?.code).toBe("assembly.wizard.circular-flag-mismatch");
    expect(refusal?.message).not.toContain("Circular products only");
    expect(refusal?.message).toContain("Product topology");
    expect(refusal?.remedyTarget).toEqual({
      kind: "primer-design",
      occurrenceId: "fragment",
    });
    expect(
      missingTailRefusal({
        rows: [row()],
        isTerminalHomology: true,
        circularOnly: false,
        vectorName: "Vector",
      }),
    ).toBeNull();
    expect(
      missingTailRefusal({
        rows: [
          row({
            sourceMode: "template",
            design: {
              pair: { forward: { tail: "" }, reverse: { tail: "ACGT" } },
              amplicon: { residues: SRC, length: SRC.length, start: 0, end: SRC.length },
              circularAssembly: false,
            } as never,
          }),
        ],
        isTerminalHomology: true,
        circularOnly: false,
        vectorName: "Vector",
      })?.remedyTarget,
    ).toEqual({ kind: "primer-design", occurrenceId: "fragment" });
  });
});

describe("VR06 control markup publishes one real destination", () => {
  it("renders one non-generic action for an action target and no Review product fallback", () => {
    const html = renderToStaticMarkup(
      createElement(GibsonReadinessPanel, {
        readiness: readiness({
          code: "assembly.wizard.duplicate-fragment",
          message: "Two rows share a name",
          tab: "fragments",
          nextAction: "Rename one of the duplicate fragment rows",
          target: {
            kind: "action",
            actionId: "fragment-name",
            tab: "fragments",
            rowKey: "row-2",
          },
        }),
        currentTab: "product",
        testId: "assembly-readiness-product",
        target: {
          kind: "action",
          actionId: "fragment-name",
          tab: "fragments",
          rowKey: "row-2",
        },
        onTarget: () => undefined,
      }),
    );
    expect(occurrence(html, "data-remedy-target=")).toBe(1);
    expect(html).toContain('data-remedy-target="action"');
    expect(html).toContain("Rename the duplicate fragment");
    expect(html).not.toContain("Review product");
  });

  it("routes Vector source and primer-identity readiness to real controls", () => {
    const source = renderToStaticMarkup(
      createElement(VectorValidationQuadrant, {
        plan: PLAN,
        facts: null,
        notice: null,
        selection: null,
        isTerminalHomology: true,
        mode: "restriction",
        readiness: readiness({
          code: "assembly.wizard.vector-source-missing",
          message: "No vector document is chosen",
          tab: "vector",
          nextAction: "Choose the vector document on the Vector tab",
          target: { kind: "source-picker", occurrenceId: "vector" },
        }),
        designingVector: false,
        onDesignVector: () => undefined,
        onRemedyTarget: () => undefined,
      }),
    );
    expect(source).toContain('data-testid="assembly-readiness-vector-action"');
    expect(source).toContain('data-remedy-target="source-picker"');
    expect(source).toContain("Choose the vector document");

    const identity = renderToStaticMarkup(
      createElement(VectorValidationQuadrant, {
        plan: PLAN,
        facts: null,
        notice: null,
        selection: null,
        isTerminalHomology: true,
        mode: "pcr",
        readiness: readiness({
          code: "assembly.wizard.vector-pcr-identity",
          message: "The vector PCR product does not match the retained backbone",
          tab: "vector",
          nextAction:
            "Redesign the vector PCR primers so their product equals the retained backbone",
          target: { kind: "primer-design", occurrenceId: "vector" },
        }),
        designingVector: false,
        onDesignVector: () => undefined,
        onRemedyTarget: () => undefined,
      }),
    );
    expect(identity).toContain('data-testid="assembly-gibson-vector-design"');
    expect(identity).toContain('data-remedy-focus="primer-design:vector"');
    expect(identity).toContain("Redesign vector primers");
  });

  it("publishes each vector focus hook on its real control", () => {
    const source = moleculeDocumentFromDraft({
      documentId: "doc-vec",
      name: "Vector",
      molecule: "dna",
      topology: "circular",
      residues: SRC,
    });
    const html = renderToStaticMarkup(
      createElement(VectorStepPanel, {
        source,
        documentId: source.documentId,
        selection: null,
        range: null,
        sites: [],
        sitesReason: null,
        plan: PLAN,
        facts: null,
        planFactsText: null,
        readiness: readiness({
          code: "assembly.wizard.pcr-requires-circular",
          message: "Use PCR",
          tab: "vector",
          nextAction: "Fix the vector preparation on the Vector tab",
          target: { kind: "action", actionId: "vector-mode", tab: "vector" },
        }),
        navigationAction: undefined,
        onRemedyTarget: () => undefined,
        productSummary: null,
        offerOrder: [source],
        recent: [],
        sourceBusy: false,
        sourceListOpen: null,
        isGoldenGate: false,
        enzyme: "BsaI",
        enzymeDetails: goldenGateEnzymeOption("BsaI"),
        digest: "digest",
        digestChoices: goldenGateDigestOptions("BsaI"),
        digestProblem: null,
        regionText: null,
        isTerminalHomology: true,
        mode: "restriction",
        cutEnzyme: "",
        cutEnzyme2: "",
        selectedSite: null,
        captureSites: [],
        pcrHint: "",
        designingVector: false,
        primerDesign: null,
        primerError: null,
        orientation: "+",
        region: "whole",
        positionText: "0",
        linearise: false,
        productTopology: "circular",
        onProductTopologyChange: () => undefined,
        workspaceNotice: null,
        onChangeSelection: () => undefined,
        onSelectionRefused: () => undefined,
        onChooseDocument: () => undefined,
        onToggleSourceList: () => undefined,
        onBrowse: () => undefined,
        onChooseRecent: () => undefined,
        onDropFile: () => undefined,
        onEnzyme: () => undefined,
        onDigest: () => undefined,
        onChooseMode: () => undefined,
        onMarkModeChosen: () => undefined,
        onCutEnzyme: () => undefined,
        onCutEnzyme2: () => undefined,
        onSite: () => undefined,
        onDesignVector: () => undefined,
        onRegion: () => undefined,
        onPositionText: () => undefined,
        onLinearise: () => undefined,
        onOrientation: () => undefined,
      }),
    );
    expect(html).toContain('data-remedy-focus="action:vector-mode"');
    expect(html).toContain('data-remedy-focus="action:vector-range"');
    const enzymeAt = html.indexOf('data-testid="assembly-gibson-enzyme"');
    expect(
      html.slice(html.lastIndexOf("<select", enzymeAt), html.indexOf(">", enzymeAt)),
    ).toContain('data-remedy-focus="action:vector-cuts"');
    expect(html).toContain('data-testid="assembly-readiness-vector-action"');
    expect(html).toContain("Choose a preparation mode");
  });

  it("focuses the digest radio for the Golden Gate refusal path", () => {
    expect(remedyTabFor({ kind: "action", actionId: "gg-digest", tab: "vector" })).toBe("vector");
    expect(remedyFocusSelectorFor({ kind: "action", actionId: "gg-digest", tab: "vector" })).toBe(
      "action:gg-digest",
    );
  });

  it("publishes the Golden Gate incompatible-junction remedy on a real row control", () => {
    const document = moleculeDocumentFromDraft({
      documentId: "doc-insert",
      name: "Insert donor",
      molecule: "dna",
      topology: "linear",
      residues: SRC,
    });
    const baseEditor = (
      overrides: Partial<ComponentProps<typeof FragmentRowEditor>> = {},
    ): ComponentProps<typeof FragmentRowEditor> => ({
      row: row({ documentId: "doc-insert", sourceMode: "direct" }),
      index: 0,
      rowCount: 1,
      part: null,
      error: null,
      lost: false,
      fragmentRange: null,
      report: null,
      isGoldenGate: true,
      isTerminalHomology: false,
      documents: [document],
      offerOrder: [document],
      vectorDocumentId: "vec",
      onDocument: () => undefined,
      onName: () => undefined,
      onRegion: () => undefined,
      onRange: () => undefined,
      sourceLength: SRC.length,
      sourceTopology: "linear",
      onOrientation: () => undefined,
      onSourceMode: () => undefined,
      onMove: () => undefined,
      onReverse: () => undefined,
      onRemove: () => undefined,
      ...overrides,
    });
    const tagOf = (html: string, testId: string): string | undefined =>
      html.match(/<button\b[^>]*>/gu)?.find((tag) => tag.includes(`data-testid="${testId}"`));

    const single = renderToStaticMarkup(createElement(FragmentRowEditor, baseEditor()));
    expect(single.match(/data-remedy-focus="action:fragment-order"/gu)).toHaveLength(1);
    expect(tagOf(single, "assembly-row-reverse-0")).toContain(
      'data-remedy-focus="action:fragment-order"',
    );

    const multiFirst = renderToStaticMarkup(
      createElement(FragmentRowEditor, baseEditor({ rowCount: 2, index: 0 })),
    );
    expect(multiFirst.match(/data-remedy-focus="action:fragment-order"/gu)).toHaveLength(1);
    expect(tagOf(multiFirst, "assembly-row-down-0")).toContain(
      'data-remedy-focus="action:fragment-order"',
    );
    expect(tagOf(multiFirst, "assembly-row-up-0")).not.toContain("data-remedy-focus");

    const multiSecond = renderToStaticMarkup(
      createElement(FragmentRowEditor, baseEditor({ rowCount: 2, index: 1 })),
    );
    expect(tagOf(multiSecond, "assembly-row-up-1")).toContain(
      'data-remedy-focus="action:fragment-order"',
    );
    expect(tagOf(multiSecond, "assembly-row-reverse-1")).not.toContain("data-remedy-focus");
  });

  it("targets the alternative topology radio rather than the already-checked one", () => {
    const html = renderToStaticMarkup(
      createElement(ProductTopologyChoice, {
        productTopology: "circular",
        onProductTopologyChange: () => undefined,
        compact: true,
        testIdPrefix: "assembly-intent",
        remedyFocus: "action:product-topology",
      }),
    );
    const linearMatch =
      /<label[^>]*data-testid="assembly-intent-topology-linear"[^>]*>[\s\S]*?<\/label>/u.exec(html);
    const circularMatch =
      /<label[^>]*data-testid="assembly-intent-topology-circular"[^>]*>[\s\S]*?<\/label>/u.exec(
        html,
      );
    expect(linearMatch?.[0]).toContain('data-remedy-focus="action:product-topology"');
    expect(circularMatch?.[0]).not.toContain("data-remedy-focus");
  });

  it("publishes real fragment source/preparation/name/add hooks and hosts fragment actions", () => {
    const document = moleculeDocumentFromDraft({
      documentId: "doc-insert",
      name: "Insert donor",
      molecule: "dna",
      topology: "linear",
      residues: SRC,
    });
    const baseProps = (overrides: Partial<FragmentsStepProps> = {}): FragmentsStepProps => ({
      rows: [row({ sourceMode: "direct" })],
      planned: [],
      documents: [document],
      pastedDocument: null,
      offerOrder: [document],
      vectorDocumentId: "vec",
      activeRowKey: "row-1",
      isGoldenGate: false,
      enzyme: "BsaI",
      entry: "single",
      isTerminalHomology: true,
      readiness: readiness({
        code: "assembly.wizard.circular-terminal-row",
        message: "Circular row is not prepared",
        tab: "fragments",
        nextAction: "Prepare the fragment row",
        target: {
          kind: "action",
          actionId: "fragment-preparation",
          tab: "fragments",
          rowKey: "row-1",
        },
      }),
      canAddDocument: true,
      workspaceNotice: null,
      nestedOpenerRef: { current: null },
      selectionFor: () => null,
      fragmentReportFor: () => null,
      pasteText: "",
      setPasteText: () => undefined,
      pasteError: null,
      addPastedFragment: () => undefined,
      recent: [],
      sourceBusy: false,
      sourceListOpen: null,
      setSourceListOpen: () => undefined,
      pickSource: async () => undefined,
      onSelectFile: async () => null,
      onOpenRecent: async () => null,
      onDropSource: async () => null,
      changeRowSelection: () => undefined,
      noteWorkspaceRefusal: () => undefined,
      addDocumentFragment: () => undefined,
      removeRow: () => undefined,
      moveRow: () => undefined,
      updateRow: () => undefined,
      setCountDialogOpen: () => undefined,
      setOrderDialogOpen: () => undefined,
      editPrimer: () => undefined,
      setActiveRowKey: () => undefined,
      ...overrides,
    });
    const html = renderToStaticMarkup(createElement(FragmentsStepPanel, baseProps()));
    const sourceAt = html.indexOf('data-testid="assembly-row-source-0"');
    expect(sourceAt).toBeGreaterThan(-1);
    expect(
      html.slice(html.lastIndexOf("<select", sourceAt), html.indexOf(">", sourceAt)),
    ).toContain('data-remedy-focus="source-picker:fragment"');
    expect(html).toContain('data-remedy-focus="action:fragment-preparation"');
    expect(html).toContain('data-remedy-focus="action:fragment-name"');
    expect(html).toContain('data-remedy-focus="action:fragment-add"');
    expect(html).toContain('data-testid="assembly-readiness-fragments-action"');
    expect(html).toContain('data-remedy-target="action"');
    expect(html).toContain("Prepare the fragment row");
    expect(
      fragmentRemedyHostable(
        { kind: "action", actionId: "fragment-name", tab: "fragments" },
        false,
      ),
    ).toBe(true);
    expect(
      fragmentRemedyHostable(
        { kind: "action", actionId: "product-topology", tab: "fragments" },
        false,
      ),
    ).toBe(true);
  });

  it("no longer prints Review product when a target is tab-only", () => {
    const html = renderToStaticMarkup(
      createElement(GibsonReadinessPanel, {
        readiness: readiness({
          code: "assembly.wizard.product-missing",
          message: "No assembly product is available",
          tab: "product",
          nextAction: "Complete the vector and fragment inputs",
          target: null,
        }),
        currentTab: "vector",
        testId: "assembly-readiness-vector",
      }),
    );
    expect(html).not.toContain("Review product");
    expect(html).not.toContain("assembly-readiness-vector-action");
  });
});

describe("VR06 duplicate controls and prose", () => {
  it("keeps length and topology only in the shared workspace title, not a map caption", () => {
    const payload: CreateDocumentPayload = {
      name: "Product",
      molecule: "dna",
      topology: "circular",
      residues: SRC,
      features: [],
      primers: [],
    };
    const html = renderToStaticMarkup(
      createElement(ProductPreview, {
        payload,
        junctions: [],
        testId: "assembly-product-preview",
      }),
    );
    expect(html).toContain('data-testid="assembly-product-preview-title"');
    expect(html).toContain(`Proposed product · Product · ${String(SRC.length)} bp · circular`);
    expect(html).not.toContain('data-testid="assembly-product-preview-caption"');
  });

  it("keeps the multiple-candidate choice as one visible status", () => {
    const product = {
      residues: SRC,
      length: SRC.length,
      topology: "linear" as const,
      composition: [{ part: 0, name: "Vector", orientation: "+" as const }],
      junctions: [],
      terminalJunctions: [],
    };
    const html = renderToStaticMarkup(
      createElement(ProductsTable, {
        outcome: {
          ok: true,
          mode: "gibson",
          products: [product, { ...product, length: SRC.length - 2 }],
          warnings: [],
        },
        selectedIndex: null,
        label: "Gibson",
        operationName: "gibson assembly",
        onChoose: () => undefined,
      }),
    );
    const summaryAt = html.indexOf('data-testid="assembly-products-summary"');
    const summaryTag = html.slice(
      html.lastIndexOf("<p", summaryAt),
      html.indexOf(">", summaryAt) + 1,
    );
    expect(summaryTag).toContain('class="visually-hidden"');
    expect(summaryTag).toContain('aria-hidden="true"');
    expect(html).toContain(
      'class="modal__hint" role="status" data-testid="assembly-product-choice-required"',
    );
    expect(html).toContain("Choose exactly one before assembling");
  });

  it("collapses a science refusal already carried by readiness into its diagnostic", () => {
    const outcome = {
      ok: false as const,
      mode: "gibson" as const,
      code: "science.gibson-assembly.no-product",
      message: "No product",
    };
    const renderStatus = (readinessCode: string | null): string => {
      const readinessState: AssemblyReadiness = {
        phase: "error",
        preparation: preparation(),
        reason: {
          code: outcome.code,
          message: outcome.message,
          tab: "product",
          nextAction: "Change the fragments",
          target: null,
        },
      };
      return renderToStaticMarkup(
        createElement(ProductValidationQuadrant, {
          outcome,
          planError: null,
          running: false,
          rows: [],
          label: "Gibson",
          selectedIndex: null,
          selectedProduct: null,
          isGoldenGate: false,
          isTerminalHomology: true,
          historyNodeName: "GIBSON ASSEMBLY",
          enzyme: "",
          operationName: "gibson-assembly",
          createError: null,
          onChoose: () => undefined,
          readiness: readinessCode === null ? undefined : readinessState,
        }),
      );
    };
    const matched = renderStatus("matched");
    expect(matched).toContain(
      '<details class="gibson-readiness__diagnostic" data-testid="assembly-error">',
    );
    expect(matched).toContain('data-testid="assembly-error-code"');
    expect(matched).toContain("No product");
    expect(matched).not.toContain('role="alert"');

    const unmatched = renderStatus(null);
    expect(unmatched).toContain('role="alert"');
    expect(unmatched).not.toContain('data-testid="assembly-readiness-product"');
  });

  it("keeps the target map free of generic tab-only targets for new codes", () => {
    expect(remedyTargetFor({ code: "assembly.wizard.product-missing" })).toBeNull();
    expect(remedyTargetFor({ code: "assembly.wizard.product-created" })).toBeNull();
    expect(remedyTargetFor({ code: "assembly.wizard.create-invalid" })).toBeNull();
    expect(remedyTargetFor({ code: "science.gibson-assembly.no-product" })).toBeNull();
  });
});

describe("VF06L duplicate display names in junction, overlap and History labels", () => {
  function templateRow(rowKey: string, name: string): FragmentRow {
    const primerPair: AssemblyPrimerPairView = {
      forward: {
        name: "f",
        sequence: "A".repeat(40),
        bindingRegion: "",
        tail: "A".repeat(20),
        siteExtension: "",
        overlapLength: 20,
        tmCelsius: 60,
        overlapTmCelsius: 70,
        gcPercent: 50,
        bindingStart: 0,
        bindingEnd: 0,
      },
      reverse: {
        name: "r",
        sequence: "C".repeat(40),
        bindingRegion: "",
        tail: "C".repeat(20),
        siteExtension: "",
        overlapLength: 20,
        tmCelsius: 60,
        overlapTmCelsius: 70,
        gcPercent: 50,
        bindingStart: 0,
        bindingEnd: 0,
      },
    };
    return row({
      rowKey,
      name,
      sourceMode: "template",
      design: {
        pair: primerPair,
        amplicon: null,
        origin: "designed",
        refusal: null,
        circularAssembly: true,
      },
    });
  }

  it("disambiguates product junction labels and evidence sides by occurrence", () => {
    const homology = "ACGT".repeat(10);
    const product: AssemblyProductView = {
      residues: "ACGT".repeat(100),
      length: 400,
      topology: "circular",
      composition: [
        { part: 0, name: "Vector", orientation: "+" },
        { part: 1, name: "Insert", orientation: "+" },
        { part: 2, name: "Insert", orientation: "+" },
      ],
      junctions: [],
      terminalJunctions: [
        {
          left: { fragment: 0, orientation: 1, start: 110, end: 150 },
          right: { fragment: 1, orientation: 1, start: 0, end: 40 },
          sequence: homology,
          length: 40,
          closure: false,
          productWindows: [{ start: 110, end: 150 }],
        },
        {
          left: { fragment: 1, orientation: 1, start: 110, end: 150 },
          right: { fragment: 2, orientation: 1, start: 0, end: 40 },
          sequence: homology,
          length: 40,
          closure: false,
          productWindows: [{ start: 110, end: 150 }],
        },
        {
          left: { fragment: 2, orientation: 1, start: 110, end: 150 },
          right: { fragment: 0, orientation: 1, start: 0, end: 40 },
          sequence: homology,
          length: 40,
          closure: true,
          productWindows: [
            { start: 110, end: 150 },
            { start: 0, end: 40 },
          ],
        },
      ],
    };
    const junctions = selectedProductJunctionsFor({
      isTerminalHomology: true,
      product,
      candidateKey: "duplicate-names",
    });
    expect(junctions.map((junction) => [junction.leftLabel, junction.rightLabel])).toEqual([
      ["Vector (forward)", "Insert (#1) (forward)"],
      ["Insert (#1) (forward)", "Insert (#2) (forward)"],
      ["Insert (#2) (forward)", "Vector (forward)"],
    ]);
    expect(
      junctions[1]?.evidence?.terminalSides.map((side) => [side.partName, side.occurrenceId]),
    ).toEqual([
      ["Insert (#1) (forward)", "part-1"],
      ["Insert (#2) (forward)", "part-2"],
    ]);
  });

  it("disambiguates overlap and callout readouts for colliding rows", () => {
    const rows = [templateRow("row-1", "Insert"), templateRow("row-2", "Insert")];
    const overlaps = vectorOverlapsOf({
      rows,
      circularOnly: true,
      minimum: 20,
      hasProduct: true,
    });
    expect(overlaps.map((overlap) => overlap.name)).toEqual([
      "Insert (#1) 5' homology",
      "Insert (#1) 3' homology",
      "Insert (#2) 5' homology",
      "Insert (#2) 3' homology",
    ]);
    expect(overlaps[0]?.detail).toContain("from the vector");
    expect(overlaps[2]?.detail).toContain('"Insert (#1)"');
    expect(
      gibsonCalloutsFor(true, "Vector", rows, true).map((callout) => callout.partName),
    ).toEqual(["Insert (#1)", "Insert (#2)", "Insert (#2)"]);
  });

  it("disambiguates recorded History source labels without changing unique names", () => {
    const event = {
      id: "event-1",
      branchId: "branch-1",
      parents: [],
      children: [],
      operation: {
        operationId: "operation-1",
        label: "GIBSON ASSEMBLY: product",
        parameters: {
          sources: [
            { name: "Vector", role: "vector", productSpan: { start: 0, end: 100 } },
            { name: "Insert", role: "insert", productSpan: { start: 100, end: 160 } },
            { name: "Insert", role: "insert", productSpan: { start: 160, end: 220 } },
          ],
        },
        execution: { kind: "unavailable", reason: null },
      },
      author: null,
      timestamp: null,
      revision: 0,
      inputs: [],
      outputStateIds: ["state-1"],
      legacyBlocks: [],
    };
    expect(recordedSourceRows(event as never).map((entry) => entry.name)).toEqual([
      "Vector",
      "Insert (#1)",
      "Insert (#2)",
    ]);
    const history = {
      schemaVersion: 2,
      documentId: "doc-1",
      states: [],
      events: [event],
      branches: [{ id: "branch-1", name: "main", headEventId: "event-1", createdAt: null }],
      currentBranchId: "branch-1",
      currentEventId: "event-1",
      currentStateId: "state-1",
    } as never;
    const html = renderToStaticMarkup(createElement(HistorySourceLegend, { history }));
    expect(html).toContain("Vector");
    expect(html).toContain("Insert (#1)");
    expect(html).toContain("Insert (#2)");
    expect(html).not.toContain(">Insert<");
  });

  it("keeps unique-name labels and composition text unchanged", () => {
    expect(disambiguatedDisplayNames(["Vector", "Insert"])).toEqual(["Vector", "Insert"]);
    expect(compositionText([{ name: "Vector", orientation: "+" }])).toBe("Vector (forward)");
  });
});
