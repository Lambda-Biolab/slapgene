/**
 * Session store for the Find bar's match layers on the live surfaces.
 *
 * The bar's query produces spans; this store carries them to every mounted OVE
 * surface of the same document (map and sequence), so one query highlights all
 * of its viewers. It is deliberately not document state: nothing here writes
 * residues, a revision, History or save bytes, and entries are scoped per
 * document so a pane showing another document never borrows them.
 *
 * The store is written by `use-find-bar` (which owns the query and its hits) and
 * read by `OveSurface` (which merges the layers with the History Colors ones).
 */
import type { OveHighlightLayer } from "@slapgene/ove-adapter";

function sameLayers(
  left: readonly OveHighlightLayer[],
  right: readonly OveHighlightLayer[],
): boolean {
  if (left.length !== right.length) return false;
  return left.every((layer, index) => {
    const other = right[index];
    return (
      other !== undefined &&
      layer.start === other.start &&
      layer.end === other.end &&
      layer.color === other.color &&
      layer.className === other.className
    );
  });
}

class SearchHighlightStore {
  private entries = new Map<string, readonly OveHighlightLayer[]>();
  private listeners = new Set<(documentId: string) => void>();

  subscribe = (listener: (documentId: string) => void): (() => void) => {
    this.listeners.add(listener);
    return (): void => {
      this.listeners.delete(listener);
    };
  };

  /** The layers the live surfaces of this document should draw. */
  layersFor(documentId: string): readonly OveHighlightLayer[] {
    return this.entries.get(documentId) ?? [];
  }

  /** Set one document's match layers; a no-op when the value did not change. */
  set(documentId: string, layers: readonly OveHighlightLayer[]): void {
    const previous = this.entries.get(documentId);
    if (previous !== undefined && sameLayers(previous, layers)) return;
    if (layers.length === 0) {
      this.entries.delete(documentId);
    } else {
      this.entries.set(documentId, layers);
    }
    for (const listener of this.listeners) listener(documentId);
  }

  /** Drop one document's match layers (the bar closed or moved elsewhere). */
  clear(documentId: string): void {
    if (!this.entries.delete(documentId)) return;
    for (const listener of this.listeners) listener(documentId);
  }

  /** Test-only reset so one case cannot inherit another's session state. */
  reset(): void {
    const documents = [...this.entries.keys()];
    this.entries.clear();
    for (const documentId of documents) {
      for (const listener of this.listeners) listener(documentId);
    }
  }
}

/** The renderer's one Find-bar highlight store; session-scoped, not persisted. */
export const searchHighlights = new SearchHighlightStore();
