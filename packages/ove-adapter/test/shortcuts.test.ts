import { describe, expect, it } from "vitest";

import {
  isEditableTarget,
  platformModifier,
  routeShortcut,
  type ShortcutContext,
  type ShortcutEventLike,
  type ShortcutRefusalReason,
} from "../src/shortcuts.js";

const base: ShortcutContext = {
  platform: "linux",
  documentId: "doc-a",
  documentOpen: true,
  editable: false,
  menuOpen: false,
  dialogOpen: false,
  selection: "range",
};

function context(overrides: Partial<ShortcutContext> = {}): ShortcutContext {
  return { ...base, ...overrides };
}

function event(overrides: Partial<ShortcutEventLike> = {}): ShortcutEventLike {
  return { key: "z", ...overrides };
}

function expectRefusal(
  routing: ReturnType<typeof routeShortcut>,
  reason: ShortcutRefusalReason,
): void {
  expect(routing.kind).toBe("refused");
  if (routing.kind === "refused") {
    expect(routing.reason).toBe(reason);
    expect(routing.message.length).toBeGreaterThan(0);
  }
}

describe("shortcut routing", () => {
  it("maps undo, redo, select-all, cut, copy, paste, delete and insert-anchor", () => {
    expect(routeShortcut(event({ key: "z", ctrlKey: true }), context())).toEqual({
      kind: "command",
      command: "undo",
      documentId: "doc-a",
    });
    expect(routeShortcut(event({ key: "Z", ctrlKey: true, shiftKey: true }), context())).toEqual({
      kind: "command",
      command: "redo",
      documentId: "doc-a",
    });
    expect(routeShortcut(event({ key: "y", ctrlKey: true }), context())).toEqual({
      kind: "command",
      command: "redo",
      documentId: "doc-a",
    });
    expect(routeShortcut(event({ key: "a", ctrlKey: true }), context())).toEqual({
      kind: "command",
      command: "select-all",
      documentId: "doc-a",
    });
    expect(routeShortcut(event({ key: "c", ctrlKey: true }), context())).toEqual({
      kind: "command",
      command: "copy",
      documentId: "doc-a",
    });
    expect(routeShortcut(event({ key: "x", ctrlKey: true }), context())).toEqual({
      kind: "command",
      command: "cut",
      documentId: "doc-a",
    });
    expect(routeShortcut(event({ key: "v", ctrlKey: true }), context())).toEqual({
      kind: "command",
      command: "paste",
      documentId: "doc-a",
    });
    expect(routeShortcut(event({ key: "Delete" }), context())).toEqual({
      kind: "command",
      command: "delete",
      documentId: "doc-a",
    });
    expect(routeShortcut(event({ key: "Backspace" }), context())).toEqual({
      kind: "command",
      command: "delete",
      documentId: "doc-a",
    });
    expect(routeShortcut(event({ key: "Insert" }), context())).toEqual({
      kind: "command",
      command: "insert-anchor",
      documentId: "doc-a",
    });
  });

  it("uses Meta on macOS and Ctrl on Windows/Linux, never both", () => {
    expect(platformModifier("mac")).toBe("metaKey");
    expect(platformModifier("windows")).toBe("ctrlKey");
    expect(platformModifier("linux")).toBe("ctrlKey");

    expect(routeShortcut(event({ key: "z", metaKey: true }), context({ platform: "mac" }))).toEqual(
      { kind: "command", command: "undo", documentId: "doc-a" },
    );
    expectRefusal(
      routeShortcut(event({ key: "z", ctrlKey: true }), context({ platform: "mac" })),
      "shortcut.wrong-modifier",
    );
    expectRefusal(
      routeShortcut(event({ key: "z", metaKey: true }), context({ platform: "linux" })),
      "shortcut.wrong-modifier",
    );
    expect(
      routeShortcut(
        event({ key: "z", metaKey: true, shiftKey: true }),
        context({ platform: "mac" }),
      ),
    ).toEqual({ kind: "command", command: "redo", documentId: "doc-a" });
    // Ctrl+Y is not a macOS binding.
    expectRefusal(
      routeShortcut(event({ key: "y", metaKey: true }), context({ platform: "mac" })),
      "shortcut.unsupported-key",
    );
    expectRefusal(
      routeShortcut(event({ key: "z", ctrlKey: true, altKey: true }), context()),
      "shortcut.wrong-modifier",
    );
  });

  it("refuses every document command inside an editable field", () => {
    const editable = context({ editable: true });
    expectRefusal(routeShortcut(event({ key: "Delete" }), editable), "shortcut.editable-target");
    expectRefusal(
      routeShortcut(event({ key: "z", ctrlKey: true }), editable),
      "shortcut.editable-target",
    );
    expectRefusal(
      routeShortcut(event({ key: "a", ctrlKey: true }), editable),
      "shortcut.editable-target",
    );
    expectRefusal(routeShortcut(event({ key: "Insert" }), editable), "shortcut.editable-target");
  });

  it("refuses commands while a menu or dialog is open", () => {
    expectRefusal(
      routeShortcut(event({ key: "Delete" }), context({ menuOpen: true })),
      "shortcut.menu-open",
    );
    expectRefusal(
      routeShortcut(event({ key: "z", ctrlKey: true }), context({ menuOpen: true })),
      "shortcut.menu-open",
    );
    expectRefusal(
      routeShortcut(event({ key: "Delete" }), context({ dialogOpen: true })),
      "shortcut.dialog-open",
    );
  });

  it("refuses repeat events, compositions and missing documents", () => {
    expectRefusal(
      routeShortcut(event({ key: "Delete", repeat: true }), context()),
      "shortcut.repeat",
    );
    expectRefusal(
      routeShortcut(event({ key: "z", ctrlKey: true, isComposing: true }), context()),
      "shortcut.composing",
    );
    expectRefusal(
      routeShortcut(event({ key: "Delete" }), context({ documentId: null })),
      "shortcut.no-document",
    );
    expectRefusal(
      routeShortcut(event({ key: "Delete" }), context({ documentOpen: false })),
      "shortcut.no-document",
    );
  });

  it("requires a residue range for destructive or copying commands", () => {
    expectRefusal(
      routeShortcut(event({ key: "Delete" }), context({ selection: "none" })),
      "shortcut.selection-required",
    );
    expectRefusal(
      routeShortcut(event({ key: "Backspace" }), context({ selection: "caret" })),
      "shortcut.selection-required",
    );
    expectRefusal(
      routeShortcut(event({ key: "c", ctrlKey: true }), context({ selection: "none" })),
      "shortcut.selection-required",
    );
    expectRefusal(
      routeShortcut(event({ key: "x", ctrlKey: true }), context({ selection: "caret" })),
      "shortcut.selection-required",
    );
    // A selected primer is copyable as an annotation, but it is not a residue
    // range, so Cut and Delete still refuse it.
    expect(
      routeShortcut(event({ key: "c", ctrlKey: true }), context({ selection: "annotation" })),
    ).toEqual({ kind: "command", command: "copy", documentId: "doc-a" });
    expectRefusal(
      routeShortcut(event({ key: "x", ctrlKey: true }), context({ selection: "annotation" })),
      "shortcut.selection-required",
    );
    expectRefusal(
      routeShortcut(event({ key: "Delete" }), context({ selection: "annotation" })),
      "shortcut.selection-required",
    );
    // Paste needs no range: a caret is a valid insertion anchor and the paste
    // handler refuses a caretless document by name.
    expect(
      routeShortcut(event({ key: "v", ctrlKey: true }), context({ selection: "caret" })),
    ).toEqual({ kind: "command", command: "paste", documentId: "doc-a" });
    // Insert-anchor and non-destructive commands still route.
    expect(routeShortcut(event({ key: "Insert" }), context({ selection: "none" }))).toEqual({
      kind: "command",
      command: "insert-anchor",
      documentId: "doc-a",
    });
    expect(
      routeShortcut(event({ key: "a", ctrlKey: true }), context({ selection: "none" })),
    ).toEqual({ kind: "command", command: "select-all", documentId: "doc-a" });
  });

  it("names unsupported keys and wrong modifiers instead of doing nothing", () => {
    expectRefusal(routeShortcut(event({ key: "q" }), context()), "shortcut.unsupported-key");
    expectRefusal(routeShortcut(event({ key: "z" }), context()), "shortcut.unsupported-key");
    expectRefusal(
      routeShortcut(event({ key: "Delete", ctrlKey: true }), context()),
      "shortcut.wrong-modifier",
    );
    expectRefusal(
      routeShortcut(event({ key: "Delete", shiftKey: true }), context()),
      "shortcut.wrong-modifier",
    );
  });

  it("is pure: a frozen context and event are never mutated", () => {
    const frozenContext = Object.freeze(context());
    const frozenEvent = Object.freeze(event({ key: "z", ctrlKey: true }));
    const before = JSON.stringify({ frozenContext, frozenEvent });
    routeShortcut(frozenEvent, frozenContext);
    expect(JSON.stringify({ frozenContext, frozenEvent })).toBe(before);
  });
});

describe("editable target detection", () => {
  it("accepts text editors and contenteditable hosts", () => {
    expect(isEditableTarget({ tagName: "INPUT", type: "text" })).toBe(true);
    expect(isEditableTarget({ tagName: "INPUT" })).toBe(true);
    expect(isEditableTarget({ tagName: "TEXTAREA" })).toBe(true);
    expect(isEditableTarget({ tagName: "SELECT" })).toBe(true);
    expect(isEditableTarget({ tagName: "DIV", isContentEditable: true })).toBe(true);
    expect(isEditableTarget({ tagName: "DIV", role: "textbox" })).toBe(true);
  });

  it("rejects non-editors, disabled and read-only controls", () => {
    expect(isEditableTarget(null)).toBe(false);
    expect(isEditableTarget({ tagName: "DIV" })).toBe(false);
    expect(isEditableTarget({ tagName: "BUTTON" })).toBe(false);
    expect(isEditableTarget({ tagName: "INPUT", type: "checkbox" })).toBe(false);
    expect(isEditableTarget({ tagName: "INPUT", type: "file" })).toBe(false);
    expect(isEditableTarget({ tagName: "INPUT", type: "text", readOnly: true })).toBe(false);
    expect(isEditableTarget({ tagName: "INPUT", type: "text", disabled: true })).toBe(false);
  });
});
