import type { AnyAction, Middleware, Store } from "redux";
import { applyMiddleware, createStore } from "redux";
import { describe, expect, it } from "vitest";

import type { DocumentCommand, HistoryGraph, MoleculeDocument } from "@slapgene/core";
import { DocumentAuthority, caretSpan, parseMoleculeDocument, rangeSpan } from "@slapgene/core";

import {
  createAuthorityMiddleware,
  createProjectionStore,
  type OveStore,
} from "../src/authority-policy.js";
import { OveCommandSink } from "../src/command-sink.js";
import { DocumentSession } from "../src/document-session.js";
import type { AdapterDiagnostic } from "../src/projection.js";
import { oveAnnotationIds, oveSnapshotKey, toOveEditorName } from "../src/store.js";
import circularJson from "../../core/test/fixtures/annotated-circular.document.json";

function documentFromJson(input: unknown): MoleculeDocument {
  const parsed = parseMoleculeDocument(input);
  if (!parsed.ok) {
    throw new Error(parsed.diagnostics.map((diagnostic) => diagnostic.code).join(", "));
  }
  return parsed.value;
}

const circular = documentFromJson(circularJson);

function makeAuthority(document: MoleculeDocument): DocumentAuthority {
  const created = DocumentAuthority.create([{ document }]);
  if (!created.ok) {
    throw new Error(created.diagnostics.map((diagnostic) => diagnostic.code).join(", "));
  }
  return created.value;
}

function makeSession(document: MoleculeDocument = circular): DocumentSession {
  return new DocumentSession({
    authority: makeAuthority(document),
    documentId: document.documentId,
  });
}

function requireHistory(session: DocumentSession): HistoryGraph {
  const history = session.history();
  if (history === null) {
    throw new Error("Expected a History graph");
  }
  return history;
}

interface EditorView {
  readonly sequence: string;
  readonly size: number;
  readonly featureIds: readonly string[];
  readonly primerIds: readonly string[];
  /** Set only when a raw OVE document action reached the reducer. */
  readonly localMarker: string | null;
  readonly selectionLayer: { readonly start: number; readonly end: number };
  readonly caretPosition: number;
  readonly historyPast: readonly unknown[];
  readonly historyFuture: readonly unknown[];
}

interface TestState {
  readonly VectorEditor: Readonly<Record<string, EditorView>>;
}

const EMPTY_VIEW: EditorView = {
  sequence: "",
  size: 0,
  featureIds: [],
  primerIds: [],
  localMarker: null,
  selectionLayer: { start: -1, end: -1 },
  caretPosition: -1,
  historyPast: [],
  historyFuture: [],
};

function viewOf(state: TestState, editorName: string): EditorView {
  return state.VectorEditor[editorName] ?? EMPTY_VIEW;
}

interface ReducerContext {
  readonly state: TestState;
  readonly editorName: string;
  readonly current: EditorView;
  readonly action: AnyAction;
}

type ViewReducer = (context: ReducerContext) => TestState;

function replaceView(state: TestState, editorName: string, view: EditorView): TestState {
  return {
    VectorEditor: { ...state.VectorEditor, [editorName]: view },
  };
}

function vectorEditorUpdate({ state, editorName, current, action }: ReducerContext): TestState {
  const history = (action.payload as { readonly sequenceDataHistory?: unknown } | undefined)
    ?.sequenceDataHistory;
  if (history !== undefined) {
    return replaceView(state, editorName, { ...current, localMarker: "history-reducer-ran" });
  }
  const sequenceData = action.payload?.sequenceData as
    | {
        readonly sequence?: string;
        readonly size?: number;
        readonly features?: unknown;
        readonly primers?: unknown;
      }
    | undefined;
  if (!sequenceData) {
    return state;
  }
  return replaceView(state, editorName, {
    ...current,
    sequence: String(sequenceData.sequence ?? ""),
    size: Number(sequenceData.size ?? 0),
    featureIds: oveAnnotationIds(sequenceData.features) ?? [],
    primerIds: oveAnnotationIds(sequenceData.primers) ?? [],
    localMarker: null,
  });
}

const VIEW_REDUCERS: ReadonlyMap<string, ViewReducer> = new Map([
  ["VECTOR_EDITOR_UPDATE", vectorEditorUpdate],
  [
    "SEQUENCE_DATA_UPDATE",
    ({ state, editorName, current, action }) =>
      replaceView(state, editorName, {
        ...current,
        sequence: String(action.payload?.sequence ?? current.sequence),
        size: Number(action.payload?.size ?? current.size),
        localMarker: "local-reducer-ran",
      }),
  ],
  [
    "SELECTION_LAYER_UPDATE",
    ({ state, editorName, current, action }) =>
      replaceView(state, editorName, {
        ...current,
        selectionLayer: {
          start: Number(action.payload?.start ?? -1),
          end: Number(action.payload?.end ?? -1),
        },
        caretPosition: -1,
      }),
  ],
  [
    "SELECTION_LAYER_CLEAR",
    ({ state, editorName, current }) =>
      replaceView(state, editorName, {
        ...current,
        selectionLayer: { start: -1, end: -1 },
      }),
  ],
  [
    "CARET_POSITION_UPDATE",
    ({ state, editorName, current, action }) =>
      replaceView(state, editorName, {
        ...current,
        caretPosition: Number(action.payload ?? -1),
        selectionLayer: { start: -1, end: -1 },
      }),
  ],
  [
    "CARET_POSITION_CLEAR",
    ({ state, editorName, current }) =>
      replaceView(state, editorName, { ...current, caretPosition: -1 }),
  ],
  [
    "ADD_TO_UNDO_STACK",
    ({ state, editorName, current, action }) =>
      replaceView(state, editorName, {
        ...current,
        historyPast: [...current.historyPast, action.payload],
      }),
  ],
  [
    "VE_UNDO_META",
    ({ state, editorName, current, action }) =>
      replaceView(state, editorName, {
        ...current,
        historyPast: current.historyPast.slice(0, -1),
        historyFuture: [...current.historyFuture, action.payload],
      }),
  ],
  [
    "VE_REDO_META",
    ({ state, editorName, current, action }) =>
      replaceView(state, editorName, {
        ...current,
        historyFuture: current.historyFuture.slice(0, -1),
        historyPast: [...current.historyPast, action.payload],
      }),
  ],
]);

function rootReducer(state: TestState = { VectorEditor: {} }, action: AnyAction): TestState {
  const editorName = typeof action.meta?.editorName === "string" ? action.meta.editorName : "";
  const reducer = VIEW_REDUCERS.get(String(action.type));
  if (reducer === undefined) {
    return state;
  }
  const current = state.VectorEditor[editorName] ?? EMPTY_VIEW;
  return reducer({ state, editorName, current, action });
}

const testThunk: Middleware = (store) => (next) => (action) =>
  typeof action === "function"
    ? (action as (d: typeof store.dispatch, s: typeof store.getState) => unknown)(
        store.dispatch.bind(store),
        store.getState.bind(store),
      )
    : next(action);

interface Surface {
  readonly surfaceId: string;
  readonly editorName: string;
  readonly store: Store<TestState, AnyAction>;
  readonly projectionStore: OveStore;
  readonly sink: OveCommandSink;
  readonly blocked: string[];
  readonly diagnostics: AdapterDiagnostic[];
  readonly view: () => EditorView;
  readonly detach: () => void;
}

function makeSurface(session: DocumentSession, surfaceId: string): Surface {
  const documentId = session.documentId;
  const editorName = toOveEditorName(documentId, surfaceId);
  const blocked: string[] = [];
  const diagnostics: AdapterDiagnostic[] = [];
  let sink: OveCommandSink | null = null;
  const store = createStore(
    rootReducer,
    applyMiddleware(
      createAuthorityMiddleware({
        documentId,
        surfaceId,
        editorName,
        getSink: () => {
          if (sink === null) {
            throw new Error("sink is not attached");
          }
          return sink;
        },
      }),
      testThunk,
    ),
  ) as Store<TestState, AnyAction>;
  const projectionStore = createProjectionStore(store);
  const initial = session.document();
  projectionStore.dispatch({
    type: "VECTOR_EDITOR_UPDATE",
    payload: {
      sequenceData: {
        sequence: initial.residues,
        size: initial.residues.length,
        features: initial.features,
        primers: initial.primers,
      },
    },
    meta: { editorName },
  });
  sink = new OveCommandSink({
    session,
    surfaceId,
    report: (diagnostic) => diagnostics.push(diagnostic),
    blocked,
  });
  const detach = session.attach({
    surfaceId,
    render: (document) => {
      projectionStore.dispatch({
        type: "VECTOR_EDITOR_UPDATE",
        payload: {
          sequenceData: {
            sequence: document.residues,
            size: document.residues.length,
            features: document.features,
            primers: document.primers,
          },
        },
        meta: { editorName },
      });
    },
  });
  return {
    surfaceId,
    editorName,
    store,
    projectionStore,
    sink,
    blocked,
    diagnostics,
    view: () => viewOf(store.getState(), editorName),
    detach,
  };
}

function withoutRevision(document: MoleculeDocument): MoleculeDocument {
  return { ...document, revision: 0 };
}

function diagnosticsByCode(diagnostics: readonly AdapterDiagnostic[]): string[] {
  return diagnostics.map((diagnostic) => diagnostic.code);
}

function staleCommand(document: MoleculeDocument): DocumentCommand {
  return {
    schemaVersion: 1,
    commandId: "stale-command",
    documentId: document.documentId,
    surfaceId: "surface-a",
    transactionId: "stale-transaction",
    baseRevision: Math.max(0, document.revision - 1),
    scope: "mutation",
    operation: { kind: "insert", at: caretSpan(0), residues: "A" },
  };
}

describe("command-sink middleware on a real store", () => {
  it("routes an explicit gesture to core and never to the OVE reducer", () => {
    const session = makeSession();
    const surface = makeSurface(session, "surface-a");
    const before = requireHistory(session).events.length;
    const expected = circular.residues.slice(1);

    surface.store.dispatch({
      type: "SEQUENCE_DATA_UPDATE",
      payload: { sequence: expected, size: expected.length, marker: "local-payload" },
      meta: {
        editorName: surface.editorName,
        openGeneMutation: { operation: "delete_bases", payload: { start: 0, end: 1 } },
      },
    });

    expect(surface.view().localMarker).toBeNull();
    expect(surface.view().sequence).toBe(expected);
    expect(session.document().revision).toBe(circular.revision + 1);
    expect(requireHistory(session).events.length).toBe(before + 1);
    expect(surface.view().historyPast).toHaveLength(0);
    expect(surface.view().historyFuture).toHaveLength(0);
  });

  it("blocks a tokenless VECTOR_EDITOR_UPDATE, including from a thunk", () => {
    const session = makeSession();
    const surface = makeSurface(session, "surface-a");
    const sequence = session.document().residues;

    surface.store.dispatch({
      type: "VECTOR_EDITOR_UPDATE",
      payload: { sequenceData: { sequence: "LOCAL" } },
      meta: { editorName: surface.editorName },
    });
    surface.store.dispatch(((dispatch: (action: AnyAction) => unknown) => {
      dispatch({
        type: "VECTOR_EDITOR_UPDATE",
        payload: { sequenceData: { sequence: "THUNK-LOCAL" } },
        meta: { editorName: surface.editorName },
      });
    }) as unknown as AnyAction);

    expect(surface.view().sequence).toBe(sequence);
    expect(session.document().revision).toBe(circular.revision);
    expect(diagnosticsByCode(surface.diagnostics)).toContain("adapter.projection-token-required");
  });

  it("refuses a projection-token history replacement before the token bypass", () => {
    const session = makeSession();
    const surface = makeSurface(session, "surface-a");
    const events = requireHistory(session).events.length;
    const revision = session.document().revision;

    surface.projectionStore.dispatch({
      type: "VECTOR_EDITOR_UPDATE",
      payload: {
        sequenceDataHistory: {
          past: [{ sequenceData: { sequence: "HISTORY-INJECTED" } }],
          future: [],
        },
      },
      meta: { editorName: surface.editorName },
    });

    expect(diagnosticsByCode(surface.diagnostics)).toContain("adapter.ove-authority-blocked");
    expect(surface.blocked).toContain("VECTOR_EDITOR_UPDATE.sequenceDataHistory");
    expect(surface.view().localMarker).toBeNull();
    expect(session.document().revision).toBe(revision);
    expect(requireHistory(session).events.length).toBe(events);
  });

  it("blocks OVE undo-stack internals and leaves the local stack empty", () => {
    const session = makeSession();
    const surface = makeSurface(session, "surface-a");

    surface.store.dispatch({
      type: "ADD_TO_UNDO_STACK",
      payload: { sequenceData: { sequence: "STACK" } },
      meta: { editorName: surface.editorName },
    });

    expect(surface.view().historyPast).toHaveLength(0);
    expect(surface.blocked).toContain("ADD_TO_UNDO_STACK");
    expect(diagnosticsByCode(surface.diagnostics)).toContain("adapter.ove-authority-blocked");
    expect(session.document().revision).toBe(circular.revision);
  });

  it("re-projects the authoritative snapshot for a stale command", () => {
    const session = makeSession();
    const surface = makeSurface(session, "surface-a");
    const current = session.document();

    const result = surface.sink.submit(staleCommand(current));

    expect(result.status).toBe("rejected");
    if (result.status === "rejected") {
      expect(result.reason).toBe("stale");
    }
    expect(surface.view().sequence).toBe(current.residues);
    expect(session.document().revision).toBe(current.revision);
    expect(diagnosticsByCode(surface.diagnostics)).toContain("authority.stale");
  });

  it("restores complete biology on undo, redo again, then invalidates redo", () => {
    const session = makeSession();
    const surface = makeSurface(session, "surface-a");
    const before = withoutRevision(session.document());

    const insert = surface.sink.submitOperation({
      kind: "insert",
      at: caretSpan(12),
      residues: "GG",
    });
    expect(insert.status).toBe("accepted");
    const after = withoutRevision(session.document());

    const undo = surface.sink.undo();
    expect(undo.status).toBe("accepted");
    expect(withoutRevision(session.document())).toEqual(before);
    expect(session.canRedo()).toBe(true);
    expect(surface.view().sequence).toBe(before.residues);

    const redo = surface.sink.redo();
    expect(redo.status).toBe("accepted");
    expect(withoutRevision(session.document())).toEqual(after);
    expect(surface.view().sequence).toBe(after.residues);

    surface.sink.undo();
    expect(session.canRedo()).toBe(true);
    const next = surface.sink.submitOperation({
      kind: "replace",
      span: rangeSpan(0, 2),
      residues: "TT",
    });
    expect(next.status).toBe("accepted");
    expect(session.canRedo()).toBe(false);
    const rejected = surface.sink.redo();
    expect(rejected.status).toBe("rejected");
    if (rejected.status === "rejected") {
      expect(rejected.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
        "authority.redo-empty",
      );
    }
    expect(surface.view().historyPast).toHaveLength(0);
  });

  it("routes undo and redo dispatched from inside a thunk to core", () => {
    const session = makeSession();
    const surface = makeSurface(session, "surface-a");
    const before = withoutRevision(session.document());
    surface.sink.submitOperation({ kind: "insert", at: caretSpan(3), residues: "A" });

    surface.store.dispatch(((dispatch: (action: AnyAction) => unknown) => {
      dispatch({ type: "VE_UNDO", meta: { editorName: surface.editorName } });
    }) as unknown as AnyAction);
    expect(withoutRevision(session.document())).toEqual(before);
    expect(surface.view().historyPast).toHaveLength(0);

    surface.store.dispatch({
      type: "VE_REDO",
      meta: { editorName: surface.editorName },
    });
    expect(session.document().residues).toBe(
      `${before.residues.slice(0, 3)}A${before.residues.slice(3)}`,
    );
    expect(surface.view().historyPast).toHaveLength(0);
  });

  it("keeps core selection per surface while the view keeps its own selection", () => {
    const session = makeSession();
    const left = makeSurface(session, "surface-left");
    const right = makeSurface(session, "surface-right");

    left.store.dispatch({
      type: "SELECTION_LAYER_UPDATE",
      payload: { start: 10, end: 19 },
      meta: { editorName: left.editorName },
    });
    right.store.dispatch({
      type: "CARET_POSITION_UPDATE",
      payload: 3,
      meta: { editorName: right.editorName },
    });

    expect(session.selection("surface-left").spans).toEqual([rangeSpan(10, 20)]);
    expect(session.selection("surface-left").caret).toBeNull();
    expect(session.selection("surface-right").spans).toEqual([]);
    expect(session.selection("surface-right").caret).toBe(3);
    expect(left.view().selectionLayer).toEqual({ start: 10, end: 19 });
    expect(right.view().caretPosition).toBe(3);
    expect(left.view().sequence).toBe(right.view().sequence);
    // Selection is transient: no revision, History event or undo entry.
    expect(session.document().revision).toBe(circular.revision);
    expect(requireHistory(session).events.length).toBe(1);
    expect(session.canUndo()).toBe(false);
  });

  it("keeps two surfaces of one document consistent after an edit", () => {
    const session = makeSession();
    const left = makeSurface(session, "surface-left");
    const right = makeSurface(session, "surface-right");

    left.store.dispatch({
      type: "ADD_BPS",
      payload: { position: 4, residues: "GG" },
      meta: { editorName: left.editorName },
    });

    expect(left.view().sequence).toBe(right.view().sequence);
    expect(left.view().featureIds).toEqual(right.view().featureIds);
    expect(left.view().primerIds).toEqual(right.view().primerIds);
    expect(session.document().revision).toBe(circular.revision + 1);
    expect(left.view().historyPast).toHaveLength(0);
    expect(right.view().historyPast).toHaveLength(0);
  });

  it("applies a multi-feature delete as one atomic revision", () => {
    const session = makeSession();
    const surface = makeSurface(session, "surface-a");
    const before = requireHistory(session).events.length;

    const result = surface.sink.submitOperation({
      kind: "compound",
      edits: [
        { kind: "remove-feature", featureId: "feat-cds-circular" },
        { kind: "remove-feature", featureId: "feat-origin-spanner" },
      ],
    });

    expect(result.status).toBe("accepted");
    expect(session.document().revision).toBe(circular.revision + 1);
    expect(requireHistory(session).events.length).toBe(before + 1);
    expect(session.document().features.map((feature) => feature.id)).toEqual([
      "feat-reverse-joined",
    ]);
  });

  it("refuses an unsupported OVE gesture without changing the document", () => {
    const session = makeSession();
    const surface = makeSurface(session, "surface-a");

    surface.store.dispatch({
      type: "UPSERT_PART",
      payload: { id: "part-1", start: 0, end: 4 },
      meta: { editorName: surface.editorName },
    });

    expect(session.document().revision).toBe(circular.revision);
    expect(surface.blocked).toContain("UPSERT_PART");
    expect(diagnosticsByCode(surface.diagnostics)).toContain("adapter.unsupported-action");
    expect(surface.view().sequence).toBe(circular.residues);
  });

  it("refuses an annotation-only snapshot instead of silently replacing annotations", () => {
    const session = makeSession();
    const surface = makeSurface(session, "surface-a");

    surface.store.dispatch({
      type: "SEQUENCE_DATA_UPDATE",
      payload: { sequence: circular.residues },
      meta: { editorName: surface.editorName },
    });

    expect(session.document().revision).toBe(circular.revision);
    expect(diagnosticsByCode(surface.diagnostics)).toContain(
      "adapter.annotation-snapshot-unsupported",
    );
    expect(surface.view().localMarker).toBeNull();
  });

  it("maps a feature upsert through the sink and preserves its qualifiers", () => {
    const session = makeSession();
    const surface = makeSurface(session, "surface-a");
    const existing = circular.features[0] as MoleculeDocument["features"][number];

    surface.store.dispatch({
      type: "UPSERT_FEATURE",
      payload: {
        id: existing.id,
        name: "edited CDS",
        type: existing.type,
        start: 5,
        end: 14,
        strand: 1,
        notes: { gene: ["edited"] },
      },
      meta: { editorName: surface.editorName },
    });

    const feature = session.document().features.find((candidate) => candidate.id === existing.id);
    expect(feature?.name).toBe("edited CDS");
    expect(feature?.location).toEqual({
      kind: "single",
      segments: [{ start: 5, end: 15 }],
    });
    expect(feature?.qualifiers).toEqual([{ key: "gene", value: "edited" }]);
    expect(session.document().revision).toBe(circular.revision + 1);
  });

  it("refuses an ambiguous unannotated snapshot on repeated residues", () => {
    const repeated = documentFromJson({
      ...circular,
      documentId: "doc-repeated",
      residues: "AAAAAA",
      features: [],
      primers: [],
      translations: [],
      editMarkers: [],
    });
    const session = makeSession(repeated);
    const surface = makeSurface(session, "surface-a");

    surface.store.dispatch({
      type: "SEQUENCE_DATA_UPDATE",
      payload: { sequence: "AAAAA" },
      meta: { editorName: surface.editorName },
    });

    expect(session.document().residues).toBe("AAAAAA");
    expect(session.document().revision).toBe(repeated.revision);
    expect(diagnosticsByCode(surface.diagnostics)).toContain("adapter.ambiguous-snapshot");
    expect(surface.view().sequence).toBe("AAAAAA");
  });
});

describe("OVE identity helpers", () => {
  it("builds a safe, deterministic, collision-resistant editorName", () => {
    const first = toOveEditorName("doc-annotated-circular", "surface-a");
    const second = toOveEditorName("doc-annotated-circular", "surface-a");
    const other = toOveEditorName("doc-annotated-circular", "surface-b");
    const tricky = toOveEditorName("doc:with.dots", "surface/a");

    expect(first).toBe(second);
    expect(first).not.toBe(other);
    expect(first).toMatch(/^[A-Za-z0-9_-]+$/u);
    expect(tricky).toMatch(/^[A-Za-z0-9_-]+$/u);
    expect(first).toContain("doc-annotated-circular");
    expect(first).toContain("surface-a");
  });

  it("mints distinct identities for two sessions over the same document", () => {
    const first = makeSession();
    const second = makeSession();
    const firstCommand = first.nextCommandId();
    const secondCommand = second.nextCommandId();
    expect(firstCommand).not.toBe(secondCommand);
    expect(firstCommand).toMatch(/^\S+$/u);
    expect(first.nextTransactionId()).not.toBe(firstCommand);
  });

  it("reads annotation ids from OVE arrays and id-keyed objects", () => {
    expect(oveAnnotationIds([{ id: "a" }, { id: "b" }])).toEqual(["a", "b"]);
    expect(oveAnnotationIds({ a: { id: "a" }, b: { id: "b" } })).toEqual(["a", "b"]);
    expect(oveAnnotationIds(undefined)).toBeNull();
  });

  it("keys a preview snapshot by content, not only by its synthetic document id", () => {
    // Product, PCR and feature previews build a draft with one fixed id and
    // revision 0; the residues and annotations are what change.
    const first = {
      id: "feature-preview",
      revision: 0,
      sequence: "AAAA",
      features: [{ id: "feature-preview", start: 0, end: 3 }],
    };
    const reordered = {
      features: [{ end: 3, start: 0, id: "feature-preview" }],
      sequence: "AAAA",
      revision: 0,
      id: "feature-preview",
    };
    const edited = {
      ...first,
      sequence: "AAAT",
      features: [{ id: "feature-preview", start: 0, end: 2 }],
    };

    expect(oveSnapshotKey(first)).toBe(oveSnapshotKey(reordered));
    expect(oveSnapshotKey(edited)).not.toBe(oveSnapshotKey(first));
  });
});
