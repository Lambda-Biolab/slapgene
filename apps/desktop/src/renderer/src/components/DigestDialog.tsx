import { useEffect, useMemo, useState, type JSX } from "react";
import type { MoleculeDocument } from "@slapgene/core";

import type { CreateDocumentPayload, DocumentCreateResponse } from "../../../shared/ipc";
import { useDialogFocus } from "../dialog-focus";
import {
  buildFragmentProduct,
  computeDigest,
  enzymeScienceEngine,
  methylationSources,
  selectedEnzymeDefinitions,
  type DigestFragmentRow,
  type DigestOutcome,
} from "../enzyme-model";
import { DataTable, type DataTableColumn } from "./DataTable";
import { WizardNotice } from "./wizard/WizardNotice";
import { WizardShell } from "./wizard/WizardShell";
import { sortByNumbers, sortByStrings } from "../tables";
import "./sequence-tool-dialog.css";

interface DigestDialogProps {
  readonly document: MoleculeDocument | null;
  readonly enzymeNames: readonly string[];
  readonly busy: boolean;
  readonly onCreate: (payload: CreateDocumentPayload) => Promise<DocumentCreateResponse | null>;
  readonly onClose: () => void;
}

/** The selected fragment row, when the digest answered with rows. */
function selectedDigestRow(
  outcome: DigestOutcome | null,
  selectedId: string | null,
): DigestFragmentRow | undefined {
  if (outcome === null || !outcome.ok) return undefined;
  return outcome.rows.find((row) => row.id === selectedId);
}

/** The declared methylation sources, or none before a document opens. */
function documentMethylationSources(document: MoleculeDocument | null): readonly string[] {
  if (document === null) return [];
  return methylationSources(document);
}

/** True when a chosen fragment produced a creatable proposal. */
function canCreate(
  busy: boolean,
  proposal: ReturnType<typeof buildFragmentProduct> | null,
): boolean {
  return !busy && proposal !== null && proposal.ok;
}

/** The create failure text, or null when the document was created. */
async function submitFragment(
  proposal: ReturnType<typeof buildFragmentProduct> | null,
  onCreate: (payload: CreateDocumentPayload) => Promise<DocumentCreateResponse | null>,
): Promise<string | null> {
  if (proposal === null) return "Select one fragment before creating a document";
  if (!proposal.ok) return `${proposal.code}: ${proposal.message}`;
  const response = await onCreate(proposal.payload);
  if (response === null) return "The document service did not respond";
  if (response.ok) return null;
  return `${response.code}: ${response.message}`;
}

/** The ready digest: the document line, the outcome and the create panel. */
function DigestReadyPanel({
  document,
  enzymeNames,
  sources,
  outcome,
  columns,
  selectedId,
  selectedRow,
  proposal,
  onSelect,
}: {
  readonly document: MoleculeDocument;
  readonly enzymeNames: readonly string[];
  readonly sources: readonly string[];
  readonly outcome: DigestOutcome | null;
  readonly columns: readonly DataTableColumn<DigestFragmentRow>[];
  readonly selectedId: string | null;
  readonly selectedRow: DigestFragmentRow | undefined;
  readonly proposal: ReturnType<typeof buildFragmentProduct> | null;
  readonly onSelect: (ids: readonly string[], activeId: string | null) => void;
}): JSX.Element {
  return (
    <>
      <p className="modal__hint" data-testid="digest-document">
        {document.name}, {document.residues.length.toLocaleString("en-US")} bp,{" "}
        {document.molecule.toUpperCase()}, {document.topology} · enzymes: {enzymeNames.join(" + ")}
      </p>
      <p className="modal__hint" data-testid="digest-methylation">
        {sources.length === 0
          ? "No Dam/Dcm/EcoKI methylation is declared on this document."
          : `${sources.join("/")} methylation is declared; blocked cuts are refused rather than digested through.`}
      </p>
      <DigestOutcomeLines document={document} outcome={outcome} />
      {outcome !== null && outcome.ok && (
        <>
          <DataTable<DigestFragmentRow>
            label="Digest fragments"
            testId="digest-fragment-table"
            columns={columns}
            rows={outcome.rows.map((row) => ({ id: row.id, row }))}
            rowLabel={(row) => `fragment ${String(row.index)}, ${row.rangeLabel}`}
            filterText={(row) =>
              `${String(row.index)} ${row.rangeLabel} ${String(row.length)} ${row.leftEndLabel} ${row.rightEndLabel} ${row.residues}`
            }
            emptyTitle="No fragments"
            emptyHint="cloning-digest returned no fragment for this enzyme selection."
            selectedIds={selectedId === null ? [] : [selectedId]}
            activeId={selectedId}
            onSelect={onSelect}
          />
          <CreatePanel selectedRow={selectedRow} proposal={proposal} />
        </>
      )}
    </>
  );
}

/** The digest's running, refused and failed-summary lines. */
function DigestOutcomeLines({
  document,
  outcome,
}: {
  readonly document: MoleculeDocument;
  readonly outcome: DigestOutcome | null;
}): JSX.Element {
  if (outcome === null) {
    return (
      <p className="modal__hint" aria-live="polite" data-testid="digest-summary">
        Digesting {document.name}…
      </p>
    );
  }
  if (!outcome.ok) {
    return (
      <WizardNotice
        kind="alert"
        testId="digest-error"
        code={outcome.code}
        codeTestId="digest-error-code"
      >
        {outcome.message}
      </WizardNotice>
    );
  }
  return (
    <WizardNotice kind="notice" testId="digest-summary">
      {String(outcome.rows.length)} fragment
      {outcome.rows.length === 1 ? "" : "s"} from the {outcome.topology} document. Boundaries,
      lengths and end chemistry come from cloning-digest.
    </WizardNotice>
  );
}

/** The hint or the refusal for the selected fragment's create proposal. */
function CreatePanel({
  selectedRow,
  proposal,
}: {
  readonly selectedRow: DigestFragmentRow | undefined;
  readonly proposal: ReturnType<typeof buildFragmentProduct> | null;
}): JSX.Element {
  if (selectedRow === undefined) {
    return (
      <div data-testid="digest-create-panel">
        <p className="modal__hint" data-testid="digest-create-hint">
          Select one fragment row to create it as a new linear DNA document. The source document is
          left unchanged.
        </p>
      </div>
    );
  }
  if (proposal !== null && !proposal.ok) {
    return (
      <div data-testid="digest-create-panel">
        <WizardNotice
          kind="alert"
          testId="digest-fragment-refusal"
          code={proposal.code}
          codeTestId="digest-fragment-refusal-code"
        >
          {proposal.message}
        </WizardNotice>
      </div>
    );
  }
  return (
    <div data-testid="digest-create-panel">
      <p className="modal__hint" data-testid="digest-create-hint">
        New document: {proposal?.ok === true ? proposal.name : ""} ·{" "}
        {selectedRow.length.toLocaleString("en-US")} bp, linear DNA. The source document is left
        unchanged.
      </p>
    </div>
  );
}

/**
 * Digest into fragments with the session's selected enzymes.
 *
 * `cloning-digest` supplies every boundary, length, residue and end chemistry.
 * The dialog only maps them to 1-based rows and hands one selected fragment to
 * the document factory. A zero-length fragment is refused by name before the
 * create channel sees it, and the source document is never modified.
 */
export function DigestDialog({
  document,
  enzymeNames,
  busy,
  onCreate,
  onClose,
}: DigestDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [outcome, setOutcome] = useState<DigestOutcome | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);

  useEffect(() => {
    if (document === null || enzymeNames.length === 0) {
      setOutcome(null);
      return undefined;
    }
    let cancelled = false;
    void computeDigest(
      enzymeScienceEngine(),
      document,
      selectedEnzymeDefinitions(enzymeNames),
    ).then((result) => {
      if (!cancelled) setOutcome(result);
    });
    return () => {
      cancelled = true;
    };
  }, [document, enzymeNames]);

  useEffect(() => {
    setSelectedId(null);
    setCreateError(null);
  }, [outcome]);

  const selectedRow = selectedDigestRow(outcome, selectedId);
  const proposal = useMemo(
    () =>
      document !== null && selectedRow !== undefined
        ? buildFragmentProduct(document, selectedRow, enzymeNames)
        : null,
    [document, enzymeNames, selectedRow],
  );
  const sources = documentMethylationSources(document);

  const columns: readonly DataTableColumn<DigestFragmentRow>[] = [
    {
      key: "index",
      label: "Fragment",
      sortable: true,
      compare: (left, right) => sortByNumbers(left.index, right.index, "ascending"),
      cell: (row) => <span data-testid="digest-fragment-index">{row.index}</span>,
    },
    {
      key: "start",
      label: "Start (1-based)",
      sortable: true,
      compare: (left, right) => sortByNumbers(left.startPosition, right.startPosition, "ascending"),
      cell: (row) => <span data-testid="digest-fragment-start">{row.startPosition}</span>,
    },
    {
      key: "end",
      label: "End (1-based)",
      sortable: true,
      compare: (left, right) => sortByNumbers(left.endPosition, right.endPosition, "ascending"),
      cell: (row) => (
        <span data-testid="digest-fragment-end">
          {row.endPosition}
          {row.wrapped && <span className="data-table__cell-hint">wraps origin</span>}
        </span>
      ),
    },
    {
      key: "length",
      label: "Length (bp)",
      sortable: true,
      compare: (left, right) => sortByNumbers(left.length, right.length, "ascending"),
      cell: (row) => (
        <span data-testid="digest-fragment-length">{row.length.toLocaleString("en-US")}</span>
      ),
    },
    {
      key: "residues",
      label: "Residues",
      cell: (row) => (
        <span className="data-table__mono" data-testid="digest-fragment-residues">
          {row.residues}
        </span>
      ),
    },
    {
      key: "leftEnd",
      label: "Left end",
      sortable: true,
      compare: (left, right) => sortByStrings(left.leftEndLabel, right.leftEndLabel, "ascending"),
      cell: (row) => (
        <span className="data-table__mono" data-testid="digest-fragment-left-end">
          {row.leftEndLabel}
        </span>
      ),
    },
    {
      key: "rightEnd",
      label: "Right end",
      sortable: true,
      compare: (left, right) => sortByStrings(left.rightEndLabel, right.rightEndLabel, "ascending"),
      cell: (row) => (
        <span className="data-table__mono" data-testid="digest-fragment-right-end">
          {row.rightEndLabel}
        </span>
      ),
    },
  ];

  const submit = async (): Promise<void> => {
    setCreateError(null);
    const failure = await submitFragment(proposal, onCreate);
    if (failure !== null) {
      setCreateError(failure);
      return;
    }
    onClose();
  };

  return (
    <WizardShell
      dialogRef={dialogRef}
      title="Digest into Fragments"
      titleId="digest-dialog-title"
      dialogTestId="digest-dialog"
      hintTestId="digest-hint"
      className="digest-dialog"
      onClose={onClose}
      hint={
        <>
          The digest uses the session&apos;s selected enzymes; boundaries, lengths and end chemistry
          come from cloning-digest. The source document is unchanged, and a selected fragment can be
          created as a new linear DNA document.
        </>
      }
      testIdPrefix="digest"
      footer={
        <>
          <button type="button" className="link-button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={!canCreate(busy, proposal)}
            onClick={() => {
              void submit();
            }}
            data-testid="digest-create"
          >
            Create fragment document
          </button>
        </>
      }
    >
      <>
        {document === null ? (
          <p className="modal__hint" data-testid="digest-empty-state">
            Open a DNA document first. The digest reads the active document from the core authority
            and never substitutes a sample sequence.
          </p>
        ) : enzymeNames.length === 0 ? (
          <div data-testid="digest-empty-enzymes">
            <p className="modal__hint">
              No enzymes are selected for this session. Use Enzymes ▸ Choose Enzymes… (Ctrl+E) to
              choose from the full digest catalog, then run Digest into Fragments again.
            </p>
          </div>
        ) : (
          <DigestReadyPanel
            document={document}
            enzymeNames={enzymeNames}
            sources={sources}
            outcome={outcome}
            columns={columns}
            selectedId={selectedId}
            selectedRow={selectedRow}
            proposal={proposal}
            onSelect={(ids, activeId) => {
              const id =
                activeId !== null && ids.includes(activeId)
                  ? activeId
                  : (ids[ids.length - 1] ?? null);
              setSelectedId(id);
              setCreateError(null);
            }}
          />
        )}
        {createError !== null && (
          <WizardNotice kind="alert" testId="digest-create-error">
            {createError}
          </WizardNotice>
        )}
      </>
    </WizardShell>
  );
}
