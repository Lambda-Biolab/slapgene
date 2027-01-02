/**
 * The shell's open agarose gel tabs.
 *
 * A gel tab is a document but not a molecule: the store hands the shell a
 * descriptor when a gel is created, saved or opened, and this hook keeps the
 * tab list, the active tab and the save feedback. The molecule workspace never
 * sees a gel, so every molecule consumer in the shell resolves to `null` while
 * a gel is active.
 *
 * The sink registers once. `createTab` is a `useCallback` with an empty
 * dependency array, so the effect below does not unregister and re-register the
 * sink on each render; a gel produced mid-render is still delivered.
 */
import { useCallback, useEffect, useState } from "react";
import type { GelDocument } from "@slapgene/core";

import type { CreateGelDocumentPayload } from "../../shared/ipc";
import type { DocumentStore, WindowCloseBulkOutcome } from "./document-store";
import { gelTabDirty, gelWorkspace, type GelTab } from "./gel-tab-model";

/** The active tab needs no document summary to resolve; only its token matters. */
const NO_DOCUMENTS = [] as const;

interface GelTabs {
  readonly tabs: readonly GelTab[];
  readonly activeId: string | null;
  readonly active: GelTab | null;
  readonly message: string | null;
  readonly create: (payload: CreateGelDocumentPayload) => Promise<string | null>;
  readonly update: (token: string, next: GelDocument) => void;
  readonly save: (mode: "save" | "save-as") => Promise<void>;
  readonly saveDirty: () => Promise<WindowCloseBulkOutcome>;
  readonly closeTab: (token: string) => Promise<void>;
  readonly closeActive: () => Promise<void>;
  readonly closeAll: () => Promise<WindowCloseBulkOutcome>;
  readonly select: (token: string | null) => void;
  readonly setMessage: (message: string | null) => void;
}

export function useGelTabs(store: DocumentStore): GelTabs {
  const [tabs, setTabs] = useState<readonly GelTab[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const createTab = useCallback(
    (token: string, document: GelDocument, savedRevision: number | null): void => {
      setTabs((current) => [
        ...current.filter((tab) => tab.token !== token),
        { token, document, savedRevision },
      ]);
      setActiveId(token);
      setMessage(null);
    },
    [],
  );

  // Open hands a gel descriptor here; it never reaches the workspace or OVE.
  useEffect(() => {
    store.setGelDocumentSink((descriptor) => {
      createTab(descriptor.documentId, descriptor.document, descriptor.savedRevision);
    });
    return () => {
      store.setGelDocumentSink(null);
    };
  }, [store, createTab]);

  const active = gelWorkspace(tabs, activeId, NO_DOCUMENTS, null).activeGelTab;

  /**
   * Creates the gel through the service and opens its tab. The caller closes the
   * create dialog on success, so this hook does not reach for the dialog state.
   */
  const create = useCallback(
    async (payload: CreateGelDocumentPayload): Promise<string | null> => {
      const response = await store.createGelDocument(payload);
      if (response === null) return "The gel service did not respond";
      if (!response.ok) return `${response.code}: ${response.message}`;
      createTab(response.documentId, response.document, response.savedRevision);
      return null;
    },
    [store, createTab],
  );

  const update = useCallback((token: string, next: GelDocument): void => {
    setTabs((current) =>
      current.map((tab) => (tab.token === token ? { ...tab, document: next } : tab)),
    );
  }, []);

  const save = useCallback(
    async (mode: "save" | "save-as"): Promise<void> => {
      if (active === null) return;
      if (
        mode === "save" &&
        active.savedRevision !== null &&
        active.document.revision === active.savedRevision
      ) {
        // Nothing changed since the last durable write; do not turn a clean
        // Save into a false stale-revision refusal.
        setMessage(null);
        return;
      }
      const response = await store.saveGelDocument(
        { documentId: active.token, document: active.document },
        mode,
      );
      if (response === null) {
        setMessage("The gel save service did not respond");
        return;
      }
      if (!response.ok) {
        setMessage(`${response.code}: ${response.message}`);
        return;
      }
      setTabs((current) =>
        current.map((tab) =>
          tab.token === active.token ? { ...tab, savedRevision: response.savedRevision } : tab,
        ),
      );
      setMessage(null);
    },
    [active, store],
  );

  /** Save every dirty gel tab and keep them open. */
  const saveDirty = useCallback(async (): Promise<WindowCloseBulkOutcome> => {
    const dirty = tabs.filter((tab) => gelTabDirty(tab));
    for (const tab of dirty) {
      const response = await store.saveGelDocument(
        { documentId: tab.token, document: tab.document },
        "save",
      );
      if (response === null || !response.ok) {
        return {
          ok: false,
          message: response?.message ?? "A gel document could not be saved; it remains open.",
        };
      }
      setTabs((current) =>
        current.map((entry) =>
          entry.token === tab.token ? { ...entry, savedRevision: response.savedRevision } : entry,
        ),
      );
    }
    setMessage(null);
    return { ok: true };
  }, [store, tabs]);

  const closeTab = useCallback(
    async (token: string): Promise<void> => {
      await store.closeGelDocument(token);
      setTabs((current) => current.filter((tab) => tab.token !== token));
      setActiveId((current) => (current === token ? null : current));
      setMessage(null);
    },
    [store],
  );

  const closeActive = useCallback(async (): Promise<void> => {
    if (active === null) return;
    await closeTab(active.token);
  }, [active, closeTab]);

  /**
   * Close every clean gel tab. A dirty gel has no recovery journal and no
   * prompt of its own, so Close All refuses before closing anything instead of
   * discarding unsaved gel edits.
   */
  const closeAll = useCallback(async (): Promise<WindowCloseBulkOutcome> => {
    if (tabs.some((tab) => gelTabDirty(tab))) {
      return {
        ok: false,
        message:
          "Close All stopped because a gel document has unsaved changes; save or close it first.",
      };
    }
    for (const tab of tabs) {
      const closed = await store.closeGelDocument(tab.token);
      if (!closed) {
        return {
          ok: false,
          message: `Close All stopped because the gel "${tab.document.name}" could not be closed.`,
        };
      }
      setTabs((current) => current.filter((entry) => entry.token !== tab.token));
      setActiveId((current) => (current === tab.token ? null : current));
    }
    setMessage(null);
    return { ok: true };
  }, [store, tabs]);

  /**
   * Selecting a tab clears the previous save feedback, as the tab strip does.
   * Clearing the selection (`null`, when a molecule tab is activated) keeps the
   * feedback, which matches the document switch's old path.
   */
  const select = useCallback((token: string | null): void => {
    setActiveId(token);
    if (token !== null) setMessage(null);
  }, []);

  return {
    tabs,
    activeId,
    active,
    message,
    create,
    update,
    save,
    saveDirty,
    closeTab,
    closeActive,
    closeAll,
    select,
    setMessage,
  };
}
