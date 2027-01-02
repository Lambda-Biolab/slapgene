/**
 * The document commands the shell's edit path shares: the search source and the
 * clipboard and shortcut routes.
 *
 * The three clipboard wrappers are thin over `clipboard-commands.ts`, and they
 * live beside `executeShortcut` because that is the function that routes Edit
 * menu shortcuts to them. The Find bar reads the same search source, but it owns
 * its own query and writes only the core selection.
 */
import { useCallback, useMemo, useState } from "react";
import type { DocumentWorkspace, ShortcutCommand } from "@slapgene/ove-adapter";
import type { MoleculeDocument } from "@slapgene/core";

import {
  copyDocumentSelection,
  cutDocumentSelection,
  planClipboardPaste,
  runShortcutCommand,
  submitClipboardPaste,
  type ClipboardPasteDraft,
} from "./clipboard-commands";
import type { DocumentStore } from "./document-store";
import type { SearchModelSource } from "./search-model";

interface DocumentCommandInputs {
  readonly store: DocumentStore;
  readonly workspace: DocumentWorkspace | null;
  readonly activeDocumentModel: MoleculeDocument | null;
}

export function useDocumentCommands({
  store,
  workspace,
  activeDocumentModel,
}: DocumentCommandInputs): {
  readonly searchSource: SearchModelSource;
  readonly copySelection: () => Promise<void>;
  readonly cutSelection: () => Promise<void>;
  readonly pasteFromClipboard: () => Promise<void>;
  readonly pasteReverseComplement: () => Promise<void>;
  /** The paste waiting for the Insert Bases dialog's choice, or null. */
  readonly insertBases: ClipboardPasteDraft | null;
  readonly confirmInsertBases: (transferAnnotations: boolean) => void;
  readonly cancelInsertBases: () => void;
  readonly executeShortcut: (command: ShortcutCommand) => void;
} {
  const searchSource = useMemo<SearchModelSource>(
    () =>
      workspace ?? {
        document: (): never => {
          throw new Error("No document workspace is mounted");
        },
      },
    [workspace],
  );

  const copySelection = useCallback(async (): Promise<void> => {
    await copyDocumentSelection(store, activeDocumentModel);
  }, [activeDocumentModel, store]);

  const cutSelection = useCallback(async (): Promise<void> => {
    await cutDocumentSelection(store, activeDocumentModel);
  }, [activeDocumentModel, store]);

  const [insertBases, setInsertBases] = useState<ClipboardPasteDraft | null>(null);

  const pasteFromClipboard = useCallback(async (): Promise<void> => {
    setInsertBases(await planClipboardPaste(store, activeDocumentModel));
  }, [activeDocumentModel, store]);

  const pasteReverseComplement = useCallback(async (): Promise<void> => {
    setInsertBases(
      await planClipboardPaste(store, activeDocumentModel, { reverseComplement: true }),
    );
  }, [activeDocumentModel, store]);

  const confirmInsertBases = useCallback(
    (transferAnnotations: boolean): void => {
      if (insertBases === null) return;
      submitClipboardPaste(store, insertBases, transferAnnotations);
      setInsertBases(null);
    },
    [insertBases, store],
  );

  const cancelInsertBases = useCallback((): void => {
    setInsertBases(null);
  }, []);

  const executeShortcut = useCallback(
    (command: ShortcutCommand): void => {
      runShortcutCommand(command, store, cutSelection, copySelection, pasteFromClipboard);
    },
    [copySelection, cutSelection, pasteFromClipboard, store],
  );

  return {
    searchSource,
    copySelection,
    cutSelection,
    pasteFromClipboard,
    pasteReverseComplement,
    insertBases,
    confirmInsertBases,
    cancelInsertBases,
    executeShortcut,
  };
}
