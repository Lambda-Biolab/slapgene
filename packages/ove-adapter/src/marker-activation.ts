/**
 * Pointer activation for already-rendered marker layers (CU11).
 *
 * The pinned fork draws a caller's extra selection layers but gives an ordinary
 * layer no click callback: `CircularView` passes `onClick` only to its search
 * layer, and `RowItem` only to its search layer, while both real caret
 * renderers stop a caret click from bubbling. What the fork does pass through
 * is the layer's `className`, on the circular group, the row selection `div`
 * and both caret elements. This module turns that documented pass-through into
 * one narrow opt-in:
 *
 * - `activateMarkerLayers` appends an adapter-owned opaque token class to the
 *   layers a caller explicitly labels with a stable identity, under the scope
 *   of the preview the caller currently has mounted. A layer without an
 *   identity, or a render with no mounted scope, is returned untouched, so
 *   highlights and anonymous carets are never pointer targets. Because the
 *   token covers the mount scope, a token minted for an earlier candidate stays
 *   unmatched even when the new candidate reuses the same local identity.
 * - The lookup resolves a click target to that identity by walking the
 *   ancestors up to a scoped boundary and looking the class token up in the
 *   caller's *current* token map. An old-scope, foreign or generic class
 *   resolves nothing, so a stale token is inert rather than guessed.
 * - `attachMarkerActivation` listens in the capture phase on that boundary,
 *   before the fork's caret handler can stop the bubbling click, and consumes
 *   only a resolved marker gesture.
 *
 * Nothing here renders, measures a position, derives an identity or writes a
 * document: the caller supplies the identity and its mount scope, and owns the
 * meaning of both.
 */
import { fnv1a } from "./store.js";

/** The class prefix every minted marker token carries. */
const MARKER_TOKEN_PREFIX = "og-map-marker--";

/**
 * One layer the host already draws, optionally with the stable identity the
 * host wants a pointer gesture on it to report.
 */
interface ActivatableMarkerLayer {
  /** The layer exactly as the fork will draw it. */
  readonly layer: Readonly<Record<string, unknown>>;
  /**
   * The host's stable identity for this layer, e.g. a junction id. Absent or
   * empty keeps the layer a pure drawing, with no token and no pointer target.
   */
  readonly id?: string | undefined;
}

/** The layers to hand the fork, plus the token map for one render. */
interface ActivatedMarkerLayers {
  readonly layers: readonly Readonly<Record<string, unknown>>[];
  /** Minted class token -> the identity it was minted for. */
  readonly lookup: ReadonlyMap<string, string>;
}

/**
 * Mint this layer's opaque token. It never contains the identity or the scope
 * (the class is visible in the DOM); the scope hashes into it so an earlier
 * mount's token cannot match a later one, and the index keeps two identities
 * with a colliding hash distinct. The same (scope, identity, index) triple is
 * stable across renders of the same mounted preview.
 */
function markerToken(scope: string, id: string, index: number): string {
  return `${MARKER_TOKEN_PREFIX}${fnv1a(`${scope}\u0000${id}`)}-${String(index)}`;
}

/** The layer's existing class list with the token appended, without mutation. */
function tokenClass(layer: Readonly<Record<string, unknown>>, token: string): string {
  const existing = layer["className"];
  if (typeof existing !== "string" || existing.trim() === "") return token;
  return `${existing} ${token}`;
}

/**
 * Append one token class to each layer that carries a non-empty identity, and
 * build the token map that resolves it back. The scope is the caller's identity
 * for the preview currently mounted (the app passes its read-only mount key), so
 * a token minted under one scope never resolves under another. An empty scope
 * means no preview is mounted and mints nothing. Order is preserved, an
 * untouched layer keeps its exact object, and the input layers are never
 * mutated.
 */
export function activateMarkerLayers(
  markers: readonly ActivatableMarkerLayer[],
  scope: string,
): ActivatedMarkerLayers {
  const lookup = new Map<string, string>();
  if (scope === "") return { layers: markers.map((marker) => marker.layer), lookup };
  const layers = markers.map((marker, index) => {
    const id = marker.id;
    if (id === undefined || id === "") return marker.layer;
    const token = markerToken(scope, id, index);
    lookup.set(token, id);
    return { ...marker.layer, className: tokenClass(marker.layer, token) };
  });
  return { layers, lookup };
}

/** A DOM node as far as identity resolution reads it. */
interface TokenBearingNode {
  readonly classList: Iterable<string>;
  readonly parentElement: TokenBearingNode | null;
}

/** The target as a token-bearing node, or null when it cannot be one. */
function asTokenNode(target: unknown): TokenBearingNode | null {
  if (target === null || typeof target !== "object") return null;
  const candidate = target as Partial<TokenBearingNode>;
  return candidate.classList === undefined || candidate.classList === null
    ? null
    : (candidate as TokenBearingNode);
}

/**
 * Resolve the identity published by the clicked node or its nearest ancestor
 * below `boundary`, using the caller's current token map. `null` means this
 * gesture is not one of the opted-in markers: the boundary reached, an
 * unmatched class, or a token the current map no longer mints.
 */
function markerIdentityAt(
  target: unknown,
  boundary: Element,
  lookup: ReadonlyMap<string, string>,
): string | null {
  let node = asTokenNode(target);
  while (node !== null && node !== boundary) {
    for (const token of node.classList) {
      const id = lookup.get(token);
      if (id !== undefined) return id;
    }
    node = node.parentElement;
  }
  return null;
}

/**
 * Bind the capture-phase marker gesture at one scoped boundary.
 *
 * A resolved marker click is consumed before any descendant listener (the
 * fork's caret handler included) can act on it, and reports its identity
 * through `onActivate`. Every other click is left exactly as it was. The token
 * map is re-read on each event, so a re-render that mints new tokens (or drops
 * a stale one) is honoured without rebinding. The returned function detaches
 * the listener.
 */
export function attachMarkerActivation(
  boundary: HTMLElement,
  readLookup: () => ReadonlyMap<string, string>,
  onActivate: (id: string) => void,
): () => void {
  const onClick = (event: MouseEvent): void => {
    // Reason: only the primary button is the gesture the marker stands for;
    // a middle or secondary click keeps its own meaning.
    if (event.button !== 0) return;
    const id = markerIdentityAt(event.target, boundary, readLookup());
    if (id === null) return;
    event.preventDefault();
    event.stopPropagation();
    onActivate(id);
  };
  boundary.addEventListener("click", onClick, true);
  return (): void => {
    boundary.removeEventListener("click", onClick, true);
  };
}
