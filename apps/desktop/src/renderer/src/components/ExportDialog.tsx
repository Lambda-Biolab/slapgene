import { useState, type JSX } from "react";
import type { MoleculeDocument, Span } from "@slapgene/core";
import type { DocumentExportResponse, DocumentFormatId } from "../../../shared/ipc";
import { useDialogFocus } from "../dialog-focus";
import {
  capabilityLabels,
  EXPORT_FORMATS,
  FORMAT_LABELS,
  formatCatalogueEntry,
} from "../../../shared/format-catalogue";
import { resolveSelectionExportRange, selectionExportFormats } from "../export-selection-model";

type ExportTarget = "document" | "selection";

interface ExportDialogProps {
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onExport: (formatId: DocumentFormatId) => Promise<DocumentExportResponse | null>;
  /** The active document, when the shell can offer a selected-region export. */
  readonly documentModel?: MoleculeDocument | null;
  /** The core selection spans for the active document. */
  readonly spans?: readonly Span[];
  /** The document service's selected-region export entry point. */
  readonly onExportSelection?: (
    formatId: DocumentFormatId,
  ) => Promise<DocumentExportResponse | null>;
  /** A menu command can open the chooser already targeting the selection. */
  readonly initialTarget?: ExportTarget;
}

/**
 * Export chooser. The target format is explicit; the save dialog chooses only
 * the path. The result reports the codec's preservation contract, including
 * every omission, instead of silently dropping data.
 *
 * A single contiguous selection can be exported as its own document. The
 * dialog only decides the target and format; `export-selection-model` builds
 * and validates the sub-document and the existing export channel writes it.
 */
function activeFormatFor(
  formats: readonly DocumentFormatId[],
  formatId: DocumentFormatId,
): DocumentFormatId {
  return formats.includes(formatId) ? formatId : (formats[0] ?? formatId);
}

function selectionAvailableFor(
  rangeResult: ReturnType<typeof resolveSelectionExportRange>,
  onExportSelection: ExportDialogProps["onExportSelection"],
): boolean {
  return rangeResult.ok && onExportSelection !== undefined;
}

/** A report when the selection export cannot run, or null when it can. */
function selectionExportFailure(
  rangeResult: ReturnType<typeof resolveSelectionExportRange>,
  onExportSelection: ExportDialogProps["onExportSelection"],
): DocumentExportResponse | null {
  if (!rangeResult.ok) {
    return {
      ok: false,
      code: "export-failed",
      message: `${rangeResult.code}: ${rangeResult.message}`,
      diagnostics: rangeResult.diagnostics,
    };
  }
  if (onExportSelection !== undefined) return null;
  return {
    ok: false,
    code: "export-failed",
    message: "Selection export is not connected to the document service in this build",
    diagnostics: [],
  };
}

/** The dialog title: the target, and for a selection the molecule it carries. */
function exportTitle(target: ExportTarget, documentModel: MoleculeDocument | null): string {
  if (target !== "selection") return "Export Document";
  if (documentModel?.molecule === "protein") return "Export Selected Protein";
  if (documentModel?.molecule === "rna") return "Export Selected RNA";
  return "Export Selected DNA";
}

function formatsFor(
  target: ExportTarget,
  documentModel: MoleculeDocument | null,
): readonly DocumentFormatId[] {
  return target === "selection" ? selectionExportFormats(documentModel) : EXPORT_FORMATS;
}

/** The format to switch to when it is absent from the next target's list. */
function fallbackFormat(
  next: ExportTarget,
  current: DocumentFormatId,
  documentModel: MoleculeDocument | null,
): DocumentFormatId | null {
  const formats = formatsFor(next, documentModel);
  return formats.includes(current) ? null : (formats[0] ?? null);
}

function disabledExport(busy: boolean, target: ExportTarget, rangeOk: boolean): boolean {
  return busy || (target === "selection" && !rangeOk);
}

function ReportDiagnostics({
  report,
}: {
  readonly report: Extract<DocumentExportResponse, { readonly ok: false }>;
}): JSX.Element {
  return (
    <>
      <p className="modal__error" role="alert">
        {report.message}
      </p>
      {report.diagnostics.length > 0 && (
        <ul className="modal__list" data-testid="export-diagnostics">
          {report.diagnostics.map((diagnostic) => (
            <li key={`${diagnostic.code}-${diagnostic.path}`}>
              <span className="modal__diag">
                {diagnostic.code}: {diagnostic.message}
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function OmittedText({
  omissions,
}: {
  readonly omissions: readonly { readonly feature: string; readonly reason: string }[];
}): string {
  if (omissions.length === 0) return "nothing";
  return omissions.map((omission) => `${omission.feature} (${omission.reason})`).join("; ");
}

function SuccessReport({
  report,
}: {
  readonly report: Extract<DocumentExportResponse, { readonly ok: true }>;
}): JSX.Element {
  return (
    <div className="modal__report" data-testid="export-report">
      <p className="modal__success">
        Exported {FORMAT_LABELS[report.formatId]} at revision {report.revision}.
      </p>
      <p>Preserved: {report.capabilities.preserves.join(", ") || "nothing"}</p>
      <p>Omitted: {OmittedText({ omissions: report.capabilities.omissions })}</p>
    </div>
  );
}

function SelectionNotes({
  target,
  rangeResult,
}: {
  readonly target: ExportTarget;
  readonly rangeResult: ReturnType<typeof resolveSelectionExportRange>;
}): JSX.Element {
  return (
    <>
      {target === "selection" && rangeResult.ok && (
        <p className="modal__hint" data-testid="export-selection-summary">
          Bases {rangeResult.start + 1}-{rangeResult.end} (1-based inclusive),{" "}
          {rangeResult.end - rangeResult.start} residues. Features wholly inside are kept and
          rebased; a single-segment feature at a boundary is clipped; a joined feature that crosses
          a boundary is dropped. A primer is kept when its binding sequence is found in the
          fragment; a translation whose source crosses the boundary is dropped.
        </p>
      )}
      {!rangeResult.ok && rangeResult.code !== "export-selection.no-document" && (
        <p className="modal__hint" data-testid="export-selection-unavailable">
          {rangeResult.message}
        </p>
      )}
    </>
  );
}

function ExportReport({
  report,
}: {
  readonly report: DocumentExportResponse | null;
}): JSX.Element | null {
  if (report === null) return null;
  if (!report.ok) return <ReportDiagnostics report={report} />;
  return <SuccessReport report={report} />;
}

export function ExportDialog({
  busy,
  onClose,
  onExport,
  documentModel = null,
  spans = [],
  onExportSelection,
  initialTarget = "document",
}: ExportDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [target, setTarget] = useState<ExportTarget>(initialTarget);
  const [formatId, setFormatId] = useState<DocumentFormatId>(
    EXPORT_FORMATS[1] ?? EXPORT_FORMATS[0]!,
  );
  const [report, setReport] = useState<DocumentExportResponse | null>(null);

  const rangeResult = resolveSelectionExportRange(documentModel, spans);
  const selectionAvailable = selectionAvailableFor(rangeResult, onExportSelection);
  const formats = formatsFor(target, documentModel);
  const activeFormat = activeFormatFor(formats, formatId);
  const selected = formatCatalogueEntry(activeFormat);
  const preserved = capabilityLabels(selected.preserves);
  const omitted = capabilityLabels(selected.omissions);

  const title = exportTitle(target, documentModel);

  const handleTargetChange = (next: ExportTarget): void => {
    setTarget(next);
    const fallback = fallbackFormat(next, formatId, documentModel);
    if (fallback !== null) setFormatId(fallback);
  };

  const handleExport = async (): Promise<void> => {
    if (target === "selection") {
      const failure = selectionExportFailure(rangeResult, onExportSelection);
      if (failure !== null) {
        setReport(failure);
        return;
      }
      const exporter = onExportSelection;
      if (exporter === undefined) return;
      setReport(await exporter(activeFormat));
      return;
    }
    setReport(await onExport(activeFormat));
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-dialog-title"
      >
        <header className="modal__header">
          <h2 id="export-dialog-title">{title}</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          <label className="modal__field">
            <span>Range</span>
            <select
              value={target}
              disabled={busy}
              onChange={(event) => {
                handleTargetChange(event.target.value as ExportTarget);
              }}
              data-testid="export-target"
            >
              <option value="document">Whole document</option>
              <option value="selection" disabled={!selectionAvailable}>
                Selection only
              </option>
            </select>
          </label>
          <SelectionNotes target={target} rangeResult={rangeResult} />
          <label className="modal__field">
            <span>Target format</span>
            <select
              value={activeFormat}
              disabled={busy}
              onChange={(event) => {
                setFormatId(event.target.value as DocumentFormatId);
              }}
            >
              {formats.map((format) => (
                <option key={format} value={format}>
                  {FORMAT_LABELS[format]}
                </option>
              ))}
            </select>
          </label>
          <p className="modal__hint">
            The save dialog chooses the path. The extension must match the selected format.
          </p>
          <p className="modal__hint" data-testid="export-format-capabilities">
            Preserves: {preserved.join(", ") || "nothing"}. Omitted:{" "}
            {omitted.join(", ") || "nothing"}.
          </p>
          <ExportReport report={report} />
        </div>
        <div className="modal__footer">
          <button type="button" className="link-button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={disabledExport(busy, target, rangeResult.ok)}
            onClick={() => {
              void handleExport();
            }}
          >
            Export
          </button>
        </div>
      </section>
    </div>
  );
}
