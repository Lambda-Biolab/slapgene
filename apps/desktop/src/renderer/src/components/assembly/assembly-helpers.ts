/**
 * Shared value types and pure helpers for the assembly wizard.
 *
 * Every type and function here is used by more than one of the wizard's step
 * files, refusals or container. The helpers do no React work and read no state;
 * they shape the row model and the request the science seam consumes.
 */

import { type Feature, type MoleculeDocument, type Primer, type Span } from "@slapgene/core";
import { type CreateDocumentPayload } from "../../../../shared/ipc";
import {
  disambiguatedDisplayNames,
  type AssemblyFragmentDraft,
  type AssemblyOptions,
  type AssemblyOutcome,
  type AssemblyPrimerPairView,
  type GibsonCreation,
  type PrimerDesignOptions,
  type VectorPrimerDesign,
} from "../../assembly-model";
import {
  planFragment,
  type FragmentPlanRequest,
  type FragmentRegionChoice,
  type FragmentSourceMode,
  type Orientation,
  type PartPlanOutcome,
  type PlannedAmplicon,
  type PlannedPart,
  type WizardPlan,
  type PrimerRegenerationOutcome,
} from "../../assembly-wizard-model";
import {
  type GibsonClippedFeatureWindow,
  type GibsonExcludedFeature,
  type GibsonFeatureIdentity,
  type GibsonPartialFeature,
} from "../../annotation-remap";

export interface NamedError {
  readonly code: string;
  readonly message: string;
  /** The failing fragment occurrence, when a row owns the refusal. */
  readonly rowKey?: string;
}

/**
 * One Fragments tab row as the dialog holds it. A document row follows the
 * live document; a pasted row keeps the residues validated at add time.
 * `selection` is the row's own in-wizard span: it is the authority for the
 * region once the user picks one, and the captured pre-dialog selection only
 * seeds it.
 */
export interface FragmentRow {
  readonly rowKey: string;
  readonly kind: "document" | "pasted";
  readonly documentId: string;
  readonly name: string;
  readonly pastedResidues: string;
  readonly region: FragmentRegionChoice;
  /** The workspace selection for this row; null falls back to the captured span. */
  readonly selection: Span | null;
  readonly orientation: Orientation;
  /** Gibson only: use the designed amplicon, or the source region directly. */
  readonly sourceMode: FragmentSourceMode;
  /** The design the row uses; null until `Choose Primers` or an edit succeeds. */
  readonly design: RowDesign | null;
}

/**
 * One row's primer pair and amplified product, keyed back to its row.
 *
 * `amplicon` is null whenever the pair is not usable: a source/region change
 * clears the design outright, and an edited pair the science refuses keeps its
 * typed sequences visible with the refusal and no product, so the wizard never
 * falls back to a pair the user replaced.
 */
export interface RowDesign {
  readonly pair: AssemblyPrimerPairView;
  readonly amplicon: PlannedAmplicon | null;
  readonly origin: "designed" | "edited";
  readonly refusal: NamedError | null;
  /**
   * The annealing target the pair was designed against. Carried onto an edited
   * pair so the requested target survives a successful revalidation; absent
   * when it was never recorded.
   */
  readonly targetTmCelsius?: number;
  /** The science's fallback flag for the designed pair; absent when unknown. */
  readonly bestEffort?: boolean;
  /**
   * The Product tab's circular flag when the pair was designed. The run refuses
   * a design whose flag no longer matches the selected topology, because a
   * circular pair's closing tail has no partner on a linear product.
   */
  readonly circularAssembly: boolean;
}

/**
 * The last pair the science accepted for one row, kept beside the live design.
 *
 * An edit overwrites `RowDesign.pair` and a refused revalidation nulls its
 * amplicon, so the previously valid pair would otherwise be gone. This snapshot
 * is display-only: the create projection reads `row.design` and never this
 * value, and neither an edit, a refusal nor `clearDesigns` clears it.
 */
export interface LastValidPair {
  readonly pair: AssemblyPrimerPairView;
  readonly amplicon: PlannedAmplicon | null;
  readonly circularAssembly: boolean;
  readonly targetTmCelsius?: number;
}

/** The snapshot of one successful design; a design without an amplicon is not kept. */
function lastValidPairOf(design: RowDesign): LastValidPair | null {
  if (design.amplicon === null) return null;
  return {
    pair: design.pair,
    amplicon: design.amplicon,
    circularAssembly: design.circularAssembly,
    ...(design.targetTmCelsius === undefined ? {} : { targetTmCelsius: design.targetTmCelsius }),
  };
}

/** Record one row's successful design, keeping every other row's snapshot. */
export function withLastValidPair(
  pairs: Readonly<Record<string, LastValidPair>>,
  rowKey: string,
  design: RowDesign,
): Readonly<Record<string, LastValidPair>> {
  const snapshot = lastValidPairOf(design);
  return snapshot === null ? pairs : { ...pairs, [rowKey]: snapshot };
}

/** One row's retained pair, or null when nothing has been designed yet. */
export function lastValidPairFor(
  pairs: Readonly<Record<string, LastValidPair>>,
  rowKey: string,
): LastValidPair | null {
  return pairs[rowKey] ?? null;
}

/** The primer dialog's chosen options. */
export interface PrimerChoice extends PrimerDesignOptions {
  readonly amplifyVector: boolean;
  /**
   * Persisted optional synthesis request for all designed oligos. It reaches
   * the science as `phosphorylate5Prime` and never changes the assembled
   * residues; a saved default must not become a false Gibson requirement.
   */
  readonly phosphorylate5Prime: boolean;
  /**
   * GU4: the two regeneration boxes as the user actually checked them. They
   * travel with the accepted choice so reopening seeds the committed design
   * instead of two unchecked boxes. They are metadata only: the science still
   * reads `regenerateSites`, so an unchanged accept produces the same oligos.
   */
  readonly regenerateUpstream?: boolean;
  readonly regenerateDownstream?: boolean;
}

/** The one half-site availability pair the dialog and the wizard both read. */
export interface RegenerationAvailability {
  readonly forward: PrimerRegenerationOutcome;
  readonly reverse: PrimerRegenerationOutcome;
}

/** A previously requested side whose half-site can no longer be derived. */
interface RegenerationUnavailable {
  readonly side: "upstream" | "downstream";
  readonly code: string;
  readonly message: string;
}

/** What reopening the primer dialog must seed from the committed choice. */
export interface RegenerationSeed {
  readonly regenerateUpstream: boolean;
  readonly regenerateDownstream: boolean;
  readonly unavailable: readonly RegenerationUnavailable[];
}

/**
 * Seed the two dialog boxes from the committed choice, keeping only sides whose
 * half-site is still derivable. An unavailable side carries the derivation's
 * own sentence, so a source or cut change cannot silently lose a request.
 */
export function regenerationSeedOf(
  choice: PrimerChoice,
  regeneration: RegenerationAvailability,
): RegenerationSeed {
  const unavailable: RegenerationUnavailable[] = [];
  if (choice.regenerateUpstream === true && !regeneration.forward.ok) {
    unavailable.push({
      side: "upstream",
      code: regeneration.forward.code,
      message: regeneration.forward.message,
    });
  }
  if (choice.regenerateDownstream === true && !regeneration.reverse.ok) {
    unavailable.push({
      side: "downstream",
      code: regeneration.reverse.code,
      message: regeneration.reverse.message,
    });
  }
  return {
    regenerateUpstream: choice.regenerateUpstream === true && regeneration.forward.ok,
    regenerateDownstream: choice.regenerateDownstream === true && regeneration.reverse.ok,
    unavailable,
  };
}

/**
 * The choice the wizard commits after an accepted design. Flags sent by the
 * dialog are kept byte for byte; an older caller that sent only
 * `regenerateSites` is upgraded from those sites so reopen has something to
 * seed. The science fields themselves are never rewritten.
 */
export function committedPrimerChoiceOf(choice: PrimerChoice): PrimerChoice {
  if (choice.regenerateUpstream !== undefined && choice.regenerateDownstream !== undefined) {
    return choice;
  }
  const sites = choice.regenerateSites ?? [];
  const upstream =
    choice.regenerateUpstream === true ||
    sites.some((site) => site.primer === "forward" && site.fragmentIndex === 1);
  const downstream =
    choice.regenerateDownstream === true || sites.some((site) => site.primer === "reverse");
  return {
    ...choice,
    regenerateUpstream: upstream,
    regenerateDownstream: downstream,
  };
}

/** The choice after a source/site change; only incompatible sides are cleared. */
export function primerChoiceAfterRegenerationChange(
  choice: PrimerChoice,
  regeneration: RegenerationAvailability,
): { readonly choice: PrimerChoice; readonly notice: string | null } {
  const seed = regenerationSeedOf(choice, regeneration);
  if (seed.unavailable.length === 0) return { choice, notice: null };
  const clearUpstream = seed.unavailable.some((entry) => entry.side === "upstream");
  const clearDownstream = seed.unavailable.some((entry) => entry.side === "downstream");
  return {
    choice: {
      ...choice,
      ...(clearUpstream ? { regenerateUpstream: false } : {}),
      ...(clearDownstream ? { regenerateDownstream: false } : {}),
    },
    notice: seed.unavailable.map((entry) => entry.message).join(" "),
  };
}

/**
 * One PCR-sourced row's amplicon as its own document.
 *
 * The optional GP12 deliverable: the row's amplicon residues, the source
 * features remapped onto them, the row's pair in amplicon coordinates and the
 * PCR amplification as the document's own History root. The assembled product
 * stays the active document; these are saved beside it, in row order, only
 * when the user asks.
 */
export interface PcrIntermediateDocument {
  readonly payload: CreateDocumentPayload;
  readonly rowKey: string;
  /** The deterministic document name, also the payload's name. */
  readonly name: string;
}

/** One PCR row whose amplicon cannot be written as a document, by name. */
export interface PcrIntermediateRefusal {
  readonly rowKey: string;
  readonly name: string;
  readonly code: string;
  readonly message: string;
}

/**
 * The one create projection: the Product preview and the create call read the
 * same value, so a preview can never describe a different document.
 */
export type CreatePlan =
  | {
      readonly ok: true;
      readonly payload: CreateDocumentPayload;
      readonly pcrCreations: readonly {
        readonly creation: GibsonCreation;
        readonly documentId: string;
      }[];
      readonly features: readonly Feature[] | undefined;
      readonly primers: readonly Primer[] | undefined;
      readonly excluded: readonly GibsonExcludedFeature[];
      readonly partial: readonly GibsonPartialFeature[];
      /** The surviving product windows of every source feature a junction clipped. */
      readonly clipped: readonly GibsonClippedFeatureWindow[];
      /** Occurrence-scoped identity of every source feature placed on the product. */
      readonly identities: readonly GibsonFeatureIdentity[];
      /** One document per PCR-sourced row, in row order. */
      readonly pcrDocuments: readonly PcrIntermediateDocument[];
      /** PCR rows the amplicon document cannot express, with the reason. */
      readonly pcrDocumentRefusals: readonly PcrIntermediateRefusal[];
    }
  | { readonly ok: false; readonly message: string };

/** The primer dialog's result of one `Choose Primers` attempt. */
export type PrimerChoiceOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: string; readonly message: string };

/**
 * VF06E: keep a named design refusal as the dialog's inline error state. A
 * refusal never closes the dialog or mutates the committed choice; a later
 * success clears the error.
 */
export function primerDesignOutcomeError(outcome: PrimerChoiceOutcome): NamedError | null {
  return outcome.ok ? null : { code: outcome.code, message: outcome.message };
}

/**
 * One immutable built run: the plan key, the planned vector, each row's
 * source-form plan, the final plan, drafts and options. The create projection
 * consumes this value, so a preview and the create call can never describe a
 * different plan.
 */
export type AssemblyRunResult = {
  readonly ok: true;
  readonly planKey: string;
  readonly plan: WizardPlan;
  readonly drafts: readonly AssemblyFragmentDraft[];
  readonly options: AssemblyOptions;
  readonly partNames: readonly string[];
  /** The vector as the UI planned it; the run plan may substitute its amplicon. */
  readonly vectorPlan: PartPlanOutcome;
  /** Each row's source-form plan: the annotation and primer-dialog input. */
  readonly plannedRows: readonly PlannedRow[];
};

/**
 * The science request the current plan amounts to, or the wizard's own reason
 * the plan cannot be expressed as one.
 *
 * A refusal here is pre-science: the plan is incomplete, not refused by the
 * operation, so the Product step names it and Assemble stays blocked with that
 * name. The plan key (`planKey`) is the content identity of the computed plan;
 * the provenance key (`assemblyInputSignature`) is a different question —
 * whether the plan's sources still correspond — and is not part of this value.
 */
export type RunBuild =
  | AssemblyRunResult
  | {
      readonly ok: false;
      readonly refusal: { readonly code: string; readonly message: string };
    };

export function compositionText(
  composition: readonly { readonly name: string; readonly orientation: "+" | "-" }[],
): string {
  const labels = disambiguatedDisplayNames(composition.map((entry) => entry.name));
  return composition
    .map(
      (entry, index) =>
        `${labels[index] ?? entry.name} (${entry.orientation === "+" ? "forward" : "reverse complement"})`,
    )
    .join(" then ");
}

export function regionLabel(region: FragmentRegionChoice, range: Span | null): string {
  if (region === "selection" && range !== null && range.kind === "range") {
    return `residues ${String(range.start + 1)}–${String(range.end)}`;
  }
  return "whole molecule";
}

/** The request a row resolves to before Gibson's template/direct choice. */
export function fragmentRequest(
  row: FragmentRow,
  dnaDocuments: readonly MoleculeDocument[],
  selectionFor: (documentId: string) => Span | null,
): FragmentPlanRequest {
  const document =
    row.kind === "document"
      ? dnaDocuments.find((entry) => entry.documentId === row.documentId)
      : undefined;
  return {
    rowKey: row.rowKey,
    name: row.name,
    source:
      row.kind === "document" && document !== undefined
        ? {
            documentId: document.documentId,
            name: document.name,
            residues: document.residues,
            topology: document.topology,
          }
        : null,
    pasted: row.kind === "pasted" ? row.pastedResidues : null,
    region: row.region,
    // Reason: the row's own in-wizard selection is the authority; the span
    // captured when the dialog opened only seeds a row that has none.
    selection: row.selection ?? selectionFor(row.documentId),
    orientation: row.orientation,
  };
}

/** The plan a row's request resolves to, or the row's named refusal. */
export function rowPlan(
  row: FragmentRow,
  dnaDocuments: readonly MoleculeDocument[],
  selectionFor: (documentId: string) => Span | null,
): { readonly part: PlannedPart | null; readonly error: NamedError | null } {
  const planned = planFragment(fragmentRequest(row, dnaDocuments, selectionFor));
  return planned.ok
    ? { part: planned.part, error: null }
    : {
        part: null,
        error: { code: planned.code, message: planned.message, rowKey: row.rowKey },
      };
}

/**
 * The per-row parts a run assembles, in row order, from each row's source-form
 * plan. A terminal-homology template row is planned once here from its designed
 * amplicon; every other row reuses the plan the Fragments/Product UI already
 * computed, because a run request for a non-template row differs only by
 * `sourceMode: "direct"`, which takes the same branch as an absent mode in the
 * model's fragment core. The first named refusal stops the run.
 */
export type RunRowParts =
  | { readonly ok: true; readonly parts: readonly PlannedPart[] }
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
      readonly rowKey?: string;
    };

/**
 * The template row's own plan: the row's request with the template source mode
 * and the design's amplicon, planned once here from the designed product.
 */
function templateRowPart(
  row: FragmentRow,
  documents: readonly MoleculeDocument[],
  selectionFor: (documentId: string) => Span | null,
): PartPlanOutcome {
  return planFragment({
    ...fragmentRequest(row, documents, selectionFor),
    sourceMode: "template",
    amplicon: row.design?.amplicon ?? null,
  });
}

/**
 * The part a non-template row reuses from the Fragments/Product UI plan: a run
 * request for such a row differs only by `sourceMode: "direct"`, the same
 * branch as an absent mode, so the UI plan is exact and is reused rather than
 * planned a second time. A missing entry or a refused row stops the run by
 * name.
 */
function missingRowPartError(
  entry: PlannedRow | undefined,
  row: FragmentRow,
): Extract<RunRowParts, { readonly ok: false }> {
  const error = entry?.plan.error ?? null;
  return {
    ok: false,
    // `rowPlan` reports the named error exactly when the part is null; the
    // fallback only guards a missing entry, which the row-matched caller
    // never produces.
    code: error?.code ?? "assembly.wizard.empty-fragment",
    message:
      error?.message ??
      `"${row.name}" has no planned part; rebuild the fragment rows before running`,
    rowKey: error?.rowKey ?? row.rowKey,
  };
}

function reusedRowPart(
  entry: PlannedRow | undefined,
  row: FragmentRow,
):
  | Extract<RunRowParts, { readonly ok: false }>
  | { readonly ok: true; readonly part: PlannedPart } {
  const part = entry?.plan.part ?? null;
  if (part === null) return missingRowPartError(entry, row);
  return { ok: true, part };
}

export function runRowParts(args: {
  readonly rows: readonly FragmentRow[];
  readonly planned: readonly PlannedRow[];
  readonly documents: readonly MoleculeDocument[];
  readonly selectionFor: (documentId: string) => Span | null;
  readonly isTerminalHomology: boolean;
}): RunRowParts {
  const parts: PlannedPart[] = [];
  for (const [index, row] of args.rows.entries()) {
    const planned =
      args.isTerminalHomology && row.sourceMode === "template"
        ? templateRowPart(row, args.documents, args.selectionFor)
        : reusedRowPart(args.planned[index], row);
    if (!planned.ok) {
      return { ok: false, code: planned.code, message: planned.message, rowKey: row.rowKey };
    }
    parts.push(planned.part);
  }
  return { ok: true, parts };
}

export type AssemblySuccess = Extract<AssemblyOutcome, { readonly ok: true }>;

/**
 * The typed PCR product is the assembly input when the vector opens by PCR. Its
 * span falls back to the planned part's own source span; only the residues and
 * length are the contract here.
 */
export function vectorAmpliconForRun(
  design: VectorPrimerDesign | null,
  plan: PartPlanOutcome,
): PlannedAmplicon | null {
  if (design === null || !plan.ok) return null;
  return {
    residues: design.amplicon.residues,
    length: design.amplicon.length,
    start: plan.part.origin,
    end: plan.part.origin,
    sourceLength: design.amplicon.length,
  };
}

export function enzymeOrNull(name: string): string | null {
  return name === "" ? null : name;
}

export type PlannedRow = {
  readonly row: FragmentRow;
  readonly plan: ReturnType<typeof rowPlan>;
};
