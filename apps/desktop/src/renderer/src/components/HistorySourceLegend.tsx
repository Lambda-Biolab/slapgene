/**
 * The History view's provenance strip for a created assembly product.
 *
 * A product made by Gibson Assembly records its logical sources in the History
 * event parameters, because core forbids one event mixing document ids and the
 * vector and insert are different documents from the product. This component
 * reads the nearest recorded `parameters.sources[].productSpan` walking from the
 * current event towards its root and names each source with the product span it
 * contributed.
 *
 * The spans were written when the product was created; nothing here searches
 * the product string or re-derives a region. An event without product spans
 * (the PCR node, for instance) is skipped, and a graph with no spans renders
 * nothing at all rather than an empty legend.
 */
import type { JSX } from "react";
import type { HistoryEvent, HistoryGraph } from "@slapgene/core";
import { disambiguatedDisplayNames } from "../assembly-model";
import {
  historyContributionSpanListText,
  projectHistoryContributionEvent,
  type HistoryContributionOccurrenceProjection,
  type HistoryContributionProjection,
  type HistoryContributionStateAvailability,
  type HistoryContributionStateProjection,
  type HistoryEventContributionProjection,
} from "../history-contributions";
import {
  historyContributionHighlightForSelection,
  historyContributionLayersByState,
} from "../history-highlight";

export interface HistorySourceRegion {
  readonly name: string;
  readonly role: "vector" | "insert";
  /** 0-based half-open product span recorded at creation. */
  readonly start: number;
  readonly end: number;
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}

export interface HistorySourceRow {
  readonly name: string;
  readonly role: string;
  /** The recorded product span, when the entry carries one. */
  readonly span: { readonly start: number; readonly end: number } | null;
}

/**
 * Every well-formed typed `sources` entry on one event. Used by the inspector,
 * which labels recorded sources even when they carry no product span (the PCR
 * node's template).
 */
export function recordedSourceRows(event: HistoryEvent): readonly HistorySourceRow[] {
  const sources = event.operation.parameters["sources"];
  if (!Array.isArray(sources)) return [];
  const rows: HistorySourceRow[] = [];
  for (const entry of sources) {
    const row = sourceRow(entry);
    if (row !== null) rows.push(row);
  }
  const labels = disambiguatedDisplayNames(rows.map((row) => row.name));
  return rows.map((row, index) => ({
    ...row,
    name: labels[index] ?? row.name,
  }));
}

/** One typed `sources` entry, or null when it carries no usable name. */
function sourceRow(entry: unknown): HistorySourceRow | null {
  const record = asRecord(entry);
  if (record === null) return null;
  const name = record["name"];
  if (typeof name !== "string" || name.trim().length === 0) return null;
  const role = typeof record["role"] === "string" ? record["role"] : "source";
  return { name, role, span: productSpanOf(record["productSpan"]) };
}

/** The recorded product span, or null when it is absent or malformed. */
function productSpanOf(value: unknown): { readonly start: number; readonly end: number } | null {
  const span = asRecord(value);
  const start = span?.["start"];
  const end = span?.["end"];
  if (typeof start !== "number" || typeof end !== "number") return null;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return null;
  if (start < 0 || end <= start) return null;
  return { start, end };
}

/**
 * One event's typed `sources` entries, with only the ones that carry a
 * well-formed product span. A malformed entry is skipped, never guessed at.
 */
export function recordedHistorySources(event: HistoryEvent): readonly HistorySourceRegion[] {
  return recordedSourceRows(event).flatMap((row) =>
    row.span === null
      ? []
      : [
          {
            name: row.name,
            role: row.role === "vector" ? ("vector" as const) : ("insert" as const),
            start: row.span.start,
            end: row.span.end,
          },
        ],
  );
}

export interface HistorySourceLegendModel {
  readonly eventId: string;
  readonly label: string;
  readonly regions: readonly HistorySourceRegion[];
}

/**
 * The nearest event at or above the current one that records product spans.
 * The walk follows the first parent of each event and stops on a cycle.
 */
export function historySourceLegend(history: HistoryGraph | null): HistorySourceLegendModel | null {
  if (history === null) return null;
  const byId = new Map(history.events.map((event) => [event.id, event] as const));
  const seen = new Set<string>();
  let id: string | null = history.currentEventId;
  while (id !== null && !seen.has(id)) {
    seen.add(id);
    const event = byId.get(id);
    if (event === undefined) return null;
    const regions = recordedHistorySources(event);
    if (regions.length > 0) {
      return { eventId: event.id, label: event.operation.label, regions };
    }
    id = event.parents[0] ?? null;
  }
  return null;
}

function availabilityLabel(availability: HistoryContributionStateAvailability): string {
  switch (availability) {
    case "available":
      return "available";
    case "unavailable":
      return "unavailable";
    case "transform":
      return "transform (no snapshot)";
    case "missing":
      return "missing";
  }
}

function stateAvailabilityText(state: HistoryContributionStateProjection): string {
  const label = availabilityLabel(state.availability);
  if (state.availability !== "unavailable" || state.reason === null) return label;
  return `${label} (${state.reason})`;
}

function ContributionDetails({
  contribution,
}: {
  readonly contribution: HistoryContributionProjection;
}): JSX.Element {
  if (contribution.kind === "null") {
    return (
      <span className="view-panel__source-legend-span" data-testid="history-contribution-null">
        {" "}
        · not recorded (null)
      </span>
    );
  }
  if (contribution.kind === "unavailable") {
    return (
      <span
        className="view-panel__source-legend-span"
        data-testid="history-contribution-unavailable"
      >
        {" "}
        · unavailable
        {contribution.reason === null ? " (no reason recorded)" : `: ${contribution.reason}`}
      </span>
    );
  }
  if (contribution.kind === "unknown") {
    return (
      <span className="view-panel__source-legend-span" data-testid="history-contribution-unknown">
        {" "}
        · unknown metadata (retained, not interpreted):{" "}
        <code data-testid="history-contribution-unknown-raw">
          {JSON.stringify(contribution.raw)}
        </code>
      </span>
    );
  }
  const outputState = contribution.outputState;
  const outputName = outputState?.document?.name ?? contribution.outputStateId;
  return (
    <>
      <span
        className="view-panel__source-legend-span"
        data-testid="history-contribution-orientation"
        data-orientation={contribution.orientation}
      >
        {" "}
        · orientation {contribution.orientation}
      </span>
      <span
        className="view-panel__source-legend-span"
        data-testid="history-contribution-output-state"
      >
        {" "}
        · output {outputName} ({contribution.outputStateId})
        {outputState === null || outputState.availability === "available"
          ? ""
          : ` · ${availabilityLabel(outputState.availability)}`}
      </span>
      <span
        className="view-panel__source-legend-span"
        data-testid="history-contribution-input-spans"
        data-spans={historyContributionSpanListText(contribution.inputSpans)}
      >
        {" "}
        · input [{historyContributionSpanListText(contribution.inputSpans)}]
      </span>
      <span
        className="view-panel__source-legend-span"
        data-testid="history-contribution-output-spans"
        data-spans={historyContributionSpanListText(contribution.outputSpans)}
      >
        {" "}
        · output [{historyContributionSpanListText(contribution.outputSpans)}]
      </span>
    </>
  );
}

function ContributionOccurrence({
  occurrence,
}: {
  readonly occurrence: HistoryContributionOccurrenceProjection;
}): JSX.Element {
  const contribution = occurrence.contribution;
  const stateName = occurrence.state.document?.name ?? occurrence.stateId;
  const label = occurrence.role === null ? stateName : `${occurrence.role} · ${stateName}`;
  return (
    <li
      className="view-panel__source-legend-region view-panel__contribution-occurrence"
      data-testid="history-contribution-occurrence"
      data-occurrence-id={occurrence.occurrenceId}
      data-state-id={occurrence.stateId}
      data-source-id={occurrence.sourceId}
      data-revision={String(occurrence.revision)}
      data-contribution-kind={contribution.kind}
      {...(occurrence.role === null ? {} : { "data-role": occurrence.role })}
    >
      <span className="view-panel__source-legend-name">{label}</span>
      <span className="view-panel__source-legend-span">
        {" "}
        · source {occurrence.sourceId} · state {occurrence.stateId}
        {occurrence.state.availability === "available"
          ? ""
          : ` · ${stateAvailabilityText(occurrence.state)}`}
      </span>
      <ContributionDetails contribution={contribution} />
    </li>
  );
}

function HistoryContributionLegend({
  graph,
  model,
}: {
  readonly graph: HistoryGraph;
  readonly model: HistoryEventContributionProjection;
}): JSX.Element {
  const projectedStates = historyContributionLayersByState(graph, model.eventId);
  const liveLayerCount =
    historyContributionHighlightForSelection(
      { kind: "history", id: model.eventId },
      model.currentStateId,
      graph,
    )?.layers.length ?? 0;
  return (
    <div
      className="view-panel__source-legend view-panel__contribution-legend"
      data-testid="history-contribution-legend"
      data-event-id={model.eventId}
      data-current-event={model.currentEvent ? "true" : "false"}
      data-projected-state-count={String(projectedStates.length)}
      data-live-layer-count={String(liveLayerCount)}
    >
      <span className="view-panel__source-legend-title">
        Event contributions · {model.operationLabel}
      </span>
      {model.operationExecution === "unavailable" ? (
        <span className="view-panel__source-legend-span">
          Operation execution unavailable
          {model.operationUnavailableReason === null ? "" : `: ${model.operationUnavailableReason}`}
        </span>
      ) : null}
      {model.occurrences.length === 0 ? (
        <span className="view-panel__source-legend-span">No recorded inputs.</span>
      ) : (
        <ul className="view-panel__source-legend-regions">
          {model.occurrences.map((occurrence) => (
            <ContributionOccurrence key={occurrence.occurrenceId} occurrence={occurrence} />
          ))}
        </ul>
      )}
    </div>
  );
}

export function HistorySourceLegend({
  history,
  contributionGraph = null,
  selectedEventId = null,
}: {
  readonly history: HistoryGraph | null;
  /** Typed contribution presentation; the History host passes the visible graph. */
  readonly contributionGraph?: HistoryGraph | null;
  readonly selectedEventId?: string | null;
}): JSX.Element | null {
  const legend = historySourceLegend(history);
  const contribution =
    contributionGraph === null
      ? null
      : projectHistoryContributionEvent(
          contributionGraph,
          selectedEventId ?? contributionGraph.currentEventId,
        );
  if (legend === null && contribution === null) return null;
  return (
    <>
      {legend === null ? null : (
        <div className="view-panel__source-legend" data-testid="history-source-legend">
          <span className="view-panel__source-legend-title">Product sources · {legend.label}</span>
          <ul className="view-panel__source-legend-regions">
            {legend.regions.map((region) => (
              <li
                key={`${region.role}:${region.name}:${String(region.start)}:${String(region.end)}`}
                className="view-panel__source-legend-region"
                data-testid="history-source-region"
                data-source-role={region.role}
                data-source-start={String(region.start)}
                data-source-end={String(region.end)}
              >
                <span className="view-panel__source-legend-name">{region.name}</span>
                <span className="view-panel__source-legend-role"> ({region.role})</span>
                <span className="view-panel__source-legend-span">
                  {" "}
                  {String(region.start)}–{String(region.end)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {contribution === null || contributionGraph === null ? null : (
        <HistoryContributionLegend graph={contributionGraph} model={contribution} />
      )}
    </>
  );
}
