import { useEffect, useMemo, useRef, useState, type JSX, type RefObject } from "react";
import type { GelLane, MoleculeDocument } from "@slapgene/core";
import type { CreateGelDocumentPayload } from "../../../shared/ipc";
import { useDialogFocus } from "../dialog-focus";
import {
  DEFAULT_GEL_FILE_NAME,
  GEL_LADDER_CHOICES,
  gelFileName,
  gelLaneSource,
  moveGelSequence,
  type GelLaneMove,
} from "../gel-model";

interface GelCreateDialogProps {
  readonly documents: readonly MoleculeDocument[];
  readonly onCreate: (payload: CreateGelDocumentPayload) => Promise<string | null>;
  /**
   * Opens the sequence-file picker; a chosen file joins the open documents.
   * Absent in a build that has not wired the shell's open channel, so the menu
   * item states that refusal instead of inventing a second picker.
   */
  /** Opens a file and resolves the opened document id, when one opened. */
  readonly onChooseFiles?: () => Promise<string | null> | string | null;
  /**
   * A dialog stacked above this one (the record chooser for a multi-record
   * file) owns focus; this dialog keeps its state but yields focus and
   * pointer events until the chooser closes.
   */
  readonly suspended?: boolean;
  readonly onClose: () => void;
}

const DEFAULT_LADDER = GEL_LADDER_CHOICES[0]?.name ?? "1 kb DNA Ladder";
const DEFAULT_AGAROSE = 1.0;

function markerLane(ladderName: string): GelLane {
  return {
    id: "lane-marker",
    kind: "marker",
    label: ladderName,
    source: null,
    mode: "uncut",
    enzymes: [],
  };
}

function sampleLane(document: MoleculeDocument, index: number): GelLane {
  return {
    id: `lane-sample-${String(index + 1)}`,
    kind: "sample",
    label: document.name,
    // The lane keeps its own source snapshot, primers included, so a PCR lane
    // stays usable after the source tab closes. `gelLaneSource` is the one
    // snapshot rule the gel tab's lane sources also use.
    source: gelLaneSource(document),
    mode: "uncut",
    enzymes: [],
  };
}

function formatBasePairs(count: number): string {
  return `${count.toLocaleString("en-US")} bp`;
}

/** Open sequence files and append the first opened id, when one came back. */
function chooseFilesThen(
  onChooseFiles: NonNullable<GelCreateDialogProps["onChooseFiles"]>,
  onOpened: (documentId: string) => void,
): void {
  void Promise.resolve(onChooseFiles()).then((openedId) => {
    if (openedId === null || openedId === undefined) return;
    onOpened(openedId);
  });
}

function removeLabel(selectedDocument: MoleculeDocument | null): string {
  return selectedDocument === null
    ? "Remove the selected sequence"
    : `Remove ${selectedDocument.name}`;
}

function GelChooser({
  chooserRef,
  chooserOpen,
  openListOpen,
  onToggleChooser,
  onToggleOpenList,
  onChooseFiles,
  available,
  onAdd,
  onOpenedId,
}: {
  readonly chooserRef: RefObject<HTMLDivElement>;
  readonly chooserOpen: boolean;
  readonly openListOpen: boolean;
  readonly onToggleChooser: () => void;
  readonly onToggleOpenList: () => void;
  readonly onChooseFiles: GelCreateDialogProps["onChooseFiles"];
  readonly available: readonly MoleculeDocument[];
  readonly onAdd: (document: MoleculeDocument) => void;
  readonly onOpenedId: (documentId: string) => void;
}): JSX.Element {
  const filesUnavailable = onChooseFiles === undefined;
  return (
    <div className="gel-create__chooser" ref={chooserRef}>
      <button
        type="button"
        className="link-button gel-create__choose"
        aria-haspopup="menu"
        aria-expanded={chooserOpen}
        onClick={onToggleChooser}
        data-testid="gel-create-choose"
      >
        Choose DNA Sequences ▾
      </button>
      {chooserOpen && (
        <div className="gel-create__menu" role="menu" aria-label="Choose DNA sequences">
          <button
            type="button"
            role="menuitem"
            className="gel-create__menu-item"
            disabled={filesUnavailable}
            title={
              filesUnavailable
                ? "Opening sequence files from this dialog is not connected in this build"
                : undefined
            }
            data-testid="gel-create-choose-files"
            onClick={() => {
              if (onChooseFiles === undefined) return;
              onToggleChooser();
              chooseFilesThen(onChooseFiles, onOpenedId);
            }}
          >
            Choose Sequence Files…
          </button>
          <button
            type="button"
            role="menuitem"
            className="gel-create__menu-item"
            aria-expanded={openListOpen}
            onClick={onToggleOpenList}
            data-testid="gel-create-choose-open"
          >
            Choose Open Sequences…
          </button>
          {openListOpen && (
            <div role="group" aria-label="Open DNA sequences">
              {available.length === 0 ? (
                <p className="gel-create__menu-empty">
                  All open DNA sequences are already on the gel.
                </p>
              ) : (
                available.map((document) => (
                  <button
                    key={document.documentId}
                    type="button"
                    role="menuitem"
                    className="gel-create__menu-item"
                    data-testid="gel-create-open-document"
                    data-document-id={document.documentId}
                    onClick={() => {
                      onAdd(document);
                    }}
                  >
                    {document.name} ({formatBasePairs(document.residues.length)})
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function GelLaneRows({
  selected,
  selectedId,
  onSelect,
}: {
  readonly selected: readonly MoleculeDocument[];
  readonly selectedId: string | null;
  readonly onSelect: (documentId: string) => void;
}): JSX.Element {
  return (
    <ul className="gel-create__rows" aria-label="Sequences on the gel">
      {selected.map((document) => {
        const isSelected = document.documentId === selectedId;
        return (
          <li key={document.documentId}>
            <button
              type="button"
              className="gel-create__row"
              aria-pressed={isSelected}
              data-testid="gel-create-lane"
              data-document-id={document.documentId}
              onClick={() => {
                onSelect(document.documentId);
              }}
            >
              <span className="gel-create__row-name">{document.name}</span>
              <span className="gel-create__row-bp">
                {formatBasePairs(document.residues.length)}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Append a document id once; already-chosen ids keep their position. */
function withDocumentId(current: readonly string[], documentId: string): readonly string[] {
  return current.includes(documentId) ? current : [...current, documentId];
}

function canSubmit(busy: boolean, selectedCount: number): boolean {
  return !busy && selectedCount > 0;
}

function moveDisabledToStart(index: number): boolean {
  return index <= 0;
}

function moveDisabledToEnd(index: number, count: number): boolean {
  return index < 0 || index >= count - 1;
}

/**
 * Create a gel analysis document from open DNA documents.
 *
 * The dialog owns only membership and order; the lane mode, enzymes and gel
 * settings are edited in the created tab. Each sample lane snapshots its source
 * sequence, so the gel stays self-contained after the molecule tabs close.
 */
export function GelCreateDialog({
  documents,
  onCreate,
  onChooseFiles,
  suspended = false,
  onClose,
}: GelCreateDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose, { active: !suspended });
  const chooserRef = useRef<HTMLDivElement>(null);
  const [fileName, setFileName] = useState(DEFAULT_GEL_FILE_NAME);
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [chooserOpen, setChooserOpen] = useState(false);
  const [openListOpen, setOpenListOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const candidates = useMemo(
    () => documents.filter((document) => document.molecule === "dna"),
    [documents],
  );
  const selected = useMemo(
    () =>
      selectedIds
        .map((id) => candidates.find((document) => document.documentId === id) ?? null)
        .filter((document): document is MoleculeDocument => document !== null),
    [candidates, selectedIds],
  );
  const available = candidates.filter((document) => !selectedIds.includes(document.documentId));
  const selectedDocument = selected.find((document) => document.documentId === selectedId) ?? null;
  const selectedIndex = selectedId === null ? -1 : selectedIds.indexOf(selectedId);
  const totalBasePairs = selected.reduce((sum, document) => sum + document.residues.length, 0);

  useEffect(() => {
    if (!chooserOpen) return undefined;
    const closeChooser = (event: PointerEvent): void => {
      if (event.target instanceof Node && chooserRef.current?.contains(event.target) === true) {
        return;
      }
      setChooserOpen(false);
      setOpenListOpen(false);
    };
    document.addEventListener("pointerdown", closeChooser);
    return () => {
      document.removeEventListener("pointerdown", closeChooser);
    };
  }, [chooserOpen]);

  const addDocument = (document: MoleculeDocument): void => {
    setSelectedIds((current) => withDocumentId(current, document.documentId));
    setSelectedId(document.documentId);
  };

  const removeSelected = (): void => {
    if (selectedId === null) return;
    const index = selectedIds.indexOf(selectedId);
    const next = selectedIds.filter((id) => id !== selectedId);
    setSelectedIds(next);
    setSelectedId(next[Math.min(index, next.length - 1)] ?? null);
  };

  const move = (direction: GelLaneMove): void => {
    const result = moveGelSequence(selectedIds, selectedId, direction);
    if (!result.changed) return;
    setSelectedIds(result.ids);
  };

  const submit = async (): Promise<void> => {
    if (!canSubmit(busy, selected.length)) return;
    setBusy(true);
    setError(null);
    const payload: CreateGelDocumentPayload = {
      name: gelFileName(fileName),
      lanes: [
        markerLane(DEFAULT_LADDER),
        ...selected.map((document, index) => sampleLane(document, index)),
      ],
      markerLadderId: DEFAULT_LADDER,
      agarosePercent: DEFAULT_AGAROSE,
      buffer: "TBE",
    };
    const message = await onCreate(payload);
    setBusy(false);
    setError(message);
  };

  // One label per arrow, named after the row it moves so the control is
  // identifiable without relying on the icon glyph alone.
  const movedName = selectedDocument?.name ?? "the selected sequence";
  const moves: readonly {
    readonly testId: string;
    readonly direction: GelLaneMove;
    readonly glyph: string;
    readonly label: string;
    readonly disabled: boolean;
  }[] = [
    {
      testId: "gel-create-move-first",
      direction: "first",
      glyph: "⇤",
      label: `Move ${movedName} to the top`,
      disabled: moveDisabledToStart(selectedIndex),
    },
    {
      testId: "gel-create-move-up",
      direction: "left",
      glyph: "↑",
      label: `Move ${movedName} up one`,
      disabled: moveDisabledToStart(selectedIndex),
    },
    {
      testId: "gel-create-move-down",
      direction: "right",
      glyph: "↓",
      label: `Move ${movedName} down one`,
      disabled: moveDisabledToEnd(selectedIndex, selectedIds.length),
    },
    {
      testId: "gel-create-move-last",
      direction: "last",
      glyph: "⇥",
      label: `Move ${movedName} to the bottom`,
      disabled: moveDisabledToEnd(selectedIndex, selectedIds.length),
    },
  ];

  return (
    <div className="modal-backdrop" role="presentation" hidden={suspended}>
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal gel-create"
        role="dialog"
        aria-modal="true"
        aria-labelledby="gel-create-title"
        data-testid="gel-create-dialog"
      >
        <header className="modal__header">
          <h2 id="gel-create-title">Simulate Agarose Gel</h2>
        </header>
        <div className="modal__body">
          <p className="modal__hint">Create an agarose gel with the following sequences:</p>

          <div className="gel-create__choose-row">
            <GelChooser
              chooserRef={chooserRef}
              chooserOpen={chooserOpen}
              openListOpen={openListOpen}
              onToggleChooser={() => {
                setChooserOpen((current) => !current);
                setOpenListOpen(false);
              }}
              onToggleOpenList={() => {
                setOpenListOpen((current) => !current);
              }}
              onChooseFiles={onChooseFiles}
              available={available}
              onAdd={(document) => {
                // The list stays open so several open documents can be added in
                // one pass, which is how the pre-refactor dialog behaved.
                addDocument(document);
              }}
              onOpenedId={(documentId) => {
                setSelectedIds((current) => withDocumentId(current, documentId));
                setSelectedId(documentId);
                setChooserOpen(false);
                setOpenListOpen(false);
              }}
            />
          </div>

          <div className="gel-create__list-header">
            <span className="gel-create__list-label">DNA sequences</span>
            <span className="gel-create__total" data-testid="gel-create-total">
              {formatBasePairs(totalBasePairs)}
            </span>
          </div>
          {selected.length === 0 ? (
            <p className="modal__hint" data-testid="gel-create-empty">
              No sequences chosen yet. Use Choose DNA Sequences.
            </p>
          ) : (
            <GelLaneRows selected={selected} selectedId={selectedId} onSelect={setSelectedId} />
          )}

          <div className="gel-create__tools">
            <button
              type="button"
              className="link-button"
              disabled={selectedDocument === null}
              aria-label={removeLabel(selectedDocument)}
              onClick={removeSelected}
              data-testid="gel-create-remove"
            >
              Remove
            </button>
            <div className="gel-create__move" role="group" aria-label="Move selected sequence">
              <span className="gel-create__move-label">Move:</span>
              {moves.map((moveButton) => (
                <button
                  key={moveButton.testId}
                  type="button"
                  className="link-button gel-create__arrow"
                  aria-label={moveButton.label}
                  disabled={moveButton.disabled}
                  onClick={() => {
                    move(moveButton.direction);
                  }}
                  data-testid={moveButton.testId}
                >
                  {moveButton.glyph}
                </button>
              ))}
            </div>
          </div>

          {error !== null && (
            <p className="modal__error" role="alert" data-testid="gel-create-error">
              {error}
            </p>
          )}
        </div>
        <div className="modal__footer gel-create__footer">
          <label className="gel-create__filename">
            <span>File Name:</span>
            <input
              value={fileName}
              onChange={(event) => {
                setFileName(event.target.value);
              }}
              data-testid="gel-create-name"
            />
          </label>
          <div className="gel-create__footer-actions">
            <button type="button" className="link-button" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="primary-button"
              disabled={busy || selected.length === 0}
              onClick={() => {
                void submit();
              }}
              data-testid="gel-create-submit"
            >
              OK
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
