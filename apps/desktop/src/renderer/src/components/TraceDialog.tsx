import {
  useEffect,
  useMemo,
  useState,
  type JSX,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import type { MoleculeDocument } from "@slapgene/core";
import type { Trace } from "@slapgene/science";
import { useDialogFocus } from "../dialog-focus";
import type { TraceImportResponse } from "../../../shared/ipc";
import {
  TRACE_CHANNEL_ORDER,
  TRACE_LETTER_TOP,
  TRACE_MIN_BASES_TO_ALIGN,
  TRACE_PLOT_HEIGHT,
  TRACE_PLOT_WIDTH,
  TRACE_QUALITY_HEIGHT,
  TRACE_QUALITY_TOP,
  TRACE_TRIM_QUALITY_THRESHOLD,
  TRACE_WINDOW_CHOICES,
  TRACE_WINDOW_DEFAULT,
  alignTraceToReference,
  buildTraceWindow,
  circularOriginWarning,
  clampTraceWindow,
  loadTrace,
  moveTraceWindow,
  nearestBaseIndex,
  traceReadout,
  traceScienceEngine,
  type TraceAlignment,
  type TraceAlignmentOutcome,
  type TraceCircularWarning,
} from "../trace-model";

interface TraceDialogProps {
  /** Every open document; only DNA documents are offered as references. */
  readonly documents: readonly MoleculeDocument[];
  /**
   * The document in the active pane. "Show Alignment" is offered only when the
   * chosen reference is that document, because the alignment tab is mounted in
   * the reference's own OVE surface.
   */
  readonly activeDocumentId?: string | null;
  /**
   * Mounts the trace comparison in OVE's own alignment view. Returns a named
   * refusal message, or null when the tab opened. Absent when the host has no
   * OVE surface (test doubles), which keeps the control out entirely.
   */
  readonly onShowAlignment?: (
    alignment: TraceAlignment,
    reference: MoleculeDocument,
  ) => string | null;
  readonly onImport: () => Promise<TraceImportResponse | null>;
  readonly onClose: () => void;
}

type TraceState =
  | { readonly status: "empty" }
  | { readonly status: "loaded"; readonly fileName: string; readonly trace: Trace };

interface TraceError {
  readonly code: string;
  readonly message: string;
}

function formatTraceKind(trace: Trace): string {
  return trace.format === "abi" ? "ABI/ABIF" : `SCF ${trace.metadata.version}`;
}

function formatGrouped(value: number): string {
  return value.toLocaleString("en-US");
}

function Chromatogram({
  trace,
  windowStart,
  windowSpan,
  cursorIndex,
  onCursor,
  onMoveWindow,
  onSpan,
  onPointerSample,
}: {
  readonly trace: Trace;
  readonly windowStart: number;
  readonly windowSpan: number;
  readonly cursorIndex: number | null;
  readonly onCursor: (index: number) => void;
  readonly onMoveWindow: (direction: -1 | 1) => void;
  readonly onSpan: (span: number) => void;
  readonly onPointerSample: (sample: number) => void;
}): JSX.Element {
  const window = useMemo(
    () => buildTraceWindow(trace, windowStart, windowSpan),
    [trace, windowStart, windowSpan],
  );
  const cursor = window.bases.find((mark) => mark.index === cursorIndex) ?? null;

  const pointerSample = (event: PointerEvent<SVGSVGElement>): void => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || window.span <= 0) return;
    const fraction = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    onPointerSample(window.startSample + fraction * window.span);
  };

  const keySample = (event: KeyboardEvent<SVGSVGElement>): void => {
    const current = cursorIndex ?? window.firstBaseIndex;
    if (current === null) return;
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      const delta = event.key === "ArrowRight" ? 1 : -1;
      const next = Math.min(trace.baseCalls.length - 1, Math.max(0, current + delta));
      onCursor(next);
      return;
    }
    if (event.key === "Home" && window.firstBaseIndex !== null) {
      event.preventDefault();
      onCursor(window.firstBaseIndex);
      return;
    }
    if (event.key === "End" && window.lastBaseIndex !== null) {
      event.preventDefault();
      onCursor(window.lastBaseIndex);
    }
  };

  const atStart = window.startSample === 0;
  const atEnd = window.endSample >= trace.sampleCount;

  return (
    <>
      <div className="chromatogram-window" data-testid="chromatogram-controls">
        <button
          type="button"
          className="link-button"
          data-testid="chromatogram-previous"
          disabled={atStart}
          onClick={() => {
            onMoveWindow(-1);
          }}
        >
          Previous window
        </button>
        <button
          type="button"
          className="link-button"
          data-testid="chromatogram-next"
          disabled={atEnd}
          onClick={() => {
            onMoveWindow(1);
          }}
        >
          Next window
        </button>
        <label className="chromatogram-window__span">
          <span>Samples per window</span>
          <select
            value={String(window.span)}
            aria-label="Samples per window"
            onChange={(event) => {
              onSpan(Number(event.target.value));
            }}
          >
            {TRACE_WINDOW_CHOICES.map((span) => (
              <option key={span} value={String(span)}>
                {formatGrouped(span)}
              </option>
            ))}
          </select>
        </label>
        <span className="chromatogram-window__readout" data-testid="chromatogram-window-readout">
          Samples {formatGrouped(window.startSample + 1)}–{formatGrouped(window.endSample)} of{" "}
          {formatGrouped(window.totalSamples)} · bases{" "}
          {window.firstBaseIndex === null ? "none" : formatGrouped(window.firstBaseIndex + 1)}–
          {window.lastBaseIndex === null ? "none" : formatGrouped(window.lastBaseIndex + 1)} of{" "}
          {formatGrouped(trace.baseCalls.length)}
        </span>
      </div>
      <svg
        className="chromatogram-plot"
        viewBox={`0 0 ${String(TRACE_PLOT_WIDTH)} ${String(TRACE_PLOT_HEIGHT)}`}
        role="img"
        aria-label="Chromatogram: four channel traces with base calls and quality shading"
        aria-describedby="chromatogram-readout"
        tabIndex={0}
        data-testid="chromatogram-plot"
        data-window-start={window.startSample}
        data-window-span={window.span}
        onPointerMove={pointerSample}
        onKeyDown={keySample}
      >
        {TRACE_CHANNEL_ORDER.map((channel) => {
          const path = window.channels.find((entry) => entry.channel === channel);
          return (
            <polyline
              key={channel}
              className={`chromatogram-channel chromatogram-channel--${channel.toLowerCase()}`}
              data-testid="chromatogram-channel"
              data-channel={channel}
              points={path?.points ?? ""}
              fill="none"
            />
          );
        })}
        {window.quality.map((mark) => (
          <rect
            key={`quality-${String(mark.index)}`}
            className="chromatogram-quality"
            data-testid="chromatogram-quality"
            data-index={mark.index}
            data-base={mark.base}
            data-quality={mark.value}
            data-shade={mark.shade}
            x={mark.x - mark.width / 2}
            y={TRACE_QUALITY_TOP}
            width={mark.width}
            height={TRACE_QUALITY_HEIGHT}
            opacity={0.15 + mark.shade * 0.85}
          />
        ))}
        {cursor !== null && (
          <line
            className="chromatogram-cursor"
            data-testid="chromatogram-cursor"
            x1={cursor.x}
            x2={cursor.x}
            y1={0}
            y2={TRACE_LETTER_TOP + 4}
          />
        )}
        {window.bases.map((mark) => (
          <text
            key={`base-${String(mark.index)}`}
            className={`chromatogram-base chromatogram-base--${mark.base.toLowerCase()}`}
            data-testid="chromatogram-base"
            data-index={mark.index}
            data-base={mark.base}
            data-sample={mark.sample}
            x={mark.x}
            y={TRACE_LETTER_TOP}
            textAnchor="middle"
            onClick={() => {
              onCursor(mark.index);
            }}
          >
            {mark.base}
          </text>
        ))}
        <text className="chromatogram-axis" x={0} y={TRACE_PLOT_HEIGHT - 2}>
          sample {formatGrouped(window.startSample)}
        </text>
        <text
          className="chromatogram-axis"
          x={TRACE_PLOT_WIDTH}
          y={TRACE_PLOT_HEIGHT - 2}
          textAnchor="end"
        >
          sample {formatGrouped(window.endSample)}
        </text>
      </svg>
    </>
  );
}

function trimmingText(
  alignment: TraceAlignmentOutcome extends infer _
    ? { readonly trimmedStart: number; readonly trimmedEnd: number; readonly readLength: number }
    : never,
): string {
  const aligned = `${formatGrouped(alignment.readLength)} bases aligned`;
  if (alignment.trimmedStart === 0 && alignment.trimmedEnd === 0) {
    return `not trimmed · ${aligned}`;
  }
  return `${formatGrouped(alignment.trimmedStart)} leading · ${formatGrouped(alignment.trimmedEnd)} trailing · ${aligned}`;
}

function AlignmentSummary({
  alignment,
  canShowAlignment,
  showAlignmentHint,
  alignmentRefusal,
  warning,
  onShowAlignment,
}: {
  readonly alignment: Extract<TraceAlignmentOutcome, { readonly ok: true }>;
  readonly canShowAlignment: boolean;
  readonly showAlignmentHint: string | null;
  readonly alignmentRefusal: string | null;
  readonly warning: TraceCircularWarning | null;
  readonly onShowAlignment: (() => void) | null;
}): JSX.Element {
  return (
    <>
      <dl className="chromatogram-alignment__summary" data-testid="chromatogram-alignment">
        <div>
          <dt>Identity</dt>
          <dd data-testid="chromatogram-identity">
            {(alignment.alignment.identity * 100).toFixed(1)}%
          </dd>
        </div>
        <div>
          <dt>Covered span</dt>
          <dd data-testid="chromatogram-span">
            reference {formatGrouped(alignment.alignment.referenceSpan)} bp · read{" "}
            {formatGrouped(alignment.alignment.readSpan)} bp
          </dd>
        </div>
        <div>
          <dt>Orientation</dt>
          <dd data-testid="chromatogram-orientation">{alignment.alignment.orientation}</dd>
        </div>
        <div>
          <dt>Trimming</dt>
          <dd data-testid="chromatogram-trim-counts">{trimmingText(alignment.alignment)}</dd>
        </div>
        <div>
          <dt>Mismatches</dt>
          <dd data-testid="chromatogram-mismatch-count">
            {formatGrouped(alignment.alignment.mismatches.length)}
          </dd>
        </div>
        <div>
          <dt>Aligned columns</dt>
          <dd data-testid="chromatogram-columns">{formatGrouped(alignment.alignment.columns)}</dd>
        </div>
      </dl>
      {onShowAlignment !== null && (
        <div className="chromatogram-alignment__actions">
          <button
            type="button"
            className="link-button"
            data-testid="chromatogram-show-alignment"
            disabled={!canShowAlignment}
            onClick={onShowAlignment}
          >
            Show Alignment
          </button>
          {!canShowAlignment && showAlignmentHint !== null && (
            <span className="modal__hint" data-testid="chromatogram-show-alignment-hint">
              {showAlignmentHint}
            </span>
          )}
        </div>
      )}
      {alignmentRefusal !== null && (
        <p className="modal__error" role="alert" data-testid="chromatogram-show-alignment-error">
          {alignmentRefusal}
        </p>
      )}
      {warning !== null && (
        <p
          className="chromatogram-warning"
          role="status"
          data-testid="chromatogram-circular-warning"
          title={warning.message}
        >
          {warning.message}
        </p>
      )}
      <svg
        className="chromatogram-mismatch-track"
        viewBox="0 0 900 18"
        role="img"
        aria-label="Mismatch positions in the aligned region"
        data-testid="chromatogram-mismatch-track"
      >
        {alignment.alignment.mismatches.map((mismatch) => (
          <rect
            key={mismatch.column}
            className="chromatogram-mismatch"
            data-testid="chromatogram-mismatch"
            data-column={mismatch.column}
            data-reference={mismatch.referenceBase}
            data-read={mismatch.readBase}
            data-reference-index={mismatch.referenceIndex}
            data-read-index={mismatch.readIndex}
            x={(mismatch.column / Math.max(alignment.alignment.columns, 1)) * 900}
            y={4}
            width={Math.max(2, 900 / Math.max(alignment.alignment.columns, 1))}
            height={10}
          >
            <title>
              reference {mismatch.referenceBase} at {formatGrouped(mismatch.referenceIndex + 1)} ·
              read {mismatch.readBase} at {formatGrouped(mismatch.readIndex + 1)}
            </title>
          </rect>
        ))}
      </svg>
      {alignment.alignment.mismatches.length === 0 && (
        <p className="modal__hint" data-testid="chromatogram-no-mismatch">
          No mismatches inside the aligned region.
        </p>
      )}
    </>
  );
}

function AlignmentPanel({
  documents,
  referenceId,
  alignment,
  aligning,
  trim,
  warning,
  canShowAlignment,
  showAlignmentHint,
  alignmentRefusal,
  onShowAlignment,
  onReference,
  onTrim,
}: {
  readonly documents: readonly MoleculeDocument[];
  readonly referenceId: string;
  readonly alignment: TraceAlignmentOutcome | null;
  readonly aligning: boolean;
  readonly trim: boolean;
  readonly warning: TraceCircularWarning | null;
  readonly canShowAlignment: boolean;
  readonly showAlignmentHint: string | null;
  readonly alignmentRefusal: string | null;
  /** Null when the host supplies no OVE surface; the control stays out. */
  readonly onShowAlignment: (() => void) | null;
  readonly onReference: (documentId: string) => void;
  readonly onTrim: (trim: boolean) => void;
}): JSX.Element {
  const dnaDocuments = documents.filter((document) => document.molecule === "dna");
  return (
    <div className="chromatogram-alignment" data-testid="chromatogram-alignment-panel">
      <label className="chromatogram-alignment__choice">
        <span>Reference DNA document</span>
        <select
          aria-label="Reference document"
          data-testid="chromatogram-reference"
          value={referenceId}
          onChange={(event) => {
            onReference(event.target.value);
          }}
        >
          <option value="">No reference</option>
          {dnaDocuments.map((document) => (
            <option key={document.documentId} value={document.documentId}>
              {document.name}
            </option>
          ))}
        </select>
      </label>
      {dnaDocuments.length === 0 && (
        <p className="modal__hint" data-testid="chromatogram-reference-empty">
          Open a DNA document to align this trace against it. The reference list is exactly the
          documents already open; no path is read for the comparison.
        </p>
      )}
      <label className="chromatogram-alignment__choice">
        <input
          type="checkbox"
          data-testid="chromatogram-trim"
          checked={trim}
          onChange={(event) => {
            onTrim(event.target.checked);
          }}
        />
        <span>Trim low-quality ends</span>
      </label>
      <p className="modal__hint" data-testid="chromatogram-trim-hint">
        Leading and trailing bases with a confidence byte below{" "}
        {String(TRACE_TRIM_QUALITY_THRESHOLD)} are trimmed before aligning; the byte is not a Phred
        score. At least {String(TRACE_MIN_BASES_TO_ALIGN)} bases must remain or the alignment is
        refused.
      </p>
      {aligning && (
        <p className="modal__hint" data-testid="chromatogram-aligning">
          Aligning with the pairwise-alignment operation…
        </p>
      )}
      {alignment !== null && !alignment.ok && (
        <p className="modal__error" role="alert" data-testid="chromatogram-alignment-error">
          <span data-testid="chromatogram-alignment-error-code">{alignment.code}</span>:{" "}
          {alignment.message}
        </p>
      )}
      {alignment !== null && alignment.ok && (
        <AlignmentSummary
          alignment={alignment}
          canShowAlignment={canShowAlignment}
          showAlignmentHint={showAlignmentHint}
          alignmentRefusal={alignmentRefusal}
          warning={warning}
          onShowAlignment={onShowAlignment}
        />
      )}
    </div>
  );
}

/**
 * Sanger chromatogram tool. Read-only: it never submits a document command and
 * creates no document kind. The trace bytes come from main; the base calls,
 * quality and peaks are the science reader's own values.
 */
function referenceFor(
  documents: readonly MoleculeDocument[],
  trace: Trace | null,
  referenceId: string,
): MoleculeDocument | null {
  if (trace === null || referenceId === "") return null;
  return documents.find((document) => document.documentId === referenceId) ?? null;
}

function warningFor(
  reference: MoleculeDocument | null,
  alignment: TraceAlignmentOutcome | null,
): TraceCircularWarning | null {
  if (reference === null || alignment === null || !alignment.ok) return null;
  return circularOriginWarning(reference, alignment.alignment);
}

function alignmentVisibleFor(
  reference: MoleculeDocument | null,
  activeDocumentId: string | null,
): boolean {
  return (
    reference !== null && reference.molecule === "dna" && activeDocumentId === reference.documentId
  );
}

function canShowAlignmentFor(
  onShowAlignment: TraceDialogProps["onShowAlignment"],
  alignment: TraceAlignmentOutcome | null,
  visible: boolean,
): boolean {
  return onShowAlignment !== undefined && alignment !== null && alignment.ok && visible;
}

function showAlignmentHintFor(
  onShowAlignment: TraceDialogProps["onShowAlignment"],
  reference: MoleculeDocument | null,
  visible: boolean,
): string | null {
  if (onShowAlignment === undefined || reference === null || visible) return null;
  return `The alignment opens in ${reference.name}'s own view, so that document must be the active tab: switch to it before opening the trace.`;
}

function showAlignmentFor(
  onShowAlignment: TraceDialogProps["onShowAlignment"],
  alignment: TraceAlignmentOutcome | null,
  reference: MoleculeDocument | null,
  onRefusal: (message: string | null) => void,
  onClose: () => void,
): (() => void) | null {
  if (onShowAlignment === undefined || alignment === null || !alignment.ok || reference === null) {
    return null;
  }
  const handler = onShowAlignment;
  return (): void => {
    const refusalMessage = handler(alignment.alignment, reference);
    if (refusalMessage !== null) {
      onRefusal(refusalMessage);
      return;
    }
    onRefusal(null);
    onClose();
  };
}

function readoutTextFor(trace: Trace, cursorIndex: number | null): string {
  if (cursorIndex === null) {
    return "Move the pointer over the trace or focus it and use the arrow keys.";
  }
  const readout = traceReadout(trace, cursorIndex);
  return readout === null
    ? "Move the pointer over the trace or focus it and use the arrow keys."
    : readout.text;
}

function TraceLoadedView({
  loaded,
  bounds,
  cursorIndex,
  documents,
  referenceId,
  alignment,
  aligning,
  trim,
  warning,
  canShowAlignment,
  showAlignmentHint,
  alignmentRefusal,
  showAlignment,
  onCursor,
  onMoveWindow,
  onSpan,
  onPointerSample,
  onReference,
  onTrim,
}: {
  readonly loaded: Extract<TraceState, { readonly status: "loaded" }>;
  readonly bounds: ReturnType<typeof clampTraceWindow> | null;
  readonly cursorIndex: number | null;
  readonly documents: readonly MoleculeDocument[];
  readonly referenceId: string;
  readonly alignment: TraceAlignmentOutcome | null;
  readonly aligning: boolean;
  readonly trim: boolean;
  readonly warning: TraceCircularWarning | null;
  readonly canShowAlignment: boolean;
  readonly showAlignmentHint: string | null;
  readonly alignmentRefusal: string | null;
  readonly showAlignment: (() => void) | null;
  readonly onCursor: (index: number | null) => void;
  readonly onMoveWindow: (direction: 1 | -1) => void;
  readonly onSpan: (span: number) => void;
  readonly onPointerSample: (sample: number) => void;
  readonly onReference: (documentId: string) => void;
  readonly onTrim: (trim: boolean) => void;
}): JSX.Element {
  return (
    <>
      <p className="modal__hint" data-testid="trace-summary">
        {loaded.fileName} · {formatTraceKind(loaded.trace)} ·{" "}
        {formatGrouped(loaded.trace.baseCalls.length)} base calls ·{" "}
        {formatGrouped(loaded.trace.sampleCount)} samples
        {loaded.trace.metadata.sampleName === ""
          ? ""
          : ` · sample ${loaded.trace.metadata.sampleName}`}
      </p>
      <Chromatogram
        trace={loaded.trace}
        windowStart={bounds?.startSample ?? 0}
        windowSpan={bounds?.span ?? TRACE_WINDOW_DEFAULT}
        cursorIndex={cursorIndex}
        onCursor={onCursor}
        onMoveWindow={onMoveWindow}
        onSpan={onSpan}
        onPointerSample={onPointerSample}
      />
      <p
        className="chromatogram-readout"
        id="chromatogram-readout"
        aria-live="polite"
        data-testid="chromatogram-readout"
      >
        {readoutTextFor(loaded.trace, cursorIndex)}
      </p>
      <AlignmentPanel
        documents={documents}
        referenceId={referenceId}
        alignment={alignment}
        aligning={aligning}
        trim={trim}
        warning={warning}
        canShowAlignment={canShowAlignment}
        showAlignmentHint={showAlignmentHint}
        alignmentRefusal={alignmentRefusal}
        onShowAlignment={showAlignment}
        onReference={onReference}
        onTrim={onTrim}
      />
    </>
  );
}

export function TraceDialog({
  documents,
  activeDocumentId = null,
  onShowAlignment,
  onImport,
  onClose,
}: TraceDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [state, setState] = useState<TraceState>({ status: "empty" });
  const [error, setError] = useState<TraceError | null>(null);
  const [loading, setLoading] = useState(false);
  const [windowStart, setWindowStart] = useState(0);
  const [windowSpan, setWindowSpan] = useState(TRACE_WINDOW_DEFAULT);
  const [cursorIndex, setCursorIndex] = useState<number | null>(null);
  const [referenceId, setReferenceId] = useState("");
  const [alignment, setAlignment] = useState<TraceAlignmentOutcome | null>(null);
  const [aligning, setAligning] = useState(false);
  const [trim, setTrim] = useState(true);
  const [alignmentRefusal, setAlignmentRefusal] = useState<string | null>(null);

  const trace = state.status === "loaded" ? state.trace : null;
  const reference = referenceFor(documents, trace, referenceId);

  useEffect(() => {
    setAlignmentRefusal(null);
    if (trace === null || reference === null) {
      setAlignment(null);
      return undefined;
    }
    let cancelled = false;
    setAligning(true);
    void alignTraceToReference(traceScienceEngine(), trace, reference, { trim })
      .then((outcome) => {
        if (!cancelled) setAlignment(outcome);
      })
      .catch((failure: unknown) => {
        if (cancelled) return;
        setAlignment({
          ok: false,
          code: "trace.alignment-failed",
          message: failure instanceof Error ? failure.message : "The alignment failed",
        });
      })
      .finally(() => {
        if (!cancelled) setAligning(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reference, trace, trim]);

  const importTrace = async (): Promise<void> => {
    if (loading) return;
    setLoading(true);
    setError(null);
    try {
      const response = await onImport();
      if (response === null) {
        setError({ code: "bridge.unavailable", message: "The trace service did not respond" });
        return;
      }
      if (!response.ok) {
        setError({ code: response.code, message: response.message });
        return;
      }
      const loaded = loadTrace(response.fileName, response.data);
      if (!loaded.ok) {
        setError({ code: loaded.code, message: loaded.message });
        return;
      }
      setState({ status: "loaded", fileName: loaded.fileName, trace: loaded.trace });
      setWindowStart(0);
      setWindowSpan(TRACE_WINDOW_DEFAULT);
      setCursorIndex(loaded.trace.baseCalls.length > 0 ? 0 : null);
      setReferenceId("");
      setAlignment(null);
      setTrim(true);
    } finally {
      setLoading(false);
    }
  };

  const bounds = trace === null ? null : clampTraceWindow(trace, windowStart, windowSpan);
  const warning = warningFor(reference, alignment);
  /**
   * The alignment tab is mounted in the reference document's OVE surface, so
   * the control is offered only when that document is the one in the active
   * pane. The read itself is already aligned; nothing is recomputed here.
   */
  const alignmentVisibleInActivePane = alignmentVisibleFor(reference, activeDocumentId);
  const canShowAlignment = canShowAlignmentFor(
    onShowAlignment,
    alignment,
    alignmentVisibleInActivePane,
  );
  const showAlignmentHint = showAlignmentHintFor(
    onShowAlignment,
    reference,
    alignmentVisibleInActivePane,
  );
  const showAlignment = showAlignmentFor(
    onShowAlignment,
    alignment,
    reference,
    setAlignmentRefusal,
    onClose,
  );

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal modal--wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="trace-dialog-title"
        data-testid="trace-dialog"
      >
        <header className="modal__header">
          <h2 id="trace-dialog-title">Sanger Trace</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          <div className="chromatogram-import">
            <button
              type="button"
              className="link-button"
              data-testid="trace-import"
              disabled={loading}
              onClick={() => {
                void importTrace();
              }}
            >
              {loading ? "Importing…" : "Import trace (.ab1 or .scf)…"}
            </button>
            <span className="modal__hint">
              Read-only analysis input. A trace is not a document: it is never added to the tabs,
              saved, versioned or given a History.
            </span>
          </div>
          {error !== null && (
            <p className="modal__error" role="alert" data-testid="trace-error">
              <span data-testid="trace-error-code">{error.code}</span>: {error.message}
            </p>
          )}
          {state.status === "empty" ? (
            <p className="modal__hint" data-testid="trace-empty-state">
              Import a Sanger trace to see its four channel traces, base calls and quality. Nothing
              is substituted when a file is missing or malformed.
            </p>
          ) : (
            <TraceLoadedView
              loaded={state}
              bounds={bounds}
              cursorIndex={cursorIndex}
              documents={documents}
              referenceId={referenceId}
              alignment={alignment}
              aligning={aligning}
              trim={trim}
              warning={warning}
              canShowAlignment={canShowAlignment}
              showAlignmentHint={showAlignmentHint}
              alignmentRefusal={alignmentRefusal}
              showAlignment={showAlignment}
              onCursor={setCursorIndex}
              onMoveWindow={(direction) => {
                const next = moveTraceWindow(state.trace, windowStart, windowSpan, direction);
                const nextWindow = buildTraceWindow(state.trace, next, windowSpan);
                setWindowStart(nextWindow.startSample);
                setCursorIndex(nextWindow.firstBaseIndex);
              }}
              onSpan={(span) => {
                setWindowSpan(span);
                setWindowStart(0);
                setCursorIndex(buildTraceWindow(state.trace, 0, span).firstBaseIndex ?? 0);
              }}
              onPointerSample={(sample) => {
                const index = nearestBaseIndex(state.trace, sample);
                if (index !== null) setCursorIndex(index);
              }}
              onReference={setReferenceId}
              onTrim={setTrim}
            />
          )}
          <div className="chromatogram-unavailable" data-testid="trace-unavailable">
            <h3>Not in this slice</h3>
            <ul>
              <li>
                Editing base calls, changing quality or re-calling bases is not in this slice; the
                chromatogram is read-only.
              </li>
              <li>
                De novo assembly, multi-read consensus and contig editing are not in this slice.
              </li>
              <li>
                SCF version 2 decoding is implemented in the science reader but{" "}
                <strong>unverified</strong>: the only committed fixture is SCF v3.00.
              </li>
              <li>
                A trace document type (save, project entry, History) is a separate decision. There
                is no <code>.ab1</code>/<code>.scf</code> save path, no tab and no core schema
                change.
              </li>
            </ul>
          </div>
        </div>
        <div className="modal__footer">
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </div>
      </section>
    </div>
  );
}
