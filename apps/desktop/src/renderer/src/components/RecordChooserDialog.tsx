import { useState, type JSX } from "react";

import type { RecordInspectionSuccess } from "../../../shared/ipc";
import { useDialogFocus } from "../dialog-focus";

interface RecordChooserDialogProps {
  readonly inspection: RecordInspectionSuccess;
  readonly busy: boolean;
  /** Open the ticked record positions; the store closes the dialog. */
  readonly onOpen: (indices: readonly number[]) => void;
  readonly onClose: () => void;
}

function formatLength(length: number): string {
  return `${String(length)} ${length === 1 ? "residue" : "residues"}`;
}

/**
 * The record list for a file that holds several molecules.
 *
 * File ▸ Open inspects the chosen file in the main process and hands this
 * dialog the record summaries. Nothing is opened until the user confirms:
 * every parsed record starts ticked, a record the reader refused is shown with
 * its own reason and cannot be ticked, and opening N records produces N tabs
 * with the first ticked record selected.
 */
export function RecordChooserDialog({
  inspection,
  busy,
  onOpen,
  onClose,
}: RecordChooserDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const openable = inspection.records.map((record) => record.index);
  const [selected, setSelected] = useState<ReadonlySet<number>>(() => new Set(openable));

  const toggle = (index: number): void => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const chosen = openable.filter((index) => selected.has(index));
  const fileError = inspection.diagnostics.some((entry) => entry.severity === "error");

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="record-chooser-title"
        aria-describedby="record-chooser-message"
        data-testid="record-chooser"
      >
        <header className="modal__header">
          <h2 id="record-chooser-title">Open records</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          <p className="modal__hint" id="record-chooser-message">
            {inspection.fileName} holds {String(inspection.records.length)} readable
            {inspection.records.length === 1 ? " record" : " records"}
            {inspection.failures.length === 0
              ? "."
              : ` and ${String(inspection.failures.length)} record(s) the reader refused.`}{" "}
            Each ticked record opens in its own tab; saving one writes a single-record file, so the
            other records in the source are never overwritten.
          </p>

          {fileError && (
            <p className="modal__error" role="alert" data-testid="record-chooser-file-error">
              {inspection.diagnostics.find((entry) => entry.severity === "error")?.message ??
                "The file reported an error; only the records that parsed can be opened."}
            </p>
          )}

          <table className="data-table" data-testid="record-chooser-table">
            <thead>
              <tr>
                <th scope="col">Open</th>
                <th scope="col">#</th>
                <th scope="col">Name</th>
                <th scope="col">Molecule</th>
                <th scope="col">Topology</th>
                <th scope="col">Length</th>
                <th scope="col">Features</th>
              </tr>
            </thead>
            <tbody>
              {inspection.records.map((record) => (
                <tr key={record.index} data-testid={`record-row-${String(record.index)}`}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Open record ${String(record.index + 1)} ${record.name}`}
                      checked={selected.has(record.index)}
                      onChange={() => {
                        toggle(record.index);
                      }}
                      data-testid={`record-checkbox-${String(record.index)}`}
                    />
                  </td>
                  <td>{String(record.index + 1)}</td>
                  <td>{record.name}</td>
                  <td>{record.molecule.toUpperCase()}</td>
                  <td>{record.topology}</td>
                  <td>{formatLength(record.length)}</td>
                  <td>{String(record.featureCount)}</td>
                </tr>
              ))}
              {inspection.failures.map((failure) => (
                <tr
                  key={`failure-${String(failure.index)}`}
                  className="record-chooser__failure"
                  data-testid={`record-failure-${String(failure.index)}`}
                >
                  <td>—</td>
                  <td>{String(failure.index + 1)}</td>
                  <td colSpan={5}>
                    <span role="alert">
                      {failure.code}: {failure.message}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="modal__row">
            <button
              type="button"
              className="primary-button"
              disabled={busy || chosen.length === 0}
              data-testid="record-chooser-open"
              onClick={() => {
                onOpen(chosen);
              }}
            >
              Open {String(chosen.length)} {chosen.length === 1 ? "record" : "records"}
            </button>
            <button
              type="button"
              className="link-button"
              disabled={busy}
              data-testid="record-chooser-cancel"
              onClick={onClose}
            >
              Cancel
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
