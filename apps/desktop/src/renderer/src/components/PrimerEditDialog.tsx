import { useEffect, useMemo, useRef, useState, type JSX, type KeyboardEvent } from "react";
import type { MoleculeDocument, Primer, Span } from "@slapgene/core";
import type { PrimerHybridizationOutput, PrimerHybridizationSite } from "@slapgene/science";
import type { HybridizationPolicy } from "../../../shared/ipc";
import { useDialogFocus } from "../dialog-focus";
import { namedSequenceContentOf } from "../document-content";
import { useStoredMismatchInference } from "./primer/use-primer-mismatch-inference";
import { PrimerCodonInsertion } from "./primer/PrimerCodonInsertion";
import { PrimerEnzymeInsertion } from "./primer/PrimerEnzymeInsertion";
import { PrimerHybridizationPreview } from "./primer/PrimerHybridizationPreview";
import { PrimerIdentityFields, PrimerOptionsRow } from "./primer/PrimerIdentityFields";
import { PrimerScientificSummary } from "./primer/PrimerScientificSummary";
import { PrimerSequenceEditor } from "./primer/PrimerSequenceEditor";
import { PrimerShortFeatureInsertion } from "./primer/PrimerShortFeatureInsertion";
import { usePrimerDraft, type PrimerDraftEditor } from "./primer/use-primer-draft";
import type {
  PrimerInsertion,
  PrimerInsertionAnnotation,
  PrimerSequenceSelection,
} from "./primer/primer-contracts";
import {
  analysePrimerHybridization,
  formatPrimerExactness,
  formatPrimerTm,
  hybridizationPolicyInputOf,
  hybridizationPolicyLine,
  normalisePrimerColor,
  normalisePrimerName,
  normalisePrimerNotes,
  primerSelectionChoice,
  primerSelectionRange,
  resolveHybridizationPolicyInput,
  resolvePrimerSiteChoice,
  storedPrimerBindingSite,
  upstreamPrimerBases,
  type PrimerBindingCandidate,
  type PrimerBindingSiteIdentity,
  type PrimerAnchoring,
  type PrimerEditDraft,
  type PrimerHybridizationAnalysis,
  type PrimerHybridizationPolicyResult,
  type PrimerMismatchPolicy,
  type PrimerSelectionChoice,
  type ResolvedHybridizationPolicy,
} from "../primer-edit-model";
import { primerDesignScienceEngine } from "../primer-design-model";
import type { PrimerWriteResult } from "../document-store";

/** The control a refused submission is about; the error paragraph describes it. */
type PrimerEditErrorField = "name" | "notes" | "colour" | "sequence" | "sites" | null;

/** The refusal paragraph's id; a control's `aria-describedby` names it when the error is its own. */
const PRIMER_EDIT_ERROR_ID = "primer-edit-error";
const SUMMARY_ID = "primer-edit-summary";
const STRAND_PROMPT_TITLE_ID = "primer-from-selection-title";
const STRAND_PROMPT_RANGE_ID = "primer-from-selection-range-text";

/** Bases the enzyme tool suggests from immediately 5' of the annealing site. */
const UPSTREAM_SUGGESTION_BASES = 6;

/** One named refusal: the field it is about and the message shown under the form. */
interface PrimerEditRefusal {
  readonly field: PrimerEditErrorField;
  readonly message: string;
}

/** Ids describing a control: its hint, plus the error when the error is its own. */
function describedBy(
  baseId: string | undefined,
  field: Exclude<PrimerEditErrorField, null>,
  errorField: PrimerEditErrorField,
): string | undefined {
  const ids = baseId === undefined ? [] : [baseId];
  if (errorField === field) ids.push(PRIMER_EDIT_ERROR_ID);
  return ids.length === 0 ? undefined : ids.join(" ");
}

/** The identity component's own field names; the dialog's notes are its description. */
function identityErrorFieldOf(
  field: PrimerEditErrorField,
): "name" | "description" | "colour" | null {
  if (field === "name" || field === "colour") return field;
  if (field === "notes") return "description";
  return null;
}

/** The identity component shows its own message only for an identity field. */
function identityErrorMessageOf(
  field: "name" | "description" | "colour" | null,
  message: string | null,
): string | null {
  return field === null ? null : message;
}

/** The dialog-level alert shows every error that is not an identity error. */
function formErrorOf(
  field: "name" | "description" | "colour" | null,
  message: string | null,
): string | null {
  return field === null ? message : null;
}

/**
 * Engine warnings worth showing for a current successful analysis.
 *
 * The zero-site notice duplicates the summary's own nonbinding sentence, so it
 * is filtered out; every other warning stays, including the unknown-Tm exclusion
 * that explains why a site disappeared under a positive floor.
 */
function currentWarningsOf(analysis: PrimerHybridizationAnalysis | null): readonly {
  readonly code: string;
  readonly message: string;
}[] {
  if (analysis === null || !analysis.ok) return [];
  return analysis.warnings.filter((entry) => entry.code !== "science.primer-hybridization.no-site");
}

/** The stored primer's fields an edit starts from, or empty values for an add. */
interface PrimerStoredValues {
  readonly name: string;
  readonly notes: string;
  readonly color: string;
  readonly phosphorylated: boolean;
}

function initialStoredValues(primer: Primer | null): PrimerStoredValues {
  if (primer === null) return { name: "", notes: "", color: "", phosphorylated: false };
  return {
    name: primer.name,
    notes: primer.notes,
    color: primer.color ?? "",
    phosphorylated: primer.phosphorylated5Prime,
  };
}

/** The draft starts from the stored primer in edit mode, else empty. */
function initialDraftSequence(mode: "add" | "edit", primer: Primer | null): string {
  return mode === "edit" ? (primer?.sequence ?? "") : "";
}

/** The chosen-site identity an edit starts from; an add has no stored locus. */
function initialChoice(
  mode: "add" | "edit",
  primer: Primer | null,
): PrimerBindingSiteIdentity | null {
  return mode === "edit" && primer !== null ? storedPrimerBindingSite(primer) : null;
}

/** The current analysis for this key, or null while a newer one is pending. */
function currentAnalysisOf(
  analysis: { readonly key: string; readonly result: PrimerHybridizationAnalysis } | null,
  key: string | null,
): PrimerHybridizationAnalysis | null {
  return analysis !== null && key !== null && analysis.key === key ? analysis.result : null;
}

/** The chosen identity resolved against the current candidates, or null. */
function resolvedCandidateOf(
  sites: readonly PrimerBindingCandidate[] | null,
  choice: PrimerBindingSiteIdentity | null,
): PrimerBindingCandidate | null {
  return sites === null ? null : resolvePrimerSiteChoice(sites, choice);
}

/** Whether an add, or a changed sequence, needs a freshly chosen site. */
function sequenceChangedFor(
  mode: "add" | "edit",
  primer: Primer | null,
  sequence: string,
): boolean {
  return mode === "add" || sequence !== (primer?.sequence ?? "");
}

/** The strand prompt is visible only over an open document. */
function promptVisibleOf(selectionPrompt: boolean, document: MoleculeDocument | null): boolean {
  return selectionPrompt && document !== null;
}

/** Enter with no modifier: the dialog's apply gesture. */
function isPlainEnter(event: KeyboardEvent<HTMLElement>): boolean {
  return (
    event.key === "Enter" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey
  );
}

/** A control that keeps Enter for itself: a popup, a select, a button or a link. */
function ownsEnter(event: KeyboardEvent<HTMLElement>): boolean {
  const target = event.target;
  return (
    target instanceof Element &&
    target.closest(
      "button, a, select, [role='combobox'], [role='listbox'], [role='option'], [role='menuitem']",
    ) !== null
  );
}

/** The colour swatch, or null while the typed colour is invalid. */
function colourPreviewOf(color: string): string | null {
  const normalised = normalisePrimerColor(color);
  return normalised.ok ? normalised.color : null;
}

/** The enzyme tool's suggested upstream bases, or "" without a document or site. */
function upstreamSuggestionOf(
  document: MoleculeDocument | null,
  chosen: PrimerBindingCandidate | null,
): string {
  if (document === null || chosen === null) return "";
  return upstreamPrimerBases(document, chosen, UPSTREAM_SUGGESTION_BASES);
}

/** The resolved policy, or null while the controls hold an invalid value. */
function policyOfResult(
  result: PrimerHybridizationPolicyResult,
): ResolvedHybridizationPolicy | null {
  if (!result.ok) return null;
  return result.policy;
}

/** The refusal the controls show, or null when the policy is usable. */
function policyRefusalOfResult(result: PrimerHybridizationPolicyResult): {
  readonly field: "annealed" | "tm";
  readonly code: string;
  readonly message: string;
} | null {
  if (result.ok) return null;
  return { field: result.field, code: result.code, message: result.message };
}

/** The one-line policy statement, or null while the policy is invalid. */
function policyLineOf(policy: ResolvedHybridizationPolicy | null): string | null {
  if (policy === null) return null;
  return hybridizationPolicyLine(policy);
}

/** True when a required site has no candidate, so the primary action is blocked. */
function sitesBlockSubmit(
  needsSite: boolean,
  sequence: string,
  analysis: PrimerHybridizationAnalysis | null,
): boolean {
  if (!needsSite || sequence.length === 0 || analysis === null) return false;
  if (!analysis.ok) return false;
  return analysis.sites.length === 0;
}

/** Everything that disables the primary action before the click. */
function submitDisabledFor(input: {
  readonly document: MoleculeDocument | null;
  readonly policy: ResolvedHybridizationPolicy | null;
  readonly needsSite: boolean;
  readonly sequence: string;
  readonly analysis: PrimerHybridizationAnalysis | null;
}): boolean {
  if (input.document === null || input.policy === null) return true;
  return sitesBlockSubmit(input.needsSite, input.sequence, input.analysis);
}

/** The document identity and content fields the analysis keys on. */
interface PrimerDocumentFields {
  readonly documentId: string | null;
  readonly revision: number | null;
  readonly residues: string;
  readonly molecule: MoleculeDocument["molecule"] | null;
  readonly topology: MoleculeDocument["topology"] | null;
  readonly strandedness: MoleculeDocument["strandedness"] | null;
}

function documentFieldsOf(document: MoleculeDocument | null): PrimerDocumentFields {
  if (document === null) {
    return {
      documentId: null,
      revision: null,
      residues: "",
      molecule: null,
      topology: null,
      strandedness: null,
    };
  }
  return {
    documentId: document.documentId,
    revision: document.revision,
    residues: document.residues,
    molecule: document.molecule,
    topology: document.topology,
    strandedness: document.strandedness,
  };
}

/**
 * The stable key one analysis result belongs to: document identity, its
 * residues, the full primer and the resolved policy. A result for any other key
 * is discarded, so a slow answer can never describe a different primer,
 * template or policy.
 */
function analysisKeyOf(
  fields: PrimerDocumentFields,
  sequence: string,
  policy: ResolvedHybridizationPolicy,
): string {
  return [
    fields.documentId ?? "",
    fields.revision === null ? "" : String(fields.revision),
    fields.residues,
    String(fields.molecule),
    String(fields.topology),
    String(fields.strandedness),
    sequence,
    String(policy.minimumAnnealedBases),
    policy.minimumTmCelsius === null ? "" : String(policy.minimumTmCelsius),
    policy.mismatchPolicy,
    policy.anchoring,
  ].join("\u0000");
}

/** The analysis key for a usable policy, or null while the policy is invalid. */
function analysisKeyFor(
  fields: PrimerDocumentFields,
  sequence: string,
  policy: ResolvedHybridizationPolicy | null,
): string | null {
  if (policy === null) return null;
  return analysisKeyOf(fields, sequence, policy);
}

/** The successful hybridization output, or null while the check runs or failed. */
function currentHybridizationOf(
  analysis: PrimerHybridizationAnalysis | null,
): PrimerHybridizationOutput | null {
  return analysis !== null && analysis.ok ? analysis.hybridization : null;
}

/** The current candidate sites, or null while the check runs or failed. */
function currentSitesOf(
  analysis: PrimerHybridizationAnalysis | null,
): readonly PrimerBindingCandidate[] | null {
  return analysis !== null && analysis.ok ? analysis.sites : null;
}

/** The chosen identity resolved against the current candidate list, or null. */
function resolvedIndexIn(
  sites: readonly PrimerBindingCandidate[] | null,
  chosen: PrimerBindingCandidate | null,
): number | null {
  if (sites === null || chosen === null) return null;
  const index = sites.findIndex((site) => site === chosen);
  return index < 0 ? null : index;
}

function chosenScienceSiteOf(
  hybridization: PrimerHybridizationOutput | null,
  index: number | null,
): PrimerHybridizationSite | null {
  if (hybridization === null || index === null) return null;
  return hybridization.sites[index] ?? null;
}

/** The name shown above the preview; an unnamed draft still has a label. */
function displayPrimerName(name: string): string {
  const trimmed = name.trim();
  return trimmed.length === 0 ? "Primer" : trimmed;
}

interface NormalisedFields {
  readonly name: string;
  readonly notes: string;
  readonly color: string | null;
}

/** The trimmed, validated identity fields, or the first named refusal. */
function normalisedFields(
  name: string,
  notes: string,
  color: string,
): NormalisedFields | PrimerEditRefusal {
  const nameResult = normalisePrimerName(name);
  if (!nameResult.ok) return { field: "name", message: nameResult.message };
  const notesResult = normalisePrimerNotes(notes);
  if (!notesResult.ok) return { field: "notes", message: notesResult.message };
  const colorResult = normalisePrimerColor(color);
  if (!colorResult.ok) return { field: "colour", message: colorResult.message };
  return { name: nameResult.value, notes: notesResult.value, color: colorResult.color };
}

/** Why no site survived the current policy, preferring the science warning. */
function noSiteMessage(
  analysis: Extract<PrimerHybridizationAnalysis, { readonly ok: true }>,
  mismatchPolicy: PrimerMismatchPolicy,
  anchoring: PrimerAnchoring,
): string {
  const excluded = analysis.warnings.find(
    (entry) => entry.code === "science.primer-hybridization.tm-unknown-excluded",
  );
  if (excluded !== undefined) return excluded.message;
  const noSite = analysis.warnings.find(
    (entry) => entry.code === "science.primer-hybridization.no-site",
  );
  if (noSite !== undefined) return noSite.message;
  const end = anchoring === "5-prime" ? "5\u2032" : "3\u2032";
  return mismatchPolicy === "exact"
    ? `The primer has no exact binding site in this document. Edit it so its ${end} end ` +
        "matches the template, then submit again."
    : `The primer has no binding site in this document under the one-mismatch policy. ` +
        `Edit it so its ${end} end matches the template, then submit again.`;
}

/** Why the sequence half of the submission cannot proceed, or null when it can. */
function analysisRefusal(input: {
  readonly sequence: string;
  readonly needsSite: boolean;
  readonly analysis: PrimerHybridizationAnalysis | null;
  readonly chosen: PrimerBindingCandidate | null;
  readonly mismatchPolicy: PrimerMismatchPolicy;
  readonly anchoring: PrimerAnchoring;
}): PrimerEditRefusal | null {
  if (input.sequence.length === 0) {
    return { field: "sequence", message: "Enter a primer sequence before binding it." };
  }
  if (input.analysis === null) {
    return {
      field: "sequence",
      message: "The primer is still being checked against the document.",
    };
  }
  if (!input.analysis.ok) {
    return { field: "sequence", message: `${input.analysis.code}: ${input.analysis.message}` };
  }
  if (!input.needsSite) return null;
  if (input.analysis.sites.length === 0) {
    return {
      field: "sites",
      message: noSiteMessage(input.analysis, input.mismatchPolicy, input.anchoring),
    };
  }
  if (input.chosen === null) {
    return {
      field: "sites",
      message:
        `Choose which of the ${String(input.analysis.sites.length)} binding sites ` +
        "this primer binds.",
    };
  }
  return null;
}

/** The normalized draft, or the first refusal that stops the submission. */
type SubmissionPreparation =
  | { readonly ok: false; readonly message: string; readonly field: PrimerEditErrorField }
  | { readonly ok: true; readonly draft: PrimerEditDraft };

function prepareSubmission(input: {
  readonly document: MoleculeDocument | null;
  readonly policyResult: PrimerHybridizationPolicyResult;
  readonly name: string;
  readonly notes: string;
  readonly color: string;
  readonly sequence: string;
  readonly needsSite: boolean;
  readonly analysis: PrimerHybridizationAnalysis | null;
  readonly chosen: PrimerBindingCandidate | null;
  readonly mismatchPolicy: PrimerMismatchPolicy;
  readonly anchoring: PrimerAnchoring;
  readonly phosphorylated: boolean;
}): SubmissionPreparation {
  if (input.document === null) {
    return {
      ok: false,
      message: "Open a DNA document before adding or editing a primer.",
      field: null,
    };
  }
  if (!input.policyResult.ok) {
    return {
      ok: false,
      message: `${input.policyResult.code}: ${input.policyResult.message}`,
      field: null,
    };
  }
  const normalised = normalisedFields(input.name, input.notes, input.color);
  if ("field" in normalised) {
    return { ok: false, message: normalised.message, field: normalised.field };
  }
  const refusal = analysisRefusal({
    sequence: input.sequence,
    needsSite: input.needsSite,
    analysis: input.analysis,
    chosen: input.chosen,
    mismatchPolicy: input.mismatchPolicy,
    anchoring: input.anchoring,
  });
  if (refusal !== null) return { ok: false, ...refusal };
  return {
    ok: true,
    draft: {
      name: normalised.name,
      sequence: input.sequence,
      notes: normalised.notes,
      color: normalised.color,
      phosphorylated5Prime: input.phosphorylated,
      site: input.needsSite ? input.chosen : null,
      documentResidues: input.document.residues,
    },
  };
}

/**
 * The policy a submitted primer should persist, or null when the dialog did
 * not deliberately change one. The analysis-only Tm clear keeps the stored
 * floor; a changed mismatch mode, anchor or floor is remembered.
 */
function policyForStorage(input: {
  readonly policyEdited: boolean;
  readonly policy: ResolvedHybridizationPolicy | null;
  readonly tmClearedForAnalysis: boolean;
  readonly storedPolicy: HybridizationPolicy;
}): HybridizationPolicy | null {
  const { policy } = input;
  if (!input.policyEdited || policy === null) return null;
  return {
    mismatchPolicy: policy.mismatchPolicy,
    anchoring: policy.anchoring,
    minimumAnnealedBases: policy.minimumAnnealedBases,
    minimumTmCelsius: input.tmClearedForAnalysis
      ? input.storedPolicy.minimumTmCelsius
      : policy.minimumTmCelsius,
  };
}

/** True when a one-mismatch policy plus a numeric floor leaves no site to show. */
function tmDependencyApplies(
  policyResult: PrimerHybridizationPolicyResult,
  analysis: PrimerHybridizationAnalysis | null,
): boolean {
  if (!policyResult.ok || analysis === null || !analysis.ok) return false;
  if (analysis.sites.length > 0) return false;
  const policy = policyResult.policy;
  if (policy.mismatchPolicy !== "single-isolated" || policy.minimumTmCelsius === null) return false;
  return analysis.warnings.some(
    (entry) => entry.code === "science.primer-hybridization.tm-unknown-excluded",
  );
}

/** The dependency notice, or null when the current policy has no such conflict. */
function mismatchTmDependencyOf(
  policyResult: PrimerHybridizationPolicyResult,
  analysis: PrimerHybridizationAnalysis | null,
): string | null {
  if (!tmDependencyApplies(policyResult, analysis)) return null;
  return (
    "One-mismatch sites have no Tm yet, so the numeric Tm floor excludes every one of them. " +
    "Clear the floor for this analysis to see them."
  );
}

/** Everything the body renders, derived once so the JSX carries no logic. */
interface PrimerEditView {
  readonly document: MoleculeDocument;
  readonly name: string;
  readonly notes: string;
  readonly color: string;
  readonly colourPreview: string | null;
  readonly phosphorylated: boolean;
  readonly sequence: string;
  readonly selection: PrimerSequenceSelection;
  readonly annotations: readonly PrimerInsertionAnnotation[];
  readonly refusal: PrimerDraftEditor["refusal"];
  readonly analysis: PrimerHybridizationAnalysis | null;
  readonly hybridization: PrimerHybridizationOutput | null;
  readonly sites: readonly PrimerBindingCandidate[] | null;
  readonly chosenIndex: number | null;
  readonly chosenScienceSite: PrimerHybridizationSite | null;
  readonly upstreamSuggestion: string;
  readonly primerName: string;
  /** The stored primer being edited, omitted from the preview's other labels. */
  readonly editPrimerId: string | null;
  readonly mismatchPolicy: PrimerMismatchPolicy;
  /** The raw policy text, so an invalid value stays visible while it refuses. */
  readonly policyInput: {
    readonly mismatchPolicy: PrimerMismatchPolicy;
    readonly anchoring: PrimerAnchoring;
    readonly minimumAnnealedBases: string;
    readonly minimumTmCelsius: string;
  };
  readonly policyRefusal: {
    readonly field: "annealed" | "tm";
    readonly code: string;
    readonly message: string;
  } | null;
  readonly policyLine: string | null;
  readonly errorField: PrimerEditErrorField;
  readonly formError: string | null;
  readonly identityErrorField: "name" | "description" | "colour" | null;
  readonly identityErrorMessage: string | null;
  readonly canReverseComplement: boolean;
  readonly warnings: readonly { readonly code: string; readonly message: string }[];
  /** Why the stored binding only appears under the one-mismatch policy. */
  readonly inferenceNotice: string | null;
  /** Why the numeric Tm floor excludes every one-mismatch site. */
  readonly mismatchTmDependency: string | null;
  readonly onName: (value: string) => void;
  readonly onColor: (value: string) => void;
  readonly onNotes: (value: string) => void;
  readonly onPhosphorylated: (value: boolean) => void;
  readonly onMismatchPolicy: (value: PrimerMismatchPolicy) => void;
  readonly onAnchoring: (value: PrimerAnchoring) => void;
  readonly onMinimumAnnealedBases: (value: string) => void;
  readonly onMinimumTmCelsius: (value: string) => void;
  readonly onResetPolicy: () => void;
  readonly onClearTmFloor: () => void;
  readonly onSelect: (selection: PrimerSequenceSelection) => void;
  readonly onReplaceSequence: (sequence: string, selection: PrimerSequenceSelection) => void;
  readonly onReverseComplement: () => void;
  readonly onDismissRefusal: () => void;
  readonly onInsert: (insertion: PrimerInsertion) => void;
  readonly onChooseSite: (site: PrimerBindingCandidate) => void;
}

/** The draft refusal a tool action or reverse complement raised. */
function DraftRefusal({
  refusal,
  onDismiss,
}: {
  readonly refusal: PrimerDraftEditor["refusal"];
  readonly onDismiss: () => void;
}): JSX.Element | null {
  if (refusal === null) return null;
  return (
    <p className="modal__error" role="alert" data-testid="primer-draft-refusal">
      {`${refusal.code}: ${refusal.message}`}{" "}
      <button type="button" className="link-button" onClick={onDismiss}>
        Dismiss
      </button>
    </p>
  );
}

/** The sequence editor; focusing it reveals the insertion tools. */
function SequenceSection({
  view,
  onBeginEditing,
}: {
  readonly view: PrimerEditView;
  readonly onBeginEditing: () => void;
}): JSX.Element {
  return (
    <div className="primer-edit-sequence">
      <PrimerSequenceEditor
        sequence={view.sequence}
        selection={view.selection}
        annotations={view.annotations}
        onSelect={view.onSelect}
        onReplaceSequence={view.onReplaceSequence}
        onBeginEditing={onBeginEditing}
      />
      <DraftRefusal refusal={view.refusal} onDismiss={view.onDismissRefusal} />
    </div>
  );
}

/** The three always-visible insertion cards. */
function InsertionTools({
  upstreamSuggestion,
  onInsert,
}: {
  readonly upstreamSuggestion: string;
  readonly onInsert: (insertion: PrimerInsertion) => void;
}): JSX.Element {
  return (
    <div
      className="primer-insertion-tools"
      role="group"
      aria-label="Insert at the cursor"
      data-testid="primer-insertion-tools"
    >
      <section className="primer-insertion-card">
        <h3 className="primer-insertion-card__title">Codon</h3>
        <PrimerCodonInsertion onInsert={onInsert} />
      </section>
      <section className="primer-insertion-card">
        <h3 className="primer-insertion-card__title">Enzyme site</h3>
        <PrimerEnzymeInsertion upstreamSuggestion={upstreamSuggestion} onInsert={onInsert} />
      </section>
      <section className="primer-insertion-card">
        <h3 className="primer-insertion-card__title">Short feature sequence</h3>
        <PrimerShortFeatureInsertion onInsert={onInsert} />
      </section>
    </div>
  );
}

/** The analysis's named refusal. */
function AnalysisError({ view }: { readonly view: PrimerEditView }): JSX.Element | null {
  if (view.analysis === null || view.analysis.ok) return null;
  return (
    <p className="modal__error" role="alert" data-testid="primer-edit-analysis-error">
      <span data-testid="primer-edit-analysis-code">{view.analysis.code}</span>:{" "}
      {view.analysis.message}
    </p>
  );
}

/** The 3'-anchored sites, one radio row per site, only when a choice is needed. */
function BindingSiteTable({ view }: { readonly view: PrimerEditView }): JSX.Element | null {
  if (view.sites === null || view.sites.length <= 1) return null;
  const caption =
    view.mismatchPolicy === "exact"
      ? "Exact 3′-anchored sites on the active document. Spans are 1-based top-strand coordinates."
      : "3′-anchored sites within one internal mismatch on the active document. Spans are 1-based top-strand coordinates.";
  return (
    <fieldset
      className="primer-pair__sites"
      data-testid="primer-edit-sites"
      aria-describedby={describedBy(undefined, "sites", view.errorField)}
    >
      <legend>
        Binding sites ({String(view.sites.length)}). Choose the site this primer binds.
      </legend>
      <div
        className="primer-pair__scroll"
        role="region"
        aria-label="Binding sites"
        tabIndex={0}
        data-testid="primer-edit-sites-scroll"
      >
        <table className="primer-pair">
          <caption>{caption}</caption>
          <thead>
            <tr>
              <th scope="col">Bind</th>
              <th scope="col">Site</th>
              <th scope="col">Strand</th>
              <th scope="col">Tm</th>
              <th scope="col">Footprint (top strand)</th>
            </tr>
          </thead>
          <tbody>
            {view.sites.map((site, index) => (
              <tr key={`${String(site.start)}:${String(site.strand)}`}>
                <td>
                  <input
                    type="radio"
                    name="primer-edit-site"
                    value={String(index)}
                    checked={view.chosenIndex === index}
                    aria-label={`Bind site ${site.spanLabel} on the ${site.strandLabel}`}
                    onChange={() => {
                      view.onChooseSite(site);
                    }}
                    data-testid={`primer-edit-site-${String(index)}`}
                  />
                </td>
                <td data-testid={`primer-edit-site-span-${String(index)}`}>
                  {site.spanLabel}
                  {site.mismatches.length === 0 ? null : (
                    <span
                      className="primer-pair__mismatch"
                      data-testid={`primer-edit-site-mismatch-${String(index)}`}
                    >
                      {formatPrimerExactness(site)}
                    </span>
                  )}
                </td>
                <td>{`${site.strandLabel} (${site.directionLabel})`}</td>
                <td>{formatPrimerTm(site.tm)}</td>
                <td className="data-table__mono">{site.footprint}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </fieldset>
  );
}

/** The dialog's refusal paragraph. */
function ErrorAlert({ message }: { readonly message: string | null }): JSX.Element | null {
  if (message === null) return null;
  return (
    <p
      className="modal__error"
      role="alert"
      id={PRIMER_EDIT_ERROR_ID}
      data-testid="primer-edit-error"
    >
      {message}
    </p>
  );
}

/** The engine's own warnings for the current analysis, shown verbatim. */
function WarningsList({
  warnings,
}: {
  readonly warnings: readonly { readonly code: string; readonly message: string }[];
}): JSX.Element | null {
  if (warnings.length === 0) return null;
  return (
    <div
      className="primer-edit-warnings"
      role="status"
      aria-label="Primer analysis warnings"
      data-testid="primer-edit-warnings"
    >
      <ul>
        {warnings.map((warning) => (
          <li key={warning.code} data-code={warning.code}>
            {warning.message}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The one-line statement of the policy the current result was produced under. */
function LimitsLine({ view }: { readonly view: PrimerEditView }): JSX.Element | null {
  if (view.policyLine === null) return null;
  return (
    <p className="modal__hint" data-testid="primer-edit-limits" id="primer-edit-limits">
      {view.policyLine}
    </p>
  );
}

const POLICY_ERROR_ID = "primer-policy-error";

/** The compact hybridization policy controls: mismatch, annealed floor and Tm floor. */
function HybridizationSettings({ view }: { readonly view: PrimerEditView }): JSX.Element {
  const refusal = view.policyRefusal;
  const fieldDescribedBy = (field: "annealed" | "tm"): string | undefined =>
    refusal !== null && refusal.field === field ? POLICY_ERROR_ID : undefined;
  return (
    <fieldset
      className="primer-hybridization-settings"
      data-testid="primer-hybridization-settings"
      aria-describedby={refusal === null ? undefined : POLICY_ERROR_ID}
    >
      <legend>Hybridization settings</legend>
      <label className="primer-hybridization-settings__field">
        <span>Anneal from</span>
        <select
          value={view.policyInput.anchoring}
          onChange={(event) => {
            view.onAnchoring(event.target.value === "5-prime" ? "5-prime" : "3-prime");
          }}
          data-testid="primer-policy-anchoring"
        >
          <option value="3-prime">3′ end</option>
          <option value="5-prime">5′ end</option>
        </select>
      </label>
      <label className="primer-hybridization-settings__field">
        <span>Mismatch</span>
        <select
          value={view.policyInput.mismatchPolicy}
          onChange={(event) => {
            view.onMismatchPolicy(
              event.target.value === "single-isolated" ? "single-isolated" : "exact",
            );
          }}
          data-testid="primer-policy-mismatch"
        >
          <option value="exact">Exact only</option>
          <option value="single-isolated">Allow one internal mismatch</option>
        </select>
      </label>
      <label className="primer-hybridization-settings__field">
        <span>Min annealed bases</span>
        <input
          value={view.policyInput.minimumAnnealedBases}
          inputMode="numeric"
          aria-invalid={refusal !== null && refusal.field === "annealed"}
          aria-describedby={fieldDescribedBy("annealed")}
          onChange={(event) => {
            view.onMinimumAnnealedBases(event.target.value);
          }}
          data-testid="primer-policy-annealed"
        />
      </label>
      <label className="primer-hybridization-settings__field">
        <span>Min Tm °C</span>
        <input
          value={view.policyInput.minimumTmCelsius}
          inputMode="decimal"
          placeholder="No floor"
          aria-invalid={refusal !== null && refusal.field === "tm"}
          aria-describedby={fieldDescribedBy("tm")}
          onChange={(event) => {
            view.onMinimumTmCelsius(event.target.value);
          }}
          data-testid="primer-policy-tm"
        />
      </label>
      <button
        type="button"
        className="link-button"
        onClick={view.onResetPolicy}
        data-testid="primer-policy-defaults"
      >
        Defaults
      </button>
      {view.mismatchTmDependency === null ? null : (
        <div
          className="primer-hybridization-settings__dependency"
          data-testid="primer-policy-mismatch-dependency"
        >
          <p className="modal__hint">{view.mismatchTmDependency}</p>
          <button
            type="button"
            className="link-button"
            onClick={view.onClearTmFloor}
            data-testid="primer-policy-clear-tm"
          >
            Clear the Tm floor for this analysis
          </button>
        </div>
      )}
      {refusal === null ? null : (
        <p
          className="modal__error"
          role="alert"
          id={POLICY_ERROR_ID}
          data-testid="primer-policy-error"
        >
          {`${refusal.code}: ${refusal.message}`}
        </p>
      )}
    </fieldset>
  );
}

/** The open-document form: identity, sequence, tools, options, summary and preview. */
function PrimerEditFields({
  view,
  sequenceEditing,
  onBeginEditing,
}: {
  readonly view: PrimerEditView;
  readonly sequenceEditing: boolean;
  readonly onBeginEditing: () => void;
}): JSX.Element {
  return (
    <>
      <PrimerIdentityFields
        name={view.name}
        description={view.notes}
        color={view.color}
        errorField={view.identityErrorField}
        errorMessage={view.identityErrorMessage}
        onNameChange={view.onName}
        onDescriptionChange={view.onNotes}
        onColorChange={view.onColor}
      />

      <SequenceSection view={view} onBeginEditing={onBeginEditing} />

      {sequenceEditing ? (
        <InsertionTools upstreamSuggestion={view.upstreamSuggestion} onInsert={view.onInsert} />
      ) : null}

      <PrimerOptionsRow
        phosphorylated5Prime={view.phosphorylated}
        canReverseComplement={view.canReverseComplement}
        onPhosphorylatedChange={view.onPhosphorylated}
        onReverseComplement={view.onReverseComplement}
      />

      <HybridizationSettings view={view} />

      {view.inferenceNotice === null ? null : (
        <p className="modal__hint" data-testid="primer-policy-inference">
          {view.inferenceNotice}
        </p>
      )}

      {view.sequence.length === 0 ? null : (
        <>
          <div id={SUMMARY_ID} data-testid={SUMMARY_ID}>
            <PrimerScientificSummary
              fullLength={view.sequence.length}
              documentLength={view.document.residues.length}
              hybridization={view.hybridization}
              chosenSite={view.chosenScienceSite}
              mismatchPolicy={view.mismatchPolicy}
              blocked={view.policyRefusal !== null}
            />
          </div>

          <WarningsList warnings={view.warnings} />

          <div className="primer-edit-preview">
            <PrimerHybridizationPreview
              document={view.document}
              hybridization={view.hybridization}
              siteIndex={view.chosenIndex}
              primerName={view.primerName}
              color={view.colourPreview}
              excludePrimerId={view.editPrimerId}
            />
          </div>

          <AnalysisError view={view} />

          <BindingSiteTable view={view} />

          <LimitsLine view={view} />
        </>
      )}

      <ErrorAlert message={view.formError} />
    </>
  );
}

/** The body: the empty state when no document is open, else the fields. */
function PrimerEditBody({
  view,
  sequenceEditing,
  onBeginEditing,
}: {
  readonly view: PrimerEditView | null;
  readonly sequenceEditing: boolean;
  readonly onBeginEditing: () => void;
}): JSX.Element {
  if (view === null) {
    return (
      <p className="modal__hint" data-testid="primer-edit-empty-state">
        Open a DNA document first. The dialog binds the primer to the active document and never
        substitutes a sample sequence.
      </p>
    );
  }
  return (
    <PrimerEditFields
      view={view}
      sequenceEditing={sequenceEditing}
      onBeginEditing={onBeginEditing}
    />
  );
}

/** The dialog's title, one per mode, naming the active document. */
function dialogTitle(mode: "add" | "edit", document: MoleculeDocument | null): string {
  const base = mode === "add" ? "Add Primer" : "Edit Primer";
  return document === null ? base : `${base} for ${document.name}`;
}

interface StrandPromptProps {
  readonly document: MoleculeDocument;
  readonly spans: readonly Span[];
  readonly onChoose: (choice: PrimerSelectionChoice) => void;
  readonly onCancel: () => void;
}

/**
 * The SnapGene strand question, drawn as a scrim and a centred alertdialog
 * inside the Add Primer dialog.
 *
 * It names the selected range and its length, asks which strand the primer
 * reads, and reports a selection it cannot use by name with both strand buttons
 * disabled. Cancel closes only the prompt; the Add Primer form stays open and
 * empty. Top Strand takes initial focus, and Tab cycles the three buttons.
 */
function StrandPrompt({ document, spans, onChoose, onCancel }: StrandPromptProps): JSX.Element {
  const topRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const selection = primerSelectionRange(spans);
  // A refused selection disables both strand buttons, so Cancel is the only
  // control that can take initial focus.
  const dialogRef = useDialogFocus(onCancel, {
    initialFocus: selection.ok ? topRef : cancelRef,
  });
  const [error, setError] = useState<string | null>(null);

  const choose = (strand: 1 | -1): void => {
    if (!selection.ok) return;
    const result = primerSelectionChoice(document, selection.range, strand);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    onChoose(result.choice);
  };

  const usable = selection.ok;
  const rangeLength = selection.ok ? selection.range.end - selection.range.start : 0;
  const rangeText = selection.ok
    ? `Selected range ${String(selection.range.start + 1)}–${String(selection.range.end)} ` +
      `(${String(rangeLength)} ${rangeLength === 1 ? "base" : "bases"}) on ${document.name}.`
    : "";

  return (
    <div className="primer-strand-prompt" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="primer-strand-prompt__card"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={STRAND_PROMPT_TITLE_ID}
        aria-describedby={usable ? STRAND_PROMPT_RANGE_ID : undefined}
        data-testid="primer-from-selection-dialog"
      >
        <h2 id={STRAND_PROMPT_TITLE_ID}>Make a primer from the selection?</h2>
        {usable ? (
          <p className="visually-hidden" id={STRAND_PROMPT_RANGE_ID}>
            {rangeText}
          </p>
        ) : (
          <p className="modal__error" role="alert" data-testid="primer-from-selection-refusal">
            <span data-testid="primer-from-selection-refusal-code">{selection.code}</span>:{" "}
            {selection.message}
          </p>
        )}

        {error !== null ? (
          <p className="modal__error" role="alert" data-testid="primer-from-selection-error">
            {error}
          </p>
        ) : null}

        <div className="primer-strand-prompt__footer">
          <button
            ref={cancelRef}
            type="button"
            className="secondary-button"
            data-testid="primer-from-selection-cancel"
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            type="button"
            className="secondary-button"
            disabled={!usable}
            data-testid="primer-from-selection-bottom"
            onClick={() => {
              choose(-1);
            }}
          >
            Bottom Strand
          </button>
          <button
            ref={topRef}
            type="button"
            className="primary-button"
            disabled={!usable}
            data-testid="primer-from-selection-top"
            onClick={() => {
              choose(1);
            }}
          >
            Top Strand
          </button>
        </div>
      </section>
    </div>
  );
}

interface DialogFooterProps {
  readonly mode: "add" | "edit";
  readonly disabled: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  readonly onSubmit: () => void;
  readonly onClose: () => void;
}

/** The draft history controls, Close and the primary submit. */
function DialogFooter({
  mode,
  disabled,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onSubmit,
  onClose,
}: DialogFooterProps): JSX.Element {
  return (
    <div className="modal__footer" data-testid="primer-edit-footer">
      <div className="primer-edit-footer__history">
        <button
          type="button"
          className="secondary-button"
          disabled={!canUndo}
          onClick={onUndo}
          data-testid="primer-draft-undo"
        >
          Undo
        </button>
        <button
          type="button"
          className="secondary-button"
          disabled={!canRedo}
          onClick={onRedo}
          data-testid="primer-draft-redo"
        >
          Redo
        </button>
      </div>
      <button type="button" className="link-button" onClick={onClose}>
        Close
      </button>
      <button
        type="button"
        className="primary-button"
        disabled={disabled}
        onClick={onSubmit}
        data-testid="primer-edit-submit"
      >
        {mode === "add" ? "Add Primer to Template" : "Apply Changes"}
      </button>
    </div>
  );
}

interface PrimerEditDialogProps {
  readonly mode: "add" | "edit";
  readonly document: MoleculeDocument | null;
  /** The selected primer in edit mode; ignored when adding. */
  readonly primer: Primer | null;
  /** The active core selection, read by the shell; the strand prompt names it. */
  readonly spans: readonly Span[];
  /** The effective stored policy for this document's template size. */
  readonly policy: HybridizationPolicy;
  /** Called with the policy a submitted primer was analysed under. */
  readonly onPolicyUsed: (policy: HybridizationPolicy) => void;
  /** Whether the strand prompt is open over the form. */
  readonly selectionPrompt: boolean;
  /** Closes the strand prompt only, leaving the Add Primer form open. */
  readonly onDismissSelection: () => void;
  readonly onSubmit: (draft: PrimerEditDraft) => PrimerWriteResult;
  readonly onClose: () => void;
}

/**
 * Add or edit one manual primer with the full-length SnapGene-shaped workflow.
 *
 * The dialog owns a draft editor (sequence, cursor, inserted-segment annotations
 * and undo history), three insertion tools and one `primer-hybridization`
 * analysis keyed on document id + revision + residues, the full primer and the
 * policy. A slow result for another key is discarded, so the summary and preview
 * never show the previous primer's site.
 *
 * Add Primer opens immediately. When a single range is selected, a scrim and a
 * centred alertdialog ask which strand the primer reads; choosing applies
 * `primerSelectionChoice` to the local draft and the chosen `{ start, strand }`
 * in the same event, and Cancel closes only the prompt. The chosen site is held
 * as a `{ start, strand }` identity, seeded from the stored
 * `snapgene.bindingSite` in edit mode. `resolvePrimerSiteChoice` resolves it
 * against the current candidate list on every render: a present choice is kept,
 * a sole remaining site is selected, and when several sites remain without a
 * choice the user chooses. The primer is never silently moved to a different
 * locus.
 *
 * Submission hands one `PrimerEditDraft` to the store. An add or a changed
 * sequence carries the chosen candidate; an unchanged edit carries `null`, so
 * the stored binding metadata is preserved. That is still one store command and
 * one History node.
 */
export function PrimerEditDialog({
  mode,
  document,
  primer,
  spans,
  policy: storedPolicy,
  onPolicyUsed,
  selectionPrompt,
  onDismissSelection,
  onSubmit,
  onClose,
}: PrimerEditDialogProps): JSX.Element {
  const promptVisible = promptVisibleOf(selectionPrompt, document);
  const dialogRef = useDialogFocus(onClose, { active: !promptVisible });
  const stored = initialStoredValues(primer);
  const [name, setName] = useState(stored.name);
  const [notes, setNotes] = useState(stored.notes);
  const [color, setColor] = useState(stored.color);
  const [phosphorylated, setPhosphorylated] = useState(stored.phosphorylated);
  const [error, setError] = useState<string | null>(null);
  const [errorField, setErrorField] = useState<PrimerEditErrorField>(null);
  const [sequenceEditing, setSequenceEditing] = useState(mode === "edit");
  const [choice, setChoice] = useState<PrimerBindingSiteIdentity | null>(() =>
    initialChoice(mode, primer),
  );
  const [analysis, setAnalysis] = useState<{
    readonly key: string;
    readonly result: PrimerHybridizationAnalysis;
  } | null>(null);
  const [mismatchPolicy, setMismatchPolicy] = useState<PrimerMismatchPolicy>(
    hybridizationPolicyInputOf(storedPolicy).mismatchPolicy,
  );
  const [anchoring, setAnchoring] = useState<PrimerAnchoring>(
    hybridizationPolicyInputOf(storedPolicy).anchoring,
  );
  const [minimumAnnealedBases, setMinimumAnnealedBases] = useState(
    hybridizationPolicyInputOf(storedPolicy).minimumAnnealedBases,
  );
  const [minimumTmCelsius, setMinimumTmCelsius] = useState(
    hybridizationPolicyInputOf(storedPolicy).minimumTmCelsius,
  );
  /**
   * The stored policy the dialog opened with. Reset returns here, and a
   * deliberate edit is what may be persisted; an inference-driven change or the
   * analysis-only Tm clear must never rewrite the stored policy by itself.
   */
  const initialPolicyInput = useMemo(
    () => hybridizationPolicyInputOf(storedPolicy),
    [storedPolicy],
  );
  const [policyEdited, setPolicyEdited] = useState(false);
  const [tmClearedForAnalysis, setTmClearedForAnalysis] = useState(false);

  const draft = usePrimerDraft({ sequence: initialDraftSequence(mode, primer) });
  const sequence = draft.state.sequence;

  const fields = documentFieldsOf(document);
  const { documentId, residues: documentResidues, molecule, topology, strandedness } = fields;
  // The name only appears in refusal text; a rename behind the modal must not
  // restart the hybridization check, so it is captured once at open.
  const [openedName] = useState<string | null>(() => document?.name ?? null);
  const content = useMemo(
    () =>
      namedSequenceContentOf({
        documentId,
        name: openedName,
        residues: documentResidues,
        molecule,
        topology,
        strandedness,
      }),
    [documentId, openedName, documentResidues, molecule, topology, strandedness],
  );
  const policyInput = useMemo(
    () => ({ mismatchPolicy, anchoring, minimumAnnealedBases, minimumTmCelsius }),
    [mismatchPolicy, anchoring, minimumAnnealedBases, minimumTmCelsius],
  );
  const policyResult = useMemo(() => resolveHybridizationPolicyInput(policyInput), [policyInput]);
  // A refused policy runs no request: the summary says no check is running and
  // the error names the field, so no hidden default is ever used.
  const policy = policyOfResult(policyResult);
  const analysisKey = useMemo(
    () => analysisKeyFor(fields, sequence, policy),
    [fields, sequence, policy],
  );

  useEffect(() => {
    if (content === null || sequence.length === 0 || policy === null || analysisKey === null) {
      setAnalysis(null);
      return undefined;
    }
    let cancelled = false;
    void analysePrimerHybridization(primerDesignScienceEngine(), content, sequence, policy).then(
      (result) => {
        if (cancelled) return;
        setAnalysis({ key: analysisKey, result });
      },
      (failure: unknown) => {
        if (cancelled) return;
        setAnalysis({
          key: analysisKey,
          result: {
            ok: false,
            code: "primer-edit.failed",
            message: failure instanceof Error ? failure.message : "Primer hybridization failed",
          },
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [analysisKey, content, sequence, policy]);

  const currentAnalysis = currentAnalysisOf(analysis, analysisKey);
  const hybridization = currentHybridizationOf(currentAnalysis);
  const sites = currentSitesOf(currentAnalysis);
  const chosenCandidate = resolvedCandidateOf(sites, choice);
  const chosenIndex = resolvedIndexIn(sites, chosenCandidate);
  const inferenceNotice = useStoredMismatchInference({
    mode,
    primer,
    content,
    sequence,
    policy,
    analysisKey,
    analysis: currentAnalysis,
    policyEdited,
    onAdopt: setMismatchPolicy,
  });

  const colourPreview = useMemo(() => colourPreviewOf(color), [color]);

  const upstreamSuggestion = useMemo(
    () => upstreamSuggestionOf(document, chosenCandidate),
    [document, chosenCandidate],
  );

  const needsSite = sequenceChangedFor(mode, primer, sequence);

  const submit = (): void => {
    setError(null);
    setErrorField(null);
    const prepared = prepareSubmission({
      document,
      policyResult,
      name,
      notes,
      color,
      sequence,
      needsSite,
      analysis: currentAnalysis,
      chosen: chosenCandidate,
      mismatchPolicy,
      anchoring: policy?.anchoring ?? "3-prime",
      phosphorylated,
    });
    if (!prepared.ok) {
      setError(prepared.message);
      setErrorField(prepared.field);
      return;
    }
    const result = onSubmit(prepared.draft);
    if (!result.ok) {
      setError(`${result.code}: ${result.message}`);
      return;
    }
    const carried = policyForStorage({
      policyEdited,
      policy,
      tmClearedForAnalysis,
      storedPolicy,
    });
    if (carried !== null) onPolicyUsed(carried);
    onClose();
  };

  /**
   * Apply the strand choice to the draft in the same event that closes the
   * prompt: the sequence, the caret at its end, the `{ start, strand }` site
   * identity. No seed state and no remount, so the form keeps its own history.
   */
  const applySelectionChoice = (selection: PrimerSelectionChoice): void => {
    draft.editSequence(selection.sequence, {
      start: selection.sequence.length,
      end: selection.sequence.length,
    });
    setChoice(selection.site);
    onDismissSelection();
  };

  /**
   * Drive the draft history from Ctrl/Cmd+Z, Shift+Z and Ctrl/Cmd+Y even while
   * the sequence textarea has focus. Intercepting here (rather than only on the
   * footer buttons) keeps the textarea's native undo from bypassing the draft
   * reducer, which would desynchronise the annotation spans.
   */
  const handleDraftShortcut = (event: KeyboardEvent<HTMLElement>): void => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === "z") {
      event.preventDefault();
      event.stopPropagation();
      if (event.shiftKey) draft.redo();
      else draft.undo();
      return;
    }
    if (key === "y") {
      event.preventDefault();
      event.stopPropagation();
      draft.redo();
    }
  };

  /**
   * Enter applies the dialog exactly as the footer button does.
   *
   * Returns true when the key was consumed here, so the draft undo shortcuts do
   * not also see it. A select, button, link or open list keeps Enter for
   * itself, the strand prompt owns the dialog while it is up, and an input
   * method composition never submits half a character.
   */
  const handleEnterShortcut = (event: KeyboardEvent<HTMLElement>): boolean => {
    if (!isPlainEnter(event) || event.nativeEvent.isComposing) return false;
    if (promptVisible || ownsEnter(event)) return false;
    event.preventDefault();
    event.stopPropagation();
    if (!submitDisabled) submit();
    return true;
  };

  const handleDialogKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (handleEnterShortcut(event)) return;
    handleDraftShortcut(event);
  };

  const identityErrorField = identityErrorFieldOf(errorField);
  const warnings = currentWarningsOf(currentAnalysis);
  /**
   * With one-mismatch sites carrying no Tm yet, a numeric floor drops every one
   * of them. State that dependency and offer the analysis-only override instead
   * of an empty table with no explanation.
   */
  const mismatchTmDependency = mismatchTmDependencyOf(policyResult, currentAnalysis);
  // A sequence that needs a site but has none cannot be committed; the summary
  // and the engine warning already state why, so the primary action is disabled
  // rather than clicking into a refusal.
  const submitDisabled = submitDisabledFor({
    document,
    policy,
    needsSite,
    sequence,
    analysis: currentAnalysis,
  });

  const view: PrimerEditView | null =
    document === null
      ? null
      : {
          document,
          name,
          notes,
          color,
          colourPreview,
          phosphorylated,
          sequence,
          selection: draft.state.selection,
          annotations: draft.state.annotations,
          refusal: draft.refusal,
          analysis: currentAnalysis,
          hybridization,
          sites,
          chosenIndex,
          chosenScienceSite: chosenScienceSiteOf(hybridization, chosenIndex),
          upstreamSuggestion,
          primerName: displayPrimerName(name),
          editPrimerId: primer?.id ?? null,
          mismatchPolicy,
          policyInput,
          policyRefusal: policyRefusalOfResult(policyResult),
          policyLine: policyLineOf(policy),
          errorField,
          formError: formErrorOf(identityErrorField, error),
          identityErrorField,
          identityErrorMessage: identityErrorMessageOf(identityErrorField, error),
          canReverseComplement: sequence.length > 0,
          warnings,
          inferenceNotice,
          mismatchTmDependency,
          onName: setName,
          onColor: setColor,
          onNotes: setNotes,
          onPhosphorylated: setPhosphorylated,
          onMismatchPolicy: (value) => {
            setMismatchPolicy(value);
            setPolicyEdited(true);
          },
          onAnchoring: (value) => {
            setAnchoring(value);
            setPolicyEdited(true);
          },
          onMinimumAnnealedBases: (value) => {
            setMinimumAnnealedBases(value);
            setPolicyEdited(true);
          },
          onMinimumTmCelsius: (value) => {
            setMinimumTmCelsius(value);
            setPolicyEdited(true);
            setTmClearedForAnalysis(false);
          },
          onResetPolicy: () => {
            setMismatchPolicy(initialPolicyInput.mismatchPolicy);
            setAnchoring(initialPolicyInput.anchoring);
            setMinimumAnnealedBases(initialPolicyInput.minimumAnnealedBases);
            setMinimumTmCelsius(initialPolicyInput.minimumTmCelsius);
            setPolicyEdited(false);
            setTmClearedForAnalysis(false);
          },
          onClearTmFloor: () => {
            setMinimumTmCelsius("");
            setTmClearedForAnalysis(true);
          },
          onSelect: (selection) => {
            draft.select(selection);
          },
          onReplaceSequence: (next, selection) => {
            draft.editSequence(next, selection);
          },
          onReverseComplement: () => {
            draft.reverseComplement();
          },
          onDismissRefusal: () => {
            draft.clearRefusal();
          },
          onInsert: (insertion) => {
            draft.insert(insertion);
          },
          onChooseSite: (site) => {
            setChoice({ start: site.start, strand: site.strand });
          },
        };

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal modal--wide modal--fitted primer-edit-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="primer-edit-dialog-title"
        data-testid="primer-edit-dialog"
        onKeyDown={handleDialogKeyDown}
      >
        <header className="modal__header">
          <h2 id="primer-edit-dialog-title">{dialogTitle(mode, document)}</h2>
        </header>
        <div
          className="modal__body primer-edit-body"
          data-testid="primer-edit-body"
          role="region"
          aria-label="Primer fields"
          tabIndex={0}
        >
          <PrimerEditBody
            view={view}
            sequenceEditing={sequenceEditing}
            onBeginEditing={() => {
              setSequenceEditing(true);
            }}
          />
        </div>
        <DialogFooter
          mode={mode}
          disabled={submitDisabled}
          canUndo={draft.canUndo}
          canRedo={draft.canRedo}
          onUndo={() => {
            draft.undo();
          }}
          onRedo={() => {
            draft.redo();
          }}
          onSubmit={submit}
          onClose={onClose}
        />
        {promptVisible && document !== null ? (
          <StrandPrompt
            document={document}
            spans={spans}
            onChoose={applySelectionChoice}
            onCancel={onDismissSelection}
          />
        ) : null}
      </section>
    </div>
  );
}
