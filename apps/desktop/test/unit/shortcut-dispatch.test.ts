/**
 * The shell keydown path, asserted through its one entry point.
 *
 * The fake host is a plain object: every shell-facing member is a `vi.fn()`, so
 * a test states which shell call a keystroke produces and, just as important,
 * which calls it must not produce. No DOM is mounted: the path reads only the
 * modifier flags, the key and the event target, so the event is built here and
 * the two globals the editable-target probe touches are stubbed.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { Span } from "@slapgene/core";

import type { DocumentStore } from "../../src/renderer/src/document-store";
import {
  GEL_REFUSED_SHORTCUTS,
  type ShellShortcutHost,
} from "../../src/renderer/src/shortcut-bindings";
import { handleShellKeyDown } from "../../src/renderer/src/shortcut-dispatch";

const DOCUMENT_ID = "doc-shortcut";

/** Every shell call a keystroke could reach, so a test can assert silence. */
const SILENT_PATH = [
  "toggleSplit",
  "changeView",
  "toggleInfoPanel",
  "refuseForGel",
  "executeShortcut",
  "executeMenuAction",
  "setInsertLigationMode",
] as const;

interface StoreDouble {
  readonly selectionForActive: () => {
    readonly spans: readonly Span[];
    readonly caret: number | null;
  } | null;
  readonly selectedPrimerForActive: () => null;
  readonly save: Mock;
  readonly saveAs: Mock;
  readonly reverseComplement: Mock;
}

function storeDouble(
  selection: { readonly spans: readonly Span[]; readonly caret: number | null } | null = null,
): StoreDouble {
  return {
    selectionForActive: () => selection,
    selectedPrimerForActive: () => null,
    save: vi.fn(),
    saveAs: vi.fn(),
    reverseComplement: vi.fn(),
  };
}

function fakeHost(overrides: Partial<ShellShortcutHost> = {}): ShellShortcutHost {
  return {
    store: storeDouble() as unknown as DocumentStore,
    platform: "linux",
    gelActive: false,
    menuOpen: false,
    dialogOpen: false,
    cloningDialogOpen: false,
    dnaDocumentOpen: false,
    activeDocumentId: DOCUMENT_ID,
    activeDocumentModel: null,
    toggleSplit: vi.fn(),
    changeView: vi.fn(),
    toggleInfoPanel: vi.fn(),
    refuseForGel: vi.fn(),
    executeShortcut: vi.fn(),
    executeMenuAction: vi.fn(),
    setInsertLigationMode: vi.fn(),
    ...overrides,
  };
}

interface KeyInit {
  readonly key: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly repeat?: boolean;
}

/** A keydown event carrying only the fields the path reads. */
function keydown(init: KeyInit): KeyboardEvent {
  return {
    key: init.key,
    ctrlKey: init.ctrlKey ?? false,
    metaKey: init.metaKey ?? false,
    altKey: init.altKey ?? false,
    shiftKey: init.shiftKey ?? false,
    repeat: init.repeat ?? false,
    target: null,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  } as unknown as KeyboardEvent;
}

/** Assert that no shell call other than the named ones was made. */
function expectOnly(host: ShellShortcutHost, called: readonly string[]): void {
  for (const name of SILENT_PATH) {
    if (called.includes(name)) continue;
    expect(host[name], name).not.toHaveBeenCalled();
  }
}

beforeEach(() => {
  // The path asks whether the event target is an HTMLElement and otherwise
  // falls back to `document.activeElement`. Neither global exists under the
  // suite's node environment, so both are stubbed to the inert case.
  vi.stubGlobal("HTMLElement", class {});
  vi.stubGlobal("document", { activeElement: null });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("handleShellKeyDown gel refusals", () => {
  it("refuses every exact named gel combination before any modifier binding runs", () => {
    for (const entry of GEL_REFUSED_SHORTCUTS) {
      const host = fakeHost({ gelActive: true, dnaDocumentOpen: true });
      handleShellKeyDown(host, keydown({ key: entry.key, ctrlKey: true, shiftKey: entry.shift }));
      expect(
        host.refuseForGel,
        `${entry.key} shift=${String(entry.shift)}`,
      ).toHaveBeenCalledExactlyOnceWith(entry.command);
      expectOnly(host, ["refuseForGel"]);
    }
  });

  it("leaves the keystroke alone while a dialog is open", () => {
    const blocked = fakeHost({ dialogOpen: true, gelActive: true, dnaDocumentOpen: true });
    handleShellKeyDown(blocked, keydown({ key: "z", ctrlKey: true }));
    expect(blocked.refuseForGel).not.toHaveBeenCalled();
    expectOnly(blocked, []);
  });

  it("keeps Save All and Close All available on a gel tab", () => {
    const saveAll = fakeHost({ gelActive: true });
    handleShellKeyDown(saveAll, keydown({ key: "s", ctrlKey: true, altKey: true }));
    expect(saveAll.executeMenuAction).toHaveBeenCalledExactlyOnceWith("file:save-all");
    expect(saveAll.refuseForGel).not.toHaveBeenCalled();

    const closeAll = fakeHost({ gelActive: true });
    handleShellKeyDown(closeAll, keydown({ key: "w", ctrlKey: true, shiftKey: true }));
    expect(closeAll.executeMenuAction).toHaveBeenCalledExactlyOnceWith("file:close-all");
    expectOnly(closeAll, ["executeMenuAction"]);
  });

  it("does not confuse Ctrl+G Go To with Ctrl+Shift+G gel", () => {
    const gel = fakeHost({ gelActive: true });
    handleShellKeyDown(gel, keydown({ key: "g", ctrlKey: true, shiftKey: true }));
    expect(gel.executeMenuAction).toHaveBeenCalledExactlyOnceWith("tools:gel");
    expectOnly(gel, ["executeMenuAction"]);

    const goTo = fakeHost({ gelActive: true });
    handleShellKeyDown(goTo, keydown({ key: "g", ctrlKey: true }));
    expect(goTo.refuseForGel).toHaveBeenCalledExactlyOnceWith("Go To");
    expectOnly(goTo, ["refuseForGel"]);
  });
});

describe("handleShellKeyDown exact modifier matching", () => {
  it("does not change the view behind an open dialog", () => {
    const blocked = fakeHost({ dialogOpen: true });
    handleShellKeyDown(blocked, keydown({ key: "1", ctrlKey: true }));
    expect(blocked.changeView).not.toHaveBeenCalled();
    expectOnly(blocked, []);
  });

  it("changes the view when no dialog is open and rejects Shift variants", () => {
    const open = fakeHost();
    handleShellKeyDown(open, keydown({ key: "1", ctrlKey: true }));
    expect(open.changeView).toHaveBeenCalledExactlyOnceWith("map");
    expectOnly(open, ["changeView"]);

    const shifted = fakeHost();
    handleShellKeyDown(shifted, keydown({ key: "1", ctrlKey: true, shiftKey: true }));
    expect(shifted.changeView).not.toHaveBeenCalled();
    expectOnly(shifted, []);

    const macCtrl = fakeHost({ platform: "mac" });
    handleShellKeyDown(macCtrl, keydown({ key: "1", ctrlKey: true }));
    expect(macCtrl.changeView).not.toHaveBeenCalled();
    expectOnly(macCtrl, []);

    const macMeta = fakeHost({ platform: "mac" });
    handleShellKeyDown(macMeta, keydown({ key: "1", metaKey: true }));
    expect(macMeta.changeView).toHaveBeenCalledExactlyOnceWith("map");
  });
});

describe("handleShellKeyDown command bindings", () => {
  it("routes save, save as and save all through distinct exact states", () => {
    const save = fakeHost();
    handleShellKeyDown(save, keydown({ key: "s", ctrlKey: true }));
    expect(save.executeMenuAction).toHaveBeenCalledExactlyOnceWith("file:save");
    expectOnly(save, ["executeMenuAction"]);

    const saveAs = fakeHost();
    handleShellKeyDown(saveAs, keydown({ key: "s", ctrlKey: true, shiftKey: true }));
    expect(saveAs.executeMenuAction).toHaveBeenCalledExactlyOnceWith("file:save-as");
    expectOnly(saveAs, ["executeMenuAction"]);

    const saveAll = fakeHost();
    handleShellKeyDown(saveAll, keydown({ key: "s", ctrlKey: true, altKey: true }));
    expect(saveAll.executeMenuAction).toHaveBeenCalledExactlyOnceWith("file:save-all");
    expectOnly(saveAll, ["executeMenuAction"]);
  });

  it("routes close and close all through distinct exact states", () => {
    const close = fakeHost();
    handleShellKeyDown(close, keydown({ key: "w", ctrlKey: true }));
    expect(close.executeMenuAction).toHaveBeenCalledExactlyOnceWith("file:close");
    expectOnly(close, ["executeMenuAction"]);

    const closeAll = fakeHost();
    handleShellKeyDown(closeAll, keydown({ key: "w", ctrlKey: true, shiftKey: true }));
    expect(closeAll.executeMenuAction).toHaveBeenCalledExactlyOnceWith("file:close-all");
    expectOnly(closeAll, ["executeMenuAction"]);
  });

  it("opens the enzyme picker from a cloning dialog but not from another dialog", () => {
    const cloning = fakeHost({ dialogOpen: true, cloningDialogOpen: true });
    handleShellKeyDown(cloning, keydown({ key: "e", ctrlKey: true }));
    expect(cloning.executeMenuAction).toHaveBeenCalledExactlyOnceWith("enzymes:choose");
    expectOnly(cloning, ["executeMenuAction"]);

    const other = fakeHost({ dialogOpen: true });
    handleShellKeyDown(other, keydown({ key: "e", ctrlKey: true }));
    expect(other.executeMenuAction).not.toHaveBeenCalled();
    expectOnly(other, []);
  });

  it("does not save behind an open dialog", () => {
    const blocked = fakeHost({ dialogOpen: true, gelActive: true });
    handleShellKeyDown(blocked, keydown({ key: "s", ctrlKey: true }));
    expect(blocked.executeMenuAction).not.toHaveBeenCalled();
    expectOnly(blocked, []);
  });

  it("separates Duplicate Feature from Trace and Shift variants of unmodified keys", () => {
    const duplicate = fakeHost({ dnaDocumentOpen: true, activeDocumentModel: {} as never });
    handleShellKeyDown(duplicate, keydown({ key: "t", ctrlKey: true, shiftKey: true }));
    expect(duplicate.executeMenuAction).toHaveBeenCalledExactlyOnceWith("features:duplicate");
    expectOnly(duplicate, ["executeMenuAction"]);

    const addFeature = fakeHost({ dnaDocumentOpen: true, activeDocumentModel: {} as never });
    handleShellKeyDown(addFeature, keydown({ key: "t", ctrlKey: true }));
    expect(addFeature.executeMenuAction).toHaveBeenCalledExactlyOnceWith("features:add");
    expectOnly(addFeature, ["executeMenuAction"]);

    // An unmodified binding does not consume its Shift or Alt variant.
    const shiftedPrimer = fakeHost({ dnaDocumentOpen: true });
    handleShellKeyDown(shiftedPrimer, keydown({ key: "r", ctrlKey: true, shiftKey: true }));
    expect(shiftedPrimer.executeMenuAction).not.toHaveBeenCalled();
    expectOnly(shiftedPrimer, []);

    const altPcr = fakeHost({ dnaDocumentOpen: true });
    handleShellKeyDown(altPcr, keydown({ key: "d", ctrlKey: true, altKey: true }));
    expect(altPcr.executeMenuAction).not.toHaveBeenCalled();
    expectOnly(altPcr, []);
  });

  it("binds paste reverse complement, invert, go to and select range", () => {
    const reversePaste = fakeHost({ dnaDocumentOpen: true });
    handleShellKeyDown(reversePaste, keydown({ key: "v", ctrlKey: true, shiftKey: true }));
    expect(reversePaste.executeMenuAction).toHaveBeenCalledExactlyOnceWith(
      "edit:paste-reverse-complement",
    );
    expectOnly(reversePaste, ["executeMenuAction"]);

    const inertPaste = fakeHost({ dnaDocumentOpen: false });
    handleShellKeyDown(inertPaste, keydown({ key: "v", ctrlKey: true, shiftKey: true }));
    expect(inertPaste.executeMenuAction).not.toHaveBeenCalled();
    expectOnly(inertPaste, []);

    const rangeSelection = storeDouble({
      spans: [{ kind: "range", start: 2, end: 6 }],
      caret: null,
    });
    const invert = fakeHost({
      store: rangeSelection as unknown as DocumentStore,
      activeDocumentModel: {} as never,
    });
    handleShellKeyDown(invert, keydown({ key: "i", ctrlKey: true, shiftKey: true }));
    expect(invert.executeMenuAction).toHaveBeenCalledExactlyOnceWith("edit:invert-selection");
    expectOnly(invert, ["executeMenuAction"]);

    const noSelection = fakeHost({ activeDocumentModel: {} as never });
    handleShellKeyDown(noSelection, keydown({ key: "i", ctrlKey: true, shiftKey: true }));
    expect(noSelection.executeMenuAction).not.toHaveBeenCalled();
    expectOnly(noSelection, []);

    const goTo = fakeHost({ activeDocumentModel: {} as never });
    handleShellKeyDown(goTo, keydown({ key: "g", ctrlKey: true }));
    expect(goTo.executeMenuAction).toHaveBeenCalledExactlyOnceWith("edit:go-to");
    expectOnly(goTo, ["executeMenuAction"]);

    for (const shiftKey of [false, true]) {
      const selectRange = fakeHost({ activeDocumentModel: {} as never });
      handleShellKeyDown(selectRange, keydown({ key: ">", ctrlKey: true, shiftKey }));
      expect(selectRange.executeMenuAction).toHaveBeenCalledExactlyOnceWith("edit:select-range");
      expectOnly(selectRange, ["executeMenuAction"]);
    }
  });

  it("keeps Ctrl+Alt+I as Insert Fragment and Ctrl+Shift+I as Invert Selection", () => {
    const insert = fakeHost({ dnaDocumentOpen: true, activeDocumentModel: {} as never });
    handleShellKeyDown(insert, keydown({ key: "i", ctrlKey: true, altKey: true }));
    expect(insert.setInsertLigationMode).toHaveBeenCalledExactlyOnceWith("insert-fragment");
    expectOnly(insert, ["setInsertLigationMode"]);
  });

  it("refuses every held-key repeat binding instead of running it twice", () => {
    const split = fakeHost();
    handleShellKeyDown(split, keydown({ key: "/", ctrlKey: true, repeat: true }));
    expect(split.toggleSplit).not.toHaveBeenCalled();
    expectOnly(split, []);

    const view = fakeHost();
    handleShellKeyDown(view, keydown({ key: "1", ctrlKey: true, repeat: true }));
    expect(view.changeView).not.toHaveBeenCalled();
    expectOnly(view, []);

    const flipStore = storeDouble();
    const flip = fakeHost({
      store: flipStore as unknown as DocumentStore,
      dnaDocumentOpen: true,
    });
    handleShellKeyDown(
      flip,
      keydown({ key: "ArrowLeft", ctrlKey: true, altKey: true, repeat: true }),
    );
    expect(flipStore.reverseComplement).not.toHaveBeenCalled();
    expectOnly(flip, []);

    const gel = fakeHost({ gelActive: true });
    handleShellKeyDown(gel, keydown({ key: "z", ctrlKey: true, repeat: true }));
    expect(gel.refuseForGel).not.toHaveBeenCalled();
    expectOnly(gel, []);

    const undo = fakeHost({ dnaDocumentOpen: true });
    handleShellKeyDown(undo, keydown({ key: "z", ctrlKey: true, repeat: true }));
    expect(undo.executeShortcut).not.toHaveBeenCalled();
    expectOnly(undo, []);
  });

  it("refuses a repeated modifier key instead of running it twice", () => {
    const host = fakeHost({ activeDocumentModel: {} as never });
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    const event = {
      key: "t",
      ctrlKey: true,
      metaKey: false,
      altKey: false,
      shiftKey: true,
      repeat: true,
      target: null,
      preventDefault,
      stopPropagation,
    } as unknown as KeyboardEvent;
    handleShellKeyDown(host, event);
    expect(host.executeMenuAction).not.toHaveBeenCalled();
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(stopPropagation).toHaveBeenCalledTimes(1);
    expectOnly(host, []);
  });
});

describe("handleShellKeyDown routed document shortcuts", () => {
  it("refuses undo while a dialog owns the keystroke", () => {
    const blocked = fakeHost({ dialogOpen: true, dnaDocumentOpen: true });
    handleShellKeyDown(blocked, keydown({ key: "z", ctrlKey: true }));
    expect(blocked.executeShortcut).not.toHaveBeenCalled();
    expectOnly(blocked, []);
  });

  it("routes undo to the document when no dialog is open", () => {
    const open = fakeHost({ dnaDocumentOpen: true });
    handleShellKeyDown(open, keydown({ key: "z", ctrlKey: true }));
    expect(open.executeShortcut).toHaveBeenCalledExactlyOnceWith("undo");
    expectOnly(open, ["executeShortcut"]);
  });
});
