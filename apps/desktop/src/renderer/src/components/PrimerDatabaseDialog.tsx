/**
 * Primer database view (documented SnapGene 9 behaviour).
 *
 * The list is main-process state: the renderer receives path-free entries and
 * never sees the library file. Search and sort are the shared `DataTable`
 * mechanics; add/edit/delete and both imports write through the bridge, whose
 * refusals keep their named codes. Using a primer calls the same authority
 * command path as any other primer edit, so it is undoable.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from "react";
import type { PrimerLibraryEntry } from "../../../shared/ipc";
import type { DocumentStore } from "../document-store";
import { useDialogFocus } from "../dialog-focus";
import { DataTable, type DataTableColumn, type DataTableRow } from "./DataTable";

interface PrimerDatabaseDialogProps {
  readonly busy: boolean;
  readonly documentOpen: boolean;
  readonly onClose: () => void;
  readonly list: DocumentStore["listPrimerLibrary"];
  readonly add: DocumentStore["addLibraryPrimer"];
  readonly update: DocumentStore["updateLibraryPrimer"];
  readonly remove: DocumentStore["removeLibraryPrimer"];
  readonly importFromDocument: DocumentStore["importPrimersFromDocument"];
  readonly importCsv: DocumentStore["importPrimerLibraryCsv"];
  readonly exportCsv: DocumentStore["exportPrimerLibraryCsv"];
  readonly insertPrimer: DocumentStore["insertLibraryPrimer"];
}

interface PrimerDatabaseRow {
  readonly entry: PrimerLibraryEntry;
}

function byStrings(left: string, right: string): number {
  return left.localeCompare(right, undefined, { sensitivity: "base" });
}

function byNumbers(left: number, right: number): number {
  return left - right;
}

function isBusyDisabled(busy: boolean, working: boolean, loading: boolean): boolean {
  return busy || working || loading;
}

function fieldDisabled(disabled: boolean, refused: boolean): boolean {
  return disabled || refused;
}

function selectedActionDisabled(
  disabled: boolean,
  refused: boolean,
  selectedId: string | null,
): boolean {
  return disabled || refused || selectedId === null;
}

/** Adding applies to the draft form, so a selected row disables it (editing instead). */
function addActionDisabled(
  disabled: boolean,
  refused: boolean,
  selectedId: string | null,
): boolean {
  return disabled || refused || selectedId !== null;
}

function newActionDisabled(disabled: boolean, selectedId: string | null): boolean {
  return disabled || selectedId === null;
}

function useActionDisabled(
  disabled: boolean,
  documentOpen: boolean,
  selectedId: string | null,
): boolean {
  return disabled || !documentOpen || selectedId === null;
}

function importDisabled(disabled: boolean, documentOpen: boolean): boolean {
  return disabled || !documentOpen;
}

function selectedIdsFor(selectedId: string | null): readonly string[] {
  return selectedId === null ? [] : [selectedId];
}

function formHeading(selectedEntry: PrimerLibraryEntry | null): string {
  return selectedEntry === null ? "New primer" : `Editing ${selectedEntry.name}`;
}

function useTitle(documentOpen: boolean): string {
  return documentOpen
    ? "Add the selected library primer to the active document"
    : "Open a document first";
}

export function PrimerDatabaseDialog({
  busy,
  documentOpen,
  onClose,
  list,
  add,
  update,
  remove,
  importFromDocument,
  importCsv,
  exportCsv,
  insertPrimer,
}: PrimerDatabaseDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [entries, setEntries] = useState<readonly PrimerLibraryEntry[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refused, setRefused] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [sequence, setSequence] = useState("");
  const [notes, setNotes] = useState("");
  const [working, setWorking] = useState(false);
  // The App recreates these callbacks whenever the document store publishes.
  // Keep the current list reader in a ref so the initial load effect has a
  // stable identity and a refusal is never cleared by a second load.
  const listRef = useRef(list);
  listRef.current = list;

  const resetForm = useCallback((): void => {
    setSelectedId(null);
    setName("");
    setSequence("");
    setNotes("");
  }, []);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    const response = await listRef.current();
    setLoading(false);
    if (response === null) {
      setRefused(true);
      setError("The primer library did not respond");
      return;
    }
    if (!response.ok) {
      setRefused(true);
      setEntries([]);
      setError(`${response.code}: ${response.message}`);
      return;
    }
    setRefused(false);
    setError(null);
    setEntries(response.entries);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const select = (entry: PrimerLibraryEntry): void => {
    setSelectedId(entry.primerId);
    setName(entry.name);
    setSequence(entry.sequence);
    setNotes(entry.notes);
    setError(null);
    setNotice(null);
  };

  const rows = useMemo<readonly DataTableRow<PrimerDatabaseRow>[]>(
    () => entries.map((entry) => ({ id: entry.primerId, row: { entry } })),
    [entries],
  );

  const columns: readonly DataTableColumn<PrimerDatabaseRow>[] = [
    {
      key: "name",
      label: "Name",
      sortable: true,
      compare: (left, right) => byStrings(left.entry.name, right.entry.name),
      cell: (row) => <span data-testid="primer-database-name-cell">{row.entry.name}</span>,
    },
    {
      key: "sequence",
      label: "Sequence (5'→3')",
      sortable: true,
      compare: (left, right) => byStrings(left.entry.sequence, right.entry.sequence),
      cell: (row) => <span className="data-table__mono">{row.entry.sequence}</span>,
    },
    {
      key: "length",
      label: "Length",
      sortable: true,
      compare: (left, right) => byNumbers(left.entry.sequence.length, right.entry.sequence.length),
      cell: (row) => row.entry.sequence.length,
    },
    {
      key: "notes",
      label: "Notes",
      sortable: true,
      compare: (left, right) => byStrings(left.entry.notes, right.entry.notes),
      cell: (row) => row.entry.notes || "—",
    },
    {
      key: "added",
      label: "Added",
      sortable: true,
      compare: (left, right) => byStrings(left.entry.createdAt, right.entry.createdAt),
      cell: (row) => row.entry.createdAt,
    },
  ];

  const run = async (
    action: () => Promise<
      | { readonly ok: true }
      | { readonly ok: false; readonly code: string; readonly message: string }
      | null
    >,
    describe: () => string,
  ): Promise<boolean> => {
    setWorking(true);
    setError(null);
    setNotice(null);
    try {
      const response = await action();
      if (response === null) {
        setError("The primer library did not respond");
        return false;
      }
      if (!response.ok) {
        setError(`${response.code}: ${response.message}`);
        return false;
      }
      setNotice(describe());
      await load();
      return true;
    } finally {
      setWorking(false);
    }
  };

  const handleAdd = async (): Promise<void> => {
    const added = await run(
      () => add({ name, sequence, notes }),
      () => `${name.trim()} added to the primer library`,
    );
    if (added) resetForm();
  };

  const handleUpdate = async (): Promise<void> => {
    if (selectedId === null) return;
    await run(
      () => update({ primerId: selectedId, name, sequence, notes }),
      () => `${name.trim()} updated`,
    );
  };

  const handleRemove = async (): Promise<void> => {
    if (selectedId === null) return;
    const removed = await run(
      () => remove({ primerId: selectedId }),
      () => "Primer deleted",
    );
    if (removed) resetForm();
  };

  const selectedEntry = entries.find((entry) => entry.primerId === selectedId) ?? null;

  const handleUse = async (): Promise<void> => {
    if (selectedEntry === null) return;
    // `insertLibraryPrimer` is an async store method that writes an undoable
    // primer edit. Named for what it does, it is not mistaken for a hook.
    const result = await insertPrimer(selectedEntry);
    if (result.ok) {
      const { spanLabel, strandLabel } = result.binding;
      setNotice(
        `${selectedEntry.name} added to the active document at ${spanLabel} ` +
          `(${strandLabel}, undoable)`,
      );
      setError(null);
    } else {
      setError(`${result.code}: ${result.message}`);
      setNotice(null);
    }
  };

  const handleImportDocument = async (): Promise<void> => {
    setWorking(true);
    setError(null);
    setNotice(null);
    try {
      const imported = await importFromDocument();
      if (imported === null) {
        setError("The primer library did not respond");
        return;
      }
      if (!imported.ok) {
        setError(`${imported.code}: ${imported.message}`);
        return;
      }
      setEntries(imported.entries);
      setNotice(
        `Imported ${String(imported.added)} ${imported.added === 1 ? "primer" : "primers"} from the document (${String(imported.skipped)} already present)`,
      );
    } finally {
      setWorking(false);
    }
  };

  const handleImportCsv = async (): Promise<void> => {
    setWorking(true);
    setError(null);
    setNotice(null);
    try {
      const imported = await importCsv();
      if (imported === null) {
        setError("The primer library did not respond");
        return;
      }
      if (!imported.ok) {
        if (imported.code !== "cancelled") setError(`${imported.code}: ${imported.message}`);
        return;
      }
      setEntries(imported.entries);
      setNotice(
        `Imported ${String(imported.added)} ${imported.added === 1 ? "primer" : "primers"} from CSV (${String(imported.skipped)} already present)`,
      );
    } finally {
      setWorking(false);
    }
  };

  const handleExportCsv = async (): Promise<void> => {
    setWorking(true);
    setError(null);
    setNotice(null);
    try {
      const exported = await exportCsv();
      if (exported === null) {
        setError("The primer library did not respond");
        return;
      }
      if (!exported.ok) {
        if (exported.code !== "cancelled") setError(`${exported.code}: ${exported.message}`);
        return;
      }
      setNotice(`Exported ${String(exported.entryCount)} primers to ${exported.fileName}`);
    } finally {
      setWorking(false);
    }
  };

  const disabled = isBusyDisabled(busy, working, loading);

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal modal--wide primer-database"
        role="dialog"
        aria-modal="true"
        aria-labelledby="primer-database-title"
        data-testid="primer-database"
        data-refused={refused ? "true" : "false"}
      >
        <header className="modal__header">
          <h2 id="primer-database-title">Primer Database</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          <p className="modal__hint">
            The database is a versioned primer library stored in this application's user data. Names
            are unique; sequences must be uppercase IUPAC DNA. Using a primer in the document is an
            undoable core command.
          </p>
          {error !== null && (
            <p className="modal__error" role="alert" data-testid="primer-database-error">
              {error}
            </p>
          )}
          {notice !== null && (
            <p className="modal__success" role="status" data-testid="primer-database-notice">
              {notice}
            </p>
          )}
          <div className="primer-database__layout">
            <div className="primer-database__list">
              <DataTable<PrimerDatabaseRow>
                label="primers"
                testId="primer-database-table"
                rowTestId="primer-database-row"
                columns={columns}
                rows={rows}
                rowLabel={(row) => row.entry.name}
                filterText={(row) => `${row.entry.name} ${row.entry.sequence} ${row.entry.notes}`}
                emptyTitle="The primer library is empty"
                emptyHint="Add a primer here, import the active document's primers, or import a primer CSV."
                selectedIds={selectedIdsFor(selectedId)}
                activeId={selectedId}
                onSelect={(_ids, activeId) => {
                  const entry = entries.find((candidate) => candidate.primerId === activeId);
                  if (entry === undefined) resetForm();
                  else select(entry);
                }}
              />
            </div>
            <div className="primer-database__form" role="group" aria-label="Primer details">
              <h3 className="primer-database__heading">{formHeading(selectedEntry)}</h3>
              <label className="modal__field">
                <span>Name</span>
                <input
                  data-testid="primer-database-name"
                  value={name}
                  disabled={fieldDisabled(disabled, refused)}
                  onChange={(event) => {
                    setName(event.target.value);
                  }}
                />
              </label>
              <label className="modal__field">
                <span>Sequence (5'→3')</span>
                <input
                  data-testid="primer-database-sequence"
                  className="data-table__mono"
                  value={sequence}
                  disabled={fieldDisabled(disabled, refused)}
                  onChange={(event) => {
                    setSequence(event.target.value);
                  }}
                />
              </label>
              <label className="modal__field">
                <span>Notes</span>
                <textarea
                  data-testid="primer-database-notes"
                  value={notes}
                  rows={4}
                  disabled={fieldDisabled(disabled, refused)}
                  onChange={(event) => {
                    setNotes(event.target.value);
                  }}
                />
              </label>
              <div className="primer-database__actions">
                <button
                  type="button"
                  className="primary-button"
                  disabled={addActionDisabled(disabled, refused, selectedId)}
                  onClick={() => {
                    void handleAdd();
                  }}
                >
                  Add primer
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={selectedActionDisabled(disabled, refused, selectedId)}
                  onClick={() => {
                    void handleUpdate();
                  }}
                >
                  Save changes
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={selectedActionDisabled(disabled, refused, selectedId)}
                  onClick={() => {
                    void handleRemove();
                  }}
                >
                  Delete primer
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={newActionDisabled(disabled, selectedId)}
                  onClick={() => {
                    resetForm();
                  }}
                >
                  New primer
                </button>
              </div>
            </div>
          </div>
        </div>
        <div className="modal__footer">
          <div className="primer-database__footer-left">
            <button
              type="button"
              className="secondary-button"
              disabled={useActionDisabled(disabled, documentOpen, selectedId)}
              title={useTitle(documentOpen)}
              onClick={() => {
                void handleUse();
              }}
            >
              Use in document
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={importDisabled(disabled, documentOpen)}
              onClick={() => {
                void handleImportDocument();
              }}
            >
              Import from document
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={disabled}
              onClick={() => {
                void handleImportCsv();
              }}
            >
              Import CSV…
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={fieldDisabled(disabled, refused)}
              onClick={() => {
                void handleExportCsv();
              }}
            >
              Export CSV…
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
