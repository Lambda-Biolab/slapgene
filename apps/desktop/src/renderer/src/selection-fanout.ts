/**
 * The document-wide selection and its fan-out across a document's surfaces.
 *
 * Core stores the selection per surface because the contract is frozen, so a
 * gesture on the Map only writes `<document>::map` and the Sequence surface
 * would otherwise stay unmarked. This module records one selection per
 * document and writes it to the other mounted surfaces of that document.
 *
 * It is the store's only write loop, which is why the order inside
 * `syncDocumentSelections` is load bearing: observe every surface, adopt the one
 * that changed, fan the document selection out, then drop the observations of
 * surfaces and documents that are no longer live. Recording the observation
 * before the fan-out is what stops the fan-out's own echo from being adopted as
 * a fresh user change on the next tick.
 *
 * Every write on this path is selection scope (`selectRange`, `setCaret`,
 * `clearSelection`), so a tick never advances a revision or marks a document
 * dirty. A mutation-kind write here would mint a revision on the next tick.
 *
 * Every borrow from the store is a hook called synchronously and never cached:
 * the fan-out holds no workspace, no handles and no addressed pane of its own.
 */
import type { SelectionState } from "@slapgene/core";
import {
  OveConversionError,
  WorkspaceError,
  projectSelection,
  type AdapterSelection,
  type DocumentWorkspace,
  type OveSurfaceHandle,
} from "@slapgene/ove-adapter";
import {
  adapterSelectionFrom,
  hasSelectionValue,
  rangeSpansOf,
  sameSelectionValue,
  selectionValue,
  type DocumentSelectionValue,
} from "./selection-value";

/** One surface a write resolves to: a document and the pane showing it. */
interface AddressedSurface {
  readonly documentId: string;
  readonly surfaceId: string;
}

/**
 * Everything the fan-out borrows from the store. Called synchronously from a
 * fan-out method, never cached.
 */
interface SelectionFanoutHooks {
  /** The live workspace, or null before the first authority rebuild. */
  workspace(): DocumentWorkspace | null;
  /** The surface shell gestures address, as recorded without resolving a document. */
  addressedSurface(): AddressedSurface | null;
  /** True when a handle is mounted for this surface. */
  hasSurface(surfaceId: string): boolean;
  /** Write a selection into one surface's view; false when it could not be drawn. */
  applyViewSelection(target: AddressedSurface, selection: AdapterSelection | null): boolean;
}

export class SelectionFanout {
  /**
   * One selection per document, keyed by document id. Core still stores the
   * value per surface, so this records the last value written by any surface of
   * the document and is fanned out to the others. `observedSurfaceSelections`
   * detects which surface wrote, which is what keeps the fan-out from becoming
   * a write loop.
   */
  private readonly documentSelections = new Map<string, DocumentSelectionValue>();
  private observedSurfaceSelections = new Map<string, DocumentSelectionValue>();
  private readonly hooks: SelectionFanoutHooks;

  constructor(hooks: SelectionFanoutHooks) {
    this.hooks = hooks;
  }

  /**
   * A rebuilt authority starts every per-surface selection empty. Forget the
   * first observations so the recorded document selection is re-applied instead
   * of being mistaken for a user clear.
   */
  resetObservations(): void {
    this.observedSurfaceSelections = new Map();
  }

  /**
   * Re-apply the core selection a remounted surface already owns. It only reads
   * core into the view: a fan-out that applied the document selection here would
   * race the restore on first mount.
   */
  restoreSelection(handle: OveSurfaceHandle, surfaceId: string): void {
    const workspace = this.hooks.workspace();
    if (workspace === null || !workspace.isOpen(handle.documentId)) return;
    let selection: SelectionState;
    try {
      selection = workspace.selection(handle.documentId, surfaceId);
    } catch (error) {
      if (error instanceof WorkspaceError) return;
      throw error;
    }
    const adapter = adapterSelectionFrom(selectionValue(selection));
    if (adapter === null) return;
    try {
      handle.setViewSelection(adapter);
    } catch (error) {
      // A joined multi-span selection cannot be shown by OVE's single layer;
      // the core selection stays authoritative and the view stays unmarked.
      if (!(error instanceof OveConversionError)) throw error;
    }
  }

  /**
   * Keep every mounted surface of a document on the document's one selection.
   *
   * `refresh()` observes every surface, adopts the value of the surface that
   * changed last as the document selection, and writes it to the other
   * surfaces. A fan-out echo equals the recorded value, so it is never adopted
   * again: that is the loop guard.
   */
  syncDocumentSelections(workspace: DocumentWorkspace): void {
    const liveSurfaces = new Set<string>();
    for (const documentId of workspace.listDocuments()) {
      if (!workspace.isOpen(documentId)) continue;
      const surfaceIds = workspace.surfaceIds(documentId);
      const current = this.observeSurfaceSelections(workspace, documentId, liveSurfaces);
      const documentSelection = this.adoptChangedSelection(current, documentId);
      if (documentSelection === undefined) continue;
      this.fanOutSelection(workspace, documentId, surfaceIds, current, documentSelection);
    }
    this.dropStaleObservations(workspace, liveSurfaces);
  }

  /** Every surface's current selection, remembering which surfaces are live. */
  private observeSurfaceSelections(
    workspace: DocumentWorkspace,
    documentId: string,
    liveSurfaces: Set<string>,
  ): Map<string, DocumentSelectionValue> {
    const current = new Map<string, DocumentSelectionValue>();
    for (const surfaceId of workspace.surfaceIds(documentId)) {
      liveSurfaces.add(surfaceId);
      try {
        current.set(surfaceId, selectionValue(workspace.selection(documentId, surfaceId)));
      } catch (error) {
        if (!(error instanceof WorkspaceError)) throw error;
      }
    }
    return current;
  }

  /** Record every surface's value and return the one the panes changed last. */
  private trackSurfaceChanges(
    current: ReadonlyMap<string, DocumentSelectionValue>,
  ): DocumentSelectionValue | null {
    let changed: DocumentSelectionValue | null = null;
    for (const [surfaceId, value] of current) {
      const previous = this.observedSurfaceSelections.get(surfaceId);
      this.observedSurfaceSelections.set(surfaceId, value);
      if (previous === undefined || sameSelectionValue(previous, value)) continue;
      // Two panes can change within one tick; the addressed pane wins so a
      // table row or shell gesture is never overwritten by a stale echo.
      if (changed === null || surfaceId === this.hooks.addressedSurface()?.surfaceId) {
        changed = value;
      }
    }
    return changed;
  }

  /** The document's selection after this tick, or undefined when it has none. */
  private adoptChangedSelection(
    current: ReadonlyMap<string, DocumentSelectionValue>,
    documentId: string,
  ): DocumentSelectionValue | undefined {
    const changed = this.trackSurfaceChanges(current);
    if (changed !== null) {
      if (!sameSelectionValue(this.documentSelections.get(documentId), changed)) {
        this.documentSelections.set(documentId, changed);
      }
      return changed;
    }
    const recorded = this.documentSelections.get(documentId);
    if (recorded !== undefined) return recorded;
    const adopted = [...current.values()].find(hasSelectionValue);
    if (adopted !== undefined) {
      this.documentSelections.set(documentId, adopted);
    }
    return adopted;
  }

  /** Write the document's selection to every surface that does not hold it. */
  private fanOutSelection(
    workspace: DocumentWorkspace,
    documentId: string,
    surfaceIds: readonly string[],
    current: ReadonlyMap<string, DocumentSelectionValue>,
    documentSelection: DocumentSelectionValue,
  ): void {
    for (const surfaceId of surfaceIds) {
      const value = current.get(surfaceId);
      if (value !== undefined && sameSelectionValue(value, documentSelection)) continue;
      this.writeDocumentSelection(workspace, documentId, surfaceId, documentSelection);
    }
  }

  /** Forget observations of surfaces and documents that are no longer live. */
  private dropStaleObservations(
    workspace: DocumentWorkspace,
    liveSurfaces: ReadonlySet<string>,
  ): void {
    // A closed document or detached surface must not keep a stale observation.
    for (const surfaceId of [...this.observedSurfaceSelections.keys()]) {
      if (!liveSurfaces.has(surfaceId)) this.observedSurfaceSelections.delete(surfaceId);
    }
    for (const documentId of [...this.documentSelections.keys()]) {
      if (!workspace.isOpen(documentId)) this.documentSelections.delete(documentId);
    }
  }

  private writeDocumentSelection(
    workspace: DocumentWorkspace,
    documentId: string,
    surfaceId: string,
    value: DocumentSelectionValue,
  ): void {
    const surface = { documentId, surfaceId };
    const adapter = adapterSelectionFrom(value);
    // Clear the target first: setViewSelection for a caret moves only the caret,
    // and a joined multi-span write throws before dispatch. Clearing keeps a
    // stale range layer from outliving the value it no longer represents.
    if (this.hooks.hasSurface(surfaceId)) {
      this.hooks.applyViewSelection(surface, null);
      if (adapter !== null && this.hooks.applyViewSelection(surface, adapter)) {
        // Only a joined selection draws as additional layers, and that
        // projection dispatches no OVE selection action, so only it needs the
        // authoritative write below. A single layer (one range, a caret or the
        // one wrapped pair of a circular wrap) mirrors itself into core; writing
        // it again here would dispatch the same selection twice.
        const document = workspace.document(documentId);
        const projected = projectSelection(adapter, document.residues.length, document.topology);
        if (projected.additionalSelectionLayers.length === 0) return;
      }
    }
    const ranges = rangeSpansOf(value);
    if (ranges.length > 0) {
      workspace.selectRange(documentId, surfaceId, ranges);
    } else if (value.caret !== null) {
      workspace.setCaret(documentId, surfaceId, value.caret);
    } else {
      workspace.clearSelection(documentId, surfaceId);
    }
  }
}
