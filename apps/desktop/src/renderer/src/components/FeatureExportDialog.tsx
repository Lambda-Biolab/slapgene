/**
 * `Features ▸ Export Feature Data…`
 *
 * The dialog owns only the column set, the delimiter and the preview. It never
 * touches the filesystem or IPC: OK hands the selection to the injected
 * `onExport`, and the shell layer chooses the save path and writes the bytes
 * from the same pure model. The columns are independent, matching the reviewed
 * chooser, and the export refuses with a named reason when there is nothing to
 * write.
 */
import { useMemo, useState, type JSX } from "react";
import type { MoleculeDocument } from "@slapgene/core";
import { useDialogFocus } from "../dialog-focus";
import {
  DEFAULT_FEATURE_EXPORT_COLUMNS,
  FEATURE_EXPORT_COLUMNS,
  FEATURE_EXPORT_COLUMN_LABELS,
  FEATURE_EXPORT_DELIMITERS,
  FEATURE_EXPORT_DELIMITER_LABELS,
  FEATURE_EXPORT_PREVIEW_ROW_LIMIT,
  buildFeatureExport,
  serialiseFeatureExportRow,
  type FeatureExportColumn,
  type FeatureExportDelimiter,
  type FeatureExportPlan,
  type FeatureExportResult,
  type FeatureExportSelection,
} from "../feature-export-model";

interface FeatureExportDialogProps {
  readonly document: MoleculeDocument | null;
  readonly busy: boolean;
  /** The shell layer chooses the path and writes the text; the dialog does not. */
  readonly onExport: (selection: FeatureExportSelection) => void;
  readonly onClose: () => void;
}

/** The plan of a successful build, or null when there is nothing to write. */
function exportablePlan(result: FeatureExportResult | null): FeatureExportPlan | null {
  if (result === null || !result.ok) return null;
  return result.plan;
}

/** The serialised preview rows, capped for display. */
function previewRows(
  plan: FeatureExportPlan | null,
  delimiter: FeatureExportDelimiter,
): readonly string[] {
  if (plan === null) return [];
  return plan.rows
    .slice(0, FEATURE_EXPORT_PREVIEW_ROW_LIMIT)
    .map((row) => serialiseFeatureExportRow(row, delimiter));
}

/** Why the export cannot run, or null when it can. */
function blockedReasonFor(
  document: MoleculeDocument | null,
  result: FeatureExportResult | null,
): string | null {
  if (document === null) {
    return "Open a document first. Export Feature Data writes the active document's features.";
  }
  if (result === null || result.ok) return null;
  return result.message;
}

/** The delimiter label, plus the row count when a plan exists. */
function formatHint(result: FeatureExportResult | null, delimiter: FeatureExportDelimiter): string {
  const label = FEATURE_EXPORT_DELIMITER_LABELS[delimiter];
  if (result === null || !result.ok) return label;
  const noun = result.plan.rowCount === 1 ? "feature" : "features";
  return `${label} · ${String(result.plan.rowCount)} ${noun}`;
}

/** The suggested file name and the serialised preview table. */
function ExportPreview({
  plan,
  preview,
}: {
  readonly plan: FeatureExportPlan | null;
  readonly preview: readonly string[];
}): JSX.Element | null {
  if (plan === null) return null;
  return (
    <>
      <p className="modal__hint" data-testid="feature-export-file-name">
        Suggested file: {plan.suggestedFileName}
      </p>
      <div className="modal__report" data-testid="feature-export-preview">
        <pre className="data-table__mono">{preview.join("\n")}</pre>
      </div>
    </>
  );
}

/** The named reason the export is unavailable. */
function BlockedReasonNote({ reason }: { readonly reason: string | null }): JSX.Element | null {
  if (reason === null) return null;
  return (
    <p className="modal__hint" id="feature-export-reason" data-testid="feature-export-reason">
      {reason}
    </p>
  );
}

export function FeatureExportDialog({
  document,
  busy,
  onExport,
  onClose,
}: FeatureExportDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [columns, setColumns] = useState<readonly FeatureExportColumn[]>(
    DEFAULT_FEATURE_EXPORT_COLUMNS,
  );
  const [delimiter, setDelimiter] = useState<FeatureExportDelimiter>("tab");

  const result = useMemo(
    () => (document === null ? null : buildFeatureExport(document, { columns, delimiter })),
    [document, columns, delimiter],
  );

  const plan = exportablePlan(result);
  const preview = previewRows(plan, delimiter);
  const blockedReason = blockedReasonFor(document, result);
  const canExport = plan !== null && !busy;

  const toggleColumn = (column: FeatureExportColumn, checked: boolean): void => {
    setColumns((current) => {
      const next = checked
        ? [...current, column]
        : current.filter((candidate) => candidate !== column);
      // Keep the canonical write order regardless of click order.
      return FEATURE_EXPORT_COLUMNS.filter((candidate) => next.includes(candidate));
    });
  };

  const submit = (): void => {
    if (plan === null || busy) return;
    onExport({ columns: plan.columns, delimiter });
    onClose();
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="feature-export-dialog-title"
        data-testid="feature-export-dialog"
      >
        <header className="modal__header">
          <h2 id="feature-export-dialog-title">Export Feature Data</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          <fieldset className="modal__field" data-testid="feature-export-columns">
            <legend>Columns</legend>
            {FEATURE_EXPORT_COLUMNS.map((column) => (
              <label className="orf-toggle" key={column}>
                <input
                  type="checkbox"
                  checked={columns.includes(column)}
                  onChange={(event) => {
                    toggleColumn(column, event.target.checked);
                  }}
                  data-testid={`feature-export-column-${column}`}
                />
                <span>{FEATURE_EXPORT_COLUMN_LABELS[column]}</span>
              </label>
            ))}
          </fieldset>
          <label className="modal__field">
            <span>Format</span>
            <select
              value={delimiter}
              disabled={busy}
              onChange={(event) => {
                setDelimiter(event.target.value as FeatureExportDelimiter);
              }}
              data-testid="feature-export-delimiter"
            >
              {FEATURE_EXPORT_DELIMITERS.map((candidate) => (
                <option key={candidate} value={candidate}>
                  {FEATURE_EXPORT_DELIMITER_LABELS[candidate]}
                </option>
              ))}
            </select>
          </label>
          <p className="modal__hint" data-testid="feature-export-format">
            {formatHint(result, delimiter)}
          </p>
          <ExportPreview plan={plan} preview={preview} />
          <BlockedReasonNote reason={blockedReason} />
        </div>
        <div className="modal__footer">
          <button
            type="button"
            className="link-button"
            onClick={onClose}
            data-testid="feature-export-cancel"
          >
            Cancel
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={!canExport}
            aria-describedby={blockedReason === null ? undefined : "feature-export-reason"}
            onClick={submit}
            data-testid="feature-export-submit"
          >
            OK
          </button>
        </div>
      </section>
    </div>
  );
}
