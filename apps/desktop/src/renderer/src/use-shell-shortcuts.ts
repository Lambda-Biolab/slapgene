/**
 * The shell's single keydown listener.
 *
 * The listener itself is `handleShellKeyDown`, which reads a `ShellShortcutHost`.
 * This hook builds that host from the shell's current state, registers the
 * capture-phase listener and removes it with the same capture flag. Two things
 * here are correctness, not style, and neither is checked by the type system:
 *
 *   * `capture: true` on both `addEventListener` and `removeEventListener`. A
 *     mismatch removes nothing, the old listener leaks, and every shortcut fires
 *     twice.
 *   * The dependency list names every value the built host reads. A missing
 *     entry freezes that field at the render that registered the listener, which
 *     only shows when a document is switched while a dialog is open.
 *
 * The inputs are the host's fields one for one, with the dialog-open entries
 * expressed as the setters the host wraps. The host object is built inside the
 * effect, so a caller cannot defeat the dependency list by passing a host literal
 * whose wrappers are recreated on every render. `dialogOpen` arrives as the
 * aggregate `dialogsOpen` computed by `use-dialog-state.ts`; this hook does not
 * recompute it from `open`, because a second computation is a second chance to
 * disagree with the workspace inertness and the gesture guard.
 */
import { useEffect } from "react";
import type { MoleculeDocument, Span } from "@slapgene/core";
import type { ShortcutCommand, ShortcutPlatform } from "@slapgene/ove-adapter";

import type { DialogSetters } from "./dialog-state";
import type { SearchMode } from "./search-model";
import type { DocumentStore } from "./document-store";
import type { ViewId } from "./shell-state";
import type { ShellShortcutHost } from "./shortcut-bindings";
import { handleShellKeyDown } from "./shortcut-dispatch";

interface ShellShortcutInputs {
  readonly store: DocumentStore;
  readonly platform: ShortcutPlatform;
  readonly gelActive: boolean;
  readonly menuOpen: boolean;
  readonly dialogOpen: boolean;
  readonly cloningDialogOpen: boolean;
  readonly dnaDocumentOpen: boolean;
  readonly activeDocumentId: string | null;
  readonly activeDocumentModel: MoleculeDocument | null;
  readonly toggleSplit: () => void;
  readonly changeView: (view: ViewId) => void;
  readonly toggleInfoPanel: () => void;
  readonly refuseForGel: (command: string) => void;
  readonly executeShortcut: (command: ShortcutCommand) => void;
  readonly saveActiveGel: (mode: "save" | "save-as") => Promise<void>;
  readonly closeActiveGel: () => Promise<void>;
  readonly beginAddPrimer: (spans: readonly Span[]) => void;
  readonly setInsertLigationMode: DialogSetters["setInsertLigationMode"];
  readonly setFileDialog: DialogSetters["setFileDialog"];
  readonly openFind: (mode: SearchMode) => void;
  readonly setPreferencesOpen: DialogSetters["setPreferencesOpen"];
  readonly setGelOpen: DialogSetters["setGelOpen"];
  readonly setDnaCalculationsOpen: DialogSetters["setDnaCalculationsOpen"];
  readonly setPcrMode: DialogSetters["setPcrMode"];
  readonly setMutagenesisOpen: DialogSetters["setMutagenesisOpen"];
  readonly setFeatureEditor: DialogSetters["setFeatureEditor"];
  readonly setEnzymePickerOpen: DialogSetters["setEnzymePickerOpen"];
  readonly setTraceOpen: DialogSetters["setTraceOpen"];
}

export function useShellShortcuts(inputs: ShellShortcutInputs): void {
  const {
    store,
    platform,
    gelActive,
    menuOpen,
    dialogOpen,
    cloningDialogOpen,
    dnaDocumentOpen,
    activeDocumentId,
    activeDocumentModel,
    toggleSplit,
    changeView,
    toggleInfoPanel,
    refuseForGel,
    executeShortcut,
    saveActiveGel,
    closeActiveGel,
    beginAddPrimer,
    setInsertLigationMode,
    setFileDialog,
    openFind,
    setPreferencesOpen,
    setGelOpen,
    setDnaCalculationsOpen,
    setPcrMode,
    setMutagenesisOpen,
    setFeatureEditor,
    setEnzymePickerOpen,
    setTraceOpen,
  } = inputs;

  useEffect(() => {
    const host: ShellShortcutHost = {
      store,
      platform,
      gelActive,
      menuOpen,
      dialogOpen,
      cloningDialogOpen,
      dnaDocumentOpen,
      activeDocumentId,
      activeDocumentModel,
      toggleSplit,
      changeView,
      toggleInfoPanel,
      refuseForGel,
      executeShortcut,
      saveActiveGel: (mode) => {
        void saveActiveGel(mode);
      },
      closeActiveGel: () => {
        void closeActiveGel();
      },
      beginAddPrimer,
      setInsertLigationMode,
      openFileDialog: setFileDialog,
      openSearch: openFind,
      openPreferences: () => {
        setPreferencesOpen(true);
      },
      openGel: () => {
        setGelOpen(true);
      },
      openDnaCalculations: () => {
        setDnaCalculationsOpen(true);
      },
      openPcr: () => {
        setPcrMode("amplify");
      },
      openMutagenesis: () => {
        setMutagenesisOpen(true);
      },
      openFeatureEditor: () => {
        setFeatureEditor("add");
      },
      openEnzymePicker: () => {
        setEnzymePickerOpen(true);
      },
      openTrace: () => {
        setTraceOpen(true);
      },
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      handleShellKeyDown(host, event);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [
    activeDocumentModel,
    beginAddPrimer,
    changeView,
    cloningDialogOpen,
    closeActiveGel,
    refuseForGel,
    dialogOpen,
    dnaDocumentOpen,
    executeShortcut,
    gelActive,
    menuOpen,
    platform,
    saveActiveGel,
    setDnaCalculationsOpen,
    setEnzymePickerOpen,
    setFeatureEditor,
    setFileDialog,
    setGelOpen,
    setInsertLigationMode,
    setMutagenesisOpen,
    setPcrMode,
    setPreferencesOpen,
    openFind,
    setTraceOpen,
    activeDocumentId,
    store,
    toggleInfoPanel,
    toggleSplit,
  ]);
}
