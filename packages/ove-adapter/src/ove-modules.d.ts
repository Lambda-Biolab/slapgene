declare module "@teselagen/ove/Editor/index.js" {
  import type { ComponentType } from "react";

  export interface OveEditorProps {
    readonly editorName: string;
    readonly readOnly?: boolean;
    readonly [key: string]: unknown;
  }

  const Editor: ComponentType<OveEditorProps>;
  export default Editor;
}

declare module "@teselagen/ove/createVectorEditor/makeStore.js" {
  import type { AnyAction, Store } from "redux";

  const makeStore: () => Store<unknown, AnyAction>;
  export default makeStore;
}

declare module "@teselagen/ove/updateEditor.js" {
  import type { AnyAction, Store } from "redux";

  const updateEditor: (
    store: Store<unknown, AnyAction>,
    editorName: string,
    values?: Record<string, unknown>,
  ) => void;
  export default updateEditor;
}

declare module "@teselagen/ove/SimpleCircularOrLinearView.js" {
  import type { ComponentType } from "react";

  /**
   * The fork's non-redux simple map view. It takes the whole presentation as
   * props: `sequenceData`, `annotationVisibility`, the controlled
   * `selectionLayer`/`caretPosition` pair and the gesture handlers. The
   * declared surface stays loose because the fork types its props as
   * untyped `props`.
   */
  const SimpleCircularOrLinearView: ComponentType<Record<string, unknown>>;
  export default SimpleCircularOrLinearView;
}

declare module "@teselagen/ove/CircularView/index.js" {
  import type { ComponentType } from "react";

  /** The fork's raw circular drawing; the default export adds editor wiring. */
  export const CircularView: ComponentType<Record<string, unknown>>;
}

declare module "@teselagen/ove/redux/annotationVisibility.js" {
  /** OVE's default per-layer visibility flags merged beneath caller overrides. */
  export const visibilityDefaultValues: Readonly<Record<string, unknown>>;
}

declare module "@teselagen/ove/utils/addWrappedAddons.js" {
  /** Adds wrapped self-overlapping range pieces for the fork's circular draw. */
  export function addWrappedAddons<T>(annotations: readonly T[] | undefined, length: number): T[];
}

declare module "@teselagen/ove/RowView/index.js" {
  import type { ComponentType } from "react";

  /**
   * The fork's row strip. The named export is the plain redux `connect`
   * wrapper (it derives rows per row from `ownProps` only); the default export
   * adds the editor-interaction wrapper this adapter does not mount.
   */
  export const RowView: ComponentType<Record<string, unknown>>;
  const RowViewConnected: ComponentType<Record<string, unknown>>;
  export default RowViewConnected;
}

declare module "@teselagen/ove/withEditorInteractions/clickAndDragUtils.js" {
  /**
   * The fork's drag-aware click guard. It consumes the click object the row
   * view builds and calls `updateSelectionOrCaret` only when the gesture was
   * not a drag, which is the rule the bare RowView lacks on its own.
   */
  export const editorClicked: (input: {
    readonly nearestCaretPos?: number;
    readonly shiftHeld?: boolean;
    readonly updateSelectionOrCaret?: (shiftHeld: boolean, caret: number) => void;
    readonly [key: string]: unknown;
  }) => void;

  export function updateSelectionOrCaret(input: Record<string, unknown>): void;
}

declare module "@teselagen/ove/addAlignment.js" {
  import type { AnyAction, Store } from "redux";

  /** The fork's own `UPSERT_ALIGNMENT_RUN` dispatcher. */
  const addAlignment: (store: Store<unknown, AnyAction>, alignment?: unknown) => void;
  export default addAlignment;
}

declare module "@teselagen/ove/GlobalDialogUtils.js" {
  export function showDialog(options: {
    readonly dialogType?: string;
    readonly overrideName?: string;
    readonly ModalComponent?: unknown;
    readonly props?: Record<string, unknown>;
  }): void;
}

declare module "@teselagen/ove/redux/index.js" {
  import type { AnyAction, Middleware, Reducer } from "redux";

  const vectorEditorReducerFactory: (
    initialState?: Record<string, unknown>,
  ) => Reducer<Record<string, unknown>, AnyAction>;
  export const vectorEditorMiddleware: Middleware;
  /** Published OVE action creators (for view configuration, never biology). */
  export const actions: Readonly<
    Record<string, (payload?: unknown, meta?: Record<string, unknown>) => AnyAction>
  >;
  export default vectorEditorReducerFactory;
}

declare module "@teselagen/ove/selectors/index.js" {
  /** The fork's read-only selectors used for view configuration. */
  const selectors: {
    readonly filteredCutsitesSelector: (editorState: unknown) => {
      readonly cutsitesArray?: readonly unknown[];
      readonly cutsitesByName?: Readonly<Record<string, readonly unknown[]>>;
    };
  };
  export default selectors;
}

declare module "redux-form" {
  import type { AnyAction, Reducer } from "redux";

  export const reducer: Reducer<Record<string, unknown>, AnyAction>;
}

declare module "redux-thunk" {
  import type { Middleware } from "redux";

  const thunk: Middleware;
  export default thunk;
}
