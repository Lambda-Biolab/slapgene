/**
 * The live OVE surfaces of the workspace.
 *
 * A surface registers itself with the store and keeps a handle here, so the
 * shell can push a session change to every mounted map without remounting it.
 * The two panes do not mount in a guaranteed order, and a surface that is being
 * torn down has no view state left to update, so the push carries a per-surface
 * guard instead of assuming every handle is live.
 */
import { useCallback, useEffect, useRef } from "react";
import type { OveSurfaceHandle } from "@slapgene/ove-adapter";
import type { DocumentPanel, DocumentStore } from "./document-store";

export function useSurfaceRegistry(
  store: DocumentStore,
  visibleNames: readonly string[],
): {
  readonly registerSurface: (
    surfaceId: string,
    panel: DocumentPanel,
    handle: OveSurfaceHandle,
  ) => () => void;
} {
  /** Live OVE surfaces, so the shell can push a view change without a remount. */
  const surfaceHandlesRef = useRef(new Map<string, OveSurfaceHandle>());

  const registerSurface = useCallback(
    (surfaceId: string, panel: DocumentPanel, handle: OveSurfaceHandle): (() => void) => {
      surfaceHandlesRef.current.set(surfaceId, handle);
      const dispose = store.registerSurface(surfaceId, handle, panel);
      return (): void => {
        surfaceHandlesRef.current.delete(surfaceId);
        dispose();
      };
    },
    [store],
  );

  // A hidden enzyme keeps its rows in the Enzymes view and only loses its map
  // label, so the mounted maps receive the visible subset. A change is pushed to
  // every live surface instead of reconfigured per mount.
  useEffect(() => {
    for (const handle of surfaceHandlesRef.current.values()) {
      try {
        handle.setMapEnzymes(visibleNames);
      } catch {
        // A surface that is being torn down has no view state left to update;
        // its replacement mounts with the current selection.
      }
    }
  }, [visibleNames]);

  return { registerSurface };
}
