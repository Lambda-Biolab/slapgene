import { useEffect, useMemo, useState, type JSX } from "react";
import type { MoleculeDocument, Span } from "@slapgene/core";
import { useDialogFocus } from "../dialog-focus";
import { sequenceContentOf } from "../document-content";
import {
  DEFAULT_ORF_CODON_TABLE,
  DEFAULT_ORF_MIN_AMINO_ACIDS,
  DEFAULT_ORF_REQUIRE_START,
  DEFAULT_ORF_SORT,
  NO_ORF_FILTERS,
  ORF_CODON_TABLES,
  ORF_PARAMETER_HINT,
  capOrfRows,
  chooseOrfScope,
  codonTableLabel,
  computeOrfs,
  describeOrfScope,
  describeOrfSpan,
  filterOrfRows,
  nextOrfSort,
  orfScienceEngine,
  sortOrfRows,
  type OrfFilters,
  type OrfOutcome,
  type OrfRow,
  type OrfScope,
  type OrfSort,
  type OrfSortKey,
} from "../orf-model";

interface OrfDialogProps {
  readonly document: MoleculeDocument | null;
  /** The active surface's selection at the moment the dialog opens. */
  readonly selection: readonly Span[];
  /** Write the ORF span through the core authority; never edits. */
  readonly onSelect: (span: Span) => void;
  readonly onClose: () => void;
}

function SortHeader({
  label,
  sortKey,
  sort,
  onSort,
}: {
  readonly label: string;
  readonly sortKey: OrfSortKey;
  readonly sort: OrfSort;
  readonly onSort: (key: OrfSortKey) => void;
}): JSX.Element {
  const active = sort.key === sortKey;
  return (
    <th scope="col" aria-sort={active ? sort.direction : "none"}>
      <button
        type="button"
        className="orf-table__sort"
        data-testid={`orf-sort-${sortKey}`}
        onClick={() => {
          onSort(sortKey);
        }}
      >
        <span>{label}</span>
        <span aria-hidden="true">
          {" "}
          {active ? (sort.direction === "ascending" ? "▲" : "▼") : "⇅"}
        </span>
      </button>
    </th>
  );
}

function OrfTable({
  rows,
  scope,
  sort,
  onSort,
  onChoose,
  selectedId,
}: {
  readonly rows: readonly OrfRow[];
  readonly scope: OrfScope;
  readonly sort: OrfSort;
  readonly onSort: (key: OrfSortKey) => void;
  readonly onChoose: (row: OrfRow) => void;
  readonly selectedId: string | null;
}): JSX.Element {
  return (
    <div className="orf-table-scroll">
      <table className="orf-table" data-testid="orf-table">
        <caption>
          Open reading frames in {describeOrfScope(scope)}, {String(rows.length)} rendered.
          Positions are 1-based and inclusive on the top strand; length excludes the terminal stop
          codon.
        </caption>
        <thead>
          <tr>
            <SortHeader label="Start" sortKey="position" sort={sort} onSort={onSort} />
            <th scope="col">End</th>
            <SortHeader label="Strand" sortKey="strand" sort={sort} onSort={onSort} />
            <SortHeader label="Length (aa)" sortKey="length" sort={sort} onSort={onSort} />
            <th scope="col">Start codon</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.id}
              data-testid="orf-row"
              data-row-id={row.id}
              data-start={row.start}
              data-end={row.end}
              data-strand={row.strand}
              data-length={row.aminoAcids}
              data-start-codon={row.startCodon ?? ""}
              className={
                row.id === selectedId ? "orf-table__row orf-table__row--selected" : "orf-table__row"
              }
            >
              <td>
                <button
                  type="button"
                  className="orf-table__choose"
                  data-testid="orf-select"
                  aria-pressed={row.id === selectedId}
                  aria-label={`Select ORF at ${describeOrfSpan(row)}, ${String(
                    row.aminoAcids,
                  )} amino acids`}
                  onClick={() => {
                    onChoose(row);
                  }}
                >
                  {row.start}
                </button>
              </td>
              <td>{row.end}</td>
              <td>{row.strand}</td>
              <td>{row.aminoAcids}</td>
              <td>{row.startCodon ?? "not required"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The document's content fields, read so a selection-only refresh is inert. */
function orfDocumentFields(document: MoleculeDocument | null): {
  readonly documentId: string | null;
  readonly documentResidues: string;
  readonly documentMolecule: MoleculeDocument["molecule"] | null;
  readonly documentTopology: MoleculeDocument["topology"] | null;
  readonly documentStrandedness: MoleculeDocument["strandedness"] | null;
} {
  if (document === null) {
    return {
      documentId: null,
      documentResidues: "",
      documentMolecule: null,
      documentTopology: null,
      documentStrandedness: null,
    };
  }
  return {
    documentId: document.documentId,
    documentResidues: document.residues,
    documentMolecule: document.molecule,
    documentTopology: document.topology,
    documentStrandedness: document.strandedness,
  };
}

/** The length, genetic-code, start-codon and strand controls. */
function OrfControls({
  minText,
  codonTable,
  requireStart,
  filters,
  parameterInvalid,
  onMinText,
  onCodonTable,
  onRequireStart,
  onFilters,
}: {
  readonly minText: string;
  readonly codonTable: number;
  readonly requireStart: boolean;
  readonly filters: OrfFilters;
  readonly parameterInvalid: boolean;
  readonly onMinText: (text: string) => void;
  readonly onCodonTable: (table: number) => void;
  readonly onRequireStart: (required: boolean) => void;
  readonly onFilters: (filters: OrfFilters) => void;
}): JSX.Element {
  return (
    <div className="modal__row">
      <label className="modal__field">
        <span>Minimum length (amino acids)</span>
        <input
          type="number"
          min={1}
          step={1}
          value={minText}
          onChange={(event) => {
            onMinText(event.target.value);
          }}
          aria-invalid={parameterInvalid}
          aria-describedby={parameterInvalid ? "orf-error" : undefined}
          data-testid="orf-min-amino-acids"
        />
      </label>
      <label className="modal__field">
        <span>Genetic code</span>
        <select
          value={String(codonTable)}
          onChange={(event) => {
            onCodonTable(Number(event.target.value));
          }}
          data-testid="orf-codon-table"
        >
          {ORF_CODON_TABLES.map((table) => (
            <option key={table.id} value={String(table.id)}>
              {codonTableLabel(table.id, table.name)}
            </option>
          ))}
        </select>
      </label>
      <label className="orf-toggle">
        <input
          type="checkbox"
          checked={requireStart}
          onChange={(event) => {
            onRequireStart(event.target.checked);
          }}
          data-testid="orf-require-start"
        />
        <span>Require a start codon</span>
      </label>
      <label className="modal__field">
        <span>Strand</span>
        <select
          value={filters.strand}
          onChange={(event) => {
            onFilters({ strand: parseOrfStrand(event.target.value) });
          }}
          data-testid="orf-strand-filter"
        >
          <option value="all">Both strands</option>
          <option value="+">Forward (+)</option>
          <option value="-">Reverse (−)</option>
        </select>
      </label>
    </div>
  );
}

/** The strand a select's value names. */
function parseOrfStrand(value: string): OrfFilters["strand"] {
  return value === "+" || value === "-" ? value : "all";
}

/** The operation's refusal and its code-specific hints. */
function OrfErrorLines({ outcome }: { readonly outcome: OrfOutcome | null }): JSX.Element | null {
  if (outcome === null || outcome.ok) return null;
  return (
    <>
      <p className="modal__error" role="alert" id="orf-error" data-testid="orf-error">
        <span data-testid="orf-error-code">{outcome.code}</span>: {outcome.message}
      </p>
      {outcome.code === "science.invalid-parameters" && (
        <p className="modal__hint" data-testid="orf-parameter-hint">
          {ORF_PARAMETER_HINT}
        </p>
      )}
      {outcome.code === "orf.multi-range" && (
        <p className="modal__hint" data-testid="orf-multi-range-hint">
          Disjoint ranges are never joined, because that would scan a sequence you did not select.
          Clear the selection to scan the whole document, or select one region.
        </p>
      )}
    </>
  );
}

/** The count, the table or its empty state, the cap note and the selected span. */
function OrfResults({
  outcome,
  rows,
  capped,
  scope,
  sort,
  minAminoAcids,
  selected,
  selectedId,
  onSort,
  onChoose,
}: {
  readonly outcome: OrfOutcome | null;
  readonly rows: readonly OrfRow[];
  readonly capped: ReturnType<typeof capOrfRows>;
  readonly scope: OrfScope;
  readonly sort: OrfSort;
  readonly minAminoAcids: number;
  readonly selected: OrfRow | null;
  readonly selectedId: string | null;
  readonly onSort: (key: Parameters<typeof nextOrfSort>[1]) => void;
  readonly onChoose: (row: OrfRow) => void;
}): JSX.Element | null {
  if (outcome === null || !outcome.ok) return null;
  return (
    <>
      <p className="modal__hint" aria-live="polite" data-testid="orf-count">
        {String(rows.length)} ORF{rows.length === 1 ? "" : "s"} found; {String(capped.total)} match
        the strand filter; showing {String(capped.rows.length)}
        {capped.hidden > 0 ? `; ${String(capped.hidden)} hidden` : ""}.
      </p>
      <OrfTableArea
        rows={rows}
        capped={capped}
        scope={scope}
        sort={sort}
        minAminoAcids={minAminoAcids}
        selectedId={selectedId}
        onSort={onSort}
        onChoose={onChoose}
      />
      {capped.hidden > 0 && (
        <p className="modal__hint" data-testid="orf-cap">
          Showing the first {String(capped.rows.length)} of {String(capped.total)} matching ORFs;{" "}
          {String(capped.hidden)} more are not rendered. Narrow the strand filter, raise the minimum
          length or select a smaller region to see them.
        </p>
      )}
      <p className="orf-convention" data-testid="orf-convention">
        Positions are 1-based and inclusive on the top strand; a reverse-strand ORF is reported at
        its top-strand span, and its start codon is read from the reverse complement. The span
        includes the terminal stop codon, so the amino-acid length is the finder&apos;s codon count
        minus that stop.
      </p>
      <OrfSelectedLine selected={selected} />
    </>
  );
}

/** The results table, or the named reason there is no row to show. */
function OrfTableArea({
  rows,
  capped,
  scope,
  sort,
  minAminoAcids,
  selectedId,
  onSort,
  onChoose,
}: {
  readonly rows: readonly OrfRow[];
  readonly capped: ReturnType<typeof capOrfRows>;
  readonly scope: OrfScope;
  readonly sort: OrfSort;
  readonly minAminoAcids: number;
  readonly selectedId: string | null;
  readonly onSort: (key: Parameters<typeof nextOrfSort>[1]) => void;
  readonly onChoose: (row: OrfRow) => void;
}): JSX.Element {
  if (rows.length === 0) {
    return (
      <p className="modal__hint" data-testid="orf-empty">
        No ORF of at least {String(minAminoAcids)} amino acid
        {minAminoAcids === 1 ? "" : "s"} was found on either strand in {describeOrfScope(scope)}.
        Lower the minimum length or select a different region; an empty result is the finder&apos;s
        answer, not a failed scan.
      </p>
    );
  }
  if (capped.total === 0) {
    return (
      <p className="modal__hint" data-testid="orf-filtered-empty">
        No ORF matches the current strand filter. Set it back to both strands to see the{" "}
        {String(rows.length)} ORF{rows.length === 1 ? "" : "s"} found.
      </p>
    );
  }
  return (
    <OrfTable
      rows={capped.rows}
      scope={scope}
      sort={sort}
      onSort={onSort}
      onChoose={onChoose}
      selectedId={selectedId}
    />
  );
}

/** The selected ORF's span and length, or nothing before a row is chosen. */
function OrfSelectedLine({ selected }: { readonly selected: OrfRow | null }): JSX.Element {
  return (
    <p className="orf-selected" data-testid="orf-selected" role="status">
      {selected === null ? null : (
        <>
          Selected ORF at {describeOrfSpan(selected)} ({String(selected.aminoAcids)} amino acid
          {selected.aminoAcids === 1 ? "" : "s"}
          {selected.startCodon === null ? "" : `, start codon ${selected.startCodon}`}
          ). Selecting a row marks the span in the active document; it does not edit, reorder or
          export anything.
        </>
      )}
    </p>
  );
}

/**
 * Read-only open-reading-frame finder over the active document.
 *
 * It calls `orf-finding` in this renderer process, folds one contiguous range
 * selection (or the whole document) into the scan, and shows the operation's
 * own diagnostics. Clicking a row writes a core selection only: the document,
 * its revision and History cannot change.
 */
export function OrfDialog({ document, selection, onSelect, onClose }: OrfDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  // Captured once: choosing a row changes the document selection, and that must
  // not re-scope the table to the ORF that was just selected.
  const [openedSelection] = useState(selection);
  const [minText, setMinText] = useState(String(DEFAULT_ORF_MIN_AMINO_ACIDS));
  const [codonTable, setCodonTable] = useState(DEFAULT_ORF_CODON_TABLE);
  const [requireStart, setRequireStart] = useState(DEFAULT_ORF_REQUIRE_START);
  const [outcome, setOutcome] = useState<OrfOutcome | null>(null);
  const [sort, setSort] = useState<OrfSort>(DEFAULT_ORF_SORT);
  const [filters, setFilters] = useState<OrfFilters>(NO_ORF_FILTERS);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const minAminoAcids = Number(minText);

  const fields = orfDocumentFields(document);
  const documentId = fields.documentId;
  const { documentMolecule, documentResidues, documentTopology, documentStrandedness } = fields;

  const scope = useMemo<OrfScope | null>(() => {
    if (documentId === null) return null;
    return chooseOrfScope({ residues: documentResidues }, openedSelection);
  }, [documentId, documentResidues, openedSelection]);

  useEffect(() => {
    const content = sequenceContentOf({
      documentId,
      residues: documentResidues,
      molecule: documentMolecule,
      topology: documentTopology,
      strandedness: documentStrandedness,
    });
    if (content === null || scope === null) {
      setOutcome(null);
      return undefined;
    }
    let cancelled = false;
    void computeOrfs(orfScienceEngine(), {
      document: content,
      selection: openedSelection,
      scope,
      minAminoAcids,
      codonTable,
      requireStart,
    })
      .then((result) => {
        if (!cancelled) setOutcome(result);
      })
      .catch((failure: unknown) => {
        if (cancelled || scope === null) return;
        setOutcome({
          ok: false,
          scope,
          code: "orf.failed",
          message: failure instanceof Error ? failure.message : "ORF finding failed",
        });
      });
    return () => {
      cancelled = true;
    };
  }, [
    documentId,
    documentMolecule,
    documentResidues,
    documentTopology,
    documentStrandedness,
    codonTable,
    minAminoAcids,
    openedSelection,
    requireStart,
    scope,
  ]);

  const rows = useMemo(() => (outcome !== null && outcome.ok ? outcome.rows : []), [outcome]);
  const parameterInvalid =
    outcome !== null && !outcome.ok && outcome.code === "science.invalid-parameters";
  const matching = useMemo(() => filterOrfRows(rows, filters), [filters, rows]);
  const ordered = useMemo(() => sortOrfRows(matching, sort), [matching, sort]);
  const capped = useMemo(() => capOrfRows(ordered), [ordered]);
  const selected = rows.find((row) => row.id === selectedId) ?? null;

  const choose = (row: OrfRow): void => {
    setSelectedId(row.id);
    onSelect(row.span);
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal modal--wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="orf-dialog-title"
        data-testid="orf-dialog"
      >
        <header className="modal__header">
          <h2 id="orf-dialog-title">Find Open Reading Frames</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          {document === null || scope === null ? (
            <p className="modal__hint" data-testid="orf-empty-state">
              Open a DNA document first. The tool scans the sequence of the active document and
              never substitutes a sample sequence.
            </p>
          ) : (
            <>
              <p className="modal__hint" data-testid="orf-document">
                Active document: {document.name}, {document.residues.length.toLocaleString("en-US")}{" "}
                bp, {document.molecule.toUpperCase()}, {document.topology}. Analysing{" "}
                {describeOrfScope(scope)} ({scope.residues.length.toLocaleString("en-US")} bases).
                Frames are read from the first base of that scope.
              </p>
              <OrfControls
                minText={minText}
                codonTable={codonTable}
                requireStart={requireStart}
                filters={filters}
                parameterInvalid={parameterInvalid}
                onMinText={setMinText}
                onCodonTable={setCodonTable}
                onRequireStart={setRequireStart}
                onFilters={setFilters}
              />

              <OrfErrorLines outcome={outcome} />

              <OrfResults
                outcome={outcome}
                rows={rows}
                capped={capped}
                scope={scope}
                sort={sort}
                minAminoAcids={minAminoAcids}
                selected={selected}
                selectedId={selectedId}
                onSort={(key) => {
                  setSort((current) => nextOrfSort(current, key));
                }}
                onChoose={choose}
              />
            </>
          )}

          <div className="orf-unavailable" data-testid="orf-unavailable">
            <h3>Model and limits</h3>
            <ul>
              <li>
                This is the <strong>legacy ORF finder</strong>, not a gene prediction. An ORF is a
                start-to-stop stretch of one reading frame; it carries no promoter, untranslated
                region, splice site or expression evidence.
              </li>
              <li>
                It uses the <strong>selected genetic code</strong>. Every NCBI-defined code in the 1
                to 33 range is implemented; the undefined ids (7, 8, 17 to 20) are the
                operation&apos;s named rejection, never a silently different protein.
              </li>
              <li>
                Nested and overlapping ORFs are reported as the operation returns them. The finder
                scans the forward strand&apos;s three frames, then the reverse complement&apos;s,
                and does not merge or deduplicate spans; the table&apos;s length/position/strand
                sort only reorders that list.
              </li>
              <li>
                With Require a start codon off, the finder reports stop-to-stop spans. The length
                then counts codons before the terminal stop as the legacy finder does, so a stop
                codon inside the span is not filtered out.
              </li>
              <li>
                Adding features, homology search, codon usage and translation display are not in
                this slice. Finding an ORF here never annotates the document.
              </li>
              <li>
                ORF finding is read-only: choosing a row changes the core selection only, not the
                document, its revision, dirty state or History.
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
