/**
 * The one renderer lifecycle helper for the adapter's read-only surfaces.
 *
 * Every read-only consumer (the static map preview, the wizard workspace and
 * the two primer windows) mounts through `mountReadOnlySurface` and keeps the
 * surface in step with React renders. This hook owns that lifecycle once:
 *
 * - The surface mounts exactly once per `mountKey`. A changed key tears the old
 *   mount down and builds a new one, which is how the fixed-at-mount inputs
 *   (presentation, orientation, snapshot identity) change without the consumer
 *   managing a handle itself. The key must cover the snapshot content, not only
 *   a document id/revision: the read-only previews also project synthetic
 *   drafts whose id and revision stay fixed while their residues change. Use
 *   `readOnlyMountIdentity` for those bases.
 * - Every commit after the mount applies `delta` through the handle, so a field
 *   left out of the delta keeps the surface's current value.
 * - Callbacks route through the newest render's closures, so a handler identity
 *   change never remounts the surface and never captures a stale one.
 * - A null `mountKey` or `options` means "not mounted this render"; the surface
 *   is torn down when the consumer stops offering one.
 *
 * The mount and the per-commit apply run in the layout phase, so the surface's
 * DOM exists in the same paint as the measured size that unlocked the mount;
 * the server renderer never runs layout effects, so `renderToStaticMarkup`
 * still renders the host element without mounting a surface.
 */
import { useLayoutEffect, useRef, type RefObject } from "react";

import {
  mountReadOnlySurface,
  oveSnapshotKey,
  type OveSequenceData,
  type ReadOnlySurfaceHandle,
  type ReadOnlySurfaceOptions,
  type ReadOnlySurfaceUpdate,
} from "@slapgene/ove-adapter";

/**
 * Compose a mount identity from a consumer's fixed fields and the projected
 * snapshot's content.
 *
 * Reason: a preview document built by `moleculeDocumentFromDraft` keeps one
 * document id and revision 0 across edits, so an id/revision base alone would
 * leave the store seeded with the snapshot the mount first saw. The content key
 * makes every changed projection a new mount, which is how the surface's
 * "snapshot is fixed at mount" contract stays true.
 */
export function readOnlyMountIdentity(base: string, sequenceData: OveSequenceData): string {
  return `${base}:${oveSnapshotKey(sequenceData)}`;
}

export function useReadOnlySurfaceMount(
  hostRef: RefObject<HTMLElement | null>,
  mountKey: string | null,
  options: ReadOnlySurfaceOptions | null,
  delta: ReadOnlySurfaceUpdate | null,
): void {
  const latest = useRef<ReadOnlySurfaceOptions | null>(options);
  const handleRef = useRef<ReadOnlySurfaceHandle | null>(null);
  const mountedKeyRef = useRef<string | null>(null);

  // Reason: declared first and assigned in the layout phase, so every later
  // effect in the same commit reads this render's options and callbacks instead
  // of the previous render's. A passive effect ran too late: a callback fired
  // synchronously during mount or apply (a gesture refusal, a selection echo)
  // would route through the stale closures.
  useLayoutEffect(() => {
    latest.current = options;
  });

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (mountKey === null || options === null || host === null) return undefined;
    const handle = mountReadOnlySurface(host, {
      ...options,
      onSelectionChange: (selection) => {
        latest.current?.onSelectionChange?.(selection);
      },
      onAnnotationClick: (gesture) => {
        latest.current?.onAnnotationClick?.(gesture);
      },
      onGestureRefusal: (refusal) => {
        latest.current?.onGestureRefusal?.(refusal);
      },
    });
    handleRef.current = handle;
    mountedKeyRef.current = mountKey;
    return () => {
      handleRef.current = null;
      mountedKeyRef.current = null;
      handle.unmount();
    };
    // Reason: `options` is a mount-time input. Every field a later render can
    // change travels in `delta`, and a presentation, orientation or snapshot
    // change arrives as a new `mountKey`, which is the effect's dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostRef, mountKey]);

  useLayoutEffect(() => {
    // Reason: the mount already applied this commit's options, which carry the
    // same current presentation fields as delta. Applying delta in the same
    // commit would re-render the freshly mounted snapshot for no change.
    const justMounted = mountedKeyRef.current === mountKey;
    if (justMounted) mountedKeyRef.current = null;
    if (delta === null || justMounted) return;
    handleRef.current?.update(delta);
  });
}
