/**
 * The shell's shortcut data: the keys a gel tab refuses, the key names the
 * editor would otherwise consume, the shell-facing contract the bindings are
 * written against, and the platform-modifier binding table itself.
 *
 * The dispatcher in `shortcut-dispatch.ts` imports this module; nothing here
 * imports the dispatcher. `MODIFIER_SHORTCUTS` is data and `ShellShortcutHost`
 * is the contract that data is written against, so both live together.
 */
import type { MoleculeDocument } from "@slapgene/core";
import type { ShortcutCommand, ShortcutPlatform } from "@slapgene/ove-adapter";

import type { DocumentStore } from "./document-store";
import type { MenuActionId } from "./menu/shared";
import type { ViewId } from "./shell-state";
import type { useShellInfo } from "./use-shell-info";

function platformOf(platform: string | undefined): ShortcutPlatform {
  if (platform === "darwin") return "mac";
  if (platform === "win32") return "windows";
  return "linux";
}

/** One exact modifier combination a gel tab refuses by name. */
interface GelRefusedShortcut {
  readonly key: string;
  readonly shift: boolean;
  readonly command: string;
}

/**
 * The shell key combinations a gel tab refuses by name. The table is exact:
 * Shift distinguishes Add Feature from Duplicate Feature and Go To from the
 * gel dialog, and Alt combinations such as Save All stay available.
 */
export const GEL_REFUSED_SHORTCUTS: readonly GelRefusedShortcut[] = [
  { key: "z", shift: false, command: "Undo" },
  { key: "z", shift: true, command: "Redo" },
  { key: "y", shift: false, command: "Redo" },
  { key: "a", shift: false, command: "Select All" },
  { key: "r", shift: false, command: "Add Primer" },
  { key: "t", shift: false, command: "Add Feature" },
  { key: "t", shift: true, command: "Duplicate Feature" },
  { key: "j", shift: false, command: "Mutagenesis" },
  { key: "d", shift: false, command: "PCR" },
  { key: "e", shift: false, command: "Enzyme commands" },
  { key: "e", shift: true, command: "Restriction Enzymes" },
  { key: "m", shift: true, command: "DNA Calculations" },
  { key: "i", shift: true, command: "Invert Selection" },
  { key: "g", shift: false, command: "Go To" },
  { key: "v", shift: true, command: "Paste Reverse Complement" },
  { key: ">", shift: true, command: "Select Range" },
  { key: ">", shift: false, command: "Select Range" },
];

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
  /** Run the same command/menu handler a menu activation uses. */
  readonly executeMenuAction: (action: MenuActionId) => void;
  readonly setInsertLigationMode: (mode: "insert-fragment") => void;
}

/** The platform modifier this shell binds shortcuts to. */
export function platformModifierHeld(platform: ShortcutPlatform, event: KeyboardEvent): boolean {
  const primary = platform === "mac" ? event.metaKey : event.ctrlKey;
  const foreign = platform === "mac" ? event.ctrlKey : event.metaKey;
  return primary && !foreign;
}

/** Consume the event, then run the bound action once; repeats only consume. */
export function claimKey(event: KeyboardEvent, run: () => void): true {
  event.preventDefault();
  event.stopPropagation();
  if (event.repeat) return true;
  run();
  return true;
}

export interface ModifierShortcut {
  readonly key: string;
  /** Exact Shift state required: an unmodified shortcut never matches Shift. */
  readonly shift: boolean;
  /** Exact Alt state required; omitted means Alt must not be held. */
  readonly alt?: boolean;
  readonly allowed?: (host: ShellShortcutHost) => boolean;
  /** A dialog-local binding that may still run while a dialog is open. */
  readonly allowInDialog?: (host: ShellShortcutHost) => boolean;
  readonly run: (host: ShellShortcutHost, event: KeyboardEvent) => void;
}

function needsDnaDocument(host: ShellShortcutHost): boolean {
  return !host.dialogOpen && !host.gelActive && host.dnaDocumentOpen;
}

function canEditActiveMolecule(host: ShellShortcutHost): boolean {
  return !host.dialogOpen && !host.gelActive && host.activeDocumentModel !== null;
}

function hasRangeSelection(host: ShellShortcutHost): boolean {
  return (host.store.selectionForActive()?.spans.length ?? 0) > 0;
}

function runMenuAction(action: MenuActionId): (host: ShellShortcutHost) => void {
  return (host) => {
    host.executeMenuAction(action);
  };
}

/**
 * The platform-modifier bindings. Every entry names an exact Shift and Alt
 * state, so an unmodified binding never consumes a Shift/Alt variant and no
 * two entries share one combination. Each action routes through the same menu
 * command handler menu activation uses rather than duplicating its logic.
 */
export const MODIFIER_SHORTCUTS: readonly ModifierShortcut[] = [
  { key: "s", shift: false, run: runMenuAction("file:save") },
  { key: "s", shift: true, run: runMenuAction("file:save-as") },
  { key: "s", shift: false, alt: true, run: runMenuAction("file:save-all") },
  { key: "n", shift: false, run: runMenuAction("file:new-dna") },
  { key: "n", shift: true, run: runMenuAction("file:new-from-selection") },
  { key: "o", shift: false, run: runMenuAction("file:open") },
  { key: "w", shift: false, run: runMenuAction("file:close") },
  { key: "w", shift: true, run: runMenuAction("file:close-all") },
  {
    key: "f",
    shift: false,
    run: (host) => {
      host.executeMenuAction("edit:find");
    },
  },
  { key: "d", shift: false, allowed: needsDnaDocument, run: runMenuAction("actions:pcr") },
  {
    key: "j",
    shift: false,
    allowed: needsDnaDocument,
    run: runMenuAction("actions:mutagenesis"),
  },
  { key: "r", shift: false, allowed: needsDnaDocument, run: runMenuAction("primers:add") },
  {
    key: "t",
    shift: false,
    allowed: canEditActiveMolecule,
    run: runMenuAction("features:add"),
  },
  {
    key: "t",
    shift: true,
    allowed: canEditActiveMolecule,
    run: runMenuAction("features:duplicate"),
  },
  {
    key: "v",
    shift: true,
    allowed: needsDnaDocument,
    run: runMenuAction("edit:paste-reverse-complement"),
  },
  {
    key: "i",
    shift: true,
    allowed: (host) => canEditActiveMolecule(host) && hasRangeSelection(host),
    run: runMenuAction("edit:invert-selection"),
  },
  {
    key: "g",
    shift: false,
    allowed: canEditActiveMolecule,
    run: runMenuAction("edit:go-to"),
  },
  {
    key: ">",
    shift: true,
    allowed: canEditActiveMolecule,
    run: runMenuAction("edit:select-range"),
  },
  {
    key: ">",
    shift: false,
    allowed: canEditActiveMolecule,
    run: runMenuAction("edit:select-range"),
  },
  { key: ",", shift: false, run: runMenuAction("edit:preferences") },
  {
    key: "g",
    shift: true,
    allowed: (host) => host.activeDocumentId !== null,
    run: runMenuAction("tools:gel"),
  },
  {
    key: "m",
    shift: true,
    allowed: (host) => !host.dialogOpen && host.activeDocumentId !== null,
    run: runMenuAction("tools:dna-calculations"),
  },
  {
    key: "e",
    shift: false,
    allowInDialog: (host) => host.cloningDialogOpen,
    run: runMenuAction("enzymes:choose"),
  },
  { key: "e", shift: true, run: runMenuAction("view:enzymes") },
];

/** Whether an event has this binding's exact key, Shift and Alt state. */
export function shortcutMatches(shortcut: ModifierShortcut, event: KeyboardEvent): boolean {
  return (
    shortcut.key === event.key.toLowerCase() &&
    shortcut.shift === event.shiftKey &&
    (shortcut.alt ?? false) === event.altKey
  );
}

export function platformForShell(shellInfo: ReturnType<typeof useShellInfo>): ShortcutPlatform {
  return platformOf(shellInfo.status === "ready" ? shellInfo.info.platform : undefined);
}
