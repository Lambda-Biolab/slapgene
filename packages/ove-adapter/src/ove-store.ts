/**
 * OVE store composition for the pinned fork.
 *
 * Mirrors the pinned ``makeStore`` reducers and middleware but places the
 * command-sink middleware at the head of the chain and omits the retired
 * external-authority slot. No fork source is modified.
 */
import VectorEditor, { vectorEditorMiddleware } from "@teselagen/ove/redux/index.js";
import type { AnyAction, Reducer } from "redux";
import { applyMiddleware, combineReducers, createStore } from "redux";
import { reducer as formReducer } from "redux-form";
import thunk from "redux-thunk";

import type { CommandMiddlewareContext, OveStore } from "./authority-policy.js";
import { createAuthorityMiddleware } from "./authority-policy.js";

export function createAuthorityStore(context: CommandMiddlewareContext): OveStore {
  const rootReducer = combineReducers({
    form: formReducer as unknown as Reducer<unknown, AnyAction>,
    VectorEditor: VectorEditor() as unknown as Reducer<unknown, AnyAction>,
  }) as unknown as Reducer<unknown, AnyAction>;
  return createStore(
    rootReducer,
    undefined,
    applyMiddleware(createAuthorityMiddleware(context), thunk, vectorEditorMiddleware),
  );
}
