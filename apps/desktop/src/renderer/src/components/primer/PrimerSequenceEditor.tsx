/**
 * The full-length primer sequence field.
 *
 * One monospaced single-line textarea holds the whole 5'->3' primer, framed by
 * the 5' and 3' end marks. Native editing is kept (Home/End, Shift+arrow
 * selection, Ctrl/Cmd+A, cut, paste, IME and undo/redo all stay the field's
 * own), and every accepted edit is handed to the caller as a whole sequence plus
 * the caret, so the draft reducer can move annotations by range instead of
 * treating the field as an opaque string. Paste is intercepted only to sanitize
 * it: whitespace and case are normalised, and a non-DNA character refuses the
 * paste with an announced message instead of corrupting the primer.
 *
 * The bases a tool inserted are drawn live: a decoration layer behind the
 * textarea repeats the sequence with the insertion colour, a green underline for
 * a recognition motif and the insertion treatment for a flank, and follows the
 * field's horizontal scroll. VR05 also draws the published primer segments
 * (5' homology tail, 5' site extension, 3' annealing) at their authoritative
 * nucleotide positions in the same layer, so the editable workbench row never
 * shows a monochrome input over a separate bar for those bases. The layer is
 * `aria-hidden` and takes no pointer events, so the textarea stays the only
 * focusable input and keeps every native behaviour; the textarea paints its own
 * glyphs transparent over it. Pointer movement is mapped back to a base index on
 * the textarea, which names the segment under the cursor in the field's own
 * tooltip, so hovering never covers the field.
 *
 * During an IME composition the layer hides and the textarea shows its own text,
 * so the candidate string the input method is composing is never invisible.
 *
 * The readout under the field is one compact line: the base count and the
 * cursor or selection. The caller may omit the base count when that fact is
 * already shown in its own structured metrics (`readoutMode="selection"`).
 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type JSX,
  type MouseEvent,
} from "react";

import {
  clampPrimerSelection,
  normalisePrimerPaste,
  normalisePrimerSequence,
  primerDecorationSegments,
} from "./primer-draft-model";
import {
  primerFieldSegmentAt,
  primerFieldSegmentDetail,
  type PrimerFieldSegment,
} from "./primer-field-segments";
import type {
  PrimerDecorationSegment,
  PrimerInsertionAnnotation,
  PrimerSequenceSelection,
} from "./primer-contracts";
import "./primer-insertion.css";
import "./primer-field-segments.css";

const DEFAULT_INPUT_TEST_ID = "primer-sequence-input";
const DEFAULT_READOUT_TEST_ID = "primer-sequence-readout";
const DEFAULT_ERROR_TEST_ID = "primer-sequence-error";
const DEFAULT_EDITOR_TEST_ID = "primer-sequence-editor";
const DEFAULT_INPUT_LABEL = "Primer sequence (5′ → 3′, DNA)";
const NO_FIELD_SEGMENTS: readonly PrimerFieldSegment[] = [];

/**
 * The field only mounts in the renderer, but the unit suite renders it without a
 * DOM; a layout effect there would only warn, so the server render falls back to
 * a passive effect.
 */
const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** Count the DNA characters before `caret`, ignoring the whitespace sanitized away. */
function dnaCaret(raw: string, caret: number): number {
  const upToCaret = raw.slice(0, Math.max(0, Math.min(caret, raw.length)));
  return upToCaret.replace(/\s/gu, "").length;
}

/** The compact readout under the field: a cursor or a selected range. */
function selectionReadout(selection: PrimerSequenceSelection, length: number): string {
  if (selection.start === selection.end) {
    return `cursor ${String(selection.start + 1)}/${String(length + 1)}`;
  }
  return `selection ${String(selection.start + 1)}–${String(selection.end)} of ${String(length)}`;
}

/** The hover text one decorated annotation run exposes: its label, treatment and bases. */
function segmentDetail(segment: PrimerDecorationSegment): string {
  const treatment =
    segment.segment === "recognition"
      ? "recognition motif"
      : segment.segment === "flank"
        ? `${segment.kind} flank`
        : segment.kind;
  return `${segment.label} · ${treatment} · bases ${String(segment.start + 1)}–${String(segment.end)}`;
}

/** One contiguous run in the decoration layer, covering a published or inserted segment. */
interface DecorationRun {
  readonly start: number;
  readonly end: number;
  readonly annotation: PrimerDecorationSegment | null;
  readonly field: PrimerFieldSegment | null;
}

/** True when the base at `index` belongs to the run's half-open span. */
function covers(run: { readonly start: number; readonly end: number }, index: number): boolean {
  return index >= run.start && index < run.end;
}

/**
 * Split the sequence into non-overlapping runs at every authoritative boundary.
 * Insertion annotations and published segments share the same layer, so a base
 * can carry both treatments without either renderer masking the other.
 */
function decorationRuns(
  sequence: string,
  annotations: readonly PrimerDecorationSegment[],
  fields: readonly PrimerFieldSegment[],
): readonly DecorationRun[] {
  if (sequence.length === 0) return [];
  const boundaries = new Set<number>([0, sequence.length]);
  for (const segment of [...annotations, ...fields]) {
    boundaries.add(Math.max(0, Math.min(sequence.length, segment.start)));
    boundaries.add(Math.max(0, Math.min(sequence.length, segment.end)));
  }
  const ordered = [...boundaries].sort((left, right) => left - right);
  const runs: DecorationRun[] = [];
  for (let index = 0; index < ordered.length - 1; index += 1) {
    const start = ordered[index] ?? 0;
    const end = ordered[index + 1] ?? sequence.length;
    if (end <= start) continue;
    runs.push({
      start,
      end,
      annotation: annotations.find((segment) => covers(segment, start)) ?? null,
      field: fields.find((segment) => covers(segment, start)) ?? null,
    });
  }
  return runs;
}

/** CSS classes for one decorated run; plain runs never reach this helper. */
function decorationClassName(run: DecorationRun): string {
  const classes = ["primer-sequence-field__segment"];
  if (run.annotation !== null) {
    classes.push(`primer-sequence-field__segment--${run.annotation.segment}`);
  }
  if (run.field !== null) classes.push(`primer-sequence-field__segment--primer-${run.field.kind}`);
  return classes.join(" ");
}

/** Stable key for one decorated run. */
function decorationKey(run: DecorationRun): string {
  const annotation = run.annotation === null ? "segment" : run.annotation.annotationId;
  const field = run.field === null ? "none" : run.field.kind;
  return `${annotation}-${field}-${String(run.start)}`;
}

/** The hover detail for one decorated run, preferring insertion annotations. */
function decorationTitle(run: DecorationRun): string | undefined {
  if (run.annotation !== null) return segmentDetail(run.annotation);
  if (run.field !== null) return primerFieldSegmentDetail(run.field);
  return undefined;
}

/** The data attributes that identify one annotation or published segment run. */
interface DecorationDataAttributes {
  readonly "data-segment"?: PrimerDecorationSegment["segment"];
  readonly "data-annotation-id"?: string;
  readonly "data-annotation-kind"?: PrimerInsertionAnnotation["kind"];
  readonly "data-annotation-label"?: string;
  readonly "data-annotation-start"?: number;
  readonly "data-annotation-end"?: number;
  readonly "data-primer-segment"?: PrimerFieldSegment["kind"];
  readonly "data-primer-start"?: number;
  readonly "data-primer-end"?: number;
}

/** Annotation attributes, or an empty map for a plain or field-only run. */
function annotationAttributes(
  annotation: PrimerDecorationSegment | null,
): DecorationDataAttributes {
  if (annotation === null) return {};
  return {
    "data-segment": annotation.segment,
    "data-annotation-id": annotation.annotationId,
    "data-annotation-kind": annotation.kind,
    "data-annotation-label": annotation.label,
    "data-annotation-start": annotation.start,
    "data-annotation-end": annotation.end,
  };
}

/** Published-segment attributes, or an empty map for a plain or annotation-only run. */
function fieldAttributes(field: PrimerFieldSegment | null): DecorationDataAttributes {
  if (field === null) return {};
  return {
    "data-primer-segment": field.kind,
    "data-primer-start": field.start,
    "data-primer-end": field.end,
  };
}

/** Render one run; plain stretches keep their own span so output stays ordered. */
function renderDecorationRun(sequence: string, run: DecorationRun): JSX.Element {
  const text = sequence.slice(run.start, run.end);
  if (run.annotation === null && run.field === null) {
    return <span key={`plain-${String(run.start)}`}>{text}</span>;
  }
  return (
    <span
      key={decorationKey(run)}
      className={decorationClassName(run)}
      {...annotationAttributes(run.annotation)}
      {...fieldAttributes(run.field)}
      title={decorationTitle(run)}
    >
      {text}
    </span>
  );
}

/**
 * Chromium scrolls a horizontally overflowing textarea so a caret at base 0
 * sits at `scrollLeft = padding-left` (4 px here). When the selection collapses
 * at the start, bring the leading padding back into view so the native Home and
 * caret-at-start state aligns with the field's own origin and the decoration
 * layer at translateX(0).
 */
function resetCollapsedStartScroll(field: HTMLTextAreaElement): void {
  if (field.selectionStart === 0 && field.selectionEnd === 0 && field.scrollLeft !== 0) {
    field.scrollLeft = 0;
  }
}

/** The decorated annotations, or null when that base is plain. */
function runAt(
  segments: readonly PrimerDecorationSegment[],
  index: number | null,
): PrimerDecorationSegment | null {
  if (index === null) return null;
  return segments.find((run) => covers(run, index)) ?? null;
}

/**
 * The base index under the pointer, read off the decorated sequence itself: the
 * drawn track is exactly as wide as the bases, so its width over their count is
 * the character advance the field's own font uses.
 */
function pointerBase(
  field: HTMLTextAreaElement,
  track: HTMLElement | null,
  clientX: number,
  length: number,
): number | null {
  if (track === null || length === 0) return null;
  const width = track.getBoundingClientRect().width;
  if (width <= 0) return null;
  const style = window.getComputedStyle(field);
  const border = Number.parseFloat(style.borderLeftWidth);
  const padding = Number.parseFloat(style.paddingLeft);
  const origin =
    field.getBoundingClientRect().left +
    (Number.isFinite(border) ? border : 0) +
    (Number.isFinite(padding) ? padding : 0);
  const index = Math.floor((clientX - origin + field.scrollLeft) / (width / length));
  return index >= 0 && index < length ? index : null;
}

interface PrimerSequenceEditorProps {
  readonly sequence: string;
  readonly selection: PrimerSequenceSelection;
  /**
   * The segments the insertion tools added. A decorated run is derived from
   * them; the field never writes them and never infers a segment from the DNA.
   */
  readonly annotations?: readonly PrimerInsertionAnnotation[];
  /**
   * VR05: published primer regions from the authoritative inspection projection
   * (`primerFieldSegments`). When omitted (the Add/Edit dialog) only insertion
   * annotations decorate the field.
   */
  readonly segments?: readonly PrimerFieldSegment[];
  readonly disabled?: boolean;
  /** Read-only snapshot field: selectable and copyable, never edited. */
  readonly readOnly?: boolean;
  readonly onSelect: (selection: PrimerSequenceSelection) => void;
  /**
   * A complete accepted edit: the new sequence and where the caret belongs.
   * The caller applies it as one draft edit, so an annotation that the edit
   * touches is dropped and one it merely moves is shifted.
   */
  readonly onReplaceSequence: (sequence: string, selection: PrimerSequenceSelection) => void;
  /** Called the first time the field is focused, which reveals the tools. */
  readonly onBeginEditing?: () => void;
  /** Additive ids for callers that host several editors or publish their own metrics. */
  readonly editorTestId?: string;
  readonly inputTestId?: string;
  readonly readoutTestId?: string;
  readonly errorTestId?: string;
  readonly labelText?: string;
  readonly idPrefix?: string;
  /** Extra accessible description id, such as the workbench segment legend. */
  readonly segmentSummaryId?: string;
  /** `full` keeps the base count; `selection` shows only cursor/selection. */
  readonly readoutMode?: "full" | "selection";
  /** Visually hide the compact readout while keeping it the field's description. */
  readonly hideReadout?: boolean;
}

/** Join the hint, optional segment summary and refusal error ids. */
function describedByIds(
  hintId: string,
  segmentSummaryId: string | undefined,
  errorId: string | undefined,
): string {
  const ids = [hintId];
  if (segmentSummaryId !== undefined) ids.push(segmentSummaryId);
  if (errorId !== undefined) ids.push(errorId);
  return ids.join(" ");
}

/** The hover title for the base under the pointer, from either decoration kind. */
function hoveredDecorationTitle(
  annotation: PrimerDecorationSegment | null,
  field: PrimerFieldSegment | null,
): string | undefined {
  if (annotation !== null) return segmentDetail(annotation);
  if (field !== null) return primerFieldSegmentDetail(field);
  return undefined;
}

/** The readout line; `selection` omits the base count already shown elsewhere. */
function readoutText(
  mode: "full" | "selection",
  selection: PrimerSequenceSelection,
  length: number,
): string {
  if (mode === "selection") return selectionReadout(selection, length);
  const unit = length === 1 ? "base" : "bases";
  return `${String(length)} ${unit} · ${selectionReadout(selection, length)}`;
}

/**
 * The editable full primer.
 *
 * The field is controlled by `sequence` and `selection`. When the parent moves
 * the selection (an insertion, undo, reverse complement), the caret is restored
 * only while the field has focus, so a dialog button click does not steal focus
 * back into the textarea.
 */
// eslint-disable-next-line complexity -- one shared field composes the native textarea, accessible ids, readout and synchronized decoration layer; splitting it would duplicate the single-field contract.
export function PrimerSequenceEditor({
  sequence,
  selection,
  annotations = [],
  segments = NO_FIELD_SEGMENTS,
  disabled = false,
  readOnly = false,
  onSelect,
  onReplaceSequence,
  onBeginEditing,
  editorTestId = DEFAULT_EDITOR_TEST_ID,
  inputTestId = DEFAULT_INPUT_TEST_ID,
  readoutTestId = DEFAULT_READOUT_TEST_ID,
  errorTestId = DEFAULT_ERROR_TEST_ID,
  labelText = DEFAULT_INPUT_LABEL,
  idPrefix = "",
  segmentSummaryId,
  readoutMode = "full",
  hideReadout = false,
}: PrimerSequenceEditorProps): JSX.Element {
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const trackRef = useRef<HTMLSpanElement>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [composing, setComposing] = useState(false);
  const [hoveredBase, setHoveredBase] = useState<number | null>(null);
  const clamped = clampPrimerSelection(selection, sequence.length);
  const hintId = `${idPrefix}primer-sequence-editor-hint`;
  const errorId = refusal === null ? undefined : `${idPrefix}primer-sequence-editor-error`;
  const describedBy = describedByIds(hintId, segmentSummaryId, errorId);
  const decorationSegments = useMemo(
    () => primerDecorationSegments(sequence, annotations),
    [sequence, annotations],
  );
  const runs = useMemo(
    () => decorationRuns(sequence, decorationSegments, segments),
    [sequence, decorationSegments, segments],
  );
  // Resolved against the current runs, so a run an edit removed cannot leave a
  // stale label in the field's tooltip.
  const hoveredAnnotation = runAt(decorationSegments, hoveredBase);
  const hoveredField = primerFieldSegmentAt(segments, hoveredBase);
  const hoveredTitle = hoveredDecorationTitle(hoveredAnnotation, hoveredField);

  useIsomorphicLayoutEffect(() => {
    const field = fieldRef.current;
    if (field === null || document.activeElement !== field) return;
    if (field.selectionStart !== clamped.start || field.selectionEnd !== clamped.end) {
      field.setSelectionRange(clamped.start, clamped.end);
    }
    resetCollapsedStartScroll(field);
  }, [clamped.start, clamped.end, sequence]);

  // The browser clamps or moves the horizontal scroll when the caret, selection
  // or text changes, so the layer follows every render and the next frame.
  useIsomorphicLayoutEffect(() => {
    const field = fieldRef.current;
    if (field === null) return undefined;
    const sync = (): void => {
      setScrollLeft((previous) => (previous === field.scrollLeft ? previous : field.scrollLeft));
    };
    sync();
    if (typeof requestAnimationFrame !== "function") return undefined;
    const frame = requestAnimationFrame(sync);
    return (): void => {
      cancelAnimationFrame(frame);
    };
  }, [sequence, clamped.start, clamped.end]);

  // A resize can clamp the scrollable width the browser kept; keep the track
  // translated by the measured textarea scroll after the box changes too.
  useEffect(() => {
    const field = fieldRef.current;
    if (field === null || typeof ResizeObserver === "undefined") return undefined;
    const sync = (): void => {
      setScrollLeft((previous) => (previous === field.scrollLeft ? previous : field.scrollLeft));
    };
    const observer = new ResizeObserver(sync);
    observer.observe(field);
    if (trackRef.current !== null) observer.observe(trackRef.current);
    return (): void => {
      observer.disconnect();
    };
  }, []);

  const handleChange = (event: ChangeEvent<HTMLTextAreaElement>): void => {
    if (readOnly || disabled) return;
    const raw = event.currentTarget.value;
    const caret = dnaCaret(raw, event.currentTarget.selectionStart);
    const result = normalisePrimerSequence(raw);
    if (!result.ok) {
      setRefusal(result.message);
      return;
    }
    setRefusal(null);
    if (result.value === sequence) {
      onSelect({ start: caret, end: caret });
      return;
    }
    onReplaceSequence(result.value, { start: caret, end: caret });
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    if (readOnly || disabled) return;
    const text = event.clipboardData.getData("text");
    if (text.length === 0) return;
    event.preventDefault();
    const result = normalisePrimerPaste(text);
    if (!result.ok) {
      setRefusal(result.message);
      return;
    }
    setRefusal(null);
    const range = clampPrimerSelection(
      {
        start: event.currentTarget.selectionStart,
        end: event.currentTarget.selectionEnd,
      },
      sequence.length,
    );
    const next = sequence.slice(0, range.start) + result.value + sequence.slice(range.end);
    const caret = range.start + result.value.length;
    onReplaceSequence(next, { start: caret, end: caret });
  };

  const handleMouseMove = (event: MouseEvent<HTMLTextAreaElement>): void => {
    const index = pointerBase(
      event.currentTarget,
      trackRef.current,
      event.clientX,
      sequence.length,
    );
    setHoveredBase((previous) => (previous === index ? previous : index));
  };

  const syncScrollLeft = (field: HTMLTextAreaElement): void => {
    setScrollLeft((previous) => (previous === field.scrollLeft ? previous : field.scrollLeft));
  };

  const readout = readoutText(readoutMode, clamped, sequence.length);

  return (
    <div className="primer-sequence-editor" data-testid={editorTestId}>
      <div className="primer-sequence-row">
        <span className="primer-sequence-row__end" aria-hidden="true">
          5′
        </span>
        <label className="modal__field primer-sequence-row__field">
          <span className="visually-hidden">{labelText}</span>
          <span className="primer-sequence-field" data-composing={composing ? "true" : undefined}>
            <span
              className="primer-sequence-field__decorations"
              aria-hidden="true"
              data-testid="primer-sequence-decorations"
            >
              <span
                ref={trackRef}
                className="primer-sequence-field__track"
                style={{ transform: `translateX(-${String(scrollLeft)}px)` }}
              >
                {runs.map((run) => renderDecorationRun(sequence, run))}
              </span>
            </span>
            <textarea
              ref={fieldRef}
              className="data-table__mono primer-sequence-field__input"
              rows={1}
              wrap="off"
              value={sequence}
              spellCheck={false}
              readOnly={readOnly}
              disabled={disabled}
              title={hoveredTitle}
              aria-invalid={refusal !== null}
              aria-describedby={describedBy}
              onChange={handleChange}
              onPaste={handlePaste}
              onFocus={onBeginEditing}
              onScroll={(event) => {
                syncScrollLeft(event.currentTarget);
              }}
              onMouseMove={handleMouseMove}
              onMouseLeave={() => {
                setHoveredBase(null);
              }}
              onCompositionStart={() => {
                setComposing(true);
              }}
              onCompositionEnd={() => {
                setComposing(false);
              }}
              onSelect={(event) => {
                const field = event.currentTarget;
                resetCollapsedStartScroll(field);
                onSelect({ start: field.selectionStart, end: field.selectionEnd });
                syncScrollLeft(field);
              }}
              data-testid={inputTestId}
            />
          </span>
        </label>
        <span className="primer-sequence-row__end" aria-hidden="true">
          3′
        </span>
      </div>
      <p
        className={hideReadout ? "visually-hidden" : "modal__hint"}
        id={hintId}
        data-testid={readoutTestId}
      >
        {readout}
      </p>
      {refusal === null ? null : (
        <p className="modal__error" role="alert" id={errorId} data-testid={errorTestId}>
          {refusal}
        </p>
      )}
    </div>
  );
}
