/**
 * Pure application shortcut policy.
 *
 * The policy maps a keyboard event plus an explicit shell context to either a
 * named application command or a named refusal. It never reads the DOM beyond
 * the structural target descriptor the caller supplies, never mutates the
 * workspace, document or selection, and never decides coordinates. The shell
 * (R3c) binds it to a real `keydown` listener and executes the returned intent
 * against `DocumentWorkspace`.
 *
 * Guards are deliberate:
 * - an editable target, an open menu or an open dialog wins over every command,
 *   so a shortcut can never edit the document behind a field or a popup;
 * - only the platform modifier is accepted (Meta on macOS, Ctrl elsewhere);
 * - key repeat is refused so holding a key cannot repeat a destructive edit;
 * - unsupported keys and missing prerequisites return a named reason instead of
 *   silently doing nothing.
 *
 * A binding must also consume the guard refusals `shortcut.repeat`,
 * `shortcut.menu-open` and `shortcut.dialog-open`. A refusal alone is not enough
 * while the editor keeps focus, because the editor's own key binding would
 * perform the gesture anyway. Editable, composing, selection-required,
 * unsupported-key and wrong-modifier refusals pass through so native text entry
 * and the editor's own caret bindings keep working.
 */
export type ShortcutPlatform = "mac" | "windows" | "linux";

export interface ShortcutEventLike {
  readonly key: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  readonly repeat?: boolean;
  readonly isComposing?: boolean;
}

/**
 * What Copy can act on. A primer is an annotation selection: its own sequence
 * is copyable, but it is not a residue range, so Cut stays unavailable.
 */
export type ShortcutSelectionKind = "none" | "caret" | "range" | "annotation";

export interface ShortcutContext {
  readonly platform: ShortcutPlatform;
  /** The addressed document, normally the workspace active document. */
  readonly documentId: string | null;
  readonly documentOpen: boolean;
  readonly editable: boolean;
  readonly menuOpen: boolean;
  readonly dialogOpen: boolean;
  readonly selection: ShortcutSelectionKind;
}

export const SHORTCUT_COMMANDS = [
  "undo",
  "redo",
  "select-all",
  "delete",
  "insert-anchor",
  "cut",
  "copy",
  "paste",
] as const;

export type ShortcutCommand = (typeof SHORTCUT_COMMANDS)[number];

export type ShortcutRefusalReason =
  | "shortcut.composing"
  | "shortcut.editable-target"
  | "shortcut.menu-open"
  | "shortcut.dialog-open"
  | "shortcut.no-document"
  | "shortcut.repeat"
  | "shortcut.wrong-modifier"
  | "shortcut.unsupported-key"
  | "shortcut.selection-required";

export interface ShortcutIntent {
  readonly kind: "command";
  readonly command: ShortcutCommand;
  readonly documentId: string;
}

export interface ShortcutRefusal {
  readonly kind: "refused";
  readonly command: ShortcutCommand | null;
  readonly documentId: string | null;
  readonly reason: ShortcutRefusalReason;
  readonly message: string;
}

export type ShortcutRouting = ShortcutIntent | ShortcutRefusal;

const REFUSAL_MESSAGES: Readonly<Record<ShortcutRefusalReason, string>> = {
  "shortcut.composing": "An input-method composition owns the keyboard event",
  "shortcut.editable-target": "A document shortcut is refused while an editable field has focus",
  "shortcut.menu-open": "A document shortcut is refused while a menu is open",
  "shortcut.dialog-open": "A document shortcut is refused while a dialog is open",
  "shortcut.no-document": "No open document is addressed by the shortcut",
  "shortcut.repeat": "A repeated key event is refused so holding a key cannot repeat an edit",
  "shortcut.wrong-modifier": "The event does not use this platform's application modifier",
  "shortcut.unsupported-key": "The key has no application shortcut binding",
  "shortcut.selection-required": "The command requires a non-empty residue selection",
};

function refusal(
  context: ShortcutContext,
  reason: ShortcutRefusalReason,
  command: ShortcutCommand | null = null,
): ShortcutRefusal {
  return {
    kind: "refused",
    command,
    documentId: context.documentId,
    reason,
    message: REFUSAL_MESSAGES[reason],
  };
}

function intent(command: ShortcutCommand, documentId: string): ShortcutIntent {
  return { kind: "command", command, documentId };
}

export interface EditableTargetLike {
  readonly tagName: string;
  readonly isContentEditable?: boolean;
  readonly type?: string;
  readonly readOnly?: boolean;
  readonly disabled?: boolean;
  readonly role?: string;
}

const TEXT_INPUT_TYPES: ReadonlySet<string> = new Set([
  "",
  "text",
  "search",
  "email",
  "url",
  "tel",
  "password",
  "number",
  "date",
  "datetime-local",
  "month",
  "time",
  "week",
]);

const EDITABLE_ROLES: ReadonlySet<string> = new Set([
  "textbox",
  "searchbox",
  "combobox",
  "spinbutton",
]);

/**
 * Structural editable check. A disabled or read-only control cannot receive a
 * document edit, so it does not consume shortcuts. Checkboxes, radios, buttons
 * and file/range/color inputs are not text editors either.
 */
export function isEditableTarget(target: EditableTargetLike | null): boolean {
  if (target === null) {
    return false;
  }
  if (target.disabled === true || target.readOnly === true) {
    return false;
  }
  if (target.role !== undefined && EDITABLE_ROLES.has(target.role)) {
    return true;
  }
  if (target.isContentEditable === true) {
    return true;
  }
  return isEditableElement(target);
}

function isEditableElement(target: EditableTargetLike): boolean {
  const tag = target.tagName.toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (tag === "INPUT") {
    return TEXT_INPUT_TYPES.has((target.type ?? "text").toLowerCase());
  }
  return false;
}

/** The modifier property this platform uses for application shortcuts. */
export function platformModifier(platform: ShortcutContext["platform"]): "metaKey" | "ctrlKey" {
  return platform === "mac" ? "metaKey" : "ctrlKey";
}

function normalizedKey(event: ShortcutEventLike): string {
  const raw = event.key;
  return raw.length === 1 ? raw.toLowerCase() : raw.toLowerCase();
}

const MODIFIER_KEYS: ReadonlySet<string> = new Set(["z", "y", "a", "c", "x", "v"]);
const BARE_KEYS: ReadonlySet<string> = new Set(["delete", "backspace", "insert"]);

interface ShortcutModifiers {
  readonly isMac: boolean;
  readonly platformHeld: boolean;
  readonly shift: boolean;
  readonly documentId: string;
}

type ModifierKeyHandler = (
  context: ShortcutContext,
  modifiers: ShortcutModifiers,
) => ShortcutRouting;

function clipboardShortcut(
  context: ShortcutContext,
  modifiers: ShortcutModifiers,
  command: "copy" | "cut",
): ShortcutRouting {
  if (modifiers.shift) {
    return refusal(context, "shortcut.wrong-modifier");
  }
  const copyable = context.selection === "range" || context.selection === "annotation";
  if (command === "cut" ? context.selection !== "range" : !copyable) {
    return refusal(context, "shortcut.selection-required", command);
  }
  return intent(command, modifiers.documentId);
}

function redoShortcut(context: ShortcutContext, modifiers: ShortcutModifiers): ShortcutRouting {
  // Ctrl+Y is a Windows/Linux redo convention. On macOS it is not bound,
  // so a Meta+Y event is unsupported rather than silently accepted.
  if (modifiers.isMac) {
    return refusal(context, "shortcut.unsupported-key");
  }
  return modifiers.shift
    ? refusal(context, "shortcut.wrong-modifier")
    : intent("redo", modifiers.documentId);
}

const MODIFIER_SHORTCUTS: ReadonlyMap<string, ModifierKeyHandler> = new Map([
  ["z", (_context, modifiers) => intent(modifiers.shift ? "redo" : "undo", modifiers.documentId)],
  [
    "a",
    (context, modifiers) =>
      modifiers.shift
        ? refusal(context, "shortcut.wrong-modifier")
        : intent("select-all", modifiers.documentId),
  ],
  ["c", (context, modifiers) => clipboardShortcut(context, modifiers, "copy")],
  ["x", (context, modifiers) => clipboardShortcut(context, modifiers, "cut")],
  [
    "v",
    (context, modifiers) =>
      modifiers.shift
        ? refusal(context, "shortcut.wrong-modifier")
        : intent("paste", modifiers.documentId),
  ],
  ["y", redoShortcut],
]);

function modifierShortcut(
  key: string,
  context: ShortcutContext,
  modifiers: ShortcutModifiers,
): ShortcutRouting {
  if (!modifiers.platformHeld) {
    return refusal(context, "shortcut.unsupported-key");
  }
  const handler = MODIFIER_SHORTCUTS.get(key);
  return handler === undefined
    ? refusal(context, "shortcut.unsupported-key")
    : handler(context, modifiers);
}

function bareShortcut(
  key: string,
  context: ShortcutContext,
  modifiers: ShortcutModifiers,
): ShortcutRouting {
  if (modifiers.platformHeld || modifiers.shift) {
    return refusal(context, "shortcut.wrong-modifier");
  }
  if (key === "insert") {
    return intent("insert-anchor", modifiers.documentId);
  }
  if (context.selection !== "range") {
    return refusal(context, "shortcut.selection-required", "delete");
  }
  return intent("delete", modifiers.documentId);
}

type KeystrokeOwner =
  | { readonly kind: "refused"; readonly code: ShortcutRefusalReason }
  | { readonly kind: "document"; readonly documentId: string };

/** Guard precedence: an editable field, menu or dialog owns the keystroke. */
function keystrokeOwner(context: ShortcutContext): KeystrokeOwner {
  if (context.editable) {
    return { kind: "refused", code: "shortcut.editable-target" };
  }
  if (context.menuOpen) {
    return { kind: "refused", code: "shortcut.menu-open" };
  }
  if (context.dialogOpen) {
    return { kind: "refused", code: "shortcut.dialog-open" };
  }
  if (context.documentId === null || !context.documentOpen || context.documentId.length === 0) {
    return { kind: "refused", code: "shortcut.no-document" };
  }
  return { kind: "document", documentId: context.documentId };
}

/**
 * Route one keyboard event. The result is data; executing it is the caller's
 * job, so this function is safe to call from a menu, a test or a key handler.
 */
export function routeShortcut(event: ShortcutEventLike, context: ShortcutContext): ShortcutRouting {
  if (event.isComposing === true) {
    return refusal(context, "shortcut.composing");
  }
  // Guard precedence: a focused editable field, an open menu or an open dialog
  // always owns the keystroke, even for non-mutating commands such as copy.
  const owner = keystrokeOwner(context);
  if (owner.kind === "refused") {
    return refusal(context, owner.code);
  }
  if (event.repeat === true) {
    return refusal(context, "shortcut.repeat");
  }

  const key = normalizedKey(event);
  const isMac = context.platform === "mac";
  const platformHeld = isMac ? event.metaKey === true : event.ctrlKey === true;
  const foreignHeld = isMac ? event.ctrlKey === true : event.metaKey === true;
  const modifiers: ShortcutModifiers = {
    isMac,
    platformHeld,
    shift: event.shiftKey === true,
    documentId: owner.documentId,
  };

  if (event.altKey === true || foreignHeld) {
    return refusal(context, "shortcut.wrong-modifier");
  }
  if (MODIFIER_KEYS.has(key)) {
    return modifierShortcut(key, context, modifiers);
  }
  if (BARE_KEYS.has(key)) {
    return bareShortcut(key, context, modifiers);
  }
  return refusal(context, "shortcut.unsupported-key");
}
