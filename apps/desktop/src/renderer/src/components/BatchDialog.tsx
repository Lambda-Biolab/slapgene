import { useState, type JSX } from "react";
import {
  DOCUMENT_FORMAT_IDS,
  type BatchCollisionPolicy,
  type BatchPlanPayload,
  type BatchPlanResponse,
  type BatchRunResponse,
  type DocumentFormatId,
  type HistoryTrimPlanPayload,
  type HistoryTrimPlanResponse,
  type SaveSelectedHistoryTrimPayload,
  type SaveSelectedHistoryTrimResponse,
} from "../../../shared/ipc";
import {
  BATCH_SOURCE_FORMATS,
  BATCH_TARGET_FORMATS,
  capabilityLabels,
  FORMAT_LABELS,
  formatCatalogueEntry,
} from "../../../shared/format-catalogue";
import { useDialogFocus } from "../dialog-focus";

interface BatchDialogProps {
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onPlan: (payload: BatchPlanPayload) => Promise<BatchPlanResponse | null>;
  readonly onRun: (batchId: string) => Promise<BatchRunResponse | null>;
  readonly onPlanHistoryTrim: (
    payload: HistoryTrimPlanPayload,
  ) => Promise<HistoryTrimPlanResponse | null>;
  readonly onSaveSelectedHistoryTrim: (
    payload: SaveSelectedHistoryTrimPayload,
  ) => Promise<SaveSelectedHistoryTrimResponse | null>;
}

const COLLISION_LABELS: Readonly<Record<BatchCollisionPolicy, string>> = Object.freeze({
  suffix: "Keep both (add a numeric suffix)",
  skip: "Skip files whose output exists",
  fail: "Block the whole file with an error",
});

/** True when a plan exists and the authority accepted it. */
function planIsReady(
  plan: BatchPlanResponse | null,
): plan is Extract<BatchPlanResponse, { readonly ok: true }> {
  return plan !== null && plan.ok;
}

/** The plan's refusal, or the accepted plan's file-by-file table. */
function PlanReport({ plan }: { readonly plan: BatchPlanResponse | null }): JSX.Element | null {
  if (plan === null) return null;
  if (!plan.ok) {
    return (
      <p className="modal__error" role="alert">
        {plan.message}
      </p>
    );
  }
  return (
    <div className="modal__report" data-testid="batch-plan">
      <p className="modal__success">
        {plan.summary.total} source files: {plan.summary.convert} to convert, {plan.summary.skip}{" "}
        skipped, {plan.summary.blocked} blocked.
      </p>
      <ul className="modal__list">
        {plan.entries.map((entry) => (
          <li key={`${entry.sourceName}-${entry.targetName}`}>
            <span>{entry.sourceName}</span>
            <span aria-hidden="true"> → </span>
            <span>{entry.targetName}</span>
            <span className="modal__badge">{entry.action}</span>
            {entry.diagnostics.map((diagnostic) => (
              <span key={`${entry.sourceName}-${diagnostic.code}`} className="modal__diag">
                {diagnostic.code}: {diagnostic.message}
              </span>
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The run's refusal, or its accepted per-file outcomes. */
function RunReport({ run }: { readonly run: BatchRunResponse | null }): JSX.Element | null {
  if (run === null) return null;
  if (!run.ok) {
    return (
      <p className="modal__error" role="alert">
        {run.message}
      </p>
    );
  }
  return (
    <div className="modal__report" data-testid="batch-run">
      <p className="modal__success">
        {run.summary.converted} converted, {run.summary.skipped} skipped, {run.summary.failed}{" "}
        failed.
      </p>
      <ul className="modal__list">
        {run.entries.map((entry) => (
          <li key={`${entry.sourceName}-${entry.targetName}`}>
            <span>{entry.sourceName}</span>
            <span aria-hidden="true"> → </span>
            <span>{entry.targetName}</span>
            <span className="modal__badge">{entry.outcome}</span>
            {entry.diagnostics.map((diagnostic) => (
              <span
                key={`${entry.sourceName}-${diagnostic.code}-${diagnostic.path}`}
                className="modal__diag"
              >
                {diagnostic.code}: {diagnostic.message}
              </span>
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}

function HistoryTrimPlanReport({
  plan,
  selectedEntryIds,
  onToggle,
}: {
  readonly plan: HistoryTrimPlanResponse | null;
  readonly selectedEntryIds: ReadonlySet<string>;
  readonly onToggle: (entryId: string, selected: boolean) => void;
}): JSX.Element | null {
  if (plan === null) return null;
  if (!plan.ok) {
    return (
      <p className="modal__error" role="alert">
        {plan.message}
      </p>
    );
  }
  return (
    <div className="modal__report" data-testid="batch-history-trim-plan">
      <p className="modal__success">
        {plan.summary.total} project files: {plan.summary.trim} eligible, {plan.summary.skip}{" "}
        skipped, {plan.summary.blocked} blocked.
      </p>
      <ul className="modal__list">
        {plan.entries.map((entry) => (
          <li key={entry.entryId}>
            {entry.action === "trim" && (
              <label>
                <input
                  type="checkbox"
                  data-testid={`batch-history-trim-select-${entry.entryId}`}
                  checked={selectedEntryIds.has(entry.entryId)}
                  onChange={(event) => onToggle(entry.entryId, event.currentTarget.checked)}
                />
                Save
              </label>
            )}
            <span>{entry.sourceName}</span>
            <span className="modal__badge">{entry.action}</span>
            {entry.beforeEvents !== null && entry.afterEvents !== null && (
              <span>
                {entry.beforeEvents} → {entry.afterEvents} events
              </span>
            )}
            {entry.diagnostics.map((diagnostic) => (
              <span key={`${entry.entryId}-${diagnostic.code}`} className="modal__diag">
                {diagnostic.code}: {diagnostic.message}
              </span>
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}

function HistoryTrimRunReport({
  result,
}: {
  readonly result: SaveSelectedHistoryTrimResponse | null;
}): JSX.Element | null {
  if (result === null) return null;
  if (!result.ok) {
    return (
      <p className="modal__error" role="alert">
        {result.message}
      </p>
    );
  }
  return (
    <div className="modal__report" data-testid="batch-history-trim-result">
      <p className="modal__success">
        {result.summary.trimmed} trimmed, {result.summary.skipped} skipped, {result.summary.failed}{" "}
        failed.
      </p>
      <ul className="modal__list">
        {result.entries.map((entry) => (
          <li key={entry.entryId}>
            <span>{entry.sourceName}</span>
            <span className="modal__badge">{entry.outcome}</span>
            {entry.diagnostics.map((diagnostic) => (
              <span key={`${entry.entryId}-${diagnostic.code}`} className="modal__diag">
                {diagnostic.code}: {diagnostic.message}
              </span>
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ConversionBatchForm({
  busy,
  sourceFormatId,
  targetFormatId,
  collisionPolicy,
  plan,
  run,
  onSourceFormat,
  onTargetFormat,
  onCollisionPolicy,
}: {
  readonly busy: boolean;
  readonly sourceFormatId: DocumentFormatId;
  readonly targetFormatId: DocumentFormatId;
  readonly collisionPolicy: BatchCollisionPolicy;
  readonly plan: BatchPlanResponse | null;
  readonly run: BatchRunResponse | null;
  readonly onSourceFormat: (value: DocumentFormatId) => void;
  readonly onTargetFormat: (value: DocumentFormatId) => void;
  readonly onCollisionPolicy: (value: BatchCollisionPolicy) => void;
}): JSX.Element {
  const target = formatCatalogueEntry(targetFormatId);
  const preserved = capabilityLabels(target.preserves);
  const omitted = capabilityLabels(target.omissions);
  const sourceIsProject = sourceFormatId === DOCUMENT_FORMAT_IDS.opengeneProject;
  return (
    <>
      <div className="modal__row">
        <label className="modal__field">
          <span>Source format</span>
          <select
            value={sourceFormatId}
            disabled={busy}
            onChange={(event) => onSourceFormat(event.target.value as DocumentFormatId)}
          >
            {BATCH_SOURCE_FORMATS.map((format) => (
              <option key={format} value={format}>
                {FORMAT_LABELS[format]}
              </option>
            ))}
          </select>
        </label>
        <label className="modal__field">
          <span>Target format</span>
          <select
            value={targetFormatId}
            disabled={busy}
            onChange={(event) => onTargetFormat(event.target.value as DocumentFormatId)}
          >
            {BATCH_TARGET_FORMATS.map((format) => (
              <option key={format} value={format}>
                {FORMAT_LABELS[format]}
              </option>
            ))}
          </select>
        </label>
        <label className="modal__field">
          <span>If an output already exists</span>
          <select
            value={collisionPolicy}
            disabled={busy}
            onChange={(event) => onCollisionPolicy(event.target.value as BatchCollisionPolicy)}
          >
            {(Object.keys(COLLISION_LABELS) as BatchCollisionPolicy[]).map((policy) => (
              <option key={policy} value={policy}>
                {COLLISION_LABELS[policy]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="modal__hint">
        Preview selects the folder and writes nothing. The source folder must contain{" "}
        {FORMAT_LABELS[sourceFormatId]} files.
      </p>
      <p className="modal__hint" data-testid="batch-format-capabilities">
        Target preserves: {preserved.join(", ") || "nothing"}. Omitted:{" "}
        {omitted.join(", ") || "nothing"}.
      </p>
      {sourceIsProject && (
        <p className="modal__hint">
          A project file holds several documents; the plan shows one output per document instead of
          silently converting only the first one.
        </p>
      )}
      {targetFormatId === DOCUMENT_FORMAT_IDS.fastq && (
        <p className="modal__hint">
          FASTQ output requires a document imported from FASTQ. Any edit that changes the residue
          count is refused with the named quality-length diagnostic instead of writing mismatched
          qualities.
        </p>
      )}
      <PlanReport plan={plan} />
      <RunReport run={run} />
    </>
  );
}

function HistoryTrimBatchForm({
  busy,
  maxDepthText,
  depthError,
  plan,
  result,
  selectedEntryIds,
  onDepthChange,
  onToggle,
}: {
  readonly busy: boolean;
  readonly maxDepthText: string;
  readonly depthError: string | null;
  readonly plan: HistoryTrimPlanResponse | null;
  readonly result: SaveSelectedHistoryTrimResponse | null;
  readonly selectedEntryIds: ReadonlySet<string>;
  readonly onDepthChange: (value: string) => void;
  readonly onToggle: (entryId: string, selected: boolean) => void;
}): JSX.Element {
  return (
    <>
      <label className="modal__field">
        <span>Maximum retained History depth</span>
        <input
          type="number"
          min="1"
          step="1"
          inputMode="numeric"
          data-testid="batch-history-trim-depth"
          value={maxDepthText}
          disabled={busy}
          onChange={(event) => onDepthChange(event.target.value)}
        />
      </label>
      <p className="modal__hint">
        Preview reads validated .sdna projects and writes nothing. Open sessions and projects
        without trim-eligible v2 History are not selected.
      </p>
      {depthError !== null && (
        <p className="modal__error" role="alert">
          {depthError}
        </p>
      )}
      <HistoryTrimPlanReport plan={plan} selectedEntryIds={selectedEntryIds} onToggle={onToggle} />
      <HistoryTrimRunReport result={result} />
    </>
  );
}

function updateSelection(
  previous: ReadonlySet<string>,
  entryId: string,
  selected: boolean,
): ReadonlySet<string> {
  const next = new Set(previous);
  if (selected) next.add(entryId);
  else next.delete(entryId);
  return next;
}

function BatchDialogFooter({
  onClose,
  mode,
  busy,
  conversionReady,
  hasSelectedHistoryTrim,
  onPreviewConversion,
  onConvert,
  onPreviewHistoryTrim,
  onSaveSelectedHistoryTrim,
}: {
  readonly onClose: () => void;
  readonly mode: "convert" | "trim";
  readonly busy: boolean;
  readonly conversionReady: boolean;
  readonly hasSelectedHistoryTrim: boolean;
  readonly onPreviewConversion: () => void;
  readonly onConvert: () => void;
  readonly onPreviewHistoryTrim: () => void;
  readonly onSaveSelectedHistoryTrim: () => void;
}): JSX.Element {
  return (
    <div className="modal__footer">
      <button type="button" className="link-button" onClick={onClose}>
        Cancel
      </button>
      {mode === "convert" ? (
        <>
          <button
            type="button"
            className="secondary-button"
            disabled={busy}
            onClick={onPreviewConversion}
          >
            Preview
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={busy || !conversionReady}
            onClick={onConvert}
          >
            Convert
          </button>
        </>
      ) : (
        <>
          <button
            type="button"
            className="secondary-button"
            disabled={busy}
            data-testid="batch-history-trim-preview"
            onClick={onPreviewHistoryTrim}
          >
            Preview
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={busy || !hasSelectedHistoryTrim}
            data-testid="batch-history-trim-save-selected"
            onClick={onSaveSelectedHistoryTrim}
          >
            Save Selected
          </button>
        </>
      )}
    </div>
  );
}

/**
 * Batch conversion dialog. Preview is a dry run: it selects the folder, lists
 * every source and target, and writes nothing. Convert runs the listed plan and
 * shows per-file outcomes and typed diagnostics.
 */
export function BatchDialog({
  busy,
  onClose,
  onPlan,
  onRun,
  onPlanHistoryTrim,
  onSaveSelectedHistoryTrim,
}: BatchDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [mode, setMode] = useState<"convert" | "trim">("convert");
  const [sourceFormatId, setSourceFormatId] = useState<DocumentFormatId>(
    BATCH_SOURCE_FORMATS[0] ?? DOCUMENT_FORMAT_IDS.snapgeneDna,
  );
  const [targetFormatId, setTargetFormatId] = useState<DocumentFormatId>(
    BATCH_TARGET_FORMATS[1] ?? DOCUMENT_FORMAT_IDS.genbank,
  );
  const [collisionPolicy, setCollisionPolicy] = useState<BatchCollisionPolicy>("suffix");
  const [plan, setPlan] = useState<BatchPlanResponse | null>(null);
  const [run, setRun] = useState<BatchRunResponse | null>(null);
  const [maxDepthText, setMaxDepthText] = useState("");
  const [depthError, setDepthError] = useState<string | null>(null);
  const [historyTrimPlan, setHistoryTrimPlan] = useState<HistoryTrimPlanResponse | null>(null);
  const [historyTrimResult, setHistoryTrimResult] =
    useState<SaveSelectedHistoryTrimResponse | null>(null);
  const [selectedEntryIds, setSelectedEntryIds] = useState<ReadonlySet<string>>(new Set());

  const preview = async (): Promise<void> => {
    setRun(null);
    setPlan(
      await onPlan({
        sourceFormatId,
        targetFormatId,
        collisionPolicy,
      }),
    );
  };

  const convert = async (): Promise<void> => {
    if (!planIsReady(plan)) return;
    setRun(await onRun(plan.batchId));
  };

  const previewHistoryTrim = async (): Promise<void> => {
    const maxDepth = Number(maxDepthText);
    if (maxDepthText.trim().length === 0 || !Number.isSafeInteger(maxDepth) || maxDepth < 1) {
      setDepthError("Enter a positive whole-number maximum History depth.");
      return;
    }
    setDepthError(null);
    setHistoryTrimResult(null);
    setSelectedEntryIds(new Set());
    setHistoryTrimPlan(await onPlanHistoryTrim({ maxDepth }));
  };

  const saveSelectedHistoryTrim = async (): Promise<void> => {
    if (historyTrimPlan === null || !historyTrimPlan.ok) return;
    const result = await onSaveSelectedHistoryTrim({
      batchId: historyTrimPlan.batchId,
      entryIds: [...selectedEntryIds],
    });
    setHistoryTrimResult(result);
    setHistoryTrimPlan(null);
    setSelectedEntryIds(new Set());
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal modal--wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="batch-dialog-title"
      >
        <header className="modal__header">
          <h2 id="batch-dialog-title">
            {mode === "convert" ? "Batch Convert File Format" : "Batch Trim File Histories"}
          </h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          <label className="modal__field">
            <span>Batch action</span>
            <select
              data-testid="batch-action-mode"
              value={mode}
              disabled={busy}
              onChange={(event) => {
                setMode(event.target.value as "convert" | "trim");
                setPlan(null);
                setRun(null);
                setHistoryTrimPlan(null);
                setHistoryTrimResult(null);
                setSelectedEntryIds(new Set());
              }}
            >
              <option value="convert">Convert file formats</option>
              <option value="trim">Trim History in .sdna projects</option>
            </select>
          </label>
          {mode === "convert" ? (
            <ConversionBatchForm
              busy={busy}
              sourceFormatId={sourceFormatId}
              targetFormatId={targetFormatId}
              collisionPolicy={collisionPolicy}
              plan={plan}
              run={run}
              onSourceFormat={(value) => {
                setSourceFormatId(value);
                setPlan(null);
              }}
              onTargetFormat={(value) => {
                setTargetFormatId(value);
                setPlan(null);
              }}
              onCollisionPolicy={(value) => {
                setCollisionPolicy(value);
                setPlan(null);
              }}
            />
          ) : (
            <HistoryTrimBatchForm
              busy={busy}
              maxDepthText={maxDepthText}
              depthError={depthError}
              plan={historyTrimPlan}
              result={historyTrimResult}
              selectedEntryIds={selectedEntryIds}
              onDepthChange={(value) => {
                setMaxDepthText(value);
                setDepthError(null);
                setHistoryTrimPlan(null);
                setHistoryTrimResult(null);
                setSelectedEntryIds(new Set());
              }}
              onToggle={(entryId, selected) => {
                setSelectedEntryIds((previous) => updateSelection(previous, entryId, selected));
              }}
            />
          )}
        </div>
        <BatchDialogFooter
          onClose={onClose}
          mode={mode}
          busy={busy}
          conversionReady={planIsReady(plan)}
          hasSelectedHistoryTrim={selectedEntryIds.size > 0 && historyTrimPlan?.ok === true}
          onPreviewConversion={() => {
            void preview();
          }}
          onConvert={() => {
            void convert();
          }}
          onPreviewHistoryTrim={() => {
            void previewHistoryTrim();
          }}
          onSaveSelectedHistoryTrim={() => {
            void saveSelectedHistoryTrim();
          }}
        />
      </section>
    </div>
  );
}
