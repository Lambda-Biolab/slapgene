/**
 * Session store for persistent enzyme-site highlighting.
 *
 * This is deliberately not document state. A highlight is a display fact about
 * one site on one document: the store keeps it outside `MoleculeDocument`, so
 * highlighting cannot change residues, a revision, History or the bytes written
 * by save. It is cleared when the addressed document changes, and it can be
 * cleared per selected site or entirely.
 *
 * The store also holds the transient site selection the Enzymes view reports,
 * so a menu command can highlight or clear the selected sites without the shell
 * having to mirror the table's selection. `runEnzymeSiteAction` is the typed
 * seam the Enzymes menu calls; the serial hook-up is reported to the integration
 * owner because `menu/enzymes.ts`, `menu/shared.ts` and `App.tsx` are theirs.
 */
import { useSyncExternalStore } from "react";

import {
  EMPTY_ENZYME_HIGHLIGHTS,
  clearAllHighlights as clearAllPure,
  clearHighlightedSites as clearSelectedPure,
  ensureHighlightDocument,
  highlightSiteRows,
  highlightedSiteIds,
  type EnzymeHighlightState,
  type EnzymeSiteHighlight,
  type EnzymeSiteRow,
} from "./enzyme-model";

/** What a component renders; replaced only when the state actually changes. */
export interface EnzymeSiteHighlightSnapshot {
  readonly documentId: string | null;
  readonly highlighted: readonly EnzymeSiteHighlight[];
  readonly highlightedIds: ReadonlySet<string>;
  /** Site row ids the Enzymes table reports as selected. */
  readonly selectedIds: readonly string[];
  /** The noncutter list is open, toggled from the banner or the Enzymes menu. */
  readonly noncuttersOpen: boolean;
}

const EMPTY_SNAPSHOT: EnzymeSiteHighlightSnapshot = Object.freeze({
  documentId: null,
  highlighted: [] as readonly EnzymeSiteHighlight[],
  highlightedIds: new Set<string>(),
  selectedIds: [] as readonly string[],
  noncuttersOpen: false,
});

class EnzymeSiteHighlightStore {
  private state: EnzymeHighlightState = EMPTY_ENZYME_HIGHLIGHTS;
  private selected: readonly string[] = [];
  private noncuttersOpen = false;
  private available = new Map<string, EnzymeSiteRow>();
  private listeners = new Set<() => void>();
  private snapshot: EnzymeSiteHighlightSnapshot = EMPTY_SNAPSHOT;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return (): void => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): EnzymeSiteHighlightSnapshot => this.snapshot;

  private publish(): void {
    this.snapshot = {
      documentId: this.state.documentId,
      highlighted: this.state.sites,
      highlightedIds: highlightedSiteIds(this.state),
      selectedIds: this.selected,
      noncuttersOpen: this.noncuttersOpen,
    };
    for (const listener of this.listeners) listener();
  }

  /**
   * Scope highlights to the addressed document.
   *
   * Called by the document tab strip, which sees every addressed-document
   * change whatever view is showing. Switching documents drops the highlight
   * set and the transient selection instead of re-attaching them to a new
   * molecule.
   */
  ensureDocument(documentId: string | null): void {
    const next = ensureHighlightDocument(this.state, documentId);
    if (next === this.state) return;
    this.state = next;
    this.selected = [];
    this.publish();
  }

  /** The Enzymes table's current row selection, reported upward unchanged. */
  setSelection(ids: readonly string[]): void {
    if (
      ids.length === this.selected.length &&
      ids.every((id, index) => id === this.selected[index])
    ) {
      return;
    }
    this.selected = [...ids];
    this.publish();
  }

  /** The site rows a menu action may highlight; the view refreshes them. */
  registerSites(rows: readonly EnzymeSiteRow[]): void {
    this.available = new Map(rows.map((row) => [row.id, row]));
  }

  /** Drop the selection when the site list is rebuilt for a new document or set. */
  clearSelection(): void {
    this.setSelection([]);
  }

  /** Highlight the selected site rows; returns how many were newly highlighted. */
  highlightSelected(): number {
    const rows = this.selected.flatMap((id) => {
      const row = this.available.get(id);
      return row === undefined ? [] : [row];
    });
    const result = highlightSiteRows(this.state, this.state.documentId, rows);
    if (result.added === 0) return 0;
    this.state = result.state;
    this.publish();
    return result.added;
  }

  /** Clear the highlights on the selected sites; returns how many were removed. */
  clearSelectedHighlights(): number {
    if (this.selected.length === 0) return 0;
    const next = clearSelectedPure(this.state, this.selected);
    if (next === this.state) return 0;
    const removed = this.state.sites.length - next.sites.length;
    this.state = next;
    this.publish();
    return removed;
  }

  /** Clear every highlight but keep the document scope; returns how many went. */
  clearAllHighlights(): number {
    const removed = this.state.sites.length;
    const next = clearAllPure(this.state);
    if (next === this.state) return 0;
    this.state = next;
    this.publish();
    return removed;
  }

  setNoncuttersOpen(open: boolean): void {
    if (this.noncuttersOpen === open) return;
    this.noncuttersOpen = open;
    this.publish();
  }

  /** Test-only reset so one case cannot inherit another's session state. */
  reset(): void {
    this.state = EMPTY_ENZYME_HIGHLIGHTS;
    this.selected = [];
    this.noncuttersOpen = false;
    this.available = new Map();
    this.publish();
  }
}

/** The renderer's one highlight store; session-scoped, not persisted. */
export const enzymeSiteHighlights = new EnzymeSiteHighlightStore();

/** Subscribe a component to the store; the snapshot is referentially stable. */
export function useEnzymeSiteHighlights(): EnzymeSiteHighlightSnapshot {
  return useSyncExternalStore(
    enzymeSiteHighlights.subscribe,
    enzymeSiteHighlights.getSnapshot,
    enzymeSiteHighlights.getSnapshot,
  );
}

/**
 * The typed action ids the Enzymes menu dispatches.
 *
 * `menu/shared.ts` owns the `MenuActionId` union, so these strings are reported
 * to the integration owner for the serial hook-up rather than added there by
 * this slice.
 */
export const ENZYME_SITE_ACTION_IDS = {
  noncutters: "enzymes:noncutters",
  highlightSelected: "enzymes:highlight-site",
  clearSelected: "enzymes:clear-site-highlight",
  clearAll: "enzymes:clear-all-site-highlights",
} as const;

export type EnzymeSiteActionId =
  (typeof ENZYME_SITE_ACTION_IDS)[keyof typeof ENZYME_SITE_ACTION_IDS];

/**
 * Run one enzyme-site command against the session store.
 *
 * Returns true when the id is one of this module's commands, so the shell can
 * give an honest "no handler" answer for anything else. `noncutters` opens the
 * list; the caller switches to the Enzymes view so the opened list is visible.
 */
export function runEnzymeSiteAction(action: string): boolean {
  switch (action) {
    case ENZYME_SITE_ACTION_IDS.noncutters:
      enzymeSiteHighlights.setNoncuttersOpen(true);
      return true;
    case ENZYME_SITE_ACTION_IDS.highlightSelected:
      enzymeSiteHighlights.highlightSelected();
      return true;
    case ENZYME_SITE_ACTION_IDS.clearSelected:
      enzymeSiteHighlights.clearSelectedHighlights();
      return true;
    case ENZYME_SITE_ACTION_IDS.clearAll:
      enzymeSiteHighlights.clearAllHighlights();
      return true;
    default:
      return false;
  }
}
