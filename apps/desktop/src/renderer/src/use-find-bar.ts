/**
 * The Find bar's shell state and side effects.
 *
 * One bar belongs to one document: opening it remembers that document's values,
 * so switching tabs hides the bar and returning restores it. The query owns the
 * match layers published to `search-highlights`, and the active match is written
 * to the core selection so every viewer reveals the same place. Nothing here
 * submits a document command; a search never edits a document.
 *
 * Only the active document's bar can be open. The search recomputes when the
 * query, mode, strand choice, tolerance or the document revision changes, not
 * when the snapshot republishes an unchanged summary.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DocumentStore, DocumentSummary } from "./document-store";
import {
  INITIAL_FIND_STATE,
  findHighlightLayers,
  findHits,
  findOutcome,
  findSummary,
  stepMatchIndex,
  type FindBarState,
  type FindBarView,
} from "./find-bar-model";
import { searchHighlights } from "./search-highlight";
import {
  searchHitEntity,
  type SearchHit,
  type SearchMode,
  type SearchModelSource,
  type SearchDocumentSummary,
  type SimilarTolerance,
} from "./search-model";
import type { EntityRef } from "./tables";

interface FindBarInputs {
  readonly documents: readonly DocumentSummary[];
  readonly activeDocumentId: string | null;
  readonly source: SearchModelSource;
  readonly store: DocumentStore;
  readonly setSelectedEntity: (ref: EntityRef | null) => void;
}

/** The shell's Find-bar handle: the open/close commands and the live bar. */
interface FindBarController {
  readonly openFind: (mode: SearchMode) => void;
  readonly closeFind: () => void;
  readonly bar: FindBarView | null;
}

interface FindTarget {
  readonly documentId: string | null;
  readonly summary: SearchDocumentSummary | null;
  readonly state: FindBarState | null;
}

interface FindBarActions {
  readonly patch: (documentId: string, next: Partial<FindBarState>) => void;
  readonly step: (delta: 1 | -1) => void;
  readonly close: () => void;
}

function entryFor(
  entries: Readonly<Record<string, FindBarState>>,
  documentId: string,
): FindBarState {
  return entries[documentId] ?? INITIAL_FIND_STATE;
}

function patchEntries(
  entries: Readonly<Record<string, FindBarState>>,
  documentId: string,
  patch: Partial<FindBarState>,
): Readonly<Record<string, FindBarState>> {
  return { ...entries, [documentId]: { ...entryFor(entries, documentId), ...patch } };
}

/**
 * The bar is active-document only: a remembered entry keeps its query but hides
 * as soon as another tab becomes active.
 */
function resolveTarget(
  openDocumentId: string | null,
  activeDocumentId: string | null,
  documents: readonly DocumentSummary[],
  entries: Readonly<Record<string, FindBarState>>,
): FindTarget {
  if (openDocumentId === null || openDocumentId !== activeDocumentId) {
    return { documentId: null, summary: null, state: null };
  }
  return {
    documentId: openDocumentId,
    summary: findSummary(documents, openDocumentId),
    state: entryFor(entries, openDocumentId),
  };
}

/** The fields that make a fresh search necessary, as a stable key. */
function searchKeyFor(
  summary: SearchDocumentSummary | null,
  state: FindBarState | null,
): string | null {
  if (summary === null || state === null) return null;
  return [
    summary.revision,
    state.mode,
    state.query,
    state.bothStrands,
    state.tolerance.mode,
    state.tolerance.everyBases,
  ].join("|");
}

function hitsFor(outcome: ReturnType<typeof findOutcome> | null): readonly SearchHit[] {
  return outcome === null ? [] : findHits(outcome);
}

function activeIndexFor(state: FindBarState | null): number {
  return state === null ? 0 : state.activeIndex;
}

function lengthFor(summary: SearchDocumentSummary | null): number | null {
  return summary === null ? null : summary.length;
}

/**
 * Select one match through core state. A hit without spans (an unmapped primer)
 * still selects its table row in the inspector but draws no sequence range.
 */
function selectMatch(
  hit: SearchHit | undefined,
  store: DocumentStore,
  setSelectedEntity: (ref: EntityRef | null) => void,
): void {
  if (hit === undefined) return;
  setSelectedEntity(searchHitEntity(hit));
  if (hit.spans.length > 0) store.selectSpans(hit.spans, "sequence");
}

function buildBar(
  target: FindTarget,
  outcome: ReturnType<typeof findOutcome> | null,
  hits: readonly SearchHit[],
  activeIndex: number,
  actions: FindBarActions,
): FindBarView | null {
  const { documentId, state } = target;
  if (documentId === null || state === null || outcome === null) return null;
  return {
    mode: state.mode,
    query: state.query,
    bothStrands: state.bothStrands,
    tolerance: state.tolerance,
    activeIndex,
    hits,
    outcome,
    onQueryChange: (query: string) => {
      actions.patch(documentId, { query, activeIndex: 0 });
    },
    onModeChange: (mode: SearchMode) => {
      actions.patch(documentId, { mode, activeIndex: 0 });
    },
    onBothStrandsChange: (bothStrands: boolean) => {
      actions.patch(documentId, { bothStrands, activeIndex: 0 });
    },
    onToleranceChange: (tolerance: SimilarTolerance) => {
      actions.patch(documentId, { tolerance, activeIndex: 0 });
    },
    onPrevious: () => {
      actions.step(-1);
    },
    onNext: () => {
      actions.step(1);
    },
    onClose: actions.close,
  };
}

/**
 * A new query, mode, strand choice or tolerance starts at the first match. The
 * key guard keeps a selection refresh from re-selecting that first match after
 * the user stepped to another one.
 */
function useAutoSelect(
  key: string | null,
  hits: readonly SearchHit[],
  select: (index: number) => void,
): void {
  const autoKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (key === null) {
      autoKeyRef.current = null;
      return;
    }
    if (autoKeyRef.current === key) return;
    autoKeyRef.current = key;
    if (hits.length > 0) select(0);
  }, [hits, key, select]);
}

/** Publish the matches every mounted surface of this document draws. */
function usePublishedHighlights(
  documentId: string | null,
  hits: readonly SearchHit[],
  length: number | null,
): void {
  useEffect(() => {
    if (documentId === null || length === null) return;
    searchHighlights.set(documentId, findHighlightLayers(hits, length));
  }, [documentId, hits, length]);

  /** Closing the bar, or showing another document, removes only its layers. */
  useEffect(() => {
    if (documentId === null) return undefined;
    return (): void => {
      searchHighlights.clear(documentId);
    };
  }, [documentId]);
}

export function useFindBar({
  documents,
  activeDocumentId,
  source,
  store,
  setSelectedEntity,
}: FindBarInputs): FindBarController {
  const [entries, setEntries] = useState<Readonly<Record<string, FindBarState>>>({});
  const [openDocumentId, setOpenDocumentId] = useState<string | null>(null);

  const target = resolveTarget(openDocumentId, activeDocumentId, documents, entries);
  const { documentId, summary, state } = target;

  // Reason: `documents` is rebuilt on every snapshot (including a selection
  // refresh), so the search memo reads the latest summary through a ref and
  // depends on its searchable fields instead of the array identity.
  const summaryRef = useRef(summary);
  summaryRef.current = summary;
  const key = searchKeyFor(summary, state);

  const outcome = useMemo(() => {
    const current = summaryRef.current;
    const currentState = state;
    if (current === null || currentState === null) return null;
    return findOutcome(current, source, currentState);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the ref carries the summary, and the key names the fields the search reads
  }, [key, source, state]);

  const hits = useMemo(() => hitsFor(outcome), [outcome]);
  const activeIndex = activeIndexFor(state);

  const patch = useCallback((documentIdToPatch: string, next: Partial<FindBarState>): void => {
    setEntries((current) => patchEntries(current, documentIdToPatch, next));
  }, []);

  const selectHit = useCallback(
    (index: number): void => {
      if (documentId === null) return;
      patch(documentId, { activeIndex: index });
      selectMatch(hits[index], store, setSelectedEntity);
    },
    [documentId, hits, patch, setSelectedEntity, store],
  );

  const openFind = useCallback(
    (mode: SearchMode): void => {
      if (activeDocumentId === null) return;
      setEntries((current) => patchEntries(current, activeDocumentId, { mode, activeIndex: 0 }));
      setOpenDocumentId(activeDocumentId);
    },
    [activeDocumentId],
  );

  const closeFind = useCallback((): void => {
    setOpenDocumentId(null);
  }, []);

  /**
   * Step to the next or previous match. The index is clamped to the current
   * hit list, so a shorter result after a document edit still steps safely.
   */
  const step = useCallback(
    (delta: 1 | -1): void => {
      selectHit(stepMatchIndex(activeIndex, hits.length, delta));
    },
    [activeIndex, hits.length, selectHit],
  );

  useAutoSelect(key, hits, selectHit);
  usePublishedHighlights(documentId, hits, lengthFor(summary));

  const bar = buildBar(target, outcome, hits, activeIndex, { patch, step, close: closeFind });

  return { openFind, closeFind, bar };
}
