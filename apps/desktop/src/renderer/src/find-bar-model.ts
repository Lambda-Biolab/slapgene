/**
 * What the Find bar holds and what it draws.
 *
 * One document's bar state is the mode, the query, the strand choice, the
 * tolerance and the index of the active match. The search itself stays in
 * `search-model.ts`; this module only shapes one document's search, flattens
 * the grouped hits into the bar's step order, and turns their spans into the
 * layer style every mounted surface draws.
 */
import { highlightLayersFromSpans, type OveHighlightLayer } from "@slapgene/ove-adapter";
import { tokenValue } from "@slapgene/ui";

import type { DocumentSummary } from "./document-store";
import {
  DEFAULT_SIMILAR_TOLERANCE,
  searchDocuments,
  type SearchHit,
  type SearchMode,
  type SearchModelSource,
  type SearchOutcome,
  type SearchDocumentSummary,
  type SimilarTolerance,
} from "./search-model";

/** One document's Find-bar values, whether the bar is open or remembered. */
export interface FindBarState {
  readonly mode: SearchMode;
  readonly query: string;
  readonly bothStrands: boolean;
  readonly tolerance: SimilarTolerance;
  /** Index into the flattened hit list; reset to 0 when the query changes. */
  readonly activeIndex: number;
}

export const INITIAL_FIND_STATE: FindBarState = Object.freeze({
  mode: "any",
  query: "",
  bothStrands: true,
  tolerance: DEFAULT_SIMILAR_TOLERANCE,
  activeIndex: 0,
});

/**
 * The match fill. The History Colors store reads its own tokens the same way;
 * a fill token rather than the near-white warning background keeps a match
 * visible on the OVE canvas.
 */
const FIND_MATCH_CLASS = "find-color--match";

const FIND_MATCH_STYLE = {
  color: tokenValue("--og-color-warning-border"),
  className: FIND_MATCH_CLASS,
} as const;

/** The active document as the search model sees it, or null when it closed. */
export function findSummary(
  documents: readonly DocumentSummary[],
  documentId: string,
): SearchDocumentSummary | null {
  return documents.find((candidate) => candidate.documentId === documentId) ?? null;
}

/** One document's grouped search result. */
export function findOutcome(
  summary: SearchDocumentSummary,
  source: SearchModelSource,
  state: FindBarState,
): SearchOutcome {
  return searchDocuments([summary], source, state.query, {
    bothStrands: state.bothStrands,
    mode: state.mode,
    tolerance: state.tolerance,
  });
}

/** Every hit in search order: kind groups, then the model's own hit order. */
export function findHits(outcome: SearchOutcome): readonly SearchHit[] {
  return outcome.documents.flatMap((document) => document.groups.flatMap((group) => group.hits));
}

/** The circular step order: Next from the last wraps to the first. */
export function stepMatchIndex(activeIndex: number, count: number, delta: 1 | -1): number {
  if (count === 0) return -1;
  const current = Math.min(Math.max(activeIndex, 0), count - 1);
  return (current + delta + count) % count;
}

/** The counter text: how many matches remain, and which one is active. */
export function findCounter(hits: readonly SearchHit[], activeIndex: number): string {
  if (hits.length === 0) return "No matches";
  const index = Math.min(Math.max(activeIndex, 0), hits.length - 1);
  return `${String(index + 1)} of ${String(hits.length)}`;
}

/** The match layers every mounted surface of this document draws. */
export function findHighlightLayers(
  hits: readonly SearchHit[],
  length: number,
): readonly OveHighlightLayer[] {
  if (hits.length === 0) return [];
  return highlightLayersFromSpans(
    hits.flatMap((hit) => hit.spans),
    length,
    FIND_MATCH_STYLE,
  );
}

/** Everything the bar renders and every action it may take. */
export interface FindBarView {
  readonly mode: SearchMode;
  readonly query: string;
  readonly bothStrands: boolean;
  readonly tolerance: SimilarTolerance;
  readonly activeIndex: number;
  readonly hits: readonly SearchHit[];
  readonly outcome: SearchOutcome;
  readonly onQueryChange: (query: string) => void;
  readonly onModeChange: (mode: SearchMode) => void;
  readonly onBothStrandsChange: (bothStrands: boolean) => void;
  readonly onToleranceChange: (tolerance: SimilarTolerance) => void;
  readonly onPrevious: () => void;
  readonly onNext: () => void;
  readonly onClose: () => void;
}
