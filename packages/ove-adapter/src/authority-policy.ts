/**
 * Redux boundary between the pinned OVE fork and the single core authority.
 *
 * The middleware is installed at the head of the per-surface store chain
 * (`ove-store.ts`). Being first matters: redux-thunk calls the composed
 * dispatch from the chain head, so a thunk-nested document action, a raw action
 * and a middleware-internal dispatch all pass the same boundary
 * (audit §3.1, §3.3).
 *
 * Document mutations are translated and executed synchronously by
 * `OveCommandSink`; they are never forwarded to the OVE reducers. Selection is
 * mirrored into core selection commands and then forwarded, because selection
 * is transient view state, not a biological revision. The only payload that may
 * replace the biological projection is a validated canonical snapshot stamped
 * with the module-private projection token.
 */
import type { MoleculeDocument, SelectionOperation } from "@slapgene/core";
import { rangeSpan } from "@slapgene/core";
import type { AnyAction, Middleware, Reducer, Store } from "redux";

import type { OveCommandSink } from "./command-sink.js";

export type OveStore = Store<unknown, AnyAction>;

const PROJECTION_TOKEN: unique symbol = Symbol("opengene.ove.projection-token");

const SELECTION_ACTIONS: ReadonlySet<string> = new Set([
  "SELECTION_LAYER_UPDATE",
  "SELECTION_LAYER_CLEAR",
  "CARET_POSITION_UPDATE",
  "CARET_POSITION_CLEAR",
]);

/**
 * OVE annotation-selection actions key their map by annotation id. A create is
 * re-projected with the core id, but an in-flight action can still carry the
 * view id; resolve it so the selection never dangles.
 */
const ANNOTATION_ID_ACTIONS: ReadonlySet<string> = new Set([
  "VE_ANNOTATION_SELECT",
  "VE_ANNOTATION_DESELECT",
  "VE_ANNOTATION_UPDATE_SELECTED",
]);

function resolveAnnotationIdAction(action: AnyAction, sink: OveCommandSink): AnyAction {
  const payload: unknown = action.payload;
  const record =
    typeof payload === "object" && payload !== null && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : null;
  const id = typeof payload === "string" ? payload : record?.["id"];
  if (typeof id !== "string") {
    return action;
  }
  const resolved = sink.resolveOveId(id);
  if (resolved === id) {
    return action;
  }
  return record === null
    ? { ...action, payload: resolved }
    : { ...action, payload: { ...record, id: resolved } };
}

export type SurfaceDisposedErrorCode = "adapter.surface-disposed";

export class SurfaceDisposedError extends Error {
  readonly code: SurfaceDisposedErrorCode = "adapter.surface-disposed";

  constructor(documentId: string, surfaceId: string, operation: string) {
    super(
      `Surface ${surfaceId} of document ${documentId} is unmounted; ${operation} is not allowed`,
    );
    this.name = "SurfaceDisposedError";
  }
}

export interface CommandMiddlewareContext {
  readonly documentId: string;
  readonly surfaceId: string;
  readonly editorName: string;
  readonly getSink: () => OveCommandSink;
  /**
   * A user gesture changed the base selection or caret, so any annotation
   * selection the view was showing no longer describes the target. Called only
   * for an accepted selection operation, never for the adapter's own
   * projection writes.
   */
  readonly onUserSelection?: () => void;
}

export function isProjectionAction(action: AnyAction): boolean {
  const meta: unknown = action.meta;
  return (
    typeof meta === "object" &&
    meta !== null &&
    (meta as Record<PropertyKey, unknown>)[PROJECTION_TOKEN] === true
  );
}

interface EditorViewState {
  readonly selectionLayer?: { readonly start: number; readonly end: number };
  readonly caretPosition?: number;
}

function readViewState(store: { getState(): unknown }, editorName: string): EditorViewState {
  const root = store.getState() as {
    readonly VectorEditor?: Readonly<Record<string, EditorViewState>>;
  };
  return root.VectorEditor?.[editorName] ?? {};
}

function asInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

type SelectionBuild =
  | { readonly operation: SelectionOperation }
  | {
      readonly refusal: { readonly code: string; readonly message: string; readonly path: string };
    };

function rangesForLayer(
  layer: { readonly start: number; readonly end: number },
  document: MoleculeDocument,
): SelectionBuild {
  const { start, end } = layer;
  const length = document.residues.length;
  if (start < 0 || end < 0 || start >= length || end >= length) {
    return {
      refusal: {
        code: "adapter.selection-out-of-bounds",
        message: `Selection (${String(start)}, ${String(end)}) is outside the ${String(length)} residue document`,
        path: "$.payload",
      },
    };
  }
  if (start <= end) {
    return { operation: { kind: "set-selection", spans: [rangeSpan(start, end + 1)] } };
  }
  if (document.topology !== "circular") {
    return {
      refusal: {
        code: "adapter.selection-wrap-on-linear",
        message: "A wrapped selection cannot exist on a linear document",
        path: "$.payload",
      },
    };
  }
  return {
    operation: {
      kind: "set-selection",
      spans: [rangeSpan(start, length), rangeSpan(0, end + 1)],
    },
  };
}

function buildRefusal(code: string, message: string, path: string): SelectionBuild {
  return { refusal: { code, message, path } };
}

function clearSelectionBuild(): SelectionBuild {
  return { operation: { kind: "clear-selection" } };
}

function selectionLayerUpdate(payload: unknown, document: MoleculeDocument): SelectionBuild {
  const record =
    typeof payload === "object" && payload !== null && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : null;
  if (record === null) {
    return buildRefusal(
      "adapter.selection-invalid",
      "SELECTION_LAYER_UPDATE requires a { start, end } payload",
      "$.payload",
    );
  }
  const start = asInteger(record["start"]);
  const end = asInteger(record["end"]);
  if (start === null || end === null) {
    return buildRefusal(
      "adapter.selection-invalid",
      "A selection layer needs integer inclusive endpoints",
      "$.payload",
    );
  }
  return rangesForLayer({ start, end }, document);
}

function caretPositionUpdate(payload: unknown, document: MoleculeDocument): SelectionBuild {
  const position = asInteger(payload);
  if (position === null || position < 0 || position > document.residues.length) {
    return buildRefusal(
      "adapter.caret-out-of-bounds",
      `Caret ${String(payload)} is outside [0, ${String(document.residues.length)}]`,
      "$.payload",
    );
  }
  return { operation: { kind: "set-caret", position } };
}

function selectionLayerClear(view: EditorViewState, document: MoleculeDocument): SelectionBuild {
  const caret = asInteger(view.caretPosition);
  if (caret !== null && caret >= 0 && caret <= document.residues.length) {
    return { operation: { kind: "set-caret", position: caret } };
  }
  return clearSelectionBuild();
}

function isUsableSelectionLayer(
  layer: EditorViewState["selectionLayer"],
): layer is { readonly start: number; readonly end: number } {
  return (
    layer !== undefined &&
    asInteger(layer.start) !== null &&
    asInteger(layer.end) !== null &&
    (layer.start >= 0 || layer.end >= 0)
  );
}

function caretPositionClear(view: EditorViewState, document: MoleculeDocument): SelectionBuild {
  const layer = view.selectionLayer;
  if (!isUsableSelectionLayer(layer)) {
    return clearSelectionBuild();
  }
  return rangesForLayer(layer, document);
}

type SelectionBuilder = (
  payload: unknown,
  view: EditorViewState,
  document: MoleculeDocument,
) => SelectionBuild;

const SELECTION_BUILDERS: ReadonlyMap<string, SelectionBuilder> = new Map([
  ["SELECTION_LAYER_UPDATE", (payload, _view, document) => selectionLayerUpdate(payload, document)],
  ["CARET_POSITION_UPDATE", (payload, _view, document) => caretPositionUpdate(payload, document)],
  ["SELECTION_LAYER_CLEAR", (_payload, view, document) => selectionLayerClear(view, document)],
  ["CARET_POSITION_CLEAR", (_payload, view, document) => caretPositionClear(view, document)],
]);

function actionPayload(action: AnyAction): unknown {
  const payload: unknown = action.payload;
  return payload;
}

function buildSelectionOperation(
  action: AnyAction,
  view: EditorViewState,
  document: MoleculeDocument,
): SelectionBuild {
  const builder = SELECTION_BUILDERS.get(String(action.type));
  return builder === undefined
    ? clearSelectionBuild()
    : builder(actionPayload(action), view, document);
}

function refuseEditorPayload(context: CommandMiddlewareContext, typed: AnyAction): boolean {
  const payload: unknown = typed.payload;
  if (typeof payload !== "object" || payload === null) {
    return false;
  }
  // Reason: history is never a projection carrier. Check it before the
  // projection token so no adapter caller can inject a second undo
  // stack, which the documented boundary says is always rejected.
  if (Object.hasOwn(payload, "sequenceDataHistory")) {
    context
      .getSink()
      .refuse(
        "VECTOR_EDITOR_UPDATE.sequenceDataHistory",
        "adapter.ove-authority-blocked",
        "OVE's undo history is not a document authority",
        "$.payload.sequenceDataHistory",
      );
    return true;
  }
  if (isProjectionAction(typed)) {
    return false;
  }
  if (!Object.hasOwn(payload, "sequenceData")) {
    return false;
  }
  context
    .getSink()
    .refuse(
      "VECTOR_EDITOR_UPDATE.sequenceData",
      "adapter.projection-token-required",
      "Only the adapter's validated projection may replace the biological view",
      "$.payload.sequenceData",
    );
  return true;
}

function handleSelectionAction(
  context: CommandMiddlewareContext,
  store: { getState(): unknown },
  next: (action: AnyAction) => unknown,
  typed: AnyAction,
  type: string,
): unknown {
  const sink = context.getSink();
  const built = buildSelectionOperation(
    typed,
    readViewState(store, context.editorName),
    sink.lastDocument(),
  );
  if ("refusal" in built) {
    sink.refuse(type, built.refusal.code, built.refusal.message, built.refusal.path);
    return typed;
  }
  const result = sink.submitOperation(built.operation);
  if (result.status === "accepted") {
    context.onUserSelection?.();
    return next(typed);
  }
  return typed;
}

function dispatchThroughAuthority(
  context: CommandMiddlewareContext,
  store: { getState(): unknown },
  next: (action: AnyAction) => unknown,
  action: unknown,
): unknown {
  // Functions are thunks; passing them to the thunk middleware is required,
  // and their nested dispatch re-enters this middleware from the chain head.
  if (typeof action !== "object" || action === null) {
    return next(action as AnyAction);
  }
  const typed = action as AnyAction;
  const type: unknown = typed.type;
  if (typeof type !== "string") {
    return next(typed);
  }

  if (type === "VECTOR_EDITOR_UPDATE") {
    return refuseEditorPayload(context, typed) ? typed : next(typed);
  }

  // Projection actions travel core -> view, never view -> core. The surface
  // stamps them with the module-private token, so the layer cleared to make
  // room for a joined selection (drawn as additional layers) applies to the
  // view without erasing the core selection it came from. A gesture uses the
  // raw store and is still translated below.
  if (isProjectionAction(typed)) {
    return next(typed);
  }

  if (SELECTION_ACTIONS.has(type)) {
    return handleSelectionAction(context, store, next, typed, type);
  }

  if (ANNOTATION_ID_ACTIONS.has(type)) {
    return next(resolveAnnotationIdAction(typed, context.getSink()));
  }

  const outcome = context.getSink().outcome(typed);
  if (outcome === "handled") {
    return typed;
  }
  return next(typed);
}

export function createAuthorityMiddleware(context: CommandMiddlewareContext): Middleware {
  const middleware: Middleware = (store) => (next) => (action: unknown) =>
    dispatchThroughAuthority(context, store, next, action);
  return middleware;
}

/**
 * Facade used only by the adapter's projection calls. It stamps the private
 * token so a validated canonical snapshot may be applied while the mounted
 * components still receive the raw store without the token.
 */
export function createProjectionStore(store: OveStore): OveStore {
  return {
    getState: () => store.getState(),
    subscribe: (listener: () => void) => store.subscribe(listener),
    replaceReducer: (nextReducer: Reducer<unknown, AnyAction>) => store.replaceReducer(nextReducer),
    dispatch: ((action: AnyAction) => {
      if (typeof action !== "object" || action === null) {
        return store.dispatch(action);
      }
      const meta: unknown = action.meta;
      return store.dispatch({
        ...action,
        meta: {
          ...(typeof meta === "object" && meta !== null ? meta : {}),
          disregardUndo: true,
          [PROJECTION_TOKEN]: true,
        },
      });
    }) as OveStore["dispatch"],
  } as unknown as OveStore;
}
