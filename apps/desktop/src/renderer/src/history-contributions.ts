/**
 * Typed contribution projection for History presentation.
 *
 * This module consumes the canonical graph's typed identities and input
 * occurrences directly and never infers a span from residues, labels or array
 * position. Recorded spans are preserved exactly, in recorded order and on
 * their own state's forward coordinate axis, including carets, overlaps and
 * explicit split pieces. Null, unavailable and unknown contribution states stay
 * distinct; null is not "recorded empty", unknown metadata stays opaque and
 * unavailable carries its recorded reason. This module performs no validation,
 * wrapping, clamping, merging, sorting or orientation change: core owns those
 * rules and validation.
 */
import type {
  HistoryEvent,
  HistoryGraph,
  HistoryState,
  JsonObject,
  MoleculeDocument,
  Span,
} from "@slapgene/core";

type HistoryInputOccurrence = HistoryEvent["inputs"][number];

export type HistoryContributionStateAvailability =
  | "available"
  | "unavailable"
  | "transform"
  | "missing";

interface HistoryContributionStateIdentity {
  readonly stateId: string;
  readonly sourceId: string;
  readonly revision: number;
}

export type HistoryContributionStateProjection = HistoryContributionStateIdentity &
  (
    | {
        readonly availability: "available";
        readonly reason: null;
        readonly document: MoleculeDocument;
        readonly residueLength: number;
      }
    | {
        readonly availability: "unavailable";
        readonly reason: string | null;
        readonly document: null;
        readonly residueLength: null;
      }
    | {
        readonly availability: "transform" | "missing";
        readonly reason: null;
        readonly document: null;
        readonly residueLength: null;
      }
  );

export type HistoryContributionProjection =
  | {
      readonly kind: "recorded";
      readonly outputStateId: string;
      readonly outputState: HistoryContributionStateProjection | null;
      readonly orientation: "forward" | "reverse";
      readonly inputSpans: readonly Span[];
      readonly outputSpans: readonly Span[];
    }
  | { readonly kind: "null" }
  | { readonly kind: "unavailable"; readonly reason: string | null }
  | { readonly kind: "unknown"; readonly raw: JsonObject };

export interface HistoryContributionOccurrenceProjection {
  readonly occurrenceId: string;
  readonly stateId: string;
  readonly sourceId: string;
  readonly revision: number;
  readonly role: string | null;
  readonly state: HistoryContributionStateProjection;
  readonly contribution: HistoryContributionProjection;
}

export interface HistoryEventContributionProjection {
  readonly eventId: string;
  readonly operationLabel: string;
  readonly operationExecution: "root" | "mutation" | "unavailable";
  readonly operationUnavailableReason: string | null;
  readonly currentEvent: boolean;
  readonly currentStateId: string;
  readonly outputStates: readonly HistoryContributionStateProjection[];
  readonly occurrences: readonly HistoryContributionOccurrenceProjection[];
}

interface StateIdentityFallback {
  readonly stateId: string;
  readonly sourceId: string;
  readonly revision: number;
}

function projectState(
  state: HistoryState | undefined,
  fallback: StateIdentityFallback,
): HistoryContributionStateProjection {
  if (state === undefined) {
    return {
      ...fallback,
      availability: "missing",
      reason: null,
      document: null,
      residueLength: null,
    };
  }
  const identity = {
    stateId: state.stateId,
    sourceId: state.sourceId,
    revision: state.revision,
  };
  if (state.kind === "transform") {
    return {
      ...identity,
      availability: "transform",
      reason: null,
      document: null,
      residueLength: null,
    };
  }
  if (state.availability === "unavailable") {
    return {
      ...identity,
      availability: "unavailable",
      reason: state.reason,
      document: null,
      residueLength: null,
    };
  }
  return {
    ...identity,
    availability: "available",
    reason: null,
    document: state.document,
    residueLength: state.document.residues.length,
  };
}

function projectRecordedContribution(
  contribution: Extract<NonNullable<HistoryInputOccurrence["contribution"]>, { kind: "recorded" }>,
  statesById: ReadonlyMap<string, HistoryState>,
): Extract<HistoryContributionProjection, { kind: "recorded" }> {
  const outputState = statesById.get(contribution.outputStateId);
  return {
    kind: "recorded",
    outputStateId: contribution.outputStateId,
    outputState:
      outputState === undefined
        ? null
        : projectState(outputState, {
            stateId: contribution.outputStateId,
            sourceId: outputState.sourceId,
            revision: outputState.revision,
          }),
    orientation: contribution.orientation,
    inputSpans: [...contribution.inputSpans],
    outputSpans: [...contribution.outputSpans],
  };
}

function projectContribution(
  occurrence: HistoryInputOccurrence,
  statesById: ReadonlyMap<string, HistoryState>,
): HistoryContributionProjection {
  const contribution = occurrence.contribution;
  if (contribution === null) return { kind: "null" };
  if (contribution.kind === "unavailable") {
    return { kind: "unavailable", reason: contribution.reason };
  }
  if (contribution.kind === "unknown") {
    return { kind: "unknown", raw: contribution.raw };
  }
  return projectRecordedContribution(contribution, statesById);
}

function projectOccurrence(
  occurrence: HistoryInputOccurrence,
  statesById: ReadonlyMap<string, HistoryState>,
): HistoryContributionOccurrenceProjection {
  return {
    occurrenceId: occurrence.occurrenceId,
    stateId: occurrence.stateId,
    sourceId: occurrence.sourceId,
    revision: occurrence.revision,
    role: occurrence.role,
    state: projectState(statesById.get(occurrence.stateId), occurrence),
    contribution: projectContribution(occurrence, statesById),
  };
}

function projectOutputStates(
  event: HistoryEvent,
  statesById: ReadonlyMap<string, HistoryState>,
): readonly HistoryContributionStateProjection[] {
  return event.outputStateIds.map((stateId) => {
    const state = statesById.get(stateId);
    return state === undefined
      ? projectState(undefined, { stateId, sourceId: "", revision: event.revision })
      : projectState(state, state);
  });
}

function operationUnavailableReason(event: HistoryEvent): string | null {
  return event.operation.execution.kind === "unavailable" ? event.operation.execution.reason : null;
}

/**
 * Project one event's typed input occurrences and contribution states.
 *
 * Returns null only when `eventId` names no event in the graph. A missing state
 * is preserved as `availability: "missing"` rather than guessed, so malformed
 * unvalidated input cannot become a rendered sequence or span repair.
 */
export function projectHistoryContributionEvent(
  graph: HistoryGraph,
  eventId: string,
): HistoryEventContributionProjection | null {
  const event = graph.events.find((candidate) => candidate.id === eventId);
  if (event === undefined) return null;
  const statesById = new Map(graph.states.map((state) => [state.stateId, state] as const));
  return {
    eventId: event.id,
    operationLabel: event.operation.label,
    operationExecution: event.operation.execution.kind,
    operationUnavailableReason: operationUnavailableReason(event),
    currentEvent: event.id === graph.currentEventId,
    currentStateId: graph.currentStateId,
    outputStates: projectOutputStates(event, statesById),
    occurrences: event.inputs.map((occurrence) => projectOccurrence(occurrence, statesById)),
  };
}

/**
 * One span in recorded order, with carets kept distinct from half-open ranges.
 */
function historyContributionSpanText(span: Span): string {
  return span.kind === "caret"
    ? `caret@${String(span.start)}`
    : `${String(span.start)}..${String(span.end)}`;
}

/** A recorded array as an ordered list; an empty array is explicit "none". */
export function historyContributionSpanListText(spans: readonly Span[]): string {
  if (spans.length === 0) return "none";
  return spans.map(historyContributionSpanText).join(", ");
}
