/**
 * GP3: one blocker, one imperative remedy, and the findings it closes.
 *
 * The suite renders the readiness panel and the Fragment step to static markup
 * and reads the authored stylesheet for the geometry contract. It pins that a
 * named code maps to one focusable target, that the target control precedes the
 * diagnostics (so the vector remedy stays in the 1280x800 viewport), and that
 * an empty-Fragment block lands on the Fragment step's own source control.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { moleculeDocumentFromDraft } from "@slapgene/core";

import {
  VECTOR_PRIMERS_REQUIRED_CODE,
  type AssemblyReadiness,
  type PreparationReadiness,
  type ReadinessRemedy,
} from "../../src/renderer/src/assembly-readiness";
import type { PartPlanOutcome } from "../../src/renderer/src/assembly-wizard-model";
import type { RemedyTarget } from "../../src/renderer/src/assembly-contracts";
import {
  GibsonReadinessPanel,
  remedyLabelFor,
  remedyTargetFor,
  remedyTargetHook,
} from "../../src/renderer/src/components/assembly/gibson-readiness";
import { VectorValidationQuadrant } from "../../src/renderer/src/components/assembly/vector-step";
import {
  FragmentsStepPanel,
  fragmentRemedyHostable,
  type FragmentsStepProps,
} from "../../src/renderer/src/components/assembly/fragments-step";
import type { FragmentRow } from "../../src/renderer/src/components/assembly/assembly-helpers";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const STYLES = readFileSync(path.resolve(TEST_DIR, "../../src/renderer/src/styles.css"), "utf8");

const noop = (): void => undefined;

function preparation(overrides: Partial<PreparationReadiness> = {}): PreparationReadiness {
  return {
    sourceDocumentId: "vector",
    sourceRevision: 1,
    topology: "circular",
    removed: null,
    retainedLength: 1737,
    requiresPcr: true,
    primerDesign: null,
    amplicon: null,
    ampliconIdentity: "missing",
    overlaps: [],
    ...overrides,
  };
}

function blockedReadiness(reason: ReadinessRemedy): AssemblyReadiness {
  return { phase: "blocked", preparation: preparation(), reason };
}

const EMPTY_FRAGMENT: ReadinessRemedy = {
  code: "assembly.wizard.empty-fragment",
  message: "This fragment row has no residues",
  tab: "product",
  nextAction: "Adjust the plan the message names, or choose the other product topology",
  target: null,
};

const MISSING_PRIMERS: ReadinessRemedy = {
  code: "assembly.wizard.primers-required",
  message: "1 template fragment still needs a designed PCR pair",
  tab: "fragments",
  nextAction: "Design overlapping PCR primers for each template fragment",
  target: null,
};

const PRODUCT_CHOICE: ReadinessRemedy = {
  code: "assembly.product.choice-required",
  message: "Choose the product row before assembling",
  tab: "product",
  nextAction: "Select one product in the product list",
  target: null,
};

function occurrences(html: string, needle: string): number {
  return html.split(needle).length - 1;
}

function renderPanel(
  reason: ReadinessRemedy,
  options: {
    readonly target?: RemedyTarget | null;
    readonly onTarget?: (target: RemedyTarget) => void;
    readonly currentTab?: "vector" | "fragments" | "product";
    readonly action?: {
      readonly code: string;
      readonly label: string;
      readonly busy: boolean;
      readonly disabled: boolean;
      readonly onSelect: () => void;
    };
  } = {},
): string {
  return renderToStaticMarkup(
    createElement(GibsonReadinessPanel, {
      readiness: blockedReadiness(reason),
      testId: "assembly-readiness-vector",
      currentTab: options.currentTab ?? "vector",
      ...(options.target === undefined ? {} : { target: options.target }),
      ...(options.onTarget === undefined ? {} : { onTarget: options.onTarget }),
      ...(options.action === undefined ? {} : { action: options.action }),
    }),
  );
}

describe("remedy target mapping", () => {
  it("maps an empty Fragment to the source picker, not the Product step", () => {
    expect(remedyTargetFor(EMPTY_FRAGMENT)).toEqual({
      kind: "source-picker",
      occurrenceId: "fragment",
    });
  });

  it("maps missing primers to the primer-design action", () => {
    expect(remedyTargetFor(MISSING_PRIMERS)).toEqual({
      kind: "primer-design",
      occurrenceId: "fragment",
    });
    expect(
      remedyTargetFor({
        code: VECTOR_PRIMERS_REQUIRED_CODE,
        message: "no vector pair",
        tab: "vector",
        nextAction: "Design the vector pair",
      }),
    ).toEqual({ kind: "primer-design", occurrenceId: "vector" });
  });

  it("maps a required product choice to the product list", () => {
    expect(remedyTargetFor(PRODUCT_CHOICE)).toEqual({ kind: "product-list" });
  });

  it("leaves an unknown code to the host instead of guessing", () => {
    expect(
      remedyTargetFor({
        code: "assembly.science.unknown",
        message: "unknown",
        tab: "product",
        nextAction: "Read the message",
      }),
    ).toBeNull();
    expect(remedyTargetFor(null)).toBeNull();
  });

  it("publishes the five stable DOM hooks", () => {
    expect(remedyTargetHook({ kind: "source-picker", occurrenceId: "fragment" })).toBe(
      "source-picker",
    );
    expect(remedyTargetHook({ kind: "range-editor", occurrenceId: "fragment" })).toBe(
      "range-editor",
    );
    expect(remedyTargetHook({ kind: "primer-design", occurrenceId: "vector" })).toBe(
      "primer-design",
    );
    expect(remedyTargetHook({ kind: "product-list" })).toBe("product-list");
    expect(remedyTargetHook({ kind: "action", actionId: "overlap", tab: "product" })).toBe(
      "action",
    );
    expect(remedyTargetHook({ kind: "tab", tab: "fragments" })).toBe("action");
    expect(remedyTargetHook(null)).toBeNull();
  });

  it("uses an imperative label that names the control", () => {
    expect(remedyLabelFor(EMPTY_FRAGMENT)).toBe("Choose the insert source");
    expect(remedyLabelFor(MISSING_PRIMERS)).toBe("Design PCR primers");
    expect(remedyLabelFor(PRODUCT_CHOICE)).toBe("Choose a product");
  });
});

describe("readiness remedy markup", () => {
  it("renders exactly one source-picker control for an empty Fragment", () => {
    const html = renderPanel(EMPTY_FRAGMENT, {
      target: { kind: "source-picker", occurrenceId: "fragment" },
      onTarget: noop,
      currentTab: "fragments",
    });

    expect(occurrences(html, "data-remedy-target=")).toBe(1);
    expect(html).toContain('data-remedy-target="source-picker"');
    expect(html).toContain('data-testid="assembly-readiness-vector-action"');
    expect(html).toContain("Choose the insert source");
    // The wrong-step suffix is gone with a real control.
    expect(html).not.toContain("Open the Product step");
  });

  it("renders one primer-design control for missing primers", () => {
    const html = renderPanel(MISSING_PRIMERS, {
      target: { kind: "primer-design", occurrenceId: "fragment" },
      onTarget: noop,
      currentTab: "fragments",
    });

    expect(occurrences(html, "data-remedy-target=")).toBe(1);
    expect(html).toContain('data-remedy-target="primer-design"');
    expect(html).toContain("Design PCR primers");
  });

  it("keeps the host action and publishes the target hook on it", () => {
    const html = renderPanel(
      {
        code: VECTOR_PRIMERS_REQUIRED_CODE,
        message: "The vector backbone is opened by PCR, but no vector primer pair is designed",
        tab: "vector",
        nextAction: "Design the required vector and template PCR primers",
        target: null,
      },
      {
        target: { kind: "primer-design", occurrenceId: "vector" },
        onTarget: noop,
        action: {
          code: VECTOR_PRIMERS_REQUIRED_CODE,
          label: "Design PCR primers",
          busy: false,
          disabled: false,
          onSelect: noop,
        },
      },
    );

    expect(occurrences(html, "data-remedy-target=")).toBe(1);
    expect(html).toContain('data-remedy-target="primer-design"');
    expect(html).toContain("Design PCR primers");
  });

  it("keeps the shipped sentence when the host wires no target", () => {
    const html = renderPanel(EMPTY_FRAGMENT, { currentTab: "vector" });

    expect(html).not.toContain("data-remedy-target=");
    expect(html).not.toContain('data-testid="assembly-readiness-vector-action"');
    expect(html).toContain("Open the Product step");
  });

  it("puts the one control before the diagnostics so it stays in the viewport", () => {
    const html = renderPanel(EMPTY_FRAGMENT, {
      target: { kind: "source-picker", occurrenceId: "fragment" },
      onTarget: noop,
      currentTab: "fragments",
    });

    const action = html.indexOf('data-testid="assembly-readiness-vector-action"');
    const code = html.indexOf('data-testid="assembly-readiness-vector-code"');
    const next = html.indexOf('data-testid="assembly-readiness-vector-next"');
    expect(action).toBeGreaterThan(-1);
    expect(action).toBeLessThan(code);
    expect(action).toBeLessThan(next);
  });
});

describe("Fragment step findings", () => {
  function document(
    documentId: string,
    name: string,
  ): ReturnType<typeof moleculeDocumentFromDraft> {
    return moleculeDocumentFromDraft({
      documentId,
      name,
      molecule: "dna",
      topology: "linear",
      residues: "ACGTACGT",
    });
  }

  function emptyRow(): FragmentRow {
    return {
      rowKey: "row-1",
      kind: "document",
      documentId: "",
      name: "Insert",
      pastedResidues: "",
      region: "whole",
      selection: null,
      orientation: "+",
      sourceMode: "template",
      design: null,
    };
  }

  function baseProps(overrides: Partial<FragmentsStepProps> = {}): FragmentsStepProps {
    const documents = [document("vec", "Vector"), document("ins", "Insert donor")];
    return {
      rows: [emptyRow()],
      planned: [],
      documents,
      pastedDocument: null,
      offerOrder: documents,
      vectorDocumentId: "vec",
      activeRowKey: "row-1",
      isGoldenGate: false,
      enzyme: "BsaI",
      entry: "single",
      isTerminalHomology: true,
      readiness: blockedReadiness(EMPTY_FRAGMENT),
      canAddDocument: true,
      workspaceNotice: null,
      nestedOpenerRef: { current: null },
      selectionFor: () => null,
      fragmentReportFor: () => null,
      pasteText: "",
      setPasteText: noop,
      pasteError: null,
      addPastedFragment: noop,
      recent: [],
      sourceBusy: false,
      sourceListOpen: null,
      setSourceListOpen: noop,
      pickSource: async () => undefined,
      onSelectFile: async () => null,
      onOpenRecent: async () => null,
      onDropSource: async () => null,
      changeRowSelection: noop,
      noteWorkspaceRefusal: noop,
      addDocumentFragment: noop,
      removeRow: noop,
      moveRow: noop,
      updateRow: noop,
      setCountDialogOpen: noop,
      setOrderDialogOpen: noop,
      editPrimer: noop,
      setActiveRowKey: noop,
      ...overrides,
    };
  }

  it("opens the Fragment step's own source control for an empty fragment", () => {
    const html = renderToStaticMarkup(createElement(FragmentsStepPanel, baseProps()));

    expect(html).toContain('data-testid="assembly-readiness-fragments-action"');
    expect(html).toContain('data-remedy-target="source-picker"');
    expect(html).toContain('data-remedy-anchor="source-picker"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain("Choose the insert source");
    expect(html).not.toContain("Open the Product step");
  });

  it("renders no primer-design button until the dialog supplies its opener", () => {
    const withoutOpener = renderToStaticMarkup(
      createElement(
        FragmentsStepPanel,
        baseProps({ readiness: blockedReadiness(MISSING_PRIMERS) }),
      ),
    );
    expect(withoutOpener).not.toContain('data-remedy-target="primer-design"');

    const withOpener = renderToStaticMarkup(
      createElement(
        FragmentsStepPanel,
        baseProps({
          readiness: blockedReadiness(MISSING_PRIMERS),
          onOpenPrimerDesign: noop,
        }),
      ),
    );
    expect(withOpener).toContain('data-remedy-target="primer-design"');
    expect(withOpener).toContain("Design PCR primers");
  });
});

describe("duplicated status", () => {
  function failedPlan(): PartPlanOutcome {
    return {
      ok: false,
      code: "assembly.wizard.no-cut-site",
      message: "Choose the enzyme that linearizes the vector",
    };
  }

  it("states the Vector refusal once and leaves the plan notice as a diagnostic", () => {
    const html = renderToStaticMarkup(
      createElement(VectorValidationQuadrant, {
        plan: failedPlan(),
        facts: null,
        notice: null,
        selection: null,
        isTerminalHomology: true,
        mode: "restriction",
        readiness: blockedReadiness({
          code: "assembly.wizard.no-cut-site",
          message: "Choose the enzyme that linearizes the vector",
          tab: "vector",
          nextAction: "Choose a cut site",
          target: null,
        }),
        designingVector: false,
        onDesignVector: noop,
      }),
    );

    expect(occurrences(html, "Choose the enzyme that linearizes the vector")).toBe(1);
    expect(html).toContain('data-testid="assembly-vector-error-code"');
    expect(html).toContain("Preparation diagnostic");
  });
});

describe("readiness geometry stylesheet contract", () => {
  function ruleBody(selector: string): string {
    const pattern = new RegExp(`^${selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")} \\{`, "mu");
    const match = pattern.exec(STYLES);
    expect(match, `no rule for ${selector}`).not.toBeNull();
    if (match === null) return "";
    const start = match.index + match[0].length;
    const end = STYLES.indexOf("\n}", start);
    expect(end, `unterminated rule for ${selector}`).toBeGreaterThan(start);
    return STYLES.slice(start, end);
  }

  it("keeps the remedy action and its sentence at a stable height", () => {
    expect(ruleBody(".gibson-readiness__action")).toContain("min-height");
    expect(STYLES).toMatch(/\.gibson-readiness__next\s*\{[^}]*min-height/u);
    expect(ruleBody(".assembly-range-editor__actions")).toContain("min-height");
  });

  it("does not put the status cell behind a nested scroller", () => {
    expect(ruleBody(".assembly-quad__cell--readiness")).toContain("overflow: hidden");
  });
});

describe("fragment remedy hosting", () => {
  it("never hosts a Vector target on the Fragments step", () => {
    expect(fragmentRemedyHostable({ kind: "source-picker", occurrenceId: "vector" }, true)).toBe(
      false,
    );
    expect(fragmentRemedyHostable({ kind: "range-editor", occurrenceId: "vector" }, true)).toBe(
      false,
    );
    expect(fragmentRemedyHostable({ kind: "primer-design", occurrenceId: "vector" }, true)).toBe(
      false,
    );
  });

  it("hosts a fragment target, and a primer-design target only with its opener", () => {
    expect(fragmentRemedyHostable({ kind: "source-picker", occurrenceId: "fragment" }, false)).toBe(
      true,
    );
    expect(fragmentRemedyHostable({ kind: "primer-design", occurrenceId: "fragment" }, false)).toBe(
      false,
    );
    expect(fragmentRemedyHostable({ kind: "primer-design", occurrenceId: "fragment" }, true)).toBe(
      true,
    );
  });
});
