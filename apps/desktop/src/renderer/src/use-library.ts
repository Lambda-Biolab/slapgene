import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { CollectionEntry, RecentEntry } from "../../shared/ipc";
import type { DocumentStore } from "./document-store";

/**
 * The library lists the project rail and the gel lane read from: the saved
 * collection and the recent-file list, plus the picker entry points that open a
 * file as a source.
 *
 * The reload follows the active document. Dropping that trigger would leave the
 * rail's recent list stale after an open, which is the one thing it is for, so
 * the hook reads the active document id from the store's own snapshot instead
 * of taking it from the caller.
 */
export function useLibrary(store: DocumentStore): {
  readonly collection: readonly CollectionEntry[];
  readonly recent: readonly RecentEntry[];
  readonly refreshLibrary: () => Promise<void>;
  readonly openFileAsSource: (takeFirstRecord: boolean) => Promise<string | null>;
  readonly openGelLaneSource: () => Promise<string | null>;
  readonly chooseGelCreateFiles: () => Promise<string | null>;
  readonly openRecentSource: (recentId: string) => Promise<string | null>;
  readonly openDroppedSource: (file: File) => Promise<string | null>;
} {
  const [collection, setCollection] = useState<readonly CollectionEntry[]>([]);
  const [recent, setRecent] = useState<readonly RecentEntry[]>([]);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);

  const refreshLibrary = useCallback(async (): Promise<void> => {
    const [collectionResponse, recentResponse] = await Promise.all([
      store.libraryService.listCollection(),
      store.libraryService.listRecent(),
    ]);
    if (collectionResponse?.ok === true) setCollection(collectionResponse.entries);
    if (recentResponse?.ok === true) setRecent(recentResponse.entries);
  }, [store.libraryService]);

  /**
   * Open one file through the ordinary picker and resolve the opened document
   * id. A single-record file resolves with its id. A multi-record file opens
   * the record chooser: when `takeFirstRecord` is true (a single-source lane)
   * the first record the user opens is the one taken, and closing the chooser
   * without opening anything resolves null, exactly like a cancelled picker;
   * when false (gel creation) the records stay candidates and null is returned.
   */
  const openFileAsSource = useCallback(
    async (takeFirstRecord: boolean): Promise<string | null> => {
      const known = new Set(store.getSnapshot().documents.map((entry) => entry.documentId));
      const documentId = await store.openDocument();
      if (documentId !== null) return documentId;
      if (!takeFirstRecord || store.getSnapshot().inspection === null) return null;
      return await new Promise<string | null>((resolve) => {
        const stop = store.subscribe(() => {
          const current = store.getSnapshot();
          const opened = current.documents.find((entry) => !known.has(entry.documentId));
          if (opened !== undefined) {
            stop();
            resolve(opened.documentId);
            return;
          }
          if (current.inspection === null) {
            stop();
            resolve(null);
          }
        });
      });
    },
    [store],
  );

  /** A single-source lane takes the first record a multi-record chooser opens. */
  const openGelLaneSource = useCallback(
    (): Promise<string | null> => openFileAsSource(true),
    [openFileAsSource],
  );

  /** Gel creation keeps a multi-record file's records as candidates. */
  const chooseGelCreateFiles = useCallback(
    (): Promise<string | null> => openFileAsSource(false),
    [openFileAsSource],
  );

  /**
   * Open one recent entry through the store's ordinary open path and resolve the
   * opened document id, or null when the open was refused. The gel lane and the
   * assembly wizard's source port share this path.
   */
  const openRecentSource = useCallback(
    async (recentId: string): Promise<string | null> => {
      const response = await store.openRecentFile(recentId);
      if (response?.ok !== true) return null;
      void refreshLibrary();
      return response.document.documentId;
    },
    [store, refreshLibrary],
  );

  /**
   * Open one OS-dropped file through the store's trusted dropped-file path and
   * resolve the opened document id. The preload resolves the `File` to a path;
   * this hook never sees or forwards a path. A refusal resolves null and leaves
   * the caller's current source unchanged.
   */
  const openDroppedSource = useCallback(
    async (file: File): Promise<string | null> => {
      const documentId = await store.openDroppedFile(file);
      if (documentId === null) return null;
      void refreshLibrary();
      return documentId;
    },
    [store, refreshLibrary],
  );

  useEffect(() => {
    void refreshLibrary();
  }, [refreshLibrary, snapshot.activeDocumentId]);

  return {
    collection,
    recent,
    refreshLibrary,
    openFileAsSource,
    openGelLaneSource,
    chooseGelCreateFiles,
    openRecentSource,
    openDroppedSource,
  };
}
