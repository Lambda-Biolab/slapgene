/**
 * The shell's shortcut data: the keys a gel tab refuses, the key names the
 * editor would otherwise consume, the shell-facing contract the bindings are
 * written against, and the platform-modifier binding table itself.
 *
 * The dispatcher in `shortcut-dispatch.ts` imports this module; nothing here
 * imports the dispatcher. `MODIFIER_SHORTCUTS` is data and `ShellShortcutHost`
 * is the contract that data is written against, so both live together.
 */
import type { MoleculeDocument, Span } from "@slapgene/core";
import type { ShortcutCommand, ShortcutPlatform } from "@slapgene/ove-adapter";

import type { DocumentStore } from "./document-store";
import type { FileDialogState } from "./dialog-state";
import type { SearchMode } from "./search-model";
import type { ViewId } from "./shell-state";
import type { useShellInfo } from "./use-shell-info";

function platformOf(platform: string | undefined): ShortcutPlatform {
  if (platform === "darwin") return "mac";
  if (platform === "win32") return "windows";
  return "linux";
}

/** The shell key the gel tab refuses by name; the label names the command. */
export const GEL_REFUSED_SHORTCUTS: Readonly<Record<string, string>> = {
  z: "Undo",
  y: "Redo",
  a: "Select All",
  r: "Add Primer",
  t: "Add Feature",
  j: "Mutagenesis",
  d: "PCR",
  e: "Enzyme commands",
  m: "DNA Calculations",
};

/** Keys the editor would otherwise consume while a menu or dialog is open. */
export const DOCUMENT_KEY_NAMES: readonly string[] = [
  "z",
  "y",
  "a",
  "c",
  "x",
  "v",
  "delete",
  "backspace",
  "insert",
];

export const GEL_EDIT_KEY_NAMES: readonly string[] = ["delete", "backspace", "insert"];

export interface ShellShortcutHost {
  readonly store: DocumentStore;
  readonly platform: ShortcutPlatform;
  readonly gelActive: boolean;
  readonly menuOpen: boolean;
  readonly dialogOpen: boolean;
  /**
   * A cloning dialog is open. Its enzyme picker is reached with Ctrl+E, so that
   * one binding stays live while the dialog owns the screen; every other shell
   * binding is blocked.
   */
  readonly cloningDialogOpen: boolean;
  readonly dnaDocumentOpen: boolean;
  readonly activeDocumentId: string | null;
  readonly activeDocumentModel: MoleculeDocument | null;
  readonly toggleSplit: () => void;
  readonly changeView: (view: ViewId) => void;
  readonly toggleInfoPanel: () => void;
  readonly refuseForGel: (command: string) => void;
  readonly executeShortcut: (command: ShortcutCommand) => void;
  readonly saveActiveGel: (mode: "save" | "save-as") => void;
  readonly closeActiveGel: () => void;
  readonly beginAddPrimer: (spans: readonly Span[]) => void;
  readonly setInsertLigationMode: (mode: "insert-fragment") => void;
  readonly openFileDialog: (value: FileDialogState) => void;
  readonly openSearch: (mode: SearchMode) => void;
  readonly openPreferences: () => void;
  readonly openGel: () => void;
  readonly openDnaCalculations: () => void;
  readonly openPcr: () => void;
  readonly openMutagenesis: () => void;
  readonly openFeatureEditor: () => void;
  readonly openEnzymePicker: () => void;
  readonly openTrace: () => void;
}

/** The platform modifier this shell binds shortcuts to. */
export function platformModifierHeld(platform: ShortcutPlatform, event: KeyboardEvent): boolean {
  return platform === "mac" ? event.metaKey : event.ctrlKey;
}

/** Consume the event, then run the bound action. */
export function claimKey(event: KeyboardEvent, run: () => void): true {
  event.preventDefault();
  event.stopPropagation();
  run();
  return true;
}

export interface ModifierShortcut {
  readonly key: string;
  /** The shift state the binding requires; undefined accepts either. */
  readonly shift: boolean | undefined;
  readonly allowed?: (host: ShellShortcutHost) => boolean;
  /** A dialog-local binding that may still run while a dialog is open. */
  readonly allowInDialog?: (host: ShellShortcutHost) => boolean;
  readonly run: (host: ShellShortcutHost, event: KeyboardEvent) => void;
}

function saveShortcut(host: ShellShortcutHost, event: KeyboardEvent): void {
  if (host.gelActive) {
    host.saveActiveGel(event.shiftKey ? "save-as" : "save");
    return;
  }
  if (event.shiftKey) {
    void host.store.saveAs();
    return;
  }
  void host.store.save();
}

function newDocumentShortcut(host: ShellShortcutHost, event: KeyboardEvent): void {
  host.openFileDialog(event.shiftKey ? "new-from-selection" : "new-document");
}

function closeShortcut(host: ShellShortcutHost): void {
  if (host.gelActive) {
    host.closeActiveGel();
    return;
  }
  void host.store.closeActive();
}

function addPrimerShortcut(host: ShellShortcutHost): void {
  host.beginAddPrimer(host.store.selectionForActive()?.spans ?? []);
}

function needsDnaDocument(host: ShellShortcutHost): boolean {
  return !host.dialogOpen && host.dnaDocumentOpen;
}

/**
 * The platform-modifier bindings, in the order they were bound. A key that
 * names a guarded command is offered only when its guard holds, and the entry
 * runs the same shell path the menu bar uses.
 */
export const MODIFIER_SHORTCUTS: readonly ModifierShortcut[] = [
  { key: "s", shift: undefined, run: saveShortcut },
  { key: "n", shift: undefined, run: newDocumentShortcut },
  {
    key: "o",
    shift: undefined,
    run: (host) => {
      void host.store.openDocument();
    },
  },
  { key: "w", shift: undefined, run: closeShortcut },
  {
    key: "f",
    shift: undefined,
    run: (host) => {
      host.openSearch("any");
    },
  },
  {
    key: "d",
    shift: false,
    allowed: needsDnaDocument,
    run: (host) => {
      host.openPcr();
    },
  },
  {
    key: "j",
    shift: false,
    allowed: needsDnaDocument,
    run: (host) => {
      host.openMutagenesis();
    },
  },
  { key: "r", shift: false, allowed: needsDnaDocument, run: addPrimerShortcut },
  {
    key: "t",
    shift: false,
    allowed: (host) => !host.dialogOpen && host.activeDocumentModel !== null,
    run: (host) => {
      host.openFeatureEditor();
    },
  },
  {
    key: ",",
    shift: undefined,
    run: (host) => {
      host.openPreferences();
    },
  },
  {
    key: "g",
    shift: true,
    allowed: (host) => host.activeDocumentId !== null,
    run: (host) => {
      host.openGel();
    },
  },
  {
    key: "m",
    shift: true,
    allowed: (host) => !host.dialogOpen && host.activeDocumentId !== null,
    run: (host) => {
      host.openDnaCalculations();
    },
  },
  {
    key: "e",
    shift: false,
    allowInDialog: (host) => host.cloningDialogOpen,
    run: (host) => {
      host.openEnzymePicker();
    },
  },
  {
    key: "e",
    shift: true,
    run: (host) => {
      host.changeView("enzymes");
    },
  },
  {
    key: "t",
    shift: true,
    run: (host) => {
      host.openTrace();
    },
  },
];

export function shiftMatches(shortcut: ModifierShortcut, event: KeyboardEvent): boolean {
  return shortcut.shift === undefined || shortcut.shift === event.shiftKey;
}

export function platformForShell(shellInfo: ReturnType<typeof useShellInfo>): ShortcutPlatform {
  return platformOf(shellInfo.status === "ready" ? shellInfo.info.platform : undefined);
}
