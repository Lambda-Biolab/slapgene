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
  "saveActiveGel",
  "closeActiveGel",
  "beginAddPrimer",
  "setInsertLigationMode",
  "openFileDialog",
  "openSearch",
  "openPreferences",
  "openGel",
  "openDnaCalculations",
  "openPcr",
  "openMutagenesis",
  "openFeatureEditor",
  "openEnzymePicker",
  "openTrace",
] as const;

/**
 * A store double: the selection read the routing context performs, plus the
 * save calls a gel must never route to the molecule path.
 */
interface StoreDouble {
  readonly selectionForActive: () => null;
  readonly selectedPrimerForActive: () => null;
  readonly save: Mock;
  readonly saveAs: Mock;
}

function storeDouble(): StoreDouble {
  return {
    selectionForActive: () => null,
    selectedPrimerForActive: () => null,
    save: vi.fn(),
    saveAs: vi.fn(),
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
    saveActiveGel: vi.fn(),
    closeActiveGel: vi.fn(),
    beginAddPrimer: vi.fn(),
    setInsertLigationMode: vi.fn(),
    openFileDialog: vi.fn(),
    openSearch: vi.fn(),
    openPreferences: vi.fn(),
    openGel: vi.fn(),
    openDnaCalculations: vi.fn(),
    openPcr: vi.fn(),
    openMutagenesis: vi.fn(),
    openFeatureEditor: vi.fn(),
    openEnzymePicker: vi.fn(),
    openTrace: vi.fn(),
    ...overrides,
  };
}

interface KeyInit {
  readonly key: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
}

/** A keydown event carrying only the fields the path reads. */
function keydown(init: KeyInit): KeyboardEvent {
  return {
    key: init.key,
    ctrlKey: init.ctrlKey ?? false,
    metaKey: init.metaKey ?? false,
    altKey: init.altKey ?? false,
    shiftKey: init.shiftKey ?? false,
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
  it("refuses every named gel key before any modifier binding runs", () => {
    for (const [key, label] of Object.entries(GEL_REFUSED_SHORTCUTS)) {
      const host = fakeHost({ gelActive: true, dnaDocumentOpen: true });
      handleShellKeyDown(host, keydown({ key, ctrlKey: true }));
      expect(host.refuseForGel, key).toHaveBeenCalledExactlyOnceWith(label);
      expectOnly(host, ["refuseForGel"]);
    }
  });

  it("leaves the keystroke alone while a dialog is open", () => {
    const blocked = fakeHost({ dialogOpen: true, gelActive: true, dnaDocumentOpen: true });
    handleShellKeyDown(blocked, keydown({ key: "z", ctrlKey: true }));
    expect(blocked.refuseForGel).not.toHaveBeenCalled();
    expectOnly(blocked, []);
  });
});

describe("handleShellKeyDown navigation shortcuts", () => {
  it("does not change the view behind an open dialog", () => {
    const blocked = fakeHost({ dialogOpen: true });
    handleShellKeyDown(blocked, keydown({ key: "1", ctrlKey: true }));
    expect(blocked.changeView).not.toHaveBeenCalled();
    expectOnly(blocked, []);
  });

  it("changes the view when no dialog is open", () => {
    const open = fakeHost();
    handleShellKeyDown(open, keydown({ key: "1", ctrlKey: true }));
    expect(open.changeView).toHaveBeenCalledExactlyOnceWith("map");
    expectOnly(open, ["changeView"]);
  });
});

describe("handleShellKeyDown save binding", () => {
  it("saves the active gel on the platform modifier", () => {
    const store = storeDouble();
    const host = fakeHost({ gelActive: true, store: store as unknown as DocumentStore });
    handleShellKeyDown(host, keydown({ key: "s", ctrlKey: true }));
    expect(host.saveActiveGel).toHaveBeenCalledExactlyOnceWith("save");
    expect(store.save).not.toHaveBeenCalled();
    expectOnly(host, ["saveActiveGel"]);
  });

  it("opens the enzyme picker from a cloning dialog but not from another dialog", () => {
    const cloning = fakeHost({ dialogOpen: true, cloningDialogOpen: true });
    handleShellKeyDown(cloning, keydown({ key: "e", ctrlKey: true }));
    expect(cloning.openEnzymePicker).toHaveBeenCalledExactlyOnceWith();
    expectOnly(cloning, ["openEnzymePicker"]);

    const other = fakeHost({ dialogOpen: true });
    handleShellKeyDown(other, keydown({ key: "e", ctrlKey: true }));
    expect(other.openEnzymePicker).not.toHaveBeenCalled();
    expectOnly(other, []);
  });

  it("does not save behind an open dialog", () => {
    const blocked = fakeHost({ dialogOpen: true, gelActive: true });
    handleShellKeyDown(blocked, keydown({ key: "s", ctrlKey: true }));
    expect(blocked.saveActiveGel).not.toHaveBeenCalled();
    expectOnly(blocked, []);
  });

  it("saves the active gel as a new file with shift held", () => {
    const store = storeDouble();
    const host = fakeHost({ gelActive: true, store: store as unknown as DocumentStore });
    handleShellKeyDown(host, keydown({ key: "s", ctrlKey: true, shiftKey: true }));
    expect(host.saveActiveGel).toHaveBeenCalledExactlyOnceWith("save-as");
    expect(store.saveAs).not.toHaveBeenCalled();
    expectOnly(host, ["saveActiveGel"]);
  });
});

describe("handleShellKeyDown DNA-only bindings", () => {
  it("blocks the binding while a dialog is open and offers it otherwise", () => {
    const blocked = fakeHost({ dialogOpen: true, dnaDocumentOpen: true });
    handleShellKeyDown(blocked, keydown({ key: "d", ctrlKey: true }));
    expect(blocked.openPcr).not.toHaveBeenCalled();

    const open = fakeHost({ dnaDocumentOpen: true });
    handleShellKeyDown(open, keydown({ key: "d", ctrlKey: true }));
    expect(open.openPcr).toHaveBeenCalledExactlyOnceWith();
    expectOnly(open, ["openPcr"]);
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
