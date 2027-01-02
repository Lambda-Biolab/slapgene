/**
 * The shell's single keydown path: gel refusals, navigation, document gestures,
 * the routing policy and finally the platform-modifier bindings.
 *
 * The bindings themselves are data in `shortcut-bindings.ts`, which this module
 * imports; nothing in this module is imported by that one. The claim order is
 * behavioural and lives in `handleShellKeyDown`: a gel refusal is claimed before
 * the modifier bindings, and a consuming refusal stops further claims.
 */
import {
  isEditableTarget,
  routeShortcut,
  type EditableTargetLike,
  type ShortcutPlatform,
} from "@slapgene/ove-adapter";

import { selectionKind } from "./document-store";
import { isSplitShortcut } from "./layout";
import {
  isFlipShortcut,
  isInsertFragmentShortcut,
  isInfoShortcut,
  viewForShortcut,
} from "./shell-state";
import {
  DOCUMENT_KEY_NAMES,
  GEL_EDIT_KEY_NAMES,
  GEL_REFUSED_SHORTCUTS,
  MODIFIER_SHORTCUTS,
  type ModifierShortcut,
  claimKey,
  platformModifierHeld,
  shortcutMatches,
  type ShellShortcutHost,
} from "./shortcut-bindings";

function editableDescriptor(target: Element | null): EditableTargetLike | null {
  if (!(target instanceof HTMLElement)) return null;
  const descriptor: EditableTargetLike = {
    tagName: target.tagName,
    isContentEditable: target.isContentEditable,
  };
  const role = target.getAttribute("role");
  const input = target as HTMLInputElement;
  return {
    ...descriptor,
    ...(role === null ? {} : { role }),
    ...(target instanceof HTMLInputElement
      ? { type: input.type, readOnly: input.readOnly, disabled: input.disabled }
      : {}),
    ...(target instanceof HTMLTextAreaElement
      ? { readOnly: target.readOnly, disabled: target.disabled }
      : {}),
  };
}

function gelRefusalCommand(platform: ShortcutPlatform, event: KeyboardEvent): string | undefined {
  if (!platformModifierHeld(platform, event) || event.altKey) return undefined;
  const key = event.key.toLowerCase();
  return GEL_REFUSED_SHORTCUTS.find((entry) => entry.key === key && entry.shift === event.shiftKey)
    ?.command;
}

/**
 * A gel tab is a document that is not a molecule: every molecule command is
 * refused by name instead of quietly acting on the molecule tab behind it.
 */
function claimGelRefusal(
  host: ShellShortcutHost,
  event: KeyboardEvent,
  editable: boolean,
): boolean {
  if (!host.gelActive || editable || host.menuOpen || host.dialogOpen) return false;
  const command = gelRefusalCommand(host.platform, event);
  if (command !== undefined) {
    return claimKey(event, () => {
      host.refuseForGel(command);
    });
  }
  if (
    platformModifierHeld(host.platform, event) &&
    isFlipShortcut(event.key, event.ctrlKey, event.metaKey, event.altKey, event.shiftKey)
  ) {
    return claimKey(event, () => {
      host.refuseForGel("Reverse Complement");
    });
  }
  if (
    !platformModifierHeld(host.platform, event) &&
    GEL_EDIT_KEY_NAMES.includes(event.key.toLowerCase())
  ) {
    return claimKey(event, () => {
      host.refuseForGel("Editing the sequence");
    });
  }
  return false;
}

/** Split, view, info: navigation bindings that never edit a document. */
function claimNavigationShortcut(
  host: ShellShortcutHost,
  event: KeyboardEvent,
  editable: boolean,
): boolean {
  if (editable || host.menuOpen || host.dialogOpen) return false;
  if (!platformModifierHeld(host.platform, event)) return false;
  if (isSplitShortcut(event.key, event.ctrlKey, event.metaKey, event.altKey, event.shiftKey)) {
    return claimKey(event, host.toggleSplit);
  }
  const view = viewForShortcut(
    event.key,
    event.ctrlKey,
    event.metaKey,
    event.altKey,
    event.shiftKey,
  );
  if (view !== null) {
    return claimKey(event, () => {
      host.changeView(view);
    });
  }
  if (isInfoShortcut(event.key, event.ctrlKey, event.metaKey, event.altKey, event.shiftKey)) {
    return claimKey(event, host.toggleInfoPanel);
  }
  return false;
}

/** Whole-document gestures the shell binds outside the routing policy. */
function claimDocumentGesture(
  host: ShellShortcutHost,
  event: KeyboardEvent,
  editable: boolean,
): boolean {
  if (editable || host.menuOpen) return false;
  if (host.gelActive || host.dialogOpen) return false;
  if (!platformModifierHeld(host.platform, event)) return false;
  if (
    host.dnaDocumentOpen &&
    isInsertFragmentShortcut(event.key, event.ctrlKey, event.metaKey, event.altKey, event.shiftKey)
  ) {
    return claimKey(event, () => {
      host.setInsertLigationMode("insert-fragment");
    });
  }
  if (isFlipShortcut(event.key, event.ctrlKey, event.metaKey, event.altKey, event.shiftKey)) {
    return claimKey(event, () => {
      host.store.reverseComplement();
    });
  }
  return false;
}

function shortcutContext(
  host: ShellShortcutHost,
  editable: boolean,
): {
  readonly platform: ShortcutPlatform;
  readonly documentId: string | null;
  readonly documentOpen: boolean;
  readonly editable: boolean;
  readonly menuOpen: boolean;
  readonly dialogOpen: boolean;
  readonly selection: "none" | "caret" | "range" | "annotation";
} {
  const liveSelection = host.store.selectionForActive();
  const selectedPrimer = host.store.selectedPrimerForActive();
  return {
    platform: host.platform,
    documentId: host.gelActive ? null : host.activeDocumentId,
    documentOpen: !host.gelActive && host.activeDocumentId !== null,
    editable,
    menuOpen: host.menuOpen,
    dialogOpen: host.dialogOpen,
    // A clicked primer is the selection even when no residue range exists; it
    // makes Copy available without pretending a plasmid span is selected.
    selection:
      selectedPrimer !== null
        ? "annotation"
        : liveSelection === null
          ? "none"
          : selectionKind({ spans: liveSelection.spans, caret: liveSelection.caret }),
  };
}

/** The three refusals a binding must consume so a popup keeps its own keys. */
function isConsumingRefusal(reason: string): boolean {
  return (
    reason === "shortcut.repeat" ||
    reason === "shortcut.menu-open" ||
    reason === "shortcut.dialog-open"
  );
}

/** The cloning dialog's Ctrl+E enzyme picker is the one dialog-local binding. */
function isCloningEnzymeShortcut(host: ShellShortcutHost, event: KeyboardEvent): boolean {
  return (
    host.cloningDialogOpen &&
    platformModifierHeld(host.platform, event) &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === "e"
  );
}

function claimRoutedShortcut(
  host: ShellShortcutHost,
  event: KeyboardEvent,
  editable: boolean,
): boolean {
  const routing = routeShortcut(event, shortcutContext(host, editable));
  if (routing.kind === "command") {
    return claimKey(event, () => {
      host.executeShortcut(routing.command);
    });
  }
  // Routing refuses every key while a dialog owns the screen. That refusal must
  // not swallow the one binding the cloning dialog advertises; the modifier
  // table below re-checks the dialog policy for it.
  if (routing.reason === "shortcut.dialog-open" && isCloningEnzymeShortcut(host, event)) {
    return false;
  }
  if (!isConsumingRefusal(routing.reason)) return false;
  const documentKey = DOCUMENT_KEY_NAMES.includes(event.key.toLowerCase());
  if (documentKey || platformModifierHeld(host.platform, event)) {
    event.preventDefault();
    event.stopPropagation();
  }
  return true;
}

function claimModifierShortcut(
  host: ShellShortcutHost,
  event: KeyboardEvent,
  editable: boolean,
): boolean {
  // A modal dialog owns the keystroke. Editable targets keep the browser's own
  // editing shortcuts, but no shell binding (save, open, close, find, view)
  // may act on the document or shell behind the dialog. A dialog-local binding
  // (the cloning dialog's Ctrl+E enzyme picker) declares its exception.
  if (editable || host.menuOpen) return false;
  if (!platformModifierHeld(host.platform, event)) return false;
  const shortcut = MODIFIER_SHORTCUTS.find((entry) => shortcutMatches(entry, event));
  if (shortcut === undefined) return false;
  if (!dialogAllowsShortcut(host, shortcut)) return false;
  if (shortcut.allowed !== undefined && !shortcut.allowed(host)) return false;
  if (event.repeat) {
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
  return claimKey(event, () => {
    shortcut.run(host, event);
  });
}

/** A dialog blocks every modifier binding except one it declares as local. */
function dialogAllowsShortcut(host: ShellShortcutHost, shortcut: ModifierShortcut): boolean {
  return !host.dialogOpen || shortcut.allowInDialog?.(host) === true;
}

/**
 * The shell's single keydown path: gel refusals, navigation, document gestures,
 * the routing policy and finally the platform-modifier bindings.
 */
export function handleShellKeyDown(host: ShellShortcutHost, event: KeyboardEvent): void {
  const target = event.target instanceof HTMLElement ? event.target : document.activeElement;
  const editable = isEditableTarget(editableDescriptor(target));
  if (claimGelRefusal(host, event, editable)) return;
  if (claimNavigationShortcut(host, event, editable)) return;
  if (claimDocumentGesture(host, event, editable)) return;
  if (claimRoutedShortcut(host, event, editable)) return;
  claimModifierShortcut(host, event, editable);
}
