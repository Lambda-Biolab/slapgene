/**
 * The shared assembly-readiness contract.
 *
 * This file is frozen for the Gibson parity phase. Agent A implements science
 * against it, Agent B renders it, and the orchestrator alone produces it from
 * the wizard's state. A non-ready state always names a machine-readable code,
 * a human sentence, the tab that owns the fix and the next action.
 *
 * `requiresPcr` is the authoritative fact from `VectorPreparationFacts`; no
 * caller may infer it from `gibsonVectorMode` or the UI's linearisation radio.
 */
import type { Span } from "@slapgene/core";

import {
  resolveOverlapPolicy,
  type PrimerDesignOptions,
  type VectorPrimerDesign,
} from "./assembly-model";
import { parseMinimumOverlap } from "./assembly-overlap";
import type { PlannedAmplicon } from "./assembly-wizard-model";
import type { WizardTab } from "./wizard-steps";

/** The one assembly minimum and where it came from. */
interface AssemblyMinimum {
  readonly minimum: number;
  readonly source: "design" | "advanced";
  readonly valid: boolean;
}

/** The structural row shape the minimum helper reads, owned by the wizard. */
interface DesignedOverlapRow {
  readonly sourceMode?: "template" | "direct";
  readonly design: unknown;
}

/**
 * The assembly's minimum overlap, from the request that actually designed the
 * primers. A designed junction uses the design policy's minimum so the assembly
 * search cannot contradict the tails it was given; a fixed request of N yields
 * N. With no design at all (direct/user-authored homology) the explicitly
 * labelled Advanced detection threshold applies instead, and the strict value
 * is honored or refused, never lowered to a friendlier default.
 */
export function assemblyMinimumOf(
  choice: Pick<PrimerDesignOptions, "overlapMode" | "fixedOverlapLength" | "overlapWindow">,
  rows: readonly DesignedOverlapRow[],
  advancedText: string,
): AssemblyMinimum {
  // GX4: a direct/direct join keeps its own Advanced threshold. A designed
  // row elsewhere must not donate its smaller search window to that join.
  const direct = rows.some((row) => row.sourceMode === "direct");
  const directAdvanced = direct ? parseMinimumOverlap(advancedText) : null;
  if (directAdvanced !== null && directAdvanced.ok) {
    return { minimum: directAdvanced.value, source: "advanced", valid: true };
  }
  const designed = rows.some(
    (row) =>
      (row.sourceMode === undefined || row.sourceMode === "template") &&
      row.design !== null &&
      row.design !== undefined,
  );
  if (designed) {
    try {
      const policy = resolveOverlapPolicy(choice);
      return { minimum: policy.min, source: "design", valid: true };
    } catch {
      // The named fixed-length refusal belongs to the design call. A caller
      // with no usable policy must not invent a lower assembly minimum here.
      return { minimum: Number.NaN, source: "design", valid: false };
    }
  }
  const advanced = parseMinimumOverlap(advancedText);
  return {
    minimum: advanced.ok ? advanced.value : Number.NaN,
    source: "advanced",
    valid: advanced.ok,
  };
}

export type ReadinessPhase = "blocked" | "calculating" | "ready" | "error";

export interface ReadinessReason {
  readonly code: string;
  readonly message: string;
  /** The step the user must open to clear this. */
  readonly tab: WizardTab;
  /** One imperative sentence, e.g. "Design the required vector and template PCR primers". */
  readonly nextAction: string;
}

/** The focusable element that clears a blocker, when the UI can name one. */
export type RemedyTarget =
  | { readonly kind: "tab"; readonly tab: WizardTab }
  | { readonly kind: "source-picker"; readonly occurrenceId: string; readonly rowKey?: string }
  | { readonly kind: "range-editor"; readonly occurrenceId: string; readonly rowKey?: string }
  | { readonly kind: "primer-design"; readonly occurrenceId: string }
  | { readonly kind: "product-list" }
  | {
      readonly kind: "action";
      readonly actionId: string;
      readonly tab: WizardTab;
      /** The row an edit-step action targets when several rows exist. */
      readonly rowKey?: string;
    };

/**
 * A refusal that may name the remedy control that clears it.
 *
 * `NamedError` is the frozen two-field shape; a pre-science refusal can also
 * carry the exact control it owns (for example the duplicate row's name
 * field), which the readiness projection reads without re-parsing prose.
 */
export interface ReadinessError {
  readonly code: string;
  readonly message: string;
  readonly remedyTarget?: RemedyTarget;
  /** The failing occurrence when a refusal belongs to one edited row. */
  readonly rowKey?: string;
}

/**
 * The shipped reason plus the element to focus.
 *
 * `target` is `null` while a repair still names only its tab, which keeps the
 * pre-GP3 panels working unchanged; GP3 fills it in per blocker. The code,
 * message, tab and next-action fields are the same frozen contract.
 */
export interface ReadinessRemedy extends ReadinessReason {
  readonly target: RemedyTarget | null;
}

/**
 * The stable code for "the vector is opened by PCR but no pair is designed".
 *
 * The pinned readiness panel turns this code into the design action, so the
 * block and its remedy share one contract. Tests assert the string itself; it
 * is part of the frozen readiness surface, not a label.
 */
export const VECTOR_PRIMERS_REQUIRED_CODE = "assembly.wizard.vector-primers-required";

export interface OverlapReadiness {
  readonly name: string;
  readonly valid: boolean;
  readonly detail: string;
}

/**
 * The canonical preparation view both the Vector tab and the readiness result
 * read. It is derived from the resolved plan and the current primer design, not
 * re-inferred from UI controls.
 */
export interface PreparationReadiness {
  readonly sourceDocumentId: string | null;
  readonly sourceRevision: number | null;
  readonly topology: "linear" | "circular" | null;
  /** The source region that leaves the molecule, or null for a whole vector. */
  readonly removed: Span | null;
  /** The retained backbone's length, or null when the plan is unresolved. */
  readonly retainedLength: number | null;
  readonly requiresPcr: boolean;
  readonly primerDesign: VectorPrimerDesign | null;
  readonly amplicon: PlannedAmplicon | null;
  readonly ampliconIdentity: "not-required" | "missing" | "matches" | "differs";
  readonly overlaps: readonly OverlapReadiness[];
}

export type AssemblyReadiness =
  | {
      readonly phase: "blocked" | "calculating" | "error";
      readonly preparation: PreparationReadiness;
      readonly reason: ReadinessRemedy;
    }
  | {
      readonly phase: "ready";
      readonly preparation: PreparationReadiness;
    };

/** Inputs the orchestrator passes to its readiness derivation. */
export interface ReadinessInput {
  readonly preparation: PreparationReadiness;
  /** True while the current plan or run is being computed. */
  readonly calculating: boolean;
  /** A science or create refusal already produced by the current input. */
  readonly error: ReadinessRemedy | null;
  /** The first unmet prerequisite, in step order. */
  readonly blocked: ReadinessRemedy | null;
  /** The creation payload has passed its own validation. */
  readonly createReady: boolean;
}

/**
 * The one ordering rule: a current error outranks progress, a missing
 * prerequisite blocks, and only then is the wizard ready. The orchestrator
 * supplies the already-derived reasons so this function stays pure and cheap.
 */
export function resolveReadiness(input: ReadinessInput): AssemblyReadiness {
  if (input.error !== null) {
    return { phase: "error", preparation: input.preparation, reason: input.error };
  }
  if (input.blocked !== null) {
    return { phase: "blocked", preparation: input.preparation, reason: input.blocked };
  }
  if (input.calculating || !input.createReady) {
    return {
      phase: "calculating",
      preparation: input.preparation,
      reason: {
        code: "assembly.wizard.calculating",
        message: "The current assembly plan is still being validated",
        tab: "product",
        nextAction: "Wait for the product calculation to finish",
        target: null,
      },
    };
  }
  return { phase: "ready", preparation: input.preparation };
}

/* ------------------------------------------------------------------------- *
 * Remedy projection — pure, so a model module never imports a component
 * ------------------------------------------------------------------------- */

/**
 * The stable hook a focusable remedy control publishes.
 *
 * It is a plain string rather than the contract's discriminated union so the
 * DOM carries one small, test-pinnable vocabulary the parent can query. A
 * `tab` target is focus-only, so it shares the `action` hook.
 */
export type ReadinessRemedyHook =
  | "source-picker"
  | "range-editor"
  | "primer-design"
  | "product-list"
  | "action";

/** The `data-remedy-target` value for a contract target, or null for none. */
export function remedyTargetHook(
  target: RemedyTarget | null | undefined,
): ReadinessRemedyHook | null {
  if (target === null || target === undefined) return null;
  switch (target.kind) {
    case "source-picker":
      return "source-picker";
    case "range-editor":
      return "range-editor";
    case "primer-design":
      return "primer-design";
    case "product-list":
      return "product-list";
    case "action":
    case "tab":
      return "action";
  }
}

/**
 * The `data-remedy-focus` selector a control's host queries for a target.
 *
 * The step panels publish `<kind>:<occurrenceId>` for the three occurrence
 * targets and the bare kind for the one product list. A `tab` or `action`
 * target is focus-only, so it has no selector and the host switches step.
 */
export function remedyFocusSelectorFor(target: RemedyTarget | null | undefined): string | null {
  if (target === null || target === undefined) return null;
  switch (target.kind) {
    case "source-picker":
    case "range-editor":
    case "primer-design":
      return `${target.kind}:${target.occurrenceId}`;
    case "product-list":
      return "product-list";
    case "action":
      return `action:${target.actionId}`;
    case "tab":
      return null;
  }
}

/**
 * The step that owns a target's control.
 *
 * Occurrence identity is part of the answer: the Vector source and range live
 * in the Vector step, while the insert source/range and the insert PCR-pair
 * action live in Fragments and Product. Sending a Vector target to Fragments
 * focuses nothing.
 */
export function remedyTabFor(target: RemedyTarget): WizardTab {
  switch (target.kind) {
    case "tab":
    case "action":
      return target.tab;
    case "source-picker":
    case "range-editor":
      return target.occurrenceId === "vector" ? "vector" : "fragments";
    case "primer-design":
      return target.occurrenceId === "vector" ? "vector" : "product";
    case "product-list":
      return "product";
  }
}

/**
 * The named remedy targets: one literal per control shape, owned here.
 *
 * `REMEDY_TARGETS` below stays the one code-to-target map. These named values
 * exist so contexts the map does not key (a dynamic vector-plan refusal, the
 * already-created dialog, the default plan error, a vector-edit refusal) can
 * borrow the same target from this file instead of restating a literal in a
 * component. They are not a second mapping: nothing here keys on a code.
 */
/** The Vector step's source picker (vector-source-missing). */
export const VECTOR_SOURCE_TARGET: RemedyTarget = {
  kind: "source-picker",
  occurrenceId: "vector",
};
/** The Vector step's linearisation/preparation mode control. */
export const VECTOR_MODE_TARGET: RemedyTarget = {
  kind: "action",
  actionId: "vector-mode",
  tab: "vector",
};
/** The Vector step's cut-site controls (enzyme and site selects). */
export const VECTOR_CUTS_TARGET: RemedyTarget = {
  kind: "action",
  actionId: "vector-cuts",
  tab: "vector",
};
/** The Vector step's range/position control, including its collapsed range disclosure. */
export const VECTOR_RANGE_TARGET: RemedyTarget = {
  kind: "action",
  actionId: "vector-range",
  tab: "vector",
};
/** The Vector step's editable range inputs (replace-region empty range). */
export const VECTOR_RANGE_EDITOR_TARGET: RemedyTarget = {
  kind: "range-editor",
  occurrenceId: "vector",
};
/** The vector PCR pair design control: primers missing, identity mismatch, or a refused manual edit. */
export const VECTOR_PRIMER_DESIGN_TARGET: RemedyTarget = {
  kind: "primer-design",
  occurrenceId: "vector",
};
/** The fragment row's own source picker (empty-fragment). */
export const FRAGMENT_SOURCE_TARGET: RemedyTarget = {
  kind: "source-picker",
  occurrenceId: "fragment",
};
/** The fragment row's own range editor (no-selection, empty-region, region-outside-document). */
export const FRAGMENT_RANGE_TARGET: RemedyTarget = {
  kind: "range-editor",
  occurrenceId: "fragment",
};
/** The fragment row's preparation mode radios (template vs direct). */
export const FRAGMENT_PREPARATION_TARGET: RemedyTarget = {
  kind: "action",
  actionId: "fragment-preparation",
  tab: "fragments",
};
/** The fragment row's name field (duplicate-fragment). */
export const FRAGMENT_NAME_TARGET: RemedyTarget = {
  kind: "action",
  actionId: "fragment-name",
  tab: "fragments",
};
/** The Fragments step's add-source control (too-few-parts). */
export const FRAGMENT_ADD_TARGET: RemedyTarget = {
  kind: "action",
  actionId: "fragment-add",
  tab: "fragments",
};
/** The Fragments step's ordered-row control (Golden Gate incompatible junction). */
export const FRAGMENT_ORDER_TARGET: RemedyTarget = {
  kind: "action",
  actionId: "fragment-order",
  tab: "fragments",
};
/** The shared PCR primer design action, opened from the Product tab. */
export const FRAGMENT_PRIMER_DESIGN_TARGET: RemedyTarget = {
  kind: "primer-design",
  occurrenceId: "fragment",
};
/**
 * The Product tab's overlap input control (overlap-invalid).
 *
 * The live control id is `overlap-input`, the id the pinned targets test and
 * the wizard state both use; the map once carried the `overlap` shorthand.
 */
export const OVERLAP_INPUT_TARGET: RemedyTarget = {
  kind: "action",
  actionId: "overlap-input",
  tab: "product",
};
/** The declared product-topology radios on the Vector and Fragments steps. */
export const PRODUCT_TOPOLOGY_TARGET: RemedyTarget = {
  kind: "action",
  actionId: "product-topology",
  tab: "fragments",
};
/** The Golden Gate digestion choices on the Vector step. */
export const GOLDEN_GATE_DIGEST_TARGET: RemedyTarget = {
  kind: "action",
  actionId: "gg-digest",
  tab: "vector",
};
/**
 * The Product step's own tab.
 *
 * Kept for callers that still need the product step's identity; a tab-only
 * target never renders a fake product remedy on a panel that owns no control.
 */
export const PRODUCT_TAB_TARGET: RemedyTarget = { kind: "tab", tab: "product" };
/** The product list control: choice-required and assemble.empty-product keep it. */
export const PRODUCT_LIST_TARGET: RemedyTarget = { kind: "product-list" };

/**
 * The control that clears a reason, when the code alone names one.
 *
 * This is the GP3 bridge: the frozen `ReadinessReason` names a step, and this
 * mapping turns the shipped codes into the element a panel or its host can
 * focus. A code that needs caller-specific occurrence identity returns null so
 * the host can supply its own `target` instead of guessing.
 */
const REMEDY_TARGETS: Readonly<Record<string, RemedyTarget>> = {
  "assembly.wizard.vector-source-missing": VECTOR_SOURCE_TARGET,
  [VECTOR_PRIMERS_REQUIRED_CODE]: VECTOR_PRIMER_DESIGN_TARGET,
  "assembly.wizard.vector-pcr-identity": VECTOR_PRIMER_DESIGN_TARGET,
  "assembly.wizard.empty-vector": VECTOR_SOURCE_TARGET,
  "assembly.vector.empty-vector": VECTOR_SOURCE_TARGET,
  "assembly.wizard.preparation-needed": VECTOR_MODE_TARGET,
  "assembly.wizard.direct-requires-linear": VECTOR_MODE_TARGET,
  "assembly.wizard.restriction-requires-circular": VECTOR_MODE_TARGET,
  "assembly.vector.restriction-requires-circular": VECTOR_MODE_TARGET,
  "assembly.wizard.pcr-requires-circular": VECTOR_MODE_TARGET,
  "assembly.vector.pcr-requires-circular": VECTOR_MODE_TARGET,
  "assembly.vector.whole-requires-circular": VECTOR_MODE_TARGET,
  "assembly.vector.insertion-requires-circular": VECTOR_MODE_TARGET,
  "assembly.vector.replacement-requires-circular": VECTOR_MODE_TARGET,
  "assembly.wizard.caret-requires-circular": VECTOR_MODE_TARGET,
  "assembly.wizard.rotate-requires-circular": VECTOR_MODE_TARGET,
  "assembly.wizard.no-cut-site": VECTOR_CUTS_TARGET,
  "assembly.vector.cut-required": VECTOR_CUTS_TARGET,
  "assembly.vector.cut-pair-required": VECTOR_CUTS_TARGET,
  "assembly.wizard.invalid-cut-site": VECTOR_CUTS_TARGET,
  "assembly.vector.invalid-cut-site": VECTOR_CUTS_TARGET,
  "assembly.vector.ambiguous-cut": VECTOR_CUTS_TARGET,
  "assembly.wizard.empty-replaced-region": VECTOR_CUTS_TARGET,
  "assembly.vector.empty-replaced-region": VECTOR_CUTS_TARGET,
  "assembly.wizard.no-insertion-point": VECTOR_RANGE_TARGET,
  "assembly.wizard.invalid-position": VECTOR_RANGE_TARGET,
  "assembly.vector.invalid-position": VECTOR_RANGE_TARGET,
  "assembly.vector.position-required": VECTOR_RANGE_TARGET,
  "assembly.vector.junction-required": VECTOR_RANGE_TARGET,
  "assembly.vector.region-outside-document": VECTOR_RANGE_TARGET,
  "assembly.wizard.no-selection": FRAGMENT_RANGE_TARGET,
  "assembly.wizard.empty-region": FRAGMENT_RANGE_TARGET,
  "assembly.wizard.region-outside-document": FRAGMENT_RANGE_TARGET,
  "assembly.wizard.region-wraps-linear-source": FRAGMENT_RANGE_TARGET,
  "assembly.wizard.empty-fragment": FRAGMENT_SOURCE_TARGET,
  "assembly.wizard.preparation-required": FRAGMENT_PREPARATION_TARGET,
  "assembly.wizard.range-not-prepared-declared": FRAGMENT_PREPARATION_TARGET,
  "assembly.wizard.declaration-requires-linear-source": FRAGMENT_PREPARATION_TARGET,
  "assembly.wizard.circular-terminal-row": FRAGMENT_PREPARATION_TARGET,
  "assembly.wizard.duplicate-fragment": FRAGMENT_NAME_TARGET,
  "assembly.wizard.too-few-parts": FRAGMENT_ADD_TARGET,
  "assembly.wizard.primers-required": FRAGMENT_PRIMER_DESIGN_TARGET,
  "assembly.wizard.tail-missing": FRAGMENT_PRIMER_DESIGN_TARGET,
  "assembly.wizard.circular-flag-mismatch": FRAGMENT_PRIMER_DESIGN_TARGET,
  "assembly.product.choice-required": PRODUCT_LIST_TARGET,
  "assembly.assemble.empty-product": PRODUCT_LIST_TARGET,
  "assembly.wizard.overlap-invalid": OVERLAP_INPUT_TARGET,
  "assembly.product.topology-unavailable": PRODUCT_TOPOLOGY_TARGET,
  "science.golden-gate-assembly.pcr-then-digest-unsupported": GOLDEN_GATE_DIGEST_TARGET,
  "science.golden-gate-assembly.non-type-iis-cut-unsupported": GOLDEN_GATE_DIGEST_TARGET,
  "science.golden-gate-assembly.incompatible-junction": FRAGMENT_ORDER_TARGET,
};

export function remedyTargetFor(
  reason: ReadinessReason | ReadinessError | { readonly code: string } | null | undefined,
): RemedyTarget | null {
  if (reason === null || reason === undefined) return null;
  return REMEDY_TARGETS[reason.code] ?? null;
}

const OCCURRENCE_TARGET_LABELS: Readonly<Record<string, string>> = {
  "source-picker:vector": "Choose the vector document",
  "source-picker:fragment": "Choose the insert source",
  "range-editor:vector": "Edit the vector range",
  "range-editor:fragment": "Edit the fragment range",
  "primer-design:vector": "Design PCR primers",
  "primer-design:fragment": "Design PCR primers",
};

const ACTION_TARGET_LABELS: Readonly<Record<string, string>> = {
  "vector-mode": "Choose a preparation mode",
  "vector-cuts": "Choose the vector cut site",
  "vector-range": "Edit the vector range",
  "fragment-preparation": "Prepare the fragment row",
  "fragment-name": "Rename the duplicate fragment",
  "fragment-add": "Add a fragment row",
  "fragment-order": "Reorder or reverse the fragment rows",
  "overlap-input": "Fix the minimum overlap",
  "product-topology": "Choose the product topology",
  "gg-digest": "Choose the supported digestion path",
};

const REASON_CODE_LABELS: Readonly<Record<string, string>> = {
  "assembly.wizard.vector-source-missing": "Choose the vector document",
  [VECTOR_PRIMERS_REQUIRED_CODE]: "Design PCR primers",
  "assembly.wizard.vector-pcr-identity": "Redesign vector primers",
  "assembly.wizard.empty-fragment": "Choose the insert source",
  "assembly.wizard.primers-required": "Design PCR primers",
  "assembly.wizard.circular-terminal-row": "Prepare the fragment row",
  "assembly.wizard.preparation-required": "Prepare the fragment row",
  "assembly.wizard.duplicate-fragment": "Rename the duplicate fragment",
  "assembly.wizard.tail-missing": "Redesign PCR primers",
  "assembly.wizard.circular-flag-mismatch": "Redesign PCR primers",
  "assembly.wizard.too-few-parts": "Add a fragment row",
  "assembly.product.topology-unavailable": "Choose the product topology",
  "assembly.product.choice-required": "Choose a product",
  "assembly.assemble.empty-product": "Choose a product",
};

/** The label for a resolved target when the code does not name a shorter one. */
function targetLabel(resolved: RemedyTarget | null): string | null {
  if (resolved === null) return null;
  if (resolved.kind === "product-list") return "Choose a product";
  if (resolved.kind === "tab") return null;
  if (resolved.kind === "action") return ACTION_TARGET_LABELS[resolved.actionId] ?? null;
  return OCCURRENCE_TARGET_LABELS[`${resolved.kind}:${resolved.occurrenceId}`] ?? null;
}

/**
 * The imperative label for a remedy control.
 *
 * The reason's own `nextAction` is the fallback. The named codes get a shorter
 * verb phrase that says which control opens, so an empty Fragment state never
 * advertises the Product step it cannot fix.
 */
export function remedyLabelFor(reason: ReadinessReason, target?: RemedyTarget | null): string {
  const resolvedTarget =
    target !== undefined
      ? target
      : ((reason as Partial<ReadinessRemedy>).target ?? remedyTargetFor(reason));
  if (reason.code === "assembly.wizard.overlap-invalid") {
    return resolvedTarget?.kind === "primer-design"
      ? "Fix the overlap policy"
      : "Fix the minimum overlap";
  }
  return REASON_CODE_LABELS[reason.code] ?? targetLabel(resolvedTarget) ?? reason.nextAction;
}
