import { useEffect, useMemo, useState, type JSX } from "react";
import type { MoleculeDocument, Span } from "@slapgene/core";
import { useDialogFocus } from "../dialog-focus";
import { sequenceContentOf } from "../document-content";
import {
  CRISPR_GUIDE_LENGTH_MAX,
  CRISPR_GUIDE_LENGTH_MIN,
  CRISPR_MAX_SCOPE,
  DEFAULT_GUIDE_SORT,
  DEFAULT_CRISPR_GUIDE_LENGTH,
  DEFAULT_CRISPR_PAM,
  NO_GUIDE_FILTERS,
  capGuideRows,
  chooseGuideScope,
  computeGuides,
  crisprScienceEngine,
  describeCut,
  describeGuideScope,
  filterGuideRows,
  formatEfficacy,
  formatGcPercent,
  sortGuideRows,
  type GuideFilters,
  type GuideOutcome,
  type GuideRow,
  type GuideScope,
  type GuideSort,
  type GuideSortKey,
  type GuideSuccess,
} from "../crispr-model";
import { buildGuideTsv, type GuideTsvSuccess } from "../crispr-export-model";

interface CrisprGuideDialogProps {
  readonly document: MoleculeDocument | null;
  /** The active surface's selection at the moment the dialog opens. */
  readonly selection: readonly Span[];
  /** Write the guide's spacer span through the core authority; never edits. */
  readonly onSelect: (span: Span) => void;
  /** A store operation is in flight; export cannot start another one. */
  readonly busy: boolean;
  /**
   * Hand the built TSV to the host, which owns the save dialog and file write.
   * Omitted means export is not connected in this build.
   */
  readonly onExport?: (plan: GuideTsvSuccess) => void;
  readonly onClose: () => void;
}

const EXPORT_DISCONNECTED_REASON = "Export is not connected in this build.";
const EXPORT_NOT_READY_REASON = "Wait for the guide scan to finish.";
const EXPORT_BUSY_REASON = "Wait for the current operation to finish.";

const PARAMETER_HINT =
  "Guide length must be a whole number from 1 to 100; the PAM must be an IUPAC DNA motif such as NGG.";

function defaultDirection(key: GuideSortKey): GuideSort["direction"] {
  return key === "position" || key === "strand" ? "ascending" : "descending";
}

function nextSort(current: GuideSort, key: GuideSortKey): GuideSort {
  if (current.key === key) {
    return {
      key,
      direction: current.direction === "ascending" ? "descending" : "ascending",
    };
  }
  return { key, direction: defaultDirection(key) };
}

function SortHeader({
  label,
  sortKey,
  sort,
  onSort,
}: {
  readonly label: string;
  readonly sortKey: GuideSortKey;
  readonly sort: GuideSort;
  readonly onSort: (key: GuideSortKey) => void;
}): JSX.Element {
  const active = sort.key === sortKey;
  return (
    <th scope="col" aria-sort={active ? sort.direction : "none"}>
      <button
        type="button"
        className="crispr-table__sort"
        data-testid={`crispr-sort-${sortKey}`}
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

function GuideTable({
  rows,
  sort,
  onSort,
  onChoose,
  selectedId,
}: {
  readonly rows: readonly GuideRow[];
  readonly sort: GuideSort;
  readonly onSort: (key: GuideSortKey) => void;
  readonly onChoose: (row: GuideRow) => void;
  readonly selectedId: string | null;
}): JSX.Element {
  return (
    <div className="crispr-table-scroll">
      <table className="crispr-table" data-testid="crispr-table">
        <caption>
          Guides found in the scanned scope, {rows.length} rendered. Position is the 1-based first
          base of the top-strand spacer. Efficacy is the legacy heuristic score, not measured
          activity.
        </caption>
        <thead>
          <tr>
            <th scope="col">Spacer</th>
            <th scope="col">PAM</th>
            <SortHeader label="Position" sortKey="position" sort={sort} onSort={onSort} />
            <SortHeader label="Strand" sortKey="strand" sort={sort} onSort={onSort} />
            <SortHeader label="GC %" sortKey="gc" sort={sort} onSort={onSort} />
            <th scope="col">Poly-T</th>
            <SortHeader label="Efficacy" sortKey="efficacy" sort={sort} onSort={onSort} />
            <th scope="col">GC score</th>
            <th scope="col">Poly-T penalty</th>
            <th scope="col">Seed</th>
            <th scope="col">PAM-proximal</th>
            <th scope="col">Self-complement</th>
            <th scope="col">Homopolymer</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.id}
              data-testid="crispr-row"
              data-row-id={row.id}
              data-strand={row.strand}
              data-position={row.position}
              data-gc={row.gcPercent}
              data-poly-t={row.polyT ? "true" : "false"}
              data-efficacy={row.efficacy.total}
              data-cut={row.cutPosition ?? ""}
              className={
                row.id === selectedId
                  ? "crispr-table__row crispr-table__row--selected"
                  : "crispr-table__row"
              }
            >
              <td>
                <button
                  type="button"
                  className="crispr-table__choose"
                  data-testid="crispr-select"
                  aria-pressed={row.id === selectedId}
                  aria-label={`Select guide ${row.spacer} at position ${String(row.position)}, strand ${row.strand}`}
                  onClick={() => {
                    onChoose(row);
                  }}
                >
                  {row.spacer}
                </button>
              </td>
              <td>{row.pam}</td>
              <td>{row.position}</td>
              <td>{row.strand}</td>
              <td>{formatGcPercent(row.gcPercent)}</td>
              <td>{row.polyT ? "yes" : "no"}</td>
              <td>{formatEfficacy(row.efficacy.total)}</td>
              <td>{formatEfficacy(row.efficacy.gcScore)}</td>
              <td>{formatEfficacy(row.efficacy.polyTPenalty)}</td>
              <td>{formatEfficacy(row.efficacy.seedScore)}</td>
              <td>{formatEfficacy(row.efficacy.pamProximalScore)}</td>
              <td>{formatEfficacy(row.efficacy.selfComplementPenalty)}</td>
              <td>{formatEfficacy(row.efficacy.homopolymerPenalty)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The document's identity and content fields, or the empty values when none is open. */
interface CrisprDocumentFields {
  readonly documentId: string | null;
  readonly name: string;
  readonly residues: string;
  readonly molecule: MoleculeDocument["molecule"] | null;
  readonly topology: MoleculeDocument["topology"] | null;
  readonly strandedness: MoleculeDocument["strandedness"] | null;
}

/**
 * The document fields the scan effect keys on. A selection-only refresh keeps
 * them equal, so it does not restart the operation.
 */
function crisprDocumentFieldsOf(document: MoleculeDocument | null): CrisprDocumentFields {
  if (document === null) {
    return {
      documentId: null,
      name: "",
      residues: "",
      molecule: null,
      topology: null,
      strandedness: null,
    };
  }
  return {
    documentId: document.documentId,
    name: document.name,
    residues: document.residues,
    molecule: document.molecule,
    topology: document.topology,
    strandedness: document.strandedness,
  };
}

/** Whether the refusal is about one of the two typed parameters. */
function parameterInvalidOf(outcome: GuideOutcome | null): boolean {
  if (outcome === null || outcome.ok) return false;
  return (
    outcome.code === "science.invalid-parameters" || outcome.code === "science.crispr.invalid-pam"
  );
}

/** Whether the refusal names the PAM field alone. */
function pamInvalidOf(outcome: GuideOutcome | null): boolean {
  if (outcome === null || outcome.ok) return false;
  return outcome.code === "science.crispr.invalid-pam";
}

/** Why export cannot run, or null when it can. */
function exportReasonOf(
  document: MoleculeDocument | null,
  outcome: GuideOutcome | null,
  exportResult: ReturnType<typeof buildGuideTsv>,
  onExport: ((plan: GuideTsvSuccess) => void) | undefined,
  busy: boolean,
): string | null {
  if (document === null) return "Open a DNA document before exporting.";
  if (outcome === null) return EXPORT_NOT_READY_REASON;
  if (!outcome.ok) return "Fix the guide parameters before exporting.";
  if (!exportResult.ok) return exportResult.message;
  if (onExport === undefined) return EXPORT_DISCONNECTED_REASON;
  if (busy) return EXPORT_BUSY_REASON;
  return null;
}

/** The chosen row, when it is still among the scanned rows. */
function selectedOf(rows: readonly GuideRow[], selectedId: string | null): GuideRow | null {
  return rows.find((row) => row.id === selectedId) ?? null;
}

/** The active document and the scope the scan covers. */
function DocumentLine({
  document,
  scope,
}: {
  readonly document: MoleculeDocument;
  readonly scope: GuideScope;
}): JSX.Element {
  return (
    <p className="modal__hint" data-testid="crispr-document">
      Active document: {document.name}, {document.residues.length.toLocaleString("en-US")} bp,{" "}
      {document.molecule.toUpperCase()}, {document.topology}. Scanning {describeGuideScope(scope)} (
      {scope.residues.length.toLocaleString("en-US")} bases).
      {scope.selectionRanges > 1
        ? ` ${String(scope.selectionRanges)} ranges are selected; only the first is scanned.`
        : ""}
    </p>
  );
}

/** The PAM, guide length and filter controls. */
function ParameterFields({
  pamText,
  guideLengthText,
  filters,
  parameterInvalid,
  pamInvalid,
  onPam,
  onGuideLength,
  onFilter,
}: {
  readonly pamText: string;
  readonly guideLengthText: string;
  readonly filters: GuideFilters;
  readonly parameterInvalid: boolean;
  readonly pamInvalid: boolean;
  readonly onPam: (value: string) => void;
  readonly onGuideLength: (value: string) => void;
  readonly onFilter: <Key extends keyof GuideFilters>(key: Key, value: GuideFilters[Key]) => void;
}): JSX.Element {
  return (
    <div className="modal__row">
      <label className="modal__field">
        <span>PAM (IUPAC DNA motif)</span>
        <input
          type="text"
          value={pamText}
          spellCheck={false}
          onChange={(event) => {
            onPam(event.target.value);
          }}
          aria-invalid={parameterInvalid}
          aria-describedby={parameterInvalid ? "crispr-error" : undefined}
          data-testid="crispr-pam"
        />
      </label>
      <label className="modal__field">
        <span>
          Guide length ({CRISPR_GUIDE_LENGTH_MIN} to {CRISPR_GUIDE_LENGTH_MAX})
        </span>
        <input
          type="number"
          min={CRISPR_GUIDE_LENGTH_MIN}
          max={CRISPR_GUIDE_LENGTH_MAX}
          step={1}
          value={guideLengthText}
          onChange={(event) => {
            onGuideLength(event.target.value);
          }}
          aria-invalid={parameterInvalid && !pamInvalid}
          aria-describedby={parameterInvalid && !pamInvalid ? "crispr-error" : undefined}
          data-testid="crispr-guide-length"
        />
      </label>
      <label className="modal__field">
        <span>Minimum GC %</span>
        <input
          type="number"
          min={0}
          max={100}
          step={1}
          value={String(filters.minimumGcPercent)}
          onChange={(event) => {
            const value = Number(event.target.value);
            onFilter("minimumGcPercent", Number.isFinite(value) ? value : 0);
          }}
          data-testid="crispr-min-gc"
        />
      </label>
      <label className="modal__field">
        <span>Strand</span>
        <select
          value={filters.strand}
          onChange={(event) => {
            const value = event.target.value;
            onFilter("strand", value === "+" || value === "-" ? value : "all");
          }}
          data-testid="crispr-strand-filter"
        >
          <option value="all">Both strands</option>
          <option value="+">Forward (+)</option>
          <option value="-">Reverse (−)</option>
        </select>
      </label>
      <label className="crispr-toggle">
        <input
          type="checkbox"
          checked={filters.hidePolyT}
          onChange={(event) => {
            onFilter("hidePolyT", event.target.checked);
          }}
          data-testid="crispr-hide-poly-t"
        />
        <span>Hide poly-T</span>
      </label>
      <label className="modal__field">
        <span>Search spacer</span>
        <input
          type="search"
          value={filters.search}
          placeholder="e.g. ACGT"
          onChange={(event) => {
            onFilter("search", event.target.value);
          }}
          data-testid="crispr-search"
        />
      </label>
    </div>
  );
}

/** The scan's named refusal, with the hints that explain the two parameter cases. */
function GuideError({ outcome }: { readonly outcome: GuideOutcome | null }): JSX.Element | null {
  if (outcome === null || outcome.ok) return null;
  return (
    <>
      <p className="modal__error" role="alert" id="crispr-error" data-testid="crispr-error">
        <span data-testid="crispr-error-code">{outcome.code}</span>: {outcome.message}
      </p>
      {(outcome.code === "science.invalid-parameters" ||
        outcome.code === "science.crispr.invalid-pam") && (
        <p className="modal__hint" data-testid="crispr-parameter-hint">
          {PARAMETER_HINT}
        </p>
      )}
      {outcome.code === "crispr.scope-too-large" && (
        <p className="modal__hint" data-testid="crispr-scope-hint">
          The scan is limited to {CRISPR_MAX_SCOPE.toLocaleString("en-US")} bases. Select a smaller
          region in the sequence view and open the command again.
        </p>
      )}
    </>
  );
}

/** The filtered-empty and scanned-empty states, or the table itself. */
function GuideEmptyStates({
  rows,
  capped,
  scope,
  outcome,
  sort,
  onSort,
  onChoose,
  selectedId,
}: {
  readonly rows: readonly GuideRow[];
  readonly capped: ReturnType<typeof capGuideRows>;
  readonly scope: GuideScope;
  readonly outcome: GuideSuccess;
  readonly sort: GuideSort;
  readonly onSort: (key: GuideSortKey) => void;
  readonly onChoose: (row: GuideRow) => void;
  readonly selectedId: string | null;
}): JSX.Element {
  if (rows.length === 0) {
    return (
      <p className="modal__hint" data-testid="crispr-empty">
        No guide: {describeGuideScope(scope)} contains no {outcome.pam} PAM site on either strand
        with a {String(outcome.guideLength)}-base spacer. A circular origin is not wrapped, so a
        site spanning the origin is not listed.
      </p>
    );
  }
  if (capped.total === 0) {
    return (
      <p className="modal__hint" data-testid="crispr-filtered-empty">
        No guide matches the current filters. Relax the minimum GC, strand, poly-T or spacer search
        filters to see the {String(rows.length)} guide
        {rows.length === 1 ? "" : "s"} found.
      </p>
    );
  }
  return (
    <GuideTable
      rows={capped.rows}
      sort={sort}
      onSort={onSort}
      onChoose={onChoose}
      selectedId={selectedId}
    />
  );
}

/** The chosen row's spacer, position and cut. */
function SelectedLine({ selected }: { readonly selected: GuideRow | null }): JSX.Element {
  return (
    <p className="crispr-selected" data-testid="crispr-selected" role="status">
      {selected === null ? null : (
        <>
          Selected <code>{selected.spacer}</code> ({selected.strand}, {selected.pam}) at top-strand
          bases {String(selected.span.start + 1)}–{String(selected.span.end)}.{" "}
          <span data-testid="crispr-cut">{describeCut(selected)}</span>. Selecting a row marks the
          spacer in the active document; it does not edit or reorder anything.
        </>
      )}
    </p>
  );
}

/** The count, the table or empty state, the render cap, the conventions and the choice. */
function GuideResults({
  outcome,
  scope,
  rows,
  capped,
  sort,
  selected,
  selectedId,
  onSort,
  onChoose,
}: {
  readonly outcome: GuideOutcome | null;
  readonly scope: GuideScope;
  readonly rows: readonly GuideRow[];
  readonly capped: ReturnType<typeof capGuideRows>;
  readonly sort: GuideSort;
  readonly selected: GuideRow | null;
  readonly selectedId: string | null;
  readonly onSort: (key: GuideSortKey) => void;
  readonly onChoose: (row: GuideRow) => void;
}): JSX.Element | null {
  if (outcome === null || !outcome.ok) return null;
  return (
    <>
      <p className="modal__hint" aria-live="polite" data-testid="crispr-count">
        {String(rows.length)} guide{rows.length === 1 ? "" : "s"} found; {String(capped.total)}{" "}
        match the filters; showing {String(capped.rows.length)}.
      </p>
      <GuideEmptyStates
        rows={rows}
        capped={capped}
        scope={scope}
        outcome={outcome}
        sort={sort}
        onSort={onSort}
        onChoose={onChoose}
        selectedId={selectedId}
      />
      {capped.hidden > 0 && (
        <p className="modal__hint" data-testid="crispr-cap">
          Showing the first {String(capped.rows.length)} of {String(capped.total)} matching guides;{" "}
          {String(capped.hidden)} more are not rendered. Narrow the filters or select a smaller
          region to see them.
        </p>
      )}
      <p className="crispr-convention" data-testid="crispr-cut-convention">
        Cut convention: Cas9 makes a blunt cut 3 bases from the PAM into the spacer. On the
        top-strand axis a forward guide&apos;s PAM follows its spacer and a reverse guide&apos;s PAM
        precedes it, so the displayed cut is the top-strand nick: the non-target (RuvC) nick on a
        forward guide, the target (HNH) nick on a reverse guide. A cut position below is the 1-based
        top-strand base immediately before that bond, so &quot;after base 17&quot; means between
        bases 17 and 18; a reverse guide&apos;s cut is three bases in from the left edge of its
        top-strand span, inside the spacer.
      </p>
      <SelectedLine selected={selected} />
    </>
  );
}

/** The model and its known limits. */
function ModelLimits(): JSX.Element {
  return (
    <div className="crispr-unavailable" data-testid="crispr-unavailable">
      <h3>Model and limits</h3>
      <ul>
        <li>
          The efficacy total is the <strong>legacy simplified heuristic score</strong>, not measured
          activity and not a Doench 2016 / Azimuth prediction. It is comparable only within this
          table.
        </li>
        <li>
          Off-target scanning is <strong>Unavailable</strong>: it needs Cas-OFFinder plus a
          reference genome, and the science engine registers the operation as an explicit named
          rejection. Owner: a later genome-context slice.
        </li>
        <li>
          No guide ordering, editing, genome context or PAM library beyond the motif typed above.
          The PAM is passed unchanged to the operation; an invalid motif is its named diagnostic,
          not a local guess.
        </li>
        <li>
          Scanning is linear along the supplied sequence. A circular origin is not wrapped, so a PAM
          site spanning the origin is not found.
        </li>
        <li>
          Guide design is read-only: choosing a row changes the core selection only, not the
          document, its revision or History.
        </li>
      </ul>
    </div>
  );
}

/** Why export is unavailable, when it is. */
function ExportReason({ reason }: { readonly reason: string | null }): JSX.Element | null {
  if (reason === null) return null;
  return (
    <p className="modal__hint" id="crispr-export-reason" data-testid="crispr-export-reason">
      {reason}
    </p>
  );
}

interface CrisprBodyProps {
  readonly document: MoleculeDocument | null;
  readonly scope: GuideScope | null;
  readonly pamText: string;
  readonly guideLengthText: string;
  readonly filters: GuideFilters;
  readonly parameterInvalid: boolean;
  readonly pamInvalid: boolean;
  readonly outcome: GuideOutcome | null;
  readonly rows: readonly GuideRow[];
  readonly capped: ReturnType<typeof capGuideRows>;
  readonly sort: GuideSort;
  readonly selected: GuideRow | null;
  readonly selectedId: string | null;
  readonly exportReason: string | null;
  readonly onPam: (value: string) => void;
  readonly onGuideLength: (value: string) => void;
  readonly onFilter: <Key extends keyof GuideFilters>(key: Key, value: GuideFilters[Key]) => void;
  readonly onSort: (key: GuideSortKey) => void;
  readonly onChoose: (row: GuideRow) => void;
}

/** The dialog body: the empty state when no document or scope, else the controls and results. */
function CrisprBody({
  document,
  scope,
  pamText,
  guideLengthText,
  filters,
  parameterInvalid,
  pamInvalid,
  outcome,
  rows,
  capped,
  sort,
  selected,
  selectedId,
  exportReason,
  onPam,
  onGuideLength,
  onFilter,
  onSort,
  onChoose,
}: CrisprBodyProps): JSX.Element {
  if (document === null || scope === null) {
    return (
      <p className="modal__hint" data-testid="crispr-empty-state">
        Open a DNA document first. The tool scans the sequence of the active document and never
        substitutes a sample sequence.
      </p>
    );
  }
  return (
    <>
      <DocumentLine document={document} scope={scope} />
      <ParameterFields
        pamText={pamText}
        guideLengthText={guideLengthText}
        filters={filters}
        parameterInvalid={parameterInvalid}
        pamInvalid={pamInvalid}
        onPam={onPam}
        onGuideLength={onGuideLength}
        onFilter={onFilter}
      />
      <GuideError outcome={outcome} />
      <GuideResults
        outcome={outcome}
        scope={scope}
        rows={rows}
        capped={capped}
        sort={sort}
        selected={selected}
        selectedId={selectedId}
        onSort={onSort}
        onChoose={onChoose}
      />
      <ModelLimits />
      <ExportReason reason={exportReason} />
    </>
  );
}

/** The export and close buttons. */
function DialogFooter({
  exportReason,
  exportResult,
  onExport,
  onClose,
}: {
  readonly exportReason: string | null;
  readonly exportResult: ReturnType<typeof buildGuideTsv>;
  readonly onExport: ((plan: GuideTsvSuccess) => void) | undefined;
  readonly onClose: () => void;
}): JSX.Element {
  return (
    <div className="modal__footer">
      <button
        type="button"
        className="link-button"
        data-testid="crispr-export"
        disabled={exportReason !== null}
        aria-describedby={exportReason !== null ? "crispr-export-reason" : undefined}
        onClick={() => {
          if (exportResult.ok && onExport !== undefined) onExport(exportResult);
        }}
      >
        Export…
      </button>
      <button type="button" className="link-button" onClick={onClose}>
        Close
      </button>
    </div>
  );
}

/**
 * Read-only CRISPR guide-design tool over the active document.
 *
 * It enumerates through `crispr-guide-finding` in this renderer process, folds
 * the first range selection (or the whole document) into the scan, and shows
 * the operation's own diagnostics. Clicking a row writes a core selection only:
 * the document, its revision and History cannot change.
 */
export function CrisprGuideDialog({
  document,
  selection,
  onSelect,
  busy,
  onExport,
  onClose,
}: CrisprGuideDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  // Captured once: choosing a row changes the document selection, and that must
  // not re-scope the table to the guide that was just selected.
  const [openedSelection] = useState(selection);
  const [pamText, setPamText] = useState(DEFAULT_CRISPR_PAM);
  const [guideLengthText, setGuideLengthText] = useState(String(DEFAULT_CRISPR_GUIDE_LENGTH));
  const [outcome, setOutcome] = useState<GuideOutcome | null>(null);
  const [sort, setSort] = useState<GuideSort>(DEFAULT_GUIDE_SORT);
  const [filters, setFilters] = useState<GuideFilters>(NO_GUIDE_FILTERS);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const guideLength = Number(guideLengthText);

  const { documentId, name, residues, molecule, topology, strandedness } =
    crisprDocumentFieldsOf(document);

  const scope = useMemo<GuideScope | null>(() => {
    if (documentId === null) return null;
    return chooseGuideScope({ residues }, openedSelection);
  }, [documentId, residues, openedSelection]);

  useEffect(() => {
    const content = sequenceContentOf({ documentId, residues, molecule, topology, strandedness });
    if (content === null || scope === null) {
      setOutcome(null);
      return undefined;
    }
    let cancelled = false;
    void computeGuides(crisprScienceEngine(), {
      document: content,
      selection: openedSelection,
      pam: pamText,
      guideLength,
      scope,
    })
      .then((result) => {
        if (!cancelled) setOutcome(result);
      })
      .catch((failure: unknown) => {
        if (cancelled || scope === null) return;
        setOutcome({
          ok: false,
          scope,
          code: "crispr.failed",
          message: failure instanceof Error ? failure.message : "Guide enumeration failed",
        });
      });
    return () => {
      cancelled = true;
    };
  }, [
    documentId,
    molecule,
    residues,
    topology,
    strandedness,
    guideLength,
    openedSelection,
    pamText,
    scope,
  ]);

  const rows = useMemo(() => (outcome !== null && outcome.ok ? outcome.rows : []), [outcome]);
  const parameterInvalid = parameterInvalidOf(outcome);
  const pamInvalid = pamInvalidOf(outcome);
  const matching = useMemo(() => filterGuideRows(rows, filters), [filters, rows]);
  const ordered = useMemo(() => sortGuideRows(matching, sort), [matching, sort]);
  const capped = useMemo(() => capGuideRows(ordered), [ordered]);
  const selected = selectedOf(rows, selectedId);
  // Built from the filtered, sorted order, not the capped render window: the
  // display limit is a rendering concern, so the file carries every match.
  const exportResult = useMemo(
    () => buildGuideTsv(ordered, { documentName: name }),
    [name, ordered],
  );
  const exportReason = exportReasonOf(document, outcome, exportResult, onExport, busy);

  function setFilter<Key extends keyof GuideFilters>(key: Key, value: GuideFilters[Key]): void {
    setFilters((current) => ({ ...current, [key]: value }));
  }

  const choose = (row: GuideRow): void => {
    setSelectedId(row.id);
    onSelect(row.span);
  };

  const changeSort = (key: GuideSortKey): void => {
    setSort((current) => nextSort(current, key));
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal modal--wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="crispr-dialog-title"
        data-testid="crispr-dialog"
      >
        <header className="modal__header">
          <h2 id="crispr-dialog-title">CRISPR Guide Design</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          <CrisprBody
            document={document}
            scope={scope}
            pamText={pamText}
            guideLengthText={guideLengthText}
            filters={filters}
            parameterInvalid={parameterInvalid}
            pamInvalid={pamInvalid}
            outcome={outcome}
            rows={rows}
            capped={capped}
            sort={sort}
            selected={selected}
            selectedId={selectedId}
            exportReason={exportReason}
            onPam={setPamText}
            onGuideLength={setGuideLengthText}
            onFilter={setFilter}
            onSort={changeSort}
            onChoose={choose}
          />
        </div>
        <DialogFooter
          exportReason={exportReason}
          exportResult={exportResult}
          onExport={onExport}
          onClose={onClose}
        />
      </section>
    </div>
  );
}
