/**
 * React adapter over the pure primer draft reducer.
 *
 * The hook owns no editing rules: every operation is one reducer action, and
 * the returned object implements `PrimerDraftController` from the frozen
 * contracts. It adds the two members the sequence field needs beyond the frozen
 * interface: `editSequence` for a native text edit (typing, cut, delete) and
 * `refusal` for an edit that was rejected without changing the draft.
 */
import { useCallback, useMemo, useReducer } from "react";

import {
  initialPrimerDraftHistory,
  primerDraftReducer,
  type PrimerDraftInit,
  type PrimerDraftRefusal,
} from "./primer-draft-model";
import type {
  PrimerDraftController,
  PrimerInsertion,
  PrimerSequenceSelection,
} from "./primer-contracts";

/** The controller plus the text-field extras the dialog composes with. */
export interface PrimerDraftEditor extends PrimerDraftController {
  /** The last refused edit, or null. Reading it never changes the sequence. */
  readonly refusal: PrimerDraftRefusal | null;
  /** Dismiss the current refusal after it has been announced. */
  readonly clearRefusal: () => void;
  /**
   * Apply a native text edit. The reducer diffs the value, so annotations move
   * exactly as they do for a tool insertion, without gaining a new annotation.
   */
  readonly editSequence: (sequence: string, selection?: PrimerSequenceSelection) => void;
}

/**
 * Dialog-local draft editor.
 *
 * `initial` is read once, when the dialog mounts. A later prop change does not
 * reset the draft: the dialog opens fresh per primer, and resetting under the
 * user would discard edits and undo history.
 */
export function usePrimerDraft(initial: PrimerDraftInit = {}): PrimerDraftEditor {
  const [history, dispatch] = useReducer(primerDraftReducer, initial, initialPrimerDraftHistory);

  const select = useCallback((selection: PrimerSequenceSelection): void => {
    dispatch({ type: "select", selection });
  }, []);
  const insert = useCallback((insertion: PrimerInsertion): void => {
    dispatch({ type: "insert", insertion });
  }, []);
  const deleteSelection = useCallback((): void => {
    dispatch({ type: "delete-selection" });
  }, []);
  const replaceSequence = useCallback((sequence: string): void => {
    dispatch({ type: "replace-sequence", sequence });
  }, []);
  const reverseComplement = useCallback((): void => {
    dispatch({ type: "reverse-complement" });
  }, []);
  const undo = useCallback((): void => {
    dispatch({ type: "undo" });
  }, []);
  const redo = useCallback((): void => {
    dispatch({ type: "redo" });
  }, []);
  const clearRefusal = useCallback((): void => {
    dispatch({ type: "clear-refusal" });
  }, []);
  const editSequence = useCallback(
    (sequence: string, selection?: PrimerSequenceSelection): void => {
      dispatch(
        selection === undefined
          ? { type: "edit-sequence", sequence }
          : { type: "edit-sequence", sequence, selection },
      );
    },
    [],
  );

  return useMemo(
    () => ({
      state: history.present,
      canUndo: history.past.length > 0,
      canRedo: history.future.length > 0,
      refusal: history.refusal,
      select,
      insert,
      deleteSelection,
      replaceSequence,
      reverseComplement,
      undo,
      redo,
      clearRefusal,
      editSequence,
    }),
    [
      history,
      select,
      insert,
      deleteSelection,
      replaceSequence,
      reverseComplement,
      undo,
      redo,
      clearRefusal,
      editSequence,
    ],
  );
}
