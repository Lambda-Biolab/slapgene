import {
  Fragment,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type JSX,
  type RefObject,
} from "react";
import type { MoleculeDocument } from "@slapgene/core";
import { MenuSurface, type MenuItemModel } from "@slapgene/ui";
import {
  ENZYME_HIGHLIGHT_GOLD,
  projectEnzymeHighlights,
  type EnzymeSiteHighlightRef,
} from "@slapgene/ove-adapter";

import { DataTable, type DataTableColumn } from "./DataTable";
import { sortByNumbers, sortByStrings } from "../tables";
import {
  DEFAULT_ENZYME_SORT,
  ENZYME_POPUP_ACTIONS,
  buildEnzymeFragmentBar,
  buildEnzymeTooltipFacts,
  computeDigest,
  computeEnzymeSites,
  enzymePopupSort,
  enzymeScienceEngine,
  nextEnzymeSort,
  orderEnzymeRows,
  selectedEnzymeDefinitions,
  type DigestAnalysis,
  type DigestOutcome,
  type EnzymeOverviewRow,
  type EnzymePopupAction,
  type EnzymeSiteAnalysis,
  type EnzymeSiteOutcome,
  type EnzymeSiteRow,
  type EnzymeSortKey,
  type EnzymeSortState,
  type EnzymeTooltipFacts,
} from "../enzyme-model";
import { ENZYME_CATALOG_CAVEAT } from "../enzyme-catalog-note";
import { enzymeSiteHighlights, useEnzymeSiteHighlights } from "../enzyme-site-highlight";

type OverviewPresentation = "numbers" | "lines";

const POPUP_LABELS: Readonly<Record<EnzymePopupAction, string>> = {
  "expand-all": "Expand All",
  "collapse-all": "Collapse All",
  "sort-distance": "Sort by Distance from Selection",
  "sort-visibility": "Sort by Visibility",
};

const POPUP_ITEMS: readonly MenuItemModel[] = ENZYME_POPUP_ACTIONS.map((action) => ({
  id: action,
  label: POPUP_LABELS[action],
  shortcut: null,
  unavailable: false,
  reason: null,
}));

const POPUP_ACTIONS: ReadonlySet<string> = new Set(ENZYME_POPUP_ACTIONS);

function isPopupAction(id: string): id is EnzymePopupAction {
  return POPUP_ACTIONS.has(id);
}

/** The eye control's explanation when the shell has not wired the callback. */
const VISIBILITY_OWNER_NOTE =
  "The app shell (App.tsx / ViewPanel) owns enzyme visibility; it has not passed " +
  "the onToggleEnzymeVisibility callback yet.";

const SORT_MARKER: Readonly<Record<"ascending" | "descending", string>> = {
  ascending: "▲",
  descending: "▼",
};

/**
 * The recognition sequence, with a triangle row under its distinct cut offsets.
 *
 * The offsets are the catalog's 0-based `cutFwd`/`cutRev` facts, so the drawing
 * shows where the science cuts without deriving a second position. The sequence
 * stays one unbroken string; the triangles are a monospace row beneath it.
 */
function recognitionSequenceWithCuts(facts: EnzymeTooltipFacts): JSX.Element {
  const offsets = [...new Set([facts.topCutOffset, facts.bottomCutOffset])].sort(
    (left, right) => left - right,
  );
  const width = facts.recognitionSequence.length + 1;
  return (
    <>
      <span className="data-table__mono" data-testid="enzyme-tooltip-sequence">
        {facts.recognitionSequence}
      </span>
      <span
        className="data-table__mono"
        aria-hidden="true"
        data-testid="enzyme-tooltip-cut-row"
        style={{
          display: "grid",
          gridTemplateColumns: `repeat(${String(width)}, 1ch)`,
          width: `${String(width)}ch`,
        }}
      >
        {offsets.map((offset) => (
          <span
            key={offset}
            data-testid="enzyme-tooltip-cut"
            data-offset={String(offset)}
            style={{ gridColumn: String(offset + 1) }}
          >
            ▾
          </span>
        ))}
      </span>
    </>
  );
}

/** One catalog enzyme's definition, as the selection resolves it. */
type EnzymeDefinitionEntry = ReturnType<typeof selectedEnzymeDefinitions>[number];

/** One site's mark on an overview track. */
type EnzymePosition = EnzymeOverviewRow["positions"][number];

/** The successful site search, or null when there is none. */
function okOutcomeOf(outcome: EnzymeSiteOutcome | null): EnzymeSiteAnalysis | null {
  if (outcome === null || !outcome.ok) return null;
  return outcome;
}

/** The open document's id, or null when none is open. */
function documentIdOf(document: MoleculeDocument | null): string | null {
  return document === null ? null : document.documentId;
}

/** The open document's length, or 0 when none is open. */
function documentResidueCount(document: MoleculeDocument | null): number {
  return document === null ? 0 : document.residues.length;
}

/** The summary line above the noncutter banner. */
function outcomeSummaryText(outcome: EnzymeSiteOutcome | null, enzymeCount: number): string {
  if (outcome === null) return `Finding sites for ${String(enzymeCount)} selected enzymes…`;
  if (!outcome.ok) return "The site search was refused";
  const blocked =
    outcome.blockedSiteCount === 0
      ? ""
      : ` · ${String(outcome.blockedSiteCount)} blocked by methylation`;
  return `${String(outcome.siteCount)} site${outcome.siteCount === 1 ? "" : "s"} for ${String(
    outcome.enzymeNames.length,
  )} selected enzyme${outcome.enzymeNames.length === 1 ? "" : "s"}${blocked}`;
}

/** The highlight projection's first diagnostic, or null when nothing is projected. */
function highlightRefusalOf(
  document: MoleculeDocument | null,
  refs: readonly EnzymeSiteHighlightRef[],
): ReturnType<typeof projectEnzymeHighlights>["diagnostics"][number] | null {
  if (document === null || refs.length === 0) return null;
  return (
    projectEnzymeHighlights(refs, {
      documentId: document.documentId,
      surfaceId: "enzymes-view",
    }).diagnostics[0] ?? null
  );
}

/** The sort state a column header reports to assistive technology. */
function ariaSortFor(
  sort: EnzymeSortState,
  key: EnzymeSortKey,
): "ascending" | "descending" | "none" {
  return sort.key === key ? sort.direction : "none";
}

/** The glyph a column header shows for its sort state. */
function sortMarkerFor(sort: EnzymeSortState, key: EnzymeSortKey): string {
  return sort.key === key ? SORT_MARKER[sort.direction] : "⇅";
}

/** The tooltip facts, built only for the row whose tooltip is open. */
function factsOf(
  tooltipOpen: boolean,
  definition: EnzymeDefinitionEntry | undefined,
  sites: readonly EnzymeSiteRow[] | undefined,
  document: MoleculeDocument,
): EnzymeTooltipFacts | null {
  if (!tooltipOpen || definition === undefined) return null;
  return buildEnzymeTooltipFacts(definition, sites ?? [], document);
}

/** The accessible name of one site row. */
function siteRowLabelOf(row: EnzymeSiteRow, highlightedIds: ReadonlySet<string>): string {
  const suffix = highlightedIds.has(row.id) ? ", highlighted" : "";
  return `${row.enzyme} cut ${String(row.cutPosition)}${suffix}`;
}

/** The text the site table filters on. */
function siteFilterTextOf(row: EnzymeSiteRow): string {
  return `${row.enzyme} ${row.recognitionSequence} ${row.strandLabel} ${row.overhang}`;
}

/** The empty state of the site table. */
function noSitesHintOf(enzymeNames: readonly string[]): string {
  return `${enzymeNames.join(", ")} ${
    enzymeNames.length === 1 ? "has" : "have"
  } no recognition site in this document; the table never invents one.`;
}

/** The summary line above the noncutter banner. */
function OverviewSummary({
  outcome,
  enzymeCount,
}: {
  readonly outcome: EnzymeSiteOutcome | null;
  readonly enzymeCount: number;
}): JSX.Element {
  return (
    <p className="view-panel__summary" data-testid="enzymes-summary">
      {outcomeSummaryText(outcome, enzymeCount)}
    </p>
  );
}

/** The noncutter count and its disclosure toggle. */
function EnzymesBanner({
  outcome,
  noncuttersOpen,
  onToggleNoncutters,
}: {
  readonly outcome: EnzymeSiteAnalysis | null;
  readonly noncuttersOpen: boolean;
  readonly onToggleNoncutters: () => void;
}): JSX.Element | null {
  if (outcome === null) return null;
  return (
    <div className="enzyme-banner" data-testid="enzymes-banner">
      <span data-testid="enzymes-noncutter-count">
        {String(outcome.noncutterCount)} noncutter
        {outcome.noncutterCount === 1 ? "" : "s"} in this selection
        {outcome.noncutterCount === 0 ? "" : ` of ${String(outcome.enzymeNames.length)}`}
      </span>
      <button
        type="button"
        className="link-button"
        aria-expanded={noncuttersOpen}
        aria-controls="enzyme-noncutters"
        onClick={onToggleNoncutters}
        data-testid="view-noncutters"
      >
        {noncuttersOpen ? "Hide noncutters" : "View noncutters"} ({String(outcome.noncutterCount)})
      </button>
    </div>
  );
}

/** The named site-search refusal. */
function EnzymesError({
  outcome,
}: {
  readonly outcome: EnzymeSiteOutcome | null;
}): JSX.Element | null {
  if (outcome === null || outcome.ok) return null;
  return (
    <p className="modal__error" role="alert" data-testid="enzymes-error">
      <span data-testid="enzymes-error-code">{outcome.code}</span>: {outcome.message}
    </p>
  );
}

/** The selected enzymes that cut nothing in this document. */
function NoncuttersPanel({
  outcome,
  document,
  open,
}: {
  readonly outcome: EnzymeSiteAnalysis | null;
  readonly document: MoleculeDocument;
  readonly open: boolean;
}): JSX.Element | null {
  if (outcome === null || !open) return null;
  return (
    <section
      className="enzyme-noncutters"
      id="enzyme-noncutters"
      aria-label="Noncutters"
      data-testid="noncutter-panel"
    >
      <h3 className="view-panel__heading view-panel__heading--inline">
        Noncutters in {document.name}
      </h3>
      {outcome.noncutters.length === 0 ? (
        <p className="view-panel__summary" data-testid="noncutters-empty">
          No noncutters: all {String(outcome.enzymeNames.length)} selected enzymes have a
          recognition site in this document.
        </p>
      ) : (
        <>
          <p className="view-panel__summary" data-testid="noncutters-summary">
            {String(outcome.noncutters.length)} of {String(outcome.enzymeNames.length)} selected
            enzymes cut nothing here. A site that straddles the circular origin counts once.
          </p>
          <ul className="enzyme-noncutters__list">
            {outcome.noncutters.map((row) => (
              <li key={row.id} data-testid="noncutter-row">
                <span data-testid="noncutter-name">{row.enzyme}</span>
                <span className="data-table__mono" data-testid="noncutter-site">
                  {row.recognitionSequence}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** One row's site marks, drawn as lines under the overview. */
function CutTrack({
  positions,
  label,
  testId,
  positionTestId,
  markPercent,
}: {
  readonly positions: readonly EnzymePosition[];
  readonly label: string;
  readonly testId: string;
  readonly positionTestId: string;
  readonly markPercent: (cutPosition: number) => number;
}): JSX.Element {
  return (
    <div className="enzyme-overview__track" role="img" aria-label={label} data-testid={testId}>
      {positions.map((position) => (
        <span
          key={position.id}
          className="enzyme-overview__line"
          data-testid={positionTestId}
          data-cut={String(position.cutPosition)}
          data-wraps={position.wrapsOrigin ? "true" : "false"}
          title={position.lineLabel}
          style={{ left: `${String(markPercent(position.cutPosition))}%` }}
        />
      ))}
    </div>
  );
}

/** The location cell in the Numbers or Lines presentation. */
function LocationCell({
  row,
  presentation,
  markPercent,
}: {
  readonly row: EnzymeOverviewRow;
  readonly presentation: OverviewPresentation;
  readonly markPercent: (cutPosition: number) => number;
}): JSX.Element {
  if (presentation === "numbers") {
    return <span data-testid="enzyme-overview-location-numbers">{row.positionsLabel}</span>;
  }
  if (row.cutCount === 0) {
    return (
      <span className="data-table__cell-hint" data-testid="enzyme-overview-location-lines">
        no sites
      </span>
    );
  }
  return (
    <CutTrack
      positions={row.positions}
      label={`${row.enzyme}: ${row.positionsLabel}`}
      testId="enzyme-overview-location-lines"
      positionTestId="enzyme-overview-line"
      markPercent={markPercent}
    />
  );
}

/** The eye control: one click reports the enzyme upward. */
function VisibilityButton({
  enzyme,
  hidden,
  onToggle,
}: {
  readonly enzyme: string;
  readonly hidden: boolean;
  readonly onToggle: ((enzyme: string) => void) | undefined;
}): JSX.Element {
  return (
    <button
      type="button"
      className="link-button"
      aria-pressed={!hidden}
      aria-label={`${hidden ? "Show" : "Hide"} ${enzyme}`}
      title={
        onToggle === undefined
          ? VISIBILITY_OWNER_NOTE
          : `${hidden ? "Show" : "Hide"} ${enzyme} on the map`
      }
      disabled={onToggle === undefined}
      data-testid="enzyme-overview-visibility"
      data-hidden={hidden ? "true" : "false"}
      onClick={() => {
        onToggle?.(enzyme);
      }}
    >
      <span aria-hidden="true">{hidden ? "○" : "●"}</span>
    </button>
  );
}

/** The tooltip's disclosure trigger. */
function TooltipTrigger({
  enzyme,
  open,
  tooltipId,
  onToggle,
}: {
  readonly enzyme: string;
  readonly open: boolean;
  readonly tooltipId: string;
  readonly onToggle: (enzyme: string) => void;
}): JSX.Element {
  return (
    <button
      type="button"
      className="link-button"
      aria-expanded={open}
      aria-controls={tooltipId}
      aria-label={`Site facts for ${enzyme}`}
      aria-describedby={open ? tooltipId : undefined}
      onClick={() => {
        onToggle(enzyme);
      }}
      data-testid="enzyme-tooltip-trigger"
    >
      <span aria-hidden="true">ⓘ</span>
    </button>
  );
}

/** The catalog facts for the row whose tooltip is open. */
function TooltipRow({
  open,
  facts,
  tooltipId,
}: {
  readonly open: boolean;
  readonly facts: EnzymeTooltipFacts | null;
  readonly tooltipId: string;
}): JSX.Element | null {
  if (!open || facts === null) return null;
  return (
    <tr data-testid="enzyme-tooltip-row">
      <td className="data-table__cell" colSpan={4}>
        <div
          id={tooltipId}
          role="note"
          aria-label={`${facts.enzyme} site facts`}
          className="enzyme-noncutters"
          data-testid="enzyme-tooltip-panel"
        >
          <p className="view-panel__summary">
            <strong>{facts.enzyme}</strong> · {facts.overhangLabel} · {String(facts.siteCount)} site
            {facts.siteCount === 1 ? "" : "s"} · {String(facts.recognitionLength)} bp recognition
            site · cuts {String(facts.topCutOffset)}/{String(facts.bottomCutOffset)} (0-based from
            the site start)
          </p>
          <p data-testid="enzyme-tooltip-facts">{recognitionSequenceWithCuts(facts)}</p>
          <ul className="view-panel__summary" data-testid="enzyme-tooltip-warnings">
            {facts.warnings.map((warning) => (
              <li key={warning} data-testid="enzyme-tooltip-warning">
                {warning}
              </li>
            ))}
          </ul>
        </div>
      </td>
    </tr>
  );
}

/** The digest's fragment bar, sized from the science lengths. */
function FragmentBar({
  row,
  digest,
  markPercent,
}: {
  readonly row: EnzymeOverviewRow;
  readonly digest: DigestAnalysis;
  readonly markPercent: (cutPosition: number) => number;
}): JSX.Element {
  const bar = buildEnzymeFragmentBar(row.enzyme, digest.rows, digest.topology, row.cutCount);
  return (
    <div>
      <CutTrack
        positions={row.positions}
        label={`${row.enzyme} cuts: ${row.positionsLabel}`}
        testId="enzyme-fragments-cuts"
        positionTestId="enzyme-fragment-cut"
        markPercent={markPercent}
      />
      <p className="data-table__cell-hint" data-testid="enzyme-fragments-summary">
        {bar.summary}
      </p>
      <div
        role="img"
        aria-label={`${row.enzyme} fragments: ${bar.sizes
          .map((length) => `${length.toLocaleString("en-US")} bp`)
          .join(", ")}`}
        data-testid="enzyme-fragment-bar"
        style={{
          display: "flex",
          width: "100%",
          border: "1px solid var(--og-color-border-subtle)",
          borderRadius: "var(--og-radius-sm)",
          overflow: "hidden",
        }}
      >
        {bar.segments.map((segment, segmentIndex) => (
          <span
            key={segment.id}
            data-testid="enzyme-fragment-segment"
            data-length={String(segment.length)}
            title={`${segment.rangeLabel}: ${segment.length.toLocaleString("en-US")} bp`}
            style={{
              width: `${String(segment.percent)}%`,
              minWidth: 0,
              padding: "var(--og-space-1) var(--og-space-2)",
              background:
                segmentIndex % 2 === 0
                  ? "var(--og-color-accent-soft)"
                  : "var(--og-color-surface-sunken)",
              borderRight: "1px solid var(--og-color-border-subtle)",
              overflow: "hidden",
              whiteSpace: "nowrap",
              fontSize: "var(--og-font-size-xs)",
            }}
          >
            <span data-testid="enzyme-fragment-size">
              {segment.length.toLocaleString("en-US")} bp
            </span>
          </span>
        ))}
      </div>
    </div>
  );
}

/** One expanded row's fragments: empty, loading, refused or drawn. */
function FragmentBody({
  row,
  digest,
  markPercent,
}: {
  readonly row: EnzymeOverviewRow;
  readonly digest: DigestOutcome | undefined;
  readonly markPercent: (cutPosition: number) => number;
}): JSX.Element {
  if (row.cutCount === 0) {
    return (
      <p className="data-table__cell-hint" data-testid="enzyme-fragments-empty">
        No recognition sites, so there are no fragments to show.
      </p>
    );
  }
  if (digest === undefined) {
    return (
      <p
        className="data-table__cell-hint"
        aria-live="polite"
        data-testid="enzyme-fragments-loading"
      >
        Digesting {row.enzyme}…
      </p>
    );
  }
  if (!digest.ok) {
    return (
      <p className="modal__error" role="alert" data-testid="enzyme-fragments-error">
        <span data-testid="enzyme-fragments-error-code">{digest.code}</span>: {digest.message}
      </p>
    );
  }
  return <FragmentBar row={row} digest={digest} markPercent={markPercent} />;
}

/** The fragments row under an expanded overview row. */
function FragmentsRow({
  row,
  expanded,
  digest,
  fragmentsId,
  markPercent,
}: {
  readonly row: EnzymeOverviewRow;
  readonly expanded: boolean;
  readonly digest: DigestOutcome | undefined;
  readonly fragmentsId: string;
  readonly markPercent: (cutPosition: number) => number;
}): JSX.Element | null {
  if (!expanded) return null;
  return (
    <tr data-testid="enzyme-fragments-row">
      <td className="data-table__cell" colSpan={4} id={fragmentsId}>
        <FragmentBody row={row} digest={digest} markPercent={markPercent} />
      </td>
    </tr>
  );
}

/** One overview row, its tooltip row and its fragments row. */
function OverviewRow({
  row,
  baseId,
  document,
  presentation,
  expanded,
  hiddenSet,
  digests,
  tooltip,
  definitionsByName,
  siteRowsByEnzyme,
  markPercent,
  onToggleExpanded,
  onToggleEnzymeVisibility,
  onToggleTooltip,
}: {
  readonly row: EnzymeOverviewRow;
  readonly baseId: string;
  readonly document: MoleculeDocument;
  readonly presentation: OverviewPresentation;
  readonly expanded: ReadonlySet<string>;
  readonly hiddenSet: ReadonlySet<string>;
  readonly digests: Readonly<Record<string, DigestOutcome>>;
  readonly tooltip: string | null;
  readonly definitionsByName: ReadonlyMap<string, EnzymeDefinitionEntry>;
  readonly siteRowsByEnzyme: ReadonlyMap<string, readonly EnzymeSiteRow[]>;
  readonly markPercent: (cutPosition: number) => number;
  readonly onToggleExpanded: (enzyme: string) => void;
  readonly onToggleEnzymeVisibility: ((enzyme: string) => void) | undefined;
  readonly onToggleTooltip: (enzyme: string) => void;
}): JSX.Element {
  const isExpanded = expanded.has(row.enzyme);
  const isHidden = hiddenSet.has(row.enzyme);
  const digest = digests[row.enzyme];
  const fragmentsId = `${baseId}-fragments-${row.enzyme}`;
  const tooltipId = `${baseId}-tooltip-${row.enzyme}`;
  const tooltipOpen = tooltip === row.enzyme;
  const facts = factsOf(
    tooltipOpen,
    definitionsByName.get(row.enzyme),
    siteRowsByEnzyme.get(row.enzyme),
    document,
  );
  return (
    <Fragment>
      <tr
        className="data-table__row"
        data-testid="enzyme-overview-row"
        data-enzyme={row.enzyme}
        data-hidden={isHidden ? "true" : "false"}
      >
        <td className="data-table__cell">
          <button
            type="button"
            className="link-button"
            aria-expanded={isExpanded}
            aria-controls={fragmentsId}
            aria-label={`${isExpanded ? "Collapse" : "Expand"} ${row.enzyme} fragments`}
            onClick={() => {
              onToggleExpanded(row.enzyme);
            }}
            data-testid="enzyme-overview-expand"
          >
            <span aria-hidden="true">{isExpanded ? "▾" : "▸"}</span>
          </button>
        </td>
        <td className="data-table__cell data-table__cell--name">
          <span data-testid="enzyme-overview-name" data-hidden={isHidden ? "true" : "false"}>
            {row.enzyme}
          </span>
          {isHidden && <span className="data-table__cell-hint"> hidden</span>}
          <VisibilityButton
            enzyme={row.enzyme}
            hidden={isHidden}
            onToggle={onToggleEnzymeVisibility}
          />
          <TooltipTrigger
            enzyme={row.enzyme}
            open={tooltipOpen}
            tooltipId={tooltipId}
            onToggle={onToggleTooltip}
          />
        </td>
        <td className="data-table__cell">
          <span data-testid="enzyme-overview-sites">{String(row.cutCount)}</span>
        </td>
        <td className="data-table__cell">
          <LocationCell row={row} presentation={presentation} markPercent={markPercent} />
        </td>
      </tr>
      <TooltipRow open={tooltipOpen} facts={facts} tooltipId={tooltipId} />
      <FragmentsRow
        row={row}
        expanded={isExpanded}
        digest={digest}
        fragmentsId={fragmentsId}
        markPercent={markPercent}
      />
    </Fragment>
  );
}

/** One sortable overview column header. */
function SortHeader({
  label,
  sortKey,
  testId,
  sort,
  onSort,
}: {
  readonly label: string;
  readonly sortKey: EnzymeSortKey;
  readonly testId: string;
  readonly sort: EnzymeSortState;
  readonly onSort: (key: EnzymeSortKey) => void;
}): JSX.Element {
  return (
    <th scope="col" aria-sort={ariaSortFor(sort, sortKey)}>
      <button
        type="button"
        className="data-table__sort"
        onClick={() => {
          onSort(sortKey);
        }}
        data-testid={testId}
      >
        <span>{label}</span>
        <span className="data-table__sort-marker" aria-hidden="true">
          {sortMarkerFor(sort, sortKey)}
        </span>
      </button>
    </th>
  );
}

/** The overview's two empty states. */
function OverviewEmptyStates({
  overviewCount,
  visibleCount,
  filter,
}: {
  readonly overviewCount: number;
  readonly visibleCount: number;
  readonly filter: string;
}): JSX.Element | null {
  if (overviewCount === 0) {
    return (
      <div className="data-table__empty" data-testid="enzyme-overview-empty">
        <p className="data-table__empty-title">No enzymes in the selected set</p>
        <p className="data-table__empty-hint">
          Choose at least one catalog enzyme to build the site overview.
        </p>
      </div>
    );
  }
  if (visibleCount > 0) return null;
  return (
    <div className="data-table__empty" data-testid="enzyme-overview-filtered-empty">
      <p className="data-table__empty-title">No rows match “{filter.trim()}”.</p>
      <p className="data-table__empty-hint">Clear the filter to see every row.</p>
    </div>
  );
}

/** The set name and how much of it the visibility set hides. */
function OverviewSelectionLine({
  overviewCount,
  hiddenInOverview,
  enzymeSetName,
}: {
  readonly overviewCount: number;
  readonly hiddenInOverview: number;
  readonly enzymeSetName: string | null;
}): JSX.Element {
  return (
    <p className="data-table__selection">
      <span data-testid="enzyme-overview-set">{enzymeSetName ?? "Custom selection"}</span>
      {" · "}
      <span data-testid="enzyme-overview-selection">
        {hiddenInOverview === 0
          ? `${String(overviewCount)} selected enzyme${overviewCount === 1 ? "" : "s"}`
          : `${String(overviewCount - hiddenInOverview)} of ${String(
              overviewCount,
            )} selected enzymes visible`}
      </span>
    </p>
  );
}

/** The popup trigger: the measured menu opens under the button. */
function OverviewPopupButton({
  open,
  buttonRef,
  onOpen,
  onClose,
}: {
  readonly open: boolean;
  readonly buttonRef: RefObject<HTMLButtonElement>;
  readonly onOpen: (x: number, y: number) => void;
  readonly onClose: () => void;
}): JSX.Element {
  return (
    <button
      ref={buttonRef}
      type="button"
      className="link-button"
      aria-haspopup="menu"
      aria-expanded={open}
      aria-label="Sort and expand options"
      onClick={() => {
        if (open) {
          onClose();
          return;
        }
        const rect = buttonRef.current?.getBoundingClientRect();
        onOpen(rect?.left ?? 24, (rect?.bottom ?? 24) + 4);
      }}
      data-testid="enzyme-overview-popup"
    >
      ⇅
    </button>
  );
}

/** The site overview: presentation toggle, sort headers, rows and empty states. */
function SiteOverview({
  outcome,
  document,
  baseId,
  overview,
  visibleRows,
  definitionsByName,
  siteRowsByEnzyme,
  hiddenSet,
  enzymeSetName,
  filter,
  presentation,
  sort,
  expanded,
  digests,
  tooltip,
  popupOpen,
  popupButtonRef,
  markPercent,
  onFilter,
  onPresentation,
  onSort,
  onToggleExpanded,
  onToggleTooltip,
  onToggleEnzymeVisibility,
  onOpenPopup,
  onClosePopup,
}: {
  readonly outcome: EnzymeSiteAnalysis | null;
  readonly document: MoleculeDocument;
  readonly baseId: string;
  readonly overview: readonly EnzymeOverviewRow[];
  readonly visibleRows: readonly EnzymeOverviewRow[];
  readonly definitionsByName: ReadonlyMap<string, EnzymeDefinitionEntry>;
  readonly siteRowsByEnzyme: ReadonlyMap<string, readonly EnzymeSiteRow[]>;
  readonly hiddenSet: ReadonlySet<string>;
  readonly enzymeSetName: string | null;
  readonly filter: string;
  readonly presentation: OverviewPresentation;
  readonly sort: EnzymeSortState;
  readonly expanded: ReadonlySet<string>;
  readonly digests: Readonly<Record<string, DigestOutcome>>;
  readonly tooltip: string | null;
  readonly popupOpen: boolean;
  readonly popupButtonRef: RefObject<HTMLButtonElement>;
  readonly markPercent: (cutPosition: number) => number;
  readonly onFilter: (value: string) => void;
  readonly onPresentation: (value: OverviewPresentation) => void;
  readonly onSort: (key: EnzymeSortKey) => void;
  readonly onToggleExpanded: (enzyme: string) => void;
  readonly onToggleTooltip: (enzyme: string) => void;
  readonly onToggleEnzymeVisibility: ((enzyme: string) => void) | undefined;
  readonly onOpenPopup: (x: number, y: number) => void;
  readonly onClosePopup: () => void;
}): JSX.Element | null {
  if (outcome === null) return null;
  const hiddenInOverview = overview.filter((row) => hiddenSet.has(row.enzyme)).length;
  return (
    <section aria-label="Site overview" data-testid="enzyme-overview">
      <div className="view-panel__table-heading">
        <h3 className="view-panel__heading view-panel__heading--inline">Site overview</h3>
        <div role="group" aria-label="Site overview presentation" className="enzyme-overview">
          <button
            type="button"
            className="link-button"
            aria-pressed={presentation === "numbers"}
            onClick={() => {
              onPresentation("numbers");
            }}
            data-testid="overview-numbers"
          >
            Numbers
          </button>
          <button
            type="button"
            className="link-button"
            aria-pressed={presentation === "lines"}
            onClick={() => {
              onPresentation("lines");
            }}
            data-testid="overview-lines"
          >
            Lines
          </button>
          <OverviewPopupButton
            open={popupOpen}
            buttonRef={popupButtonRef}
            onOpen={onOpenPopup}
            onClose={onClosePopup}
          />
        </div>
      </div>

      <div className="data-table__toolbar">
        <label className="data-table__filter">
          <span className="data-table__filter-label">Filter</span>
          <input
            type="search"
            className="data-table__filter-input"
            value={filter}
            placeholder="Filter site overview"
            aria-label="Filter Site overview"
            onChange={(event) => {
              onFilter(event.target.value);
            }}
            data-testid="enzyme-overview-filter"
          />
        </label>
        <span className="data-table__count" data-testid="enzyme-overview-count">
          {String(visibleRows.length)} of {String(overview.length)} rows
        </span>
      </div>

      <div className="data-table__scroll">
        <table
          className="data-table__grid"
          aria-label="Site overview"
          data-testid="enzyme-overview-table"
        >
          <thead>
            <tr>
              <th scope="col">
                <span className="og-visually-hidden">Fragments</span>
              </th>
              <SortHeader
                label="Enzyme"
                sortKey="enzyme"
                testId="enzyme-overview-sort-enzyme"
                sort={sort}
                onSort={onSort}
              />
              <SortHeader
                label="Sites"
                sortKey="sites"
                testId="enzyme-overview-sort-sites"
                sort={sort}
                onSort={onSort}
              />
              <SortHeader
                label="Location"
                sortKey="location"
                testId="enzyme-overview-sort-location"
                sort={sort}
                onSort={onSort}
              />
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((row) => (
              <OverviewRow
                key={row.id}
                row={row}
                baseId={baseId}
                document={document}
                presentation={presentation}
                expanded={expanded}
                hiddenSet={hiddenSet}
                digests={digests}
                tooltip={tooltip}
                definitionsByName={definitionsByName}
                siteRowsByEnzyme={siteRowsByEnzyme}
                markPercent={markPercent}
                onToggleExpanded={onToggleExpanded}
                onToggleEnzymeVisibility={onToggleEnzymeVisibility}
                onToggleTooltip={onToggleTooltip}
              />
            ))}
          </tbody>
        </table>
      </div>

      <OverviewEmptyStates
        overviewCount={overview.length}
        visibleCount={visibleRows.length}
        filter={filter}
      />
      <OverviewSelectionLine
        overviewCount={overview.length}
        hiddenInOverview={hiddenInOverview}
        enzymeSetName={enzymeSetName}
      />
    </section>
  );
}

/** Highlight, clear-selected and clear-all controls, with the session count. */
function HighlightToolbar({
  selectedCount,
  selectedHighlightedCount,
  highlightedCount,
  onHighlightSelected,
  onClearSelected,
  onClearAll,
}: {
  readonly selectedCount: number;
  readonly selectedHighlightedCount: number;
  readonly highlightedCount: number;
  readonly onHighlightSelected: () => void;
  readonly onClearSelected: () => void;
  readonly onClearAll: () => void;
}): JSX.Element {
  return (
    <div className="enzyme-highlight-toolbar" role="group" aria-label="Enzyme site highlighting">
      <button
        type="button"
        className="link-button"
        disabled={selectedCount === 0}
        onClick={onHighlightSelected}
        data-testid="highlight-selected-site"
      >
        Highlight selected site
      </button>
      <button
        type="button"
        className="link-button"
        disabled={selectedHighlightedCount === 0}
        onClick={onClearSelected}
        data-testid="clear-selected-highlight"
      >
        Clear highlighting for selected site
      </button>
      <button
        type="button"
        className="link-button"
        disabled={highlightedCount === 0}
        onClick={onClearAll}
        data-testid="clear-all-highlights"
      >
        Clear highlighting for all enzyme sites
      </button>
      <span
        className="enzyme-highlight__count"
        aria-live="polite"
        data-testid="enzyme-highlight-count"
      >
        {String(highlightedCount)} highlighted site
        {highlightedCount === 1 ? "" : "s"}
      </span>
    </div>
  );
}

/** The adapter's named refusal of a highlight projection. */
function HighlightNotice({ message }: { readonly message: string | null }): JSX.Element | null {
  if (message === null) return null;
  return (
    <p className="enzyme-highlight__notice" role="status" data-testid="enzyme-highlight-notice">
      {message}
    </p>
  );
}

/** The per-site table. */
function SitesTable({
  outcome,
  columns,
  enzymeNames,
  highlightedIds,
  selectedIds,
  onSelect,
}: {
  readonly outcome: EnzymeSiteAnalysis | null;
  readonly columns: readonly DataTableColumn<EnzymeSiteRow>[];
  readonly enzymeNames: readonly string[];
  readonly highlightedIds: ReadonlySet<string>;
  readonly selectedIds: readonly string[];
  readonly onSelect: (ids: readonly string[]) => void;
}): JSX.Element | null {
  if (outcome === null) return null;
  return (
    <DataTable<EnzymeSiteRow>
      label="Enzymes"
      testId="enzymes-table"
      columns={columns}
      rows={outcome.rows.map((row) => ({ id: row.id, row }))}
      rowLabel={(row) => siteRowLabelOf(row, highlightedIds)}
      filterText={(row) => siteFilterTextOf(row)}
      emptyTitle="No sites for the selected enzymes"
      emptyHint={noSitesHintOf(enzymeNames)}
      selectedIds={selectedIds}
      activeId={selectedIds[selectedIds.length - 1] ?? null}
      initialSortKey="cut"
      onSelect={onSelect}
    />
  );
}

/** The overview's sort and expand menu. */
function OverviewMenu({
  open,
  baseId,
  menuRef,
  onAction,
  onDismiss,
  onClose,
}: {
  readonly open: boolean;
  readonly baseId: string;
  readonly menuRef: RefObject<HTMLDivElement>;
  readonly onAction: (action: EnzymePopupAction) => void;
  readonly onDismiss: () => void;
  readonly onClose: () => void;
}): JSX.Element | null {
  if (!open) return null;
  return (
    <div className="data-table__menu" ref={menuRef}>
      <MenuSurface
        id={`${baseId}-overview-menu`}
        label="Site overview options"
        items={POPUP_ITEMS}
        onSelect={(itemId) => {
          if (isPopupAction(itemId)) onAction(itemId);
          else onDismiss();
        }}
        onClose={onClose}
      />
    </div>
  );
}

interface EnzymeTableViewProps {
  readonly document: MoleculeDocument | null;
  readonly enzymeNames: readonly string[];
  /** Name of the set the selection matches, or null for a custom selection. */
  readonly enzymeSetName?: string | null;
  /** Session visibility set owned by the shell; a hidden enzyme keeps its row. */
  readonly hiddenEnzymes?: readonly string[];
  /** 1-based start of the shell's current selection, used by the distance sort. */
  readonly selectionStart?: number | null;
  /** One call per eye click; absent means the shell has not wired visibility. */
  readonly onToggleEnzymeVisibility?: (enzyme: string) => void;
}

/**
 * The Enzymes view: the chosen set's noncutters, its per-enzyme site overview and
 * the science's recognition sites.
 *
 * Rows come from `enzyme-site-search`, which also receives the document's
 * methylation flags; a blocked site is marked rather than hidden. Every cut is
 * the operation's 0-based top-strand nick shown as its 1-based position, folded
 * into a circular molecule. The overview switches between the documented
 * Numbers and Lines presentations over one set of positions.
 *
 * The overview sorts by enzyme, site count or location from its header buttons,
 * and its popup offers Expand All, Collapse All, the distance sort from the
 * shell's selection start and the visibility sort over the shell's hidden set.
 * Expanding a row asks `cloning-digest` for that one enzyme's fragments; the bar
 * widths and the bp labels come from those science lengths. The row tooltip
 * reuses the catalog's overhang and cut offsets and the site search's blocked
 * flag, and names the science's absent star-activity and regeneration data
 * instead of inventing a warning.
 *
 * The visibility set and the selection position are shell state: both arrive as
 * optional props, and one eye click reports the enzyme upward exactly once. When
 * the shell has not wired the callback the control is disabled with the owner
 * named, so the markup stays assertable.
 *
 * Highlighting is persistent per-site session state, not a document edit: the
 * rows mark a gold token, the site table reports the selection upward, and the
 * adapter carries the state while refusing the pinned build's missing per-site
 * gold label by name. Nothing on this surface writes to the document.
 */
export function EnzymeTableView({
  document,
  enzymeNames,
  enzymeSetName = null,
  hiddenEnzymes = [],
  selectionStart = null,
  onToggleEnzymeVisibility,
}: EnzymeTableViewProps): JSX.Element {
  const [outcome, setOutcome] = useState<EnzymeSiteOutcome | null>(null);
  const [presentation, setPresentation] = useState<OverviewPresentation>("numbers");
  const [sort, setSort] = useState<EnzymeSortState>(DEFAULT_ENZYME_SORT);
  const [filter, setFilter] = useState("");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [digests, setDigests] = useState<Readonly<Record<string, DigestOutcome>>>({});
  const [tooltip, setTooltip] = useState<string | null>(null);
  const [popup, setPopup] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const highlightState = useEnzymeSiteHighlights();
  const baseId = useId().replace(/:/gu, "");
  const popupRef = useRef<HTMLDivElement>(null);
  const popupButtonRef = useRef<HTMLButtonElement>(null);
  const documentId = documentIdOf(document);

  useEffect(() => {
    if (document === null || enzymeNames.length === 0) {
      setOutcome(null);
      return undefined;
    }
    let cancelled = false;
    void computeEnzymeSites(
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

  // The menu seam highlights whatever the table last reported as selected, so
  // the rows available to that action are registered with the session store.
  useEffect(() => {
    enzymeSiteHighlights.registerSites(outcome !== null && outcome.ok ? outcome.rows : []);
    enzymeSiteHighlights.clearSelection();
  }, [outcome]);

  useEffect(() => {
    enzymeSiteHighlights.ensureDocument(documentId);
  }, [documentId]);

  // Expansion, digests, tooltips and the popup belong to one document and one
  // enzyme selection; switching either drops them instead of re-attaching.
  useEffect(() => {
    setExpanded(new Set());
    setDigests({});
    setTooltip(null);
    setPopup(null);
  }, [documentId, enzymeNames]);

  const selectedDefinitions = useMemo(() => selectedEnzymeDefinitions(enzymeNames), [enzymeNames]);
  const definitionsByName = useMemo(
    () => new Map(selectedDefinitions.map((enzyme) => [enzyme.name, enzyme])),
    [selectedDefinitions],
  );

  const overview = useMemo(
    () => (outcome !== null && outcome.ok ? outcome.overview : []),
    [outcome],
  );
  const overviewByName = useMemo(
    () => new Map(overview.map((row) => [row.enzyme, row])),
    [overview],
  );
  const siteRowsByEnzyme = useMemo(() => {
    const byEnzyme = new Map<string, EnzymeSiteRow[]>();
    if (outcome !== null && outcome.ok) {
      for (const row of outcome.rows) {
        const list = byEnzyme.get(row.enzyme);
        if (list === undefined) byEnzyme.set(row.enzyme, [row]);
        else list.push(row);
      }
    }
    return byEnzyme;
  }, [outcome]);

  // A document edit changes every fragment length, so the digest cache belongs
  // to one revision. Expansion survives the edit; the row re-digests instead of
  // showing the previous molecule's sizes.
  useEffect(() => {
    setDigests({});
  }, [document]);

  // One `cloning-digest` run per expanded enzyme, launched only for rows that
  // actually cut; the renderer never derives a fragment length itself.
  useEffect(() => {
    if (document === null) return undefined;
    const pending = [...expanded].filter(
      (name) => digests[name] === undefined && (overviewByName.get(name)?.cutCount ?? 0) > 0,
    );
    if (pending.length === 0) return undefined;
    let cancelled = false;
    void Promise.all(
      selectedEnzymeDefinitions(pending).map(async (enzyme) => {
        const result = await computeDigest(enzymeScienceEngine(), document, [enzyme]);
        return [enzyme.name, result] as const;
      }),
    ).then((entries) => {
      if (cancelled) return;
      setDigests((current) => {
        const next: Record<string, DigestOutcome> = { ...current };
        for (const [name, result] of entries) next[name] = result;
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [digests, document, expanded, overviewByName]);

  useEffect(() => {
    if (popup === null) return undefined;
    const handlePointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) {
        setPopup(null);
        return;
      }
      // The trigger is part of the toggle: let its click close an open menu.
      // Closing it here would let the following click reopen it instead.
      if (
        popupRef.current?.contains(target) === true ||
        popupButtonRef.current?.contains(target) === true
      ) {
        return;
      }
      setPopup(null);
    };
    window.document.addEventListener("pointerdown", handlePointerDown, true);
    return () => {
      window.document.removeEventListener("pointerdown", handlePointerDown, true);
    };
  }, [popup]);

  useEffect(() => {
    const element = popupRef.current;
    if (element === null || popup === null) return;
    const width = 248;
    const height = 44 + POPUP_ITEMS.length * 30;
    const left = Math.max(8, Math.min(popup.x, window.innerWidth - width - 8));
    const top = Math.max(8, Math.min(popup.y, window.innerHeight - height - 8));
    element.style.setProperty("left", `${String(left)}px`);
    element.style.setProperty("top", `${String(top)}px`);
  }, [popup]);

  const hiddenSet = useMemo(() => new Set(hiddenEnzymes), [hiddenEnzymes]);
  const visibleRows = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const matched =
      needle.length === 0
        ? overview
        : overview.filter((row) =>
            `${row.enzyme} ${row.recognitionSequence}`.toLowerCase().includes(needle),
          );
    return orderEnzymeRows(matched, sort, { selectionStart, hiddenEnzymes });
  }, [filter, hiddenEnzymes, overview, selectionStart, sort]);

  const highlightedIds = highlightState.highlightedIds;
  const selectedHighlighted = highlightState.selectedIds.filter((id) => highlightedIds.has(id));
  const size = documentResidueCount(document);
  const markPercent = (cutPosition: number): number =>
    size > 0 ? ((cutPosition - 1) / size) * 100 : 0;

  const highlightRefs: readonly EnzymeSiteHighlightRef[] = highlightState.highlighted.map(
    (site) => ({
      id: site.id,
      enzyme: site.enzyme,
      cutPosition: site.cutPosition,
      strand: site.strandLabel === "top" ? 1 : -1,
    }),
  );
  const highlightRefusal = highlightRefusalOf(document, highlightRefs);

  const toggleSort = (key: EnzymeSortKey): void => {
    setSort((current) => nextEnzymeSort(current, key));
  };

  const toggleExpanded = (name: string): void => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const toggleTooltip = (enzyme: string): void => {
    setTooltip((current) => (current === enzyme ? null : enzyme));
  };

  const toggleNoncutters = (): void => {
    enzymeSiteHighlights.setNoncuttersOpen(!highlightState.noncuttersOpen);
  };

  const openPopup = (x: number, y: number): void => {
    setPopup({ x, y });
  };

  const closePopup = (): void => {
    setPopup(null);
  };

  const closePopupAndFocus = (): void => {
    setPopup(null);
    popupButtonRef.current?.focus();
  };

  const runPopupAction = (action: EnzymePopupAction): void => {
    setPopup(null);
    if (action === "expand-all") {
      setExpanded(new Set(overview.filter((row) => row.cutCount > 0).map((row) => row.enzyme)));
      popupButtonRef.current?.focus();
      return;
    }
    if (action === "collapse-all") {
      setExpanded(new Set());
      popupButtonRef.current?.focus();
      return;
    }
    const nextSort = enzymePopupSort(action);
    if (nextSort !== null) setSort(nextSort);
    popupButtonRef.current?.focus();
  };

  const columns: readonly DataTableColumn<EnzymeSiteRow>[] = [
    {
      key: "enzyme",
      label: "Enzyme",
      sortable: true,
      compare: (left, right) => sortByStrings(left.enzyme, right.enzyme, "ascending"),
      cell: (row) => (
        <span data-testid="enzyme-name">
          {row.enzyme}
          {row.blocked && <span className="data-table__cell-hint">blocked by methylation</span>}
          {highlightedIds.has(row.id) && (
            <>
              <span
                className="enzyme-site-highlight__swatch"
                data-testid="enzyme-highlight-gold"
                data-gold-token={ENZYME_HIGHLIGHT_GOLD}
                style={{ background: ENZYME_HIGHLIGHT_GOLD }}
                aria-hidden="true"
              />
              <span className="og-visually-hidden">highlighted</span>
            </>
          )}
        </span>
      ),
    },
    {
      key: "cut",
      label: "Cut (1-based)",
      sortable: true,
      compare: (left, right) => sortByNumbers(left.cutPosition, right.cutPosition, "ascending"),
      cell: (row) => (
        <span data-testid="enzyme-cut">
          {row.cutPosition}
          {row.wrapsOrigin && <span className="data-table__cell-hint"> wraps origin</span>}
        </span>
      ),
    },
    {
      key: "site",
      label: "Recognition sequence",
      sortable: true,
      compare: (left, right) =>
        sortByStrings(left.recognitionSequence, right.recognitionSequence, "ascending"),
      cell: (row) => (
        <span className="data-table__mono" data-testid="enzyme-site">
          {row.recognitionSequence || "—"}
        </span>
      ),
    },
    {
      key: "strand",
      label: "Strand",
      sortable: true,
      compare: (left, right) => sortByStrings(left.strandLabel, right.strandLabel, "ascending"),
      cell: (row) => <span data-testid="enzyme-strand">{row.strandLabel}</span>,
    },
    {
      key: "overhang",
      label: "Overhang",
      sortable: true,
      compare: (left, right) => sortByStrings(left.overhang, right.overhang, "ascending"),
      cell: (row) => <span data-testid="enzyme-overhang">{row.overhangLabel}</span>,
    },
    {
      key: "count",
      label: "Sites for enzyme",
      sortable: true,
      compare: (left, right) =>
        sortByNumbers(
          outcome?.ok === true ? (outcome.siteCounts[left.enzyme] ?? 0) : 0,
          outcome?.ok === true ? (outcome.siteCounts[right.enzyme] ?? 0) : 0,
          "ascending",
        ),
      cell: (row) => (
        <span data-testid="enzyme-site-count">
          {outcome?.ok === true ? (outcome.siteCounts[row.enzyme] ?? 0) : 0}
        </span>
      ),
    },
  ];

  if (document === null) {
    return (
      <div className="view-panel__surface view-panel__surface--table" data-testid="enzymes-view">
        <div className="view-panel__badge">No document open</div>
        <h2 className="view-panel__heading visually-hidden">Enzymes view</h2>
        <p className="view-panel__summary">
          Open a DNA document to list its restriction sites for the selected enzymes.
        </p>
      </div>
    );
  }

  if (enzymeNames.length === 0) {
    return (
      <div className="view-panel__surface view-panel__surface--table" data-testid="enzymes-view">
        <div className="data-table__empty" data-testid="enzymes-empty-selection">
          <p className="data-table__empty-title">No enzymes selected</p>
          <p className="data-table__empty-hint">
            Choose Enzymes… from the Enzymes menu (Ctrl+E) to select from the full digest catalog.
            No site row is invented while the selection is empty.
          </p>
        </div>
        <p className="view-panel__summary" data-testid="enzyme-catalog-caveat">
          {ENZYME_CATALOG_CAVEAT}
        </p>
      </div>
    );
  }

  const okOutcome = okOutcomeOf(outcome);

  return (
    <div className="view-panel__surface view-panel__surface--table" data-testid="enzymes-view">
      <div className="view-panel__table-heading">
        <OverviewSummary outcome={outcome} enzymeCount={enzymeNames.length} />
      </div>
      <p className="view-panel__summary" data-testid="enzyme-catalog-caveat">
        {ENZYME_CATALOG_CAVEAT}
      </p>
      <EnzymesBanner
        outcome={okOutcome}
        noncuttersOpen={highlightState.noncuttersOpen}
        onToggleNoncutters={toggleNoncutters}
      />
      <EnzymesError outcome={outcome} />
      <NoncuttersPanel
        outcome={okOutcome}
        document={document}
        open={highlightState.noncuttersOpen}
      />
      <SiteOverview
        outcome={okOutcome}
        document={document}
        baseId={baseId}
        overview={overview}
        visibleRows={visibleRows}
        definitionsByName={definitionsByName}
        siteRowsByEnzyme={siteRowsByEnzyme}
        hiddenSet={hiddenSet}
        enzymeSetName={enzymeSetName}
        filter={filter}
        presentation={presentation}
        sort={sort}
        expanded={expanded}
        digests={digests}
        tooltip={tooltip}
        popupOpen={popup !== null}
        popupButtonRef={popupButtonRef}
        markPercent={markPercent}
        onFilter={setFilter}
        onPresentation={setPresentation}
        onSort={toggleSort}
        onToggleExpanded={toggleExpanded}
        onToggleTooltip={toggleTooltip}
        onToggleEnzymeVisibility={onToggleEnzymeVisibility}
        onOpenPopup={openPopup}
        onClosePopup={closePopup}
      />
      <HighlightToolbar
        selectedCount={highlightState.selectedIds.length}
        selectedHighlightedCount={selectedHighlighted.length}
        highlightedCount={highlightState.highlighted.length}
        onHighlightSelected={() => {
          enzymeSiteHighlights.highlightSelected();
        }}
        onClearSelected={() => {
          enzymeSiteHighlights.clearSelectedHighlights();
        }}
        onClearAll={() => {
          enzymeSiteHighlights.clearAllHighlights();
        }}
      />
      <HighlightNotice message={highlightRefusal?.message ?? null} />
      <SitesTable
        outcome={okOutcome}
        columns={columns}
        enzymeNames={enzymeNames}
        highlightedIds={highlightedIds}
        selectedIds={highlightState.selectedIds}
        onSelect={(ids) => {
          enzymeSiteHighlights.setSelection(ids);
        }}
      />
      <OverviewMenu
        open={popup !== null}
        baseId={baseId}
        menuRef={popupRef}
        onAction={runPopupAction}
        onDismiss={closePopup}
        onClose={closePopupAndFocus}
      />
    </div>
  );
}
