import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import type { MoleculeDocument } from "@slapgene/core";
import type { Trace } from "@slapgene/science";
import { useDialogFocus } from "../dialog-focus";
import type { TraceImportResponse } from "../../../shared/ipc";
import { TRACE_TRIM_QUALITY_THRESHOLD, loadTrace, traceScienceEngine } from "../trace-model";
import {
  CONTIG_MAX_READS,
  CONTIG_MIN_READS,
  CONTIG_TRACK_COLUMNS,
  CONTIG_TRIM_MIN_BASES,
  admitRead,
  alignReadToReference,
  buildContigColumns,
  buildContigTrack,
  clampPosition,
  coveragePoints,
  formatIdentity,
  positionAtFraction,
  describeTrimming,
  stepPosition,
  type ContigAssembly,
  type ContigColumn,
  type ContigPlacement,
  type ContigReadAlignment,
  type ContigTrackBucket,
} from "../contig-model";

interface ContigDialogProps {
  /** The active document; it is the only reference this surface aligns to. */
  readonly reference: MoleculeDocument | null;
  readonly onImport: () => Promise<TraceImportResponse | null>;
  readonly onClose: () => void;
}

interface ContigRead {
  readonly readId: string;
  readonly fileName: string;
  readonly trace: Trace;
}

type ReadAnalysis =
  | { readonly status: "pending" }
  | { readonly status: "done"; readonly alignment: ContigReadAlignment };

interface ContigError {
  readonly code: string;
  readonly message: string;
}

const TRACK_WIDTH = CONTIG_TRACK_COLUMNS;
const COVERAGE_HEIGHT = 56;
const CONSENSUS_TOP = 64;
const CONSENSUS_HEIGHT = 14;
const TRACK_HEIGHT = 84;

/** The flagged-column table is a reading aid, not an export of every column. */
const DISAGREEMENT_LIMIT = 200;

function grouped(value: number): string {
  return value.toLocaleString("en-US");
}

function formatPercent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function reasonsFor(column: ContigColumn): string {
  const reasons: string[] = [];
  if (column.referenceMismatch) reasons.push("disagrees with the reference");
  if (column.readDisagreement) reasons.push("reads disagree");
  if (column.tied) reasons.push(`tied plurality (${column.tiedBases.join("/")})`);
  return reasons.length === 0 ? "covered and matching" : reasons.join(" · ");
}

function columnText(column: ContigColumn, position: number, length: number): string {
  const where = `Position ${grouped(position + 1)} of ${grouped(length)}`;
  if (column.coverage === 0) {
    return `${where} · no aligned read covers this column, so no consensus base is reported`;
  }
  const counts = column.counts;
  const tally = `A ${String(counts.A)} · C ${String(counts.C)} · G ${String(counts.G)} · T ${String(counts.T)}${
    counts.other > 0 ? ` · other ${String(counts.other)}` : ""
  }`;
  const consensus =
    column.consensus === null ? "no A/C/G/T plurality" : `consensus ${column.consensus}`;
  return `${where} · reference ${column.referenceBase} · coverage ${String(column.coverage)} · ${consensus} (${tally}) · ${reasonsFor(column)}`;
}

function CoverageTracks({
  track,
  referenceLength,
  maxCoverage,
  position,
  onNavigate,
  onPointer,
}: {
  readonly track: readonly ContigTrackBucket[];
  readonly referenceLength: number;
  readonly maxCoverage: number;
  readonly position: number;
  readonly onNavigate: (next: number) => void;
  readonly onPointer: (fraction: number) => void;
}): JSX.Element {
  const points = coveragePoints(track, referenceLength, maxCoverage, TRACK_WIDTH, COVERAGE_HEIGHT);
  const cursorX = referenceLength <= 0 ? 0 : ((position + 0.5) / referenceLength) * TRACK_WIDTH;
  const bucketWidth = Math.max(1, TRACK_WIDTH / Math.max(track.length, 1));

  const handlePointer = (event: PointerEvent<SVGSVGElement>): void => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    onPointer((event.clientX - rect.left) / rect.width);
  };

  const handleKey = (event: KeyboardEvent<SVGSVGElement>): void => {
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      const step = event.shiftKey ? 10 : 1;
      onNavigate(position + (event.key === "ArrowRight" ? step : -step));
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      onNavigate(0);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      onNavigate(referenceLength - 1);
      return;
    }
    if (event.key === "PageUp" || event.key === "PageDown") {
      event.preventDefault();
      onNavigate(position + (event.key === "PageUp" ? -100 : 100));
    }
  };

  return (
    <svg
      className="contig-track"
      viewBox={`0 0 ${String(TRACK_WIDTH)} ${String(TRACK_HEIGHT)}`}
      role="img"
      aria-label={`Coverage and consensus over ${grouped(referenceLength)} reference positions; maximum coverage ${String(maxCoverage)}`}
      aria-describedby="contig-readout"
      tabIndex={0}
      data-testid="contig-track"
      data-position={position}
      data-reference-length={referenceLength}
      data-max-coverage={maxCoverage}
      data-bucket-count={track.length}
      onPointerDown={handlePointer}
      onPointerMove={handlePointer}
      onKeyDown={handleKey}
    >
      <line
        className="contig-track-baseline"
        x1={0}
        x2={TRACK_WIDTH}
        y1={COVERAGE_HEIGHT}
        y2={COVERAGE_HEIGHT}
      />
      <polyline
        className="contig-coverage-line"
        data-testid="contig-coverage-track"
        points={points}
        fill="none"
      />
      {track.map((bucket) => (
        <rect
          key={`bucket-${String(bucket.start)}`}
          className={
            bucket.flagged > 0
              ? "contig-consensus-bucket contig-consensus-bucket--flagged"
              : bucket.covered > 0
                ? "contig-consensus-bucket contig-consensus-bucket--covered"
                : "contig-consensus-bucket"
          }
          data-testid="contig-consensus-bucket"
          data-start={bucket.start}
          data-end={bucket.end}
          data-covered={bucket.covered}
          data-flagged={bucket.flagged}
          x={(bucket.start / referenceLength) * TRACK_WIDTH}
          y={CONSENSUS_TOP}
          width={Math.max(1, ((bucket.end - bucket.start) / referenceLength) * TRACK_WIDTH - 0.5)}
          height={CONSENSUS_HEIGHT}
        >
          <title>
            {`Positions ${grouped(bucket.start + 1)}–${grouped(bucket.end)}: max coverage ${String(bucket.maxCoverage)}, ${grouped(bucket.covered)} covered, ${grouped(bucket.flagged)} flagged`}
          </title>
        </rect>
      ))}
      <line
        className="contig-cursor"
        data-testid="contig-cursor"
        x1={cursorX}
        x2={cursorX}
        y1={0}
        y2={TRACK_HEIGHT}
      />
      <text className="contig-track-axis" x={0} y={TRACK_HEIGHT - 2}>
        1
      </text>
      <text className="contig-track-axis" x={TRACK_WIDTH} y={TRACK_HEIGHT - 2} textAnchor="end">
        {grouped(referenceLength)}
      </text>
      <text className="contig-track-axis" x={bucketWidth} y={12}>
        maximum coverage {String(maxCoverage)}
      </text>
    </svg>
  );
}

function ReadTable({
  reads,
  analysis,
  onJump,
  onRemove,
}: {
  readonly reads: readonly ContigRead[];
  readonly analysis: ReadonlyMap<string, ReadAnalysis>;
  readonly onJump: (position: number) => void;
  readonly onRemove: (readId: string) => void;
}): JSX.Element {
  return (
    <table className="contig-reads" data-testid="contig-reads">
      <caption>
        Imported Sanger reads aligned to the reference; trimming, identity, span and orientation per
        read
      </caption>
      <thead>
        <tr>
          <th scope="col">Read</th>
          <th scope="col">Bases</th>
          <th scope="col">After trim</th>
          <th scope="col">Identity</th>
          <th scope="col">Reference span</th>
          <th scope="col">Orientation</th>
          <th scope="col">Actions</th>
        </tr>
      </thead>
      <tbody>
        {reads.map((read) => {
          const entry = analysis.get(read.readId);
          const remove = (
            <button
              type="button"
              className="link-button"
              data-testid="contig-read-remove"
              aria-label={`Remove ${read.fileName}`}
              onClick={() => {
                onRemove(read.readId);
              }}
            >
              Remove
            </button>
          );
          if (entry === undefined || entry.status === "pending") {
            return (
              <tr key={read.readId} data-testid="contig-read-pending">
                <th scope="row">{read.fileName}</th>
                <td>{grouped(read.trace.baseCalls.length)}</td>
                <td colSpan={5} className="modal__hint">
                  Aligning with the pairwise-alignment operation…
                </td>
              </tr>
            );
          }
          const alignment = entry.alignment;
          if (!alignment.ok) {
            return (
              <tr key={read.readId} data-testid="contig-read-failure" data-code={alignment.code}>
                <th scope="row">{read.fileName}</th>
                <td>{grouped(alignment.trimming.totalBases)}</td>
                <td>{grouped(alignment.trimming.trimmedBases)}</td>
                <td colSpan={3} className="contig-reads__failure">
                  <span className="contig-code">{alignment.code}</span>: {alignment.message}
                </td>
                <td>{remove}</td>
              </tr>
            );
          }
          return (
            <tr
              key={read.readId}
              className="contig-reads__row"
              data-testid="contig-read"
              data-orientation={alignment.orientation}
              data-identity={alignment.identity}
              data-reference-start={alignment.referenceStart}
              data-reference-end={alignment.referenceEnd}
            >
              <th scope="row">
                <button
                  type="button"
                  className="link-button"
                  data-testid="contig-read-name"
                  aria-label={`Move to the start of ${read.fileName}`}
                  onClick={() => {
                    onJump(alignment.referenceStart);
                  }}
                >
                  {read.fileName}
                </button>
              </th>
              <td data-testid="contig-read-bases">{grouped(alignment.trimming.totalBases)}</td>
              <td
                data-testid="contig-read-trimmed"
                data-trimmed={alignment.trimming.trimmedBases}
                title={alignment.trimming.note ?? undefined}
              >
                {grouped(alignment.trimming.trimmedBases)}
              </td>
              <td data-testid="contig-read-identity">{formatIdentity(alignment.identity)}</td>
              <td
                data-testid="contig-read-span"
                data-start={alignment.referenceStart}
                data-end={alignment.referenceEnd}
              >
                {grouped(alignment.referenceStart + 1)}–{grouped(alignment.referenceEnd)}
              </td>
              <td data-testid="contig-read-orientation">
                {alignment.orientation === "forward" ? "forward" : "reverse complement"}
              </td>
              <td>{remove}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function placementsFor(
  reads: readonly ContigRead[],
  analysis: ReadonlyMap<string, ReadAnalysis>,
): readonly ContigPlacement[] {
  const placements: ContigPlacement[] = [];
  for (const read of reads) {
    const entry = analysis.get(read.readId);
    if (entry !== undefined && entry.status === "done" && entry.alignment.ok) {
      placements.push(entry.alignment.placement);
    }
  }
  return placements;
}

function countPlaced(analysis: ReadonlyMap<string, ReadAnalysis>): number {
  let count = 0;
  for (const entry of analysis.values()) {
    if (entry.status === "done" && entry.alignment.ok) count += 1;
  }
  return count;
}

function trackFor(assembly: ContigAssembly | null): readonly ContigTrackBucket[] {
  return assembly === null ? [] : buildContigTrack(assembly.columns);
}

function flaggedFor(assembly: ContigAssembly | null): readonly ContigColumn[] {
  return assembly === null ? [] : assembly.columns.filter((entry) => entry.flagged);
}

type TraceImport =
  | { readonly ok: true; readonly read: ContigRead }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** Run one import through every refusal, returning the read to add. */
async function importOneTrace(
  onImport: ContigDialogProps["onImport"],
  readCount: number,
  nextId: number,
): Promise<TraceImport> {
  const response = await onImport();
  if (response === null) {
    return { ok: false, code: "bridge.unavailable", message: "The trace service did not respond" };
  }
  if (!response.ok) return { ok: false, code: response.code, message: response.message };
  const admission = admitRead(readCount, response.fileName);
  if (!admission.ok) {
    return { ok: false, code: "contig.read-limit", message: admission.message };
  }
  const loaded = loadTrace(response.fileName, response.data);
  if (!loaded.ok) return { ok: false, code: loaded.code, message: loaded.message };
  return {
    ok: true,
    read: {
      readId: `contig-read-${String(nextId)}`,
      fileName: loaded.fileName,
      trace: loaded.trace,
    },
  };
}

function referenceResiduesOf(reference: MoleculeDocument | null): string | null {
  return reference !== null && reference.molecule === "dna" ? reference.residues : null;
}

function referenceLengthOf(assembly: ContigAssembly | null): number {
  return assembly?.columns.length ?? 0;
}

function columnAt(assembly: ContigAssembly | null, position: number): ContigColumn | null {
  return assembly?.columns[position] ?? null;
}

function importLabel(importing: boolean): string {
  return importing ? "Importing…" : "Import trace (.ab1 or .scf)…";
}

function ReferenceHint({
  reference,
}: {
  readonly reference: MoleculeDocument | null;
}): JSX.Element {
  if (reference === null) {
    return (
      <p className="modal__hint" data-testid="contig-no-reference">
        Open a DNA document first. The contig view aligns every imported read to the document that
        is active when the tool opens.
      </p>
    );
  }
  if (reference.molecule !== "dna") {
    return (
      <p className="modal__hint" data-testid="contig-reference-unsupported">
        The active document is {reference.name} ({reference.molecule.toUpperCase()});
        reference-guided alignment needs a DNA document.
      </p>
    );
  }
  return (
    <p className="modal__hint" data-testid="contig-reference">
      Reference {reference.name} · {grouped(reference.residues.length)} bp ·{" "}
      {reference.topology === "circular" ? "circular" : "linear"}
    </p>
  );
}

/** The readout line for one position, or the pointer instruction when none. */
function readoutText(
  column: ContigColumn | null,
  position: number,
  referenceLength: number,
): string {
  return column === null
    ? "Move the pointer over the track or focus it and use the arrow keys."
    : columnText(column, position, referenceLength);
}

function flaggedOrClass(flagged: boolean | undefined): string {
  return flagged === true ? "true" : "false";
}

function ContigAssemblySection({
  assembly,
  reference,
  referenceLength,
  placedReads,
  track,
  position,
  column,
  flaggedColumns,
  onNavigate,
}: {
  readonly assembly: ContigAssembly;
  readonly reference: MoleculeDocument;
  readonly referenceLength: number;
  readonly placedReads: number;
  readonly track: readonly ContigTrackBucket[];
  readonly position: number;
  readonly column: ContigColumn | null;
  readonly flaggedColumns: readonly ContigColumn[];
  readonly onNavigate: (position: number) => void;
}): JSX.Element {
  return (
    <div className="contig-assembly" data-testid="contig-assembly">
      <dl className="contig-summary">
        <div>
          <dt>Reference covered</dt>
          <dd data-testid="contig-covered" data-covered={assembly.coveredPositions}>
            Covered {grouped(assembly.coveredPositions)} of {grouped(referenceLength)} reference
            positions ({formatPercent(assembly.coveredFraction)})
          </dd>
        </div>
        <div>
          <dt>Placed reads</dt>
          <dd data-testid="contig-placed">{String(placedReads)}</dd>
        </div>
        <div>
          <dt>Maximum coverage</dt>
          <dd data-testid="contig-max-coverage">{grouped(assembly.maxCoverage)}</dd>
        </div>
        <div>
          <dt>Flagged columns</dt>
          <dd data-testid="contig-flagged-count">{grouped(assembly.flaggedPositions)}</dd>
        </div>
      </dl>
      {reference.topology === "circular" && (
        <p className="modal__hint" data-testid="contig-origin-warning">
          This reference is circular. A read that spans the origin is aligned linearly, so the
          alignment clips at the reference ends and its coverage is shown on one side only; the
          origin is not joined.
        </p>
      )}
      <CoverageTracks
        track={track}
        referenceLength={referenceLength}
        maxCoverage={assembly.maxCoverage}
        position={position}
        onNavigate={onNavigate}
        onPointer={(fraction) => {
          onNavigate(positionAtFraction(fraction, referenceLength));
        }}
      />
      <div className="contig-navigation">
        <label className="contig-navigation__position">
          <span>Position</span>
          <input
            type="number"
            min={1}
            max={Math.max(referenceLength, 1)}
            value={position + 1}
            data-testid="contig-position"
            onChange={(event) => {
              const parsed = Number.parseInt(event.target.value, 10);
              onNavigate(Number.isFinite(parsed) ? parsed - 1 : 0);
            }}
          />
        </label>
        <button
          type="button"
          className="link-button"
          data-testid="contig-previous"
          onClick={() => {
            onNavigate(stepPosition(position, -1, referenceLength));
          }}
        >
          Previous
        </button>
        <button
          type="button"
          className="link-button"
          data-testid="contig-next"
          onClick={() => {
            onNavigate(stepPosition(position, 1, referenceLength));
          }}
        >
          Next
        </button>
        <span className="modal__hint">
          Arrow keys step one position, Shift+Arrow ten, PageUp/PageDown one hundred, Home/End jump
          to an end.
        </span>
      </div>
      <p
        className="contig-readout"
        id="contig-readout"
        aria-live="polite"
        data-testid="contig-readout"
        data-position={position}
        data-coverage={column?.coverage ?? 0}
        data-consensus={column?.consensus ?? ""}
        data-flagged={flaggedOrClass(column?.flagged)}
        data-reference={column?.referenceBase ?? ""}
      >
        {readoutText(column, position, referenceLength)}
      </p>
      <FlaggedColumns flaggedColumns={flaggedColumns} onNavigate={onNavigate} />
    </div>
  );
}

function FlaggedColumns({
  flaggedColumns,
  onNavigate,
}: {
  readonly flaggedColumns: readonly ContigColumn[];
  readonly onNavigate: (position: number) => void;
}): JSX.Element {
  if (flaggedColumns.length === 0) {
    return (
      <p className="modal__hint" data-testid="contig-no-disagreement">
        No covered column disagrees with the reference or between reads.
      </p>
    );
  }
  return (
    <>
      <h3>Flagged columns</h3>
      {flaggedColumns.length === 0 ? (
        <p className="modal__hint" data-testid="contig-no-disagreement">
          No covered column disagrees with the reference or between reads.
        </p>
      ) : (
        <>
          <table className="contig-disagreement-table">
            <caption>
              Covered columns that disagree with the reference or between reads, with their base
              counts and reason
            </caption>
            <thead>
              <tr>
                <th scope="col">Position</th>
                <th scope="col">Reference</th>
                <th scope="col">Consensus</th>
                <th scope="col">A</th>
                <th scope="col">C</th>
                <th scope="col">G</th>
                <th scope="col">T</th>
                <th scope="col">Coverage</th>
                <th scope="col">Why</th>
              </tr>
            </thead>
            <tbody>
              {flaggedColumns.slice(0, DISAGREEMENT_LIMIT).map((entry) => (
                <tr
                  key={entry.position}
                  data-testid="contig-disagreement"
                  data-position={entry.position}
                  data-reference={entry.referenceBase}
                  data-consensus={entry.consensus ?? ""}
                >
                  <td>
                    <button
                      type="button"
                      className="link-button"
                      data-testid="contig-disagreement-jump"
                      aria-label={`Move to flagged position ${grouped(entry.position + 1)}`}
                      onClick={() => {
                        onNavigate(entry.position);
                      }}
                    >
                      {grouped(entry.position + 1)}
                    </button>
                  </td>
                  <td>{entry.referenceBase}</td>
                  <td>{entry.consensus ?? "none"}</td>
                  <td>{entry.counts.A}</td>
                  <td>{entry.counts.C}</td>
                  <td>{entry.counts.G}</td>
                  <td>{entry.counts.T}</td>
                  <td>{entry.coverage}</td>
                  <td>{reasonsFor(entry)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {flaggedColumns.length > DISAGREEMENT_LIMIT && (
            <p className="modal__hint" data-testid="contig-disagreement-truncated">
              Showing the first {String(DISAGREEMENT_LIMIT)} of {grouped(flaggedColumns.length)}{" "}
              flagged columns.
            </p>
          )}
        </>
      )}
    </>
  );
}

/**
 * Reference-guided contig view. Read-only: it submits no document command and
 * creates no document kind, so the reference keeps its revision, dirty state
 * and History while reads are imported, aligned, compared and removed.
 */
export function ContigDialog({ reference, onImport, onClose }: ContigDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [reads, setReads] = useState<readonly ContigRead[]>([]);
  const [analysis, setAnalysis] = useState<ReadonlyMap<string, ReadAnalysis>>(new Map());
  const [error, setError] = useState<ContigError | null>(null);
  const [importing, setImporting] = useState(false);
  const [cursor, setCursor] = useState(0);
  const nextReadId = useRef(1);

  const referenceResidues = referenceResiduesOf(reference);

  useEffect(() => {
    if (reference === null || reference.molecule !== "dna" || reads.length === 0) {
      setAnalysis(new Map());
      return undefined;
    }
    let cancelled = false;
    const engine = traceScienceEngine();
    void (async () => {
      const next = new Map<string, ReadAnalysis>();
      for (const read of reads) next.set(read.readId, { status: "pending" });
      setAnalysis(new Map(next));
      for (const read of reads) {
        let outcome: ContigReadAlignment;
        try {
          outcome = await alignReadToReference(engine, read.trace, reference);
        } catch (failure: unknown) {
          outcome = {
            ok: false,
            code: "contig.alignment-failed",
            message: failure instanceof Error ? failure.message : "The alignment failed",
            trimming: describeTrimming(read.trace),
          };
        }
        if (cancelled) return;
        next.set(read.readId, { status: "done", alignment: outcome });
        setAnalysis(new Map(next));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [reads, reference]);

  const assembly = useMemo(
    () =>
      referenceResidues === null
        ? null
        : buildContigColumns(referenceResidues, placementsFor(reads, analysis)),
    [analysis, reads, referenceResidues],
  );

  const placedReads = useMemo(() => countPlaced(analysis), [analysis]);

  const track = useMemo(() => trackFor(assembly), [assembly]);

  const referenceLength = referenceLengthOf(assembly);
  const position = clampPosition(cursor, referenceLength);
  const column = columnAt(assembly, position);
  const flaggedColumns = useMemo(() => flaggedFor(assembly), [assembly]);

  const navigate = (next: number): void => {
    setCursor(clampPosition(next, referenceLength));
  };

  const importTrace = async (): Promise<void> => {
    if (importing) return;
    setImporting(true);
    setError(null);
    try {
      const imported = await importOneTrace(onImport, reads.length, nextReadId.current);
      if (!imported.ok) {
        setError({ code: imported.code, message: imported.message });
        return;
      }
      nextReadId.current += 1;
      setReads((current) => [...current, imported.read]);
    } finally {
      setImporting(false);
    }
  };

  const removeRead = (readId: string): void => {
    setReads((current) => current.filter((read) => read.readId !== readId));
    setAnalysis((current) => {
      const next = new Map(current);
      next.delete(readId);
      return next;
    });
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal modal--wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="contig-dialog-title"
        data-testid="contig-dialog"
      >
        <header className="modal__header">
          <h2 id="contig-dialog-title">Contig View</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          <div className="contig-import">
            <button
              type="button"
              className="link-button"
              data-testid="contig-import"
              disabled={importing}
              onClick={() => {
                void importTrace();
              }}
            >
              {importLabel(importing)}
            </button>
            <span className="modal__hint" data-testid="contig-count">
              {grouped(reads.length)} of {String(CONTIG_MAX_READS)} reads · one file per import
            </span>
          </div>
          <p className="modal__hint">
            Reads are view-owned analysis inputs. They are never added to the tabs, saved, versioned
            or given a History, and the reference document is never written.
          </p>
          {error !== null && (
            <p className="modal__error" role="alert" data-testid="contig-error">
              <span data-testid="contig-error-code">{error.code}</span>: {error.message}
            </p>
          )}
          <ReferenceHint reference={reference} />
          {reads.length === 0 && (
            <p className="modal__hint" data-testid="contig-empty-state">
              Import at least {String(CONTIG_MIN_READS)} Sanger traces to compare them against the
              active reference. This is reference-guided alignment only: reads are not assembled de
              novo.
            </p>
          )}
          {reads.length > 0 && (
            <ReadTable reads={reads} analysis={analysis} onJump={navigate} onRemove={removeRead} />
          )}
          {reads.length === 1 && (
            <p className="modal__hint" data-testid="contig-single-read">
              One read is aligned and shown; a comparison needs at least {String(CONTIG_MIN_READS)}.
            </p>
          )}
          {assembly !== null && reference !== null && (
            <ContigAssemblySection
              assembly={assembly}
              reference={reference}
              referenceLength={referenceLength}
              placedReads={placedReads}
              track={track}
              position={position}
              column={column}
              flaggedColumns={flaggedColumns}
              onNavigate={navigate}
            />
          )}
          <div className="contig-unavailable" data-testid="contig-unavailable">
            <h3>What this surface does and does not do</h3>
            <ul>
              <li>
                Reference-guided alignment only. Every read is aligned to the active DNA reference
                with the existing <code>pairwise-alignment</code> operation; reads are not assembled
                de novo and no contig sequence is constructed.
              </li>
              <li>
                The consensus is a display calculation over the aligned reads. It is never written
                to the document, which keeps its revision, dirty state and History.
              </li>
              <li>
                An uncovered column has no consensus at all; no base is invented for it. A column
                covered by one read reports that read&apos;s base and flags it when it differs from
                the reference.
              </li>
              <li>
                Trimming: ends are trimmed while the stored confidence byte is below{" "}
                {String(TRACE_TRIM_QUALITY_THRESHOLD)} of the 0-255 range (the format&apos;s own
                value, not Phred; a byte at the cutoff is kept). A read without stored quality is
                aligned whole, and a read that trims below {String(CONTIG_TRIM_MIN_BASES)} bases is
                refused by name.
              </li>
              <li>
                Orientation: each read is aligned forward and as its reverse complement; the higher
                operation score wins and an exact tie stays forward.
              </li>
              <li>
                Plurality tie: a tie is reported as a tie and the shown base is the first tied base
                in A, C, G, T order; it is a display rule, not an allele call.
              </li>
              <li>
                On a circular reference an origin-spanning read is aligned linearly, so it clips at
                the reference ends instead of wrapping.
              </li>
              <li>
                An aligned block that occurs more than once in the reference is placed at its
                leftmost occurrence.
              </li>
              <li>
                Multi-read export, editing, quality-weighted consensus, paired-end handling and a
                contig document kind are absent.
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
