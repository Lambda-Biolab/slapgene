import type { AnyAction, Store } from "redux";

/**
 * Test-only surface registry. It lets the browser harness dispatch against the
 * exact store mounted for a surface, proving the real reducers and middleware
 * reject raw, thunk-nested and undo actions. It is intentionally not exported
 * from the package entry point.
 */
const stores = new WeakMap<object, Store<unknown, AnyAction>>();

export function registerSurfaceStore(surface: object, store: Store<unknown, AnyAction>): void {
  stores.set(surface, store);
}

export function getSurfaceStore(surface: object): Store<unknown, AnyAction> | undefined {
  return stores.get(surface);
}
