/**
 * The gel tab model: one open agarose gel tab, its dirty predicate, the tab
 * entries the tab strip renders, and the shell's choice of which tab is active.
 *
 * A gel tab is a document but not a molecule, so every molecule consumer sees
 * `null` while a gel is active. The shell owns the tab list and the revisions;
 * everything here is a pure read of what it passes in.
 */
import type { GelDocument } from "@slapgene/core";

import type { DocumentSummary } from "./document-store";

/** One open gel tab: the store's token plus the revision last written. */
export interface GelTab {
  readonly token: string;
  readonly document: GelDocument;
  readonly savedRevision: number | null;
}

/** A gel tab is dirty when it was never saved or changed since the last write. */
export function gelTabDirty(tab: GelTab | null): boolean {
  return (
    tab !== null && (tab.savedRevision === null || tab.document.revision !== tab.savedRevision)
  );
}

/** Why Close All refuses a gel tab that has unsaved work. */
const GEL_CLOSE_ALL_DIRTY_MESSAGE =
  "Close All stopped because a gel document has unsaved changes; save or close it first.";

/** The refusal Close All shows for a dirty gel tab, or null when every gel is clean. */
export function gelCloseAllRefusal(tabs: readonly GelTab[]): string | null {
  return tabs.some((tab) => gelTabDirty(tab)) ? GEL_CLOSE_ALL_DIRTY_MESSAGE : null;
}

export function gelTabEntries(tabs: readonly GelTab[]): readonly {
  readonly documentId: string;
  readonly label: string;
  readonly dirty: boolean;
}[] {
  return tabs.map((tab) => ({
    documentId: tab.token,
    label: tab.document.name,
    dirty: gelTabDirty(tab),
  }));
}

export function activeTabId(
  activeGelId: string | null,
  activeDocumentId: string | null,
): string | null {
  return activeGelId ?? activeDocumentId;
}

/** The gel tab the shell shows, or the molecule tab when no gel is active. */
export function gelWorkspace(
  gelTabs: readonly GelTab[],
  activeGelId: string | null,
  documents: readonly DocumentSummary[],
  activeDocumentId: string | null,
): {
  readonly activeGelTab: GelTab | null;
  readonly gelActive: boolean;
  readonly activeDocument: DocumentSummary | null;
} {
  const activeGelTab = gelTabs.find((tab) => tab.token === activeGelId) ?? null;
  const summary = documents.find((entry) => entry.documentId === activeDocumentId) ?? null;
  // A gel tab is a document, but it is not a molecule: every molecule consumer
  // sees `null` while it is active, so no command can quietly act on the
  // molecule tab that was last active.
  return {
    activeGelTab,
    gelActive: activeGelTab !== null,
    activeDocument: activeGelTab === null ? summary : null,
  };
}
