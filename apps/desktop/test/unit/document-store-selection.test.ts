import {
  moleculeDocumentFromDraft,
  type MoleculeDocument,
  type RangeSpan,
  type Span,
} from "@slapgene/core";
import {
  OveConversionError,
  type AdapterSelection,
  type OveSurfaceHandle,
} from "@slapgene/ove-adapter";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DocumentStore } from "../../src/renderer/src/document-store";
import type { SlapGeneBridge } from "../../src/shared/ipc";

/**
 * `DocumentStore` document-wide selection.
 *
 * Core keeps a selection per surface (the contract is frozen), so the store
 * observes every mounted surface and fans the document's selection out to the
 * others. Each test drives one gesture through the core workspace and then
 * asserts what the user can see afterwards: the selection the other surface is
 * told to draw, and the selection core holds for that surface. The number of
 * times the store calls back into core is invisible to a user and is not
 * asserted; what matters is that both surfaces end up holding the same value.
 */

const RESIDUES = "ACGT".repeat(60);
const DOCUMENT_ID = "doc-selection";
const MAP = "doc-selection::map";
const SEQUENCE = "doc-selection::sequence";

function dnaDocument(): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: DOCUMENT_ID,
    name: "Selection test plasmid",
    molecule: "dna",
    topology: "circular",
    residues: RESIDUES,
    features: [],
    primers: [],
  });
}

async function storeWith(document: MoleculeDocument): Promise<DocumentStore> {
  const bridge = {
    inspectRecords: async () => ({
      ok: true,
      documentId: "token-1",
      formatId: "genbank" as const,
      document,
      history: null,
      savedRevision: 0,
      recovered: false,
      diagnostics: [],
    }),
  } as unknown as SlapGeneBridge;
  vi.stubGlobal("window", { slapgene: bridge });
  const store = new DocumentStore();
  await store.openDocument();
  return store;
}

interface FakeSurface {
  readonly handle: OveSurfaceHandle;
  /** Each selection the surface was told to draw, oldest first. */
  readonly drawn: (AdapterSelection | null)[];
}

interface FakeSurfaceOptions {
  /** Throw the way the single-layer adapter does for a joined selection. */
  readonly refuseJoined?: boolean;
}

/**
 * Whether the mounted adapter's own selection dispatch mirrors this value into
 * core. A range, a caret and the one wrapped pair of a circular wrap travel
 * through OVE's selection actions, so the authority middleware writes core. A
 * joined selection is drawn as additional layers and dispatches no selection
 * action, so the store has to write core itself.
 */
function mirrorsIntoCore(selection: AdapterSelection | null): boolean {
  if (selection === null || selection.kind === "caret") return true;
  if (selection.spans.length === 1) return true;
  const [leading, trailing] = selection.spans;
  return selection.spans.length === 2 && leading?.end === RESIDUES.length && trailing?.start === 0;
}

/** A stand-in OVE surface that mirrors selections the way the real adapter does. */
function fakeSurface(
  store: DocumentStore,
  surfaceId: string,
  options: FakeSurfaceOptions = {},
): FakeSurface {
  const workspace = store.currentWorkspace();
  if (workspace === null) throw new Error("workspace was not built");
  const drawn: (AdapterSelection | null)[] = [];
  const handle = {
    documentId: DOCUMENT_ID,
    surfaceId,
    editorName: surfaceId,
    setViewSelection(selection: AdapterSelection | null): void {
      // The adapter projects before it dispatches, so a joined selection this
      // OVE layer cannot draw throws and the view receives nothing.
      if (
        options.refuseJoined === true &&
        selection !== null &&
        selection.kind === "ranges" &&
        selection.spans.length > 1
      ) {
        throw new OveConversionError(
          "ove.conversion.joined-selection-unsupported",
          "OVE's selectionLayer is one inclusive pair",
        );
      }
      drawn.push(selection);
      if (!mirrorsIntoCore(selection)) return;
      if (selection === null) {
        workspace.clearSelection(DOCUMENT_ID, surfaceId);
      } else if (selection.kind === "caret") {
        workspace.setCaret(DOCUMENT_ID, surfaceId, selection.position);
      } else {
        workspace.selectRange(DOCUMENT_ID, surfaceId, selection.spans);
      }
    },
  } as unknown as OveSurfaceHandle;
  return { handle, drawn };
}

/** Mount both panels: the Map and the Sequence surface of the same document. */
function mountBothPanes(
  store: DocumentStore,
  sequenceOptions: FakeSurfaceOptions = {},
): {
  readonly map: FakeSurface;
  readonly sequence: FakeSurface;
  readonly detach: () => void;
} {
  const workspace = store.currentWorkspace();
  if (workspace === null) throw new Error("workspace was not built");
  const detachers: (() => void)[] = [];
  for (const surfaceId of [MAP, SEQUENCE]) {
    detachers.push(
      workspace.attachSurface({ documentId: DOCUMENT_ID, surfaceId, dispose: () => undefined }),
    );
  }
  const map = fakeSurface(store, MAP);
  const sequence = fakeSurface(store, SEQUENCE, sequenceOptions);
  detachers.push(store.registerSurface(MAP, map.handle, "map"));
  detachers.push(store.registerSurface(SEQUENCE, sequence.handle, "sequence"));
  return {
    map,
    sequence,
    detach: () => {
      for (const detach of detachers.reverse()) detach();
    },
  };
}

function workspaceOf(store: DocumentStore) {
  const workspace = store.currentWorkspace();
  if (workspace === null) throw new Error("workspace was not built");
  return workspace;
}

/** The spans core holds for a surface, as the selection table reads them. */
function spansOn(store: DocumentStore, surfaceId: string): readonly Span[] {
  return workspaceOf(store).selection(DOCUMENT_ID, surfaceId).spans;
}

function caretOn(store: DocumentStore, surfaceId: string): number | null {
  return workspaceOf(store).selection(DOCUMENT_ID, surfaceId).caret;
}

function ranges(...spans: readonly RangeSpan[]): AdapterSelection {
  return { kind: "ranges", spans: [...spans] };
}

function range(start: number, end: number): RangeSpan {
  return { kind: "range", start, end };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("DocumentStore document-wide selection", () => {
  it("marks the Sequence surface when the Map selection changes", async () => {
    const store = await storeWith(dnaDocument());
    const { sequence, detach } = mountBothPanes(store);

    workspaceOf(store).selectRange(DOCUMENT_ID, MAP, [range(10, 20)]);
    store.refresh(true);

    expect(sequence.drawn.at(-1)).toEqual(ranges(range(10, 20)));
    expect(spansOn(store, MAP)).toEqual([range(10, 20)]);
    expect(spansOn(store, SEQUENCE)).toEqual([range(10, 20)]);

    detach();
  });

  it("sends both spans of a joined selection to the other surface", async () => {
    const store = await storeWith(dnaDocument());
    const { sequence, detach } = mountBothPanes(store);

    workspaceOf(store).selectRange(DOCUMENT_ID, MAP, [range(40, 50), range(60, 70)]);
    store.refresh(true);

    expect(sequence.drawn.at(-1)).toEqual(ranges(range(40, 50), range(60, 70)));
    expect(spansOn(store, SEQUENCE)).toEqual([range(40, 50), range(60, 70)]);

    // The write is already the document selection, so the echo is not adopted
    // and a second tick leaves the same value on the surface rather than
    // dropping or duplicating spans.
    const drawnBefore = sequence.drawn.length;
    store.refresh(true);
    expect(sequence.drawn.length).toBe(drawnBefore);
    expect(spansOn(store, SEQUENCE)).toEqual([range(40, 50), range(60, 70)]);

    detach();
  });

  it("moves the caret on both surfaces and drops the other surface's stale range", async () => {
    const store = await storeWith(dnaDocument());
    const { sequence, detach } = mountBothPanes(store);

    workspaceOf(store).selectRange(DOCUMENT_ID, MAP, [range(10, 20)]);
    store.refresh(true);
    expect(spansOn(store, SEQUENCE)).toEqual([range(10, 20)]);

    // A click in the Map is a caret gesture: the Sequence must stop showing the
    // old range instead of keeping a layer that no longer describes the value.
    workspaceOf(store).setCaret(DOCUMENT_ID, MAP, 5);
    store.refresh(true);

    expect(sequence.drawn.at(-1)).toEqual({ kind: "caret", position: 5 });
    expect(caretOn(store, SEQUENCE)).toBe(5);
    expect(spansOn(store, SEQUENCE)).toEqual([]);

    detach();
  });

  it("clears the other surface when the document selection is cleared", async () => {
    const store = await storeWith(dnaDocument());
    const { sequence, detach } = mountBothPanes(store);

    workspaceOf(store).selectRange(DOCUMENT_ID, MAP, [range(10, 20)]);
    store.refresh(true);
    expect(spansOn(store, SEQUENCE)).toEqual([range(10, 20)]);

    workspaceOf(store).clearSelection(DOCUMENT_ID, MAP);
    store.refresh(true);

    expect(sequence.drawn.at(-1)).toBeNull();
    expect(spansOn(store, SEQUENCE)).toEqual([]);
    expect(spansOn(store, MAP)).toEqual([]);

    detach();
  });

  it("keeps a circular wrap as the same two spans on both surfaces", async () => {
    const store = await storeWith(dnaDocument());
    const { sequence, detach } = mountBothPanes(store);

    workspaceOf(store).selectRange(DOCUMENT_ID, MAP, [
      range(RESIDUES.length - 10, RESIDUES.length),
      range(0, 10),
    ]);
    store.refresh(true);

    expect(sequence.drawn.at(-1)).toEqual(
      ranges(range(RESIDUES.length - 10, RESIDUES.length), range(0, 10)),
    );
    expect(spansOn(store, SEQUENCE)).toEqual([
      range(RESIDUES.length - 10, RESIDUES.length),
      range(0, 10),
    ]);

    detach();
  });

  it("keeps a joined selection in core when a surface refuses to draw it", async () => {
    const store = await storeWith(dnaDocument());
    const { sequence, detach } = mountBothPanes(store, { refuseJoined: true });

    workspaceOf(store).selectRange(DOCUMENT_ID, MAP, [range(40, 50), range(60, 70)]);
    store.refresh(true);

    // The view could not draw it, but the document selection still holds both
    // spans for the surface and its stale layer is cleared rather than left
    // showing a value the document no longer has.
    expect(sequence.drawn.at(-1)).toBeNull();
    expect(spansOn(store, SEQUENCE)).toEqual([range(40, 50), range(60, 70)]);

    detach();
  });

  it("applies the document selection to a surface that mounts later", async () => {
    const store = await storeWith(dnaDocument());
    const workspace = workspaceOf(store);
    const { detach } = mountBothPanes(store);

    workspace.selectRange(DOCUMENT_ID, MAP, [range(0, 12)]);
    store.refresh(true);

    // A pane split mounts a second surface of the same document with an empty
    // core selection; the document selection must follow it.
    const laterId = `${SEQUENCE}::secondary`;
    const detachLater = workspace.attachSurface({
      documentId: DOCUMENT_ID,
      surfaceId: laterId,
      dispose: () => undefined,
    });
    const later = fakeSurface(store, laterId);
    const detachLaterHandle = store.registerSurface(laterId, later.handle, "sequence");
    store.refresh(true);

    expect(later.drawn.at(-1)).toEqual(ranges(range(0, 12)));

    detachLaterHandle();
    detachLater();
    detach();
  });

  it("adopts the addressed pane when both panes change in one tick", async () => {
    const store = await storeWith(dnaDocument());
    const workspace = workspaceOf(store);
    const { map, detach } = mountBothPanes(store);

    // A keyboard and a pointer gesture can land between two refreshes. The
    // focused pane is the one the user just acted in, so its value wins and
    // the other pane follows instead of overwriting it.
    workspace.selectRange(DOCUMENT_ID, MAP, [range(1, 2)]);
    workspace.selectRange(DOCUMENT_ID, SEQUENCE, [range(30, 40)]);
    store.setAddressedSurface(DOCUMENT_ID, SEQUENCE);

    expect(spansOn(store, MAP)).toEqual([range(30, 40)]);
    expect(spansOn(store, SEQUENCE)).toEqual([range(30, 40)]);
    expect(map.drawn.at(-1)).toEqual(ranges(range(30, 40)));

    detach();
  });
});
