/**
 * One fragment row's editor: source mode, document or paste, region, actions,
 * plan notice and notes.
 *
 * The row list in the Fragments tab owns these; nothing outside the step uses
 * them.
 */

import { useEffect, useRef, useState, type JSX, type ReactNode } from "react";
import { type MoleculeDocument, type Span } from "@slapgene/core";
import { type GoldenGateFragmentReport } from "../../assembly-model";
import {
  type FragmentRegionChoice,
  type FragmentSourceMode,
  type PlannedPart,
} from "../../assembly-wizard-model";
import { WizardNotice } from "../wizard/WizardNotice";
import {
  DocumentSourceSelect,
  OrientationButtons,
  regionChoiceLabel,
} from "../wizard/source-controls";
import { fragmentSourceModeText } from "../wizard/gibson-readiness-model";
import {
  type NamedError,
  type FragmentRow,
  type RowDesign,
  regionLabel,
} from "../assembly/assembly-helpers";

/** `Tm 60 °C` or `Tm unavailable`; the primer row's own binding Tm. */
export function primerTemperature(value: number | null): string {
  return value === null ? "Tm unavailable" : `Tm ${String(Math.round(value))} °C`;
}

/** The row's own template-vs-direct sentence, without the trailing explanation. */
function fragmentSourceModeTextForRow(row: FragmentRow): string {
  return fragmentSourceModeText(row.sourceMode).split(":")[0] ?? "";
}

/**
 * True when the row already names a document or holds pasted residues. A row
 * created by the single-insert entry starts empty, and its editor must ask for
 * a source instead of reporting the plan's "no residues" refusal as an error.
 */
export function rowHasSource(row: FragmentRow): boolean {
  return row.kind === "pasted" ? row.pastedResidues.length > 0 : row.documentId !== "";
}

/** A typed 1-based inclusive source range before it is applied. */
export interface RangeDraft {
  readonly from: string;
  readonly to: string;
}

/** Why a draft cannot be applied, or the span it commits. */
export interface RangeDraftValidation {
  readonly span: Span | null;
  readonly error: string | null;
}

/**
 * One position of a 1-based inclusive draft, or the reason it is unusable.
 *
 * Kept separate so the range validator reads as two positions and one ordering
 * rule rather than a single branch-heavy function.
 */
function rangePosition(
  text: string,
  sourceLength: number,
): { readonly value: number | null; readonly error: string | null } {
  const trimmed = text.trim();
  if (trimmed === "" || !/^\d+$/u.test(trimmed)) {
    return { value: null, error: "Enter whole-number positions, for example 1 and 120." };
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 1 || value > sourceLength) {
    return {
      value: null,
      error: `Both positions must stay between 1 and ${sourceLength.toLocaleString("en-US")}.`,
    };
  }
  return { value, error: null };
}

/**
 * Validate a typed 1-based inclusive range without touching state.
 *
 * The committed selection stays authoritative while this returns an error, so
 * callers must not invoke their apply callback on a null span. A wrap
 * (`to` before `from`) stays 1-based inclusive and becomes the core wrap span:
 * `{ start: from - 1, end: to }`, whose `start >= end` is the wrap signal. Only
 * a circular molecule has an origin to continue past, so a linear source names
 * that refusal instead of flattening the range.
 */
export function validateRangeDraft(args: {
  readonly draft: RangeDraft;
  readonly sourceLength: number;
  readonly topology: "linear" | "circular";
}): RangeDraftValidation {
  const from = rangePosition(args.draft.from, args.sourceLength);
  if (from.error !== null) return { span: null, error: from.error };
  const to = rangePosition(args.draft.to, args.sourceLength);
  if (to.error !== null) return { span: null, error: to.error };
  const start = from.value ?? 0;
  const end = to.value ?? 0;
  if (end < start && args.topology !== "circular") {
    return {
      span: null,
      error:
        "The end must not come before the start on a linear source; a wrapped range needs a circular source.",
    };
  }
  return { span: { kind: "range", start: start - 1, end }, error: null };
}

/** The applied span's 1-based inclusive text, or two empty fields. */
export function rangeDraftOfSpan(span: Span | null): RangeDraft {
  if (span === null || span.kind !== "range") return { from: "", to: "" };
  return { from: String(span.start + 1), to: String(span.end) };
}

/**
 * The one draft lifecycle behind `TypedRangeEditor` (GX6).
 *
 * Blur is deliberately inert: tabbing away from either numeric endpoint must
 * leave the previously applied range (and therefore the caller's primers)
 * untouched, so a half-entered range can never become a plan. Only Apply and
 * Enter publish, and both publish the whole validated draft in one step. Cancel
 * and Escape restore the applied span without publishing anything.
 */
export type RangeDraftEvent = "blur" | "enter" | "apply" | "cancel";

export function rangeEventTransition(
  applied: Span | null,
  draft: RangeDraft,
  event: RangeDraftEvent,
  args: { readonly sourceLength: number; readonly topology: "linear" | "circular" },
): { readonly applied: Span | null; readonly draft: RangeDraft } {
  if (event === "blur") return { applied, draft };
  if (event === "cancel") return { applied, draft: rangeDraftOfSpan(applied) };
  const validation = validateRangeDraft({ draft, ...args });
  if (validation.span === null) return { applied, draft };
  return { applied: validation.span, draft: rangeDraftOfSpan(validation.span) };
}

/** `5–20`, `300–100 (wraps origin)`, or the sentence that no range is applied. */
export function appliedRangeText(span: Span | null): string {
  if (span === null || span.kind !== "range") return "No range applied";
  if (span.end < span.start) {
    return `${String(span.start + 1)}–${String(span.end)} (wraps origin)`;
  }
  return `${String(span.start + 1)}–${String(span.end)}`;
}

/** The controlled markup of one atomic range editor. */
export function RangeDraftView({
  testIdPrefix,
  draft,
  applied,
  dirty,
  error,
  fromLabel = "Range from (1-based)",
  toLabel = "Range to (inclusive)",
  leading,
  onChangeFrom,
  onChangeTo,
  onApply,
  onCancel,
  onBlurCommit,
  remedyFocus,
}: {
  readonly testIdPrefix: string;
  readonly draft: RangeDraft;
  readonly applied: Span | null;
  readonly dirty: boolean;
  readonly error: string | null;
  readonly fromLabel?: string | undefined;
  readonly toLabel?: string | undefined;
  /**
   * An optional field that shares the endpoints' row, e.g. the Fragment row's
   * Region picker. It rides inside the editor so one grid can keep the picker
   * and both endpoints on one line; the error and action rows span the full
   * width beneath them. Leaving it out leaves the editor's markup unchanged.
   */
  readonly leading?: ReactNode | undefined;
  readonly onChangeFrom: (value: string) => void;
  readonly onChangeTo: (value: string) => void;
  readonly onApply: () => void;
  readonly onCancel: () => void;
  /**
   * Blur hook. GX6 keeps it inert: tabbing between endpoints may not publish a
   * partial range. Enter reaches the same atomic commit as the Apply button.
   */
  readonly onBlurCommit: () => void;
  readonly remedyFocus?: string | undefined;
}): JSX.Element {
  const editorRef = useRef<HTMLDivElement>(null);
  const errorId = `${testIdPrefix}-error`;
  const invalid = error !== null;
  // The shell closes the modal on a window-capture Escape. A range draft owns
  // Escape while focus is inside its endpoints or actions: stop the capture
  // before the shell sees it so Cancel restores the applied interval without
  // closing the wizard. A select in an optional leading field keeps the
  // dialog's ordinary Escape close.
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  useEffect(() => {
    const onCapture = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      const target = event.target;
      if (!(target instanceof Element) || editorRef.current?.contains(target) !== true) return;
      if (target.closest("select") !== null) return;
      // Own Escape before the modal's window-capture close handler and restore
      // the applied draft in the same key event.
      event.preventDefault();
      event.stopPropagation();
      onCancelRef.current();
    };
    window.addEventListener("keydown", onCapture, true);
    return () => window.removeEventListener("keydown", onCapture, true);
  }, []);
  return (
    <div
      ref={editorRef}
      className="assembly-range-editor"
      data-testid={testIdPrefix}
      data-draft={dirty ? "dirty" : "applied"}
      data-applied={appliedRangeText(applied)}
    >
      {leading}
      <label className="modal__field">
        <span>{fromLabel}</span>
        <input
          type="number"
          min={1}
          step={1}
          value={draft.from}
          aria-invalid={invalid}
          aria-describedby={invalid ? errorId : undefined}
          onChange={(event) => {
            onChangeFrom(event.target.value);
          }}
          onBlur={onBlurCommit}
          onKeyDown={(event) => {
            if (event.key === "Enter") onApply();
            // Escape is handled by the editor's capture listener so it owns
            // the key before the modal shell does.
          }}
          data-testid={`${testIdPrefix}-from`}
          {...(remedyFocus === undefined ? {} : { "data-remedy-focus": remedyFocus })}
        />
      </label>
      <label className="modal__field">
        <span>{toLabel}</span>
        <input
          type="number"
          min={1}
          step={1}
          value={draft.to}
          aria-invalid={invalid}
          aria-describedby={invalid ? errorId : undefined}
          onChange={(event) => {
            onChangeTo(event.target.value);
          }}
          onBlur={onBlurCommit}
          onKeyDown={(event) => {
            if (event.key === "Enter") onApply();
            // Escape is handled by the editor's capture listener so it owns
            // the key before the modal shell does.
          }}
          data-testid={`${testIdPrefix}-to`}
        />
      </label>
      <div className="assembly-range-editor__actions">
        <button
          type="button"
          className="link-button"
          disabled={!dirty || invalid}
          onClick={onApply}
          data-testid={`${testIdPrefix}-apply`}
        >
          Apply range
        </button>
        <button
          type="button"
          className="link-button"
          disabled={!dirty}
          // Reason: clicking Cancel blurs the focused input first, and the blur
          // commit would apply the very draft this gesture cancels. Keeping
          // focus through mousedown leaves the applied selection authoritative.
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          onClick={onCancel}
          data-testid={`${testIdPrefix}-cancel`}
        >
          Cancel
        </button>
        <span className="modal__hint" data-testid={`${testIdPrefix}-applied`}>
          Applied {appliedRangeText(applied)}
        </span>
      </div>
      {invalid && (
        <p
          className="modal__error assembly-range-editor__error"
          role="alert"
          id={errorId}
          data-testid={errorId}
        >
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * One atomic typed range: draft state, one inline reason, Apply/Cancel.
 *
 * Every event goes through `rangeEventTransition`. While the draft is invalid
 * the apply callback is never invoked; the applied span stays authoritative and
 * the panel names the reason. Blur (Tab) cannot publish a half-entered range;
 * Enter and Apply publish the whole validated draft in one step; Escape and
 * Cancel restore the previously applied span.
 */
export function TypedRangeEditor({
  testIdPrefix,
  applied,
  sourceLength,
  topology,
  onApply,
  fromLabel,
  toLabel,
  leading,
  remedyFocus,
}: {
  readonly testIdPrefix: string;
  readonly applied: Span | null;
  readonly sourceLength: number;
  readonly topology: "linear" | "circular";
  readonly onApply: (span: Span) => void;
  readonly fromLabel?: string | undefined;
  readonly toLabel?: string | undefined;
  /** Optional field sharing the endpoint row; see `RangeDraftView`. */
  readonly leading?: ReactNode | undefined;
  /** The remedy anchor for a real, focusable range input; presentation only. */
  readonly remedyFocus?: string | undefined;
}): JSX.Element {
  // A typed range is a design interval only. It becomes prepared DNA through
  // `transferSourceRangeToPcrPlan`, which is called only after the operator
  // explicitly asks for PCR; this editor never materialises a molecule on blur.
  const appliedDraft = rangeDraftOfSpan(applied);
  const [draft, setDraft] = useState<RangeDraft>(appliedDraft);
  // The draft is an atomic transaction: it follows the two committed endpoints,
  // not the freshly derived object identity, otherwise every keystroke would
  // re-seed the draft and Tab could publish a half-edited range.
  /* eslint-disable react-hooks/exhaustive-deps -- atomic range draft, endpoints are the real dependencies */
  useEffect(() => {
    setDraft(appliedDraft);
  }, [appliedDraft.from, appliedDraft.to]);
  /* eslint-enable react-hooks/exhaustive-deps */
  const dirty = draft.from !== appliedDraft.from || draft.to !== appliedDraft.to;
  const validation = validateRangeDraft({ draft, sourceLength, topology });
  const error = dirty ? validation.error : null;
  const dispatch = (event: RangeDraftEvent): void => {
    const next = rangeEventTransition(applied, draft, event, { sourceLength, topology });
    if (next.applied !== null && next.applied !== applied) onApply(next.applied);
    setDraft(next.draft);
  };
  return (
    <RangeDraftView
      testIdPrefix={testIdPrefix}
      draft={draft}
      applied={applied}
      dirty={dirty}
      error={error}
      fromLabel={fromLabel}
      toLabel={toLabel}
      leading={leading}
      onChangeFrom={(value) => {
        setDraft((current) => ({ ...current, from: value }));
      }}
      onChangeTo={(value) => {
        setDraft((current) => ({ ...current, to: value }));
      }}
      onApply={() => {
        dispatch("apply");
      }}
      onCancel={() => {
        dispatch("cancel");
      }}
      onBlurCommit={() => {
        dispatch("blur");
      }}
      {...(remedyFocus === undefined ? {} : { remedyFocus })}
    />
  );
}

/** One compact designed-pair line for the Fragments row list. */
export function primerSummaryText(
  design: RowDesign,
  options: { readonly includeAmpliconLength?: boolean } = {},
): string {
  const amplicon = design.amplicon;
  if (amplicon === null) return "";
  const includeLength = options.includeAmpliconLength ?? true;
  return `${design.pair.forward.name} · ${primerTemperature(
    design.pair.forward.tmCelsius,
  )} · ${design.pair.reverse.name} · ${primerTemperature(
    design.pair.reverse.tmCelsius,
  )} · amplified ${String(amplicon.start + 1)}..${String(amplicon.end)}${
    includeLength ? ` ${String(amplicon.length)} bp` : ""
  }`;
}

/** The mode radios a terminal-homology row offers. */
export function FragmentSourceModeChoice({
  row,
  index,
  onChange,
}: {
  readonly row: FragmentRow;
  readonly index: number;
  readonly onChange: (mode: FragmentSourceMode) => void;
}): JSX.Element {
  return (
    <fieldset
      className="assembly-wizard__choice assembly-fragment-mode"
      data-testid={`assembly-row-mode-${String(index)}`}
    >
      <legend>Preparation</legend>
      <label className="assembly-toggle">
        <input
          type="radio"
          name={`assembly-row-mode-${row.rowKey}`}
          checked={row.sourceMode === "template"}
          onChange={() => {
            onChange("template");
          }}
          data-testid={`assembly-row-template-${String(index)}`}
          data-remedy-focus="action:fragment-preparation"
        />
        <span>Use as a template for PCR</span>
      </label>
      <label className="assembly-toggle">
        <input
          type="radio"
          name={`assembly-row-mode-${row.rowKey}`}
          checked={row.sourceMode === "direct"}
          onChange={() => {
            onChange("direct");
          }}
          data-testid={`assembly-row-direct-${String(index)}`}
        />
        <span>Use directly as the Fragment</span>
      </label>
    </fieldset>
  );
}

/** Internal to the row editor; the exported `FragmentRowEditor` renders it. */
function FragmentSourceField({
  row,
  index,
  documents,
  offerOrder,
  vectorDocumentId,
  onDocument,
}: {
  readonly row: FragmentRow;
  readonly index: number;
  readonly documents: readonly MoleculeDocument[];
  readonly offerOrder: readonly MoleculeDocument[];
  readonly vectorDocumentId: string;
  readonly onDocument: (documentId: string, name: string) => void;
}): JSX.Element {
  if (row.kind !== "document") {
    return (
      <p className="modal__hint" data-testid={`assembly-row-source-${String(index)}`}>
        Pasted sequence; the text was validated when it was added and is sent unchanged.
      </p>
    );
  }
  return (
    <div className="assembly-fragment-source">
      <DocumentSourceSelect
        label="Fragment source"
        testId={`assembly-row-source-${String(index)}`}
        value={row.documentId}
        documents={documents}
        offerOrder={offerOrder}
        vectorDocumentId={vectorDocumentId}
        remedyFocus="source-picker:fragment"
        onPick={(documentId, documentName) => {
          onDocument(documentId, documentName ?? row.name);
        }}
      />
    </div>
  );
}

export function FragmentRegionField({
  row,
  index,
  fragmentRange,
  onRegion,
  onRange,
  sourceLength,
  sourceTopology,
}: {
  readonly row: FragmentRow;
  readonly index: number;
  readonly fragmentRange: Span | null;
  readonly onRegion: (region: FragmentRegionChoice) => void;
  /** A typed 1-based inclusive source range; the row's design is cleared. */
  readonly onRange: (start: number, end: number) => void;
  readonly sourceLength: number | null;
  readonly sourceTopology: "linear" | "circular";
}): JSX.Element {
  const hasRange = fragmentRange !== null && fragmentRange.kind === "range";
  const regionField = (
    <label className="modal__field">
      <span>Region</span>
      <select
        value={row.region}
        onChange={(event) => {
          onRegion(event.target.value === "selection" ? "selection" : "whole");
        }}
        data-testid={`assembly-row-region-${String(index)}`}
      >
        <option value="whole">Whole molecule</option>
        <option value="selection" disabled={!hasRange}>
          {regionChoiceLabel(fragmentRange)}
        </option>
      </select>
    </label>
  );
  if (sourceLength === null) return regionField;
  return (
    <FragmentRangeFields
      index={index}
      range={hasRange ? fragmentRange : null}
      sourceLength={sourceLength}
      sourceTopology={sourceTopology}
      leading={regionField}
      onRange={onRange}
    />
  );
}

/**
 * The typed source range, 1-based inclusive, as SnapGene's Fragment tab shows
 * "Selected: 76..610". The editor keeps an explicit draft and applies it
 * atomically, so an invalid draft cannot publish a stale plan.
 */
function FragmentRangeFields({
  index,
  range,
  sourceLength,
  sourceTopology,
  leading,
  onRange,
}: {
  readonly index: number;
  readonly range: Span | null;
  readonly sourceLength: number;
  readonly sourceTopology: "linear" | "circular";
  readonly leading: ReactNode;
  readonly onRange: (start: number, end: number) => void;
}): JSX.Element {
  return (
    <TypedRangeEditor
      testIdPrefix={`assembly-row-range-${String(index)}`}
      applied={range}
      sourceLength={sourceLength}
      topology={sourceTopology}
      leading={leading}
      onApply={(span) => {
        onRange(span.start + 1, span.end);
      }}
      remedyFocus="range-editor:fragment"
    />
  );
}

/**
 * A circular whole source is never a physically cut fragment. The design input
 * is not prepared DNA until PCR or a supported preparation declares the ends.
 */
export function CircularSourceGuidance({
  topology,
  mode,
  index,
}: {
  readonly topology: "linear" | "circular";
  readonly mode: FragmentSourceMode;
  readonly index: number;
}): JSX.Element | null {
  if (topology !== "circular" || mode !== "direct") return null;
  return (
    <p
      className="modal__hint"
      role="status"
      data-testid={`assembly-row-circular-guidance-${String(index)}`}
    >
      Circular source needs PCR or supported preparation
    </p>
  );
}

function RowActionIcon({
  kind,
}: {
  readonly kind: "up" | "down" | "reverse" | "remove";
}): JSX.Element {
  const path = {
    up: "M8 3v10M4 7l4-4 4 4",
    down: "M8 13V3M4 9l4 4 4-4",
    reverse: "M3 6h10l-3-3M13 10H3l3 3",
    remove: "M4 4l8 8M12 4l-8 8",
  }[kind];
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
      <path
        d={path}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function FragmentRowActions({
  index,
  rowCount,
  remedyFocus,
  onMove,
  onReverse,
  onRemove,
}: {
  readonly index: number;
  readonly rowCount: number;
  /** Golden Gate: hook on the one real reorder/reverse control that can move this row. */
  readonly remedyFocus?: string | undefined;
  readonly onMove: (delta: -1 | 1) => void;
  readonly onReverse: () => void;
  readonly onRemove: () => void;
}): JSX.Element {
  const focusProps = remedyFocus === undefined ? {} : { "data-remedy-focus": remedyFocus };
  return (
    <div className="modal__row assembly-row-actions" data-row-count={rowCount}>
      {rowCount > 1 && (
        <>
          <button
            type="button"
            className="link-button assembly-row-action"
            disabled={index === 0}
            aria-label={`Move up fragment ${index + 1}`}
            title="Move up"
            onClick={() => {
              onMove(-1);
            }}
            data-testid={`assembly-row-up-${String(index)}`}
            {...(index > 0 ? focusProps : {})}
          >
            <RowActionIcon kind="up" />
          </button>
          <button
            type="button"
            className="link-button assembly-row-action"
            disabled={index === rowCount - 1}
            aria-label={`Move down fragment ${index + 1}`}
            title="Move down"
            onClick={() => {
              onMove(1);
            }}
            data-testid={`assembly-row-down-${String(index)}`}
            {...(index === 0 ? focusProps : {})}
          >
            <RowActionIcon kind="down" />
          </button>
        </>
      )}
      <button
        type="button"
        className="link-button assembly-row-action"
        aria-label={`Reverse fragment ${index + 1}`}
        title="Reverse"
        onClick={onReverse}
        data-testid={`assembly-row-reverse-${String(index)}`}
        {...(rowCount <= 1 ? focusProps : {})}
      >
        <RowActionIcon kind="reverse" />
      </button>
      <button
        type="button"
        className="link-button assembly-row-action"
        aria-label={`Remove fragment ${index + 1}`}
        title="Remove"
        onClick={onRemove}
        data-testid={`assembly-row-remove-${String(index)}`}
      >
        <RowActionIcon kind="remove" />
      </button>
    </div>
  );
}

/** The row's plan outcome: the planned length, or why it cannot be planned. */
export function FragmentRowPlanNotice({
  index,
  part,
  error,
  lost,
  row,
  fragmentRange,
}: {
  readonly index: number;
  readonly part: PlannedPart | null;
  readonly error: NamedError | null;
  readonly lost: boolean;
  readonly row: FragmentRow;
  readonly fragmentRange: Span | null;
}): JSX.Element {
  if (!rowHasSource(row)) {
    return (
      <WizardNotice kind="notice" testId={`assembly-row-pending-${String(index)}`}>
        Choose this insert&apos;s source to plan it: an open DNA document in the Fragment source
        field, or a pasted sequence from the Insert source controls.
      </WizardNotice>
    );
  }
  if (error === null && part !== null) {
    return (
      <WizardNotice kind="facts" testId={`assembly-row-facts-${String(index)}`}>
        {part.length.toLocaleString("en-US")} bp · {part.topology} ·{" "}
        {part.orientation === "+" ? "forward" : "reverse complement"} ·{" "}
        {regionLabel(row.region, fragmentRange)}
        {lost ? " · this document is no longer open and the row is refused" : ""}
      </WizardNotice>
    );
  }
  if (error === null) {
    return (
      <WizardNotice kind="alert" testId={`assembly-row-error-${String(index)}`}>
        This row cannot be planned
      </WizardNotice>
    );
  }
  return (
    <WizardNotice
      kind="alert"
      testId={`assembly-row-error-${String(index)}`}
      codeTestId={`assembly-row-error-code-${String(index)}`}
      code={error.code}
    >
      {error.message}
    </WizardNotice>
  );
}

export function GoldenGateOverhangNotice({
  report,
  index,
  enabled,
}: {
  readonly report: GoldenGateFragmentReport | null;
  readonly index: number;
  readonly enabled: boolean;
}): JSX.Element | null {
  if (!enabled || report === null) return null;
  return (
    <WizardNotice
      kind={report.error === null ? "facts" : "alert"}
      testId={`assembly-row-overhangs-${String(index)}`}
    >
      {report.overhangText}
    </WizardNotice>
  );
}

/** A template row shows its designed pair, or the sentence that it has none. */
export function DesignedPairNote({
  row,
  index,
  enabled,
}: {
  readonly row: FragmentRow;
  readonly index: number;
  readonly enabled: boolean;
}): JSX.Element | null {
  if (!enabled || row.sourceMode !== "template" || !rowHasSource(row)) return null;
  if (row.design?.amplicon == null) return null;
  return (
    <p
      className="assembly-wizard__facts"
      data-testid={`assembly-row-primers-summary-${String(index)}`}
    >
      {/* D10: this row's active AmpliconStatus carries the amplicon length, so
       * the inspector's pair summary keeps the pair, Tm and span identity
       * without repeating that length. Shared Product summaries keep the
       * default full primerSummaryText. */}
      {primerSummaryText(row.design, { includeAmpliconLength: false })}
    </p>
  );
}

export interface FragmentRowEditorProps {
  readonly row: FragmentRow;
  readonly index: number;
  readonly rowCount: number;
  /** True when the single-insert slot owns this editor. */
  readonly singleEntry?: boolean;
  readonly part: PlannedPart | null;
  readonly error: NamedError | null;
  readonly lost: boolean;
  readonly fragmentRange: Span | null;
  readonly report: GoldenGateFragmentReport | null;
  readonly isGoldenGate: boolean;
  readonly isTerminalHomology: boolean;
  readonly documents: readonly MoleculeDocument[];
  readonly offerOrder: readonly MoleculeDocument[];
  readonly vectorDocumentId: string;
  readonly onDocument: (documentId: string, name: string) => void;
  readonly onName: (name: string) => void;
  readonly onRegion: (region: FragmentRegionChoice) => void;
  /** A typed 1-based inclusive source range; the row's design is cleared. */
  readonly onRange: (start: number, end: number) => void;
  readonly sourceLength: number | null;
  /** The source's topology; a linear source cannot accept a wrapped draft. */
  readonly sourceTopology: "linear" | "circular";
  readonly onOrientation: (value: string) => void;
  readonly onSourceMode: (mode: FragmentSourceMode) => void;
  readonly onMove: (delta: -1 | 1) => void;
  readonly onReverse: () => void;
  readonly onRemove: () => void;
}

/** One reading-order block of a fragment row. */
function FragmentRowSection({
  hierarchy,
  children,
}: {
  readonly hierarchy: "source" | "method" | "range" | "summary" | "options";
  readonly children: ReactNode;
}): JSX.Element {
  return (
    <div className="assembly-config__section" data-hierarchy={hierarchy}>
      {children}
    </div>
  );
}

/**
 * One fragment row's editor.
 *
 * The reading order is source, method, range, summary, then the secondary
 * name/orientation/action options, so the four decisions a user must make come
 * before the controls that only refine them.
 */
export function FragmentRowEditor(props: FragmentRowEditorProps): JSX.Element {
  const { row, index, isTerminalHomology } = props;
  return (
    <li data-row-key={row.rowKey}>
      <fieldset className="assembly-fragment" data-testid={`assembly-row-${String(index)}`}>
        <legend>Fragment {index + 1}</legend>
        <FragmentRowSection hierarchy="source">
          <FragmentSourceField
            row={row}
            index={index}
            documents={props.documents}
            offerOrder={props.offerOrder}
            vectorDocumentId={props.vectorDocumentId}
            onDocument={props.onDocument}
          />
          {isTerminalHomology && (
            <CircularSourceGuidance
              topology={props.sourceTopology}
              mode={row.sourceMode}
              index={index}
            />
          )}
        </FragmentRowSection>
        {isTerminalHomology && (
          <FragmentRowSection hierarchy="method">
            <FragmentSourceModeChoice row={row} index={index} onChange={props.onSourceMode} />
          </FragmentRowSection>
        )}
        <FragmentRowSection hierarchy="range">
          <FragmentRegionField
            row={row}
            index={index}
            fragmentRange={props.fragmentRange}
            onRegion={props.onRegion}
            onRange={props.onRange}
            sourceLength={props.sourceLength}
            sourceTopology={props.sourceTopology}
          />
        </FragmentRowSection>
        <FragmentRowSection hierarchy="summary">
          <FragmentRowPlanNotice
            index={index}
            part={props.part}
            error={props.error}
            lost={props.lost}
            row={row}
            fragmentRange={props.fragmentRange}
          />
          {isTerminalHomology && rowHasSource(row) && (
            <details
              className="assembly-fragment-disclosure"
              data-testid={`assembly-row-details-${String(index)}`}
            >
              <summary data-testid={`assembly-row-details-summary-${String(index)}`}>
                Preparation details
              </summary>
              <p className="modal__hint" data-testid={`assembly-row-prep-mode-${String(index)}`}>
                {fragmentSourceModeTextForRow(row)}
              </p>
              <DesignedPairNote row={row} index={index} enabled={isTerminalHomology} />
              {props.singleEntry === true && (
                <p className="modal__hint" data-testid="assembly-insert-mode">
                  {fragmentSourceModeText(row.sourceMode)}
                </p>
              )}
              {row.sourceMode === "template" && row.design?.amplicon == null && (
                <p className="modal__hint">
                  PCR primers are required for this insert. Choose Overlapping PCR Primers on the
                  Product step; the primer rows appear in the lower-left pane once the pair and
                  amplicon exist.
                </p>
              )}
            </details>
          )}
        </FragmentRowSection>
        <FragmentRowSection hierarchy="options">
          <label className="modal__field">
            <span>Name</span>
            <input
              value={row.name}
              spellCheck={false}
              onChange={(event) => {
                props.onName(event.target.value);
              }}
              data-testid={`assembly-row-name-${String(index)}`}
              data-remedy-focus="action:fragment-name"
            />
          </label>
          <div className="assembly-orientation-field">
            <OrientationButtons
              label="Orientation"
              testId={`assembly-row-orientation-${String(index)}`}
              value={row.orientation}
              onChange={props.onOrientation}
            />
          </div>
          <FragmentRowActions
            index={index}
            rowCount={props.rowCount}
            remedyFocus={props.isGoldenGate ? "action:fragment-order" : undefined}
            onMove={props.onMove}
            onReverse={props.onReverse}
            onRemove={props.onRemove}
          />
          <GoldenGateOverhangNotice
            index={index}
            enabled={props.isGoldenGate}
            report={props.report}
          />
        </FragmentRowSection>
      </fieldset>
    </li>
  );
}
