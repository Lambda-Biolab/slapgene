import {
  moleculeDocumentFromDraft,
  type MoleculeDocument,
  type RangeSpan,
  type Span,
} from "@slapgene/core";
import type { AdapterSelection, DocumentWorkspace, OveSurfaceHandle } from "@slapgene/ove-adapter";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DocumentStore } from "../../src/renderer/src/document-store";
import type { SlapGeneBridge } from "../../src/shared/ipc";

/**
 * `DocumentStore` follows commits instead of polling.
 *
 * The store used to run a 150 ms `setInterval` that called `refresh()` because
 * nothing told it that a selection changed inside the OVE canvas. These tests
 * drive a canvas gesture and an OVE mutation through the real session and
 * assert the published snapshot without ever calling `refresh()` themselves:
 * a store that merely deleted the timer would leave the snapshot stale and fail
 * here. The `window` stubs carry no working interval at all, so a reintroduced
 * poll fails at `subscribe`.
 */

const RESIDUES = "ACGT".repeat(60);
const DOCUMENT_ID = "doc-commit";
const MAP = "doc-commit::map";

function dnaDocument(): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: DOCUMENT_ID,
    name: "Commit observer plasmid",
    molecule: "dna",
    topology: "circular",
    residues: RESIDUES,
    features: [],
    primers: [],
  });
}

function openSeamBridge(): SlapGeneBridge {
  return {
    inspectRecords: async () => ({
      ok: true,
      documentId: "token-1",
      formatId: "genbank" as const,
      document: dnaDocument(),
      history: null,
      savedRevision: 0,
      recovered: false,
      diagnostics: [],
    }),
  } as unknown as SlapGeneBridge;
}

/** Open the store through its own seam; no shell listener is subscribed yet. */
async function openStore(): Promise<DocumentStore> {
  const store = new DocumentStore();
  await store.openDocument();
  return store;
}

function workspaceOf(store: DocumentStore): DocumentWorkspace {
  const workspace = store.currentWorkspace();
  if (workspace === null) throw new Error("workspace was not built");
  return workspace;
}

function range(start: number, end: number): RangeSpan {
  return { kind: "range", start, end };
}

function ranges(...spans: readonly RangeSpan[]): AdapterSelection {
  return { kind: "ranges", spans: [...spans] };
}

/**
 * A stand-in OVE map surface. A selection set on the view is mirrored into core
 * through the document's session, exactly as the adapter's authority middleware
 * dispatches a drag, so the commit under test is the real one.
 */
function mountMap(store: DocumentStore): {
  readonly handle: OveSurfaceHandle;
  readonly detach: () => void;
} {
  const workspace = workspaceOf(store);
  const detachBinding = workspace.attachSurface({
    documentId: DOCUMENT_ID,
    surfaceId: MAP,
    dispose: () => undefined,
  });
  const handle = {
    documentId: DOCUMENT_ID,
    surfaceId: MAP,
    editorName: MAP,
    setViewSelection(selection: AdapterSelection | null): void {
      if (selection === null) {
        workspace.clearSelection(DOCUMENT_ID, MAP);
      } else if (selection.kind === "caret") {
        workspace.setCaret(DOCUMENT_ID, MAP, selection.position);
      } else {
        workspace.selectRange(DOCUMENT_ID, MAP, selection.spans);
      }
    },
  } as unknown as OveSurfaceHandle;
  const detachHandle = store.registerSurface(MAP, handle, "map");
  return {
    handle,
    detach: (): void => {
      detachHandle();
      detachBinding();
    },
  };
}

/** The snapshot only publishes on a real change; this is the active selection. */
function publishedSpans(store: DocumentStore): readonly Span[] {
  return store.getSnapshot().selection.spans;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("DocumentStore commit observer", () => {
  it("publishes a canvas selection with no interval running", async () => {
    const setIntervalSpy = vi.fn(() => {
      throw new Error("the store must not poll for commits");
    });
    vi.stubGlobal("window", {
      slapgene: openSeamBridge(),
      setInterval: setIntervalSpy,
      clearInterval: vi.fn(),
    });
    const store = await openStore();
    const { handle, detach } = mountMap(store);
    const published = vi.fn();
    const release = store.subscribe(published);

    expect(publishedSpans(store)).toEqual([]);

    // A drag on the map. Nothing calls `store.refresh()`: the session's commit
    // is the only thing that can move the snapshot.
    handle.setViewSelection(ranges(range(10, 20)));

    expect(publishedSpans(store)).toEqual([range(10, 20)]);
    expect(published).toHaveBeenCalled();
    expect(setIntervalSpy).not.toHaveBeenCalled();

    release();
    detach();
  });

  it("publishes an OVE mutation so dirty and undo follow the canvas", async () => {
    // No interval function in the stub either: subscribing must not need one.
    vi.stubGlobal("window", { slapgene: openSeamBridge() });
    const store = await openStore();
    const { detach } = mountMap(store);
    const release = store.subscribe(() => undefined);
    const before = store.getSnapshot().documents[0];
    if (before === undefined) throw new Error("the document was not published");

    const result = workspaceOf(store).submitOperation(DOCUMENT_ID, MAP, {
      kind: "insert",
      at: { kind: "caret", start: 0, end: 0 },
      residues: "GG",
    });

    expect(result.status).toBe("accepted");
    const after = store.getSnapshot().documents[0];
    expect(after?.revision).toBe(before.revision + 1);
    expect(after?.length).toBe(RESIDUES.length + 2);
    expect(after?.dirty).toBe(true);
    expect(after?.canUndo).toBe(true);

    release();
    detach();
  });

  it("binds once per subscription and releases on the last listener", async () => {
    vi.stubGlobal("window", { slapgene: openSeamBridge() });
    const store = await openStore();
    const { handle, detach } = mountMap(store);
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = store.subscribe(first);
    const stopSecond = store.subscribe(second);

    handle.setViewSelection(ranges(range(5, 6)));
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);

    // Unsubscribing twice must not release a channel another listener still
    // holds: the store would otherwise miss every later commit.
    stopFirst();
    stopFirst();
    handle.setViewSelection(ranges(range(7, 8)));
    expect(second).toHaveBeenCalledTimes(2);
    expect(first).toHaveBeenCalledTimes(1);

    const last = publishedSpans(store);
    stopSecond();
    handle.setViewSelection(ranges(range(9, 10)));
    // Released, not merely quiet: the commit reached core and the snapshot
    // still holds the value from before the last unsubscribe.
    expect(second).toHaveBeenCalledTimes(2);
    expect(publishedSpans(store)).toEqual(last);

    detach();
  });
});
