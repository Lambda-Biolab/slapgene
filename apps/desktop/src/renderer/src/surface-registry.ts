/**
 * The mounted-surface registry for the renderer document store.
 *
 * It owns the three maps that describe which OVE surfaces are mounted for which
 * document panel (`handles`, `panels`) and which surface shell gestures address
 * (`addressedTarget`): registering and disposing a surface, resolving a document
 * panel to a mounted surface, and writing a selection into the view.
 *
 * Every method is synchronous and every input is a value or a hook: the registry
 * holds no bridge, no workspace and no snapshot. The store owns those and passes
 * them in, which is why `refresh` and the core-selection restore are hooks
 * rather than fields here.
 */
import {
  OveConversionError,
  SurfaceDisposedError,
  type AdapterSelection,
  type OveSurfaceHandle,
} from "@slapgene/ove-adapter";
import { surfaceIdFor, type DocumentPanel } from "./layout";

/** One surface a shell gesture resolves to: a document and the pane showing it. */
interface AddressedSurface {
  readonly documentId: string;
  readonly surfaceId: string;
}

/**
 * Everything the registry borrows from the store. Called synchronously from a
 * registry method, never cached.
 */
interface SurfaceRegistryHooks {
  /** Re-apply the core selection a remounted surface already owns. */
  restoreSurfaceSelection(handle: OveSurfaceHandle, surfaceId: string): void;
  /** Re-read the workspace and publish; a forced pass skips the change check. */
  refresh(force?: boolean): void;
  activeDocumentId(): string | null;
  activePanel(): DocumentPanel;
}

export class SurfaceRegistry {
  private readonly handles = new Map<string, OveSurfaceHandle>();
  private readonly panels = new Map<string, DocumentPanel>();
  /**
   * Surface addressed by shell gestures and the Info panel. With split panes the
   * same document can be mounted twice, so the focused pane names its surface
   * explicitly instead of the store always resolving the primary one.
   */
  private addressedTarget: AddressedSurface | null = null;
  private readonly hooks: SurfaceRegistryHooks;

  constructor(hooks: SurfaceRegistryHooks) {
    this.hooks = hooks;
  }

  /** The addressed surface as recorded, without resolving the active document. */
  get addressedSurface(): AddressedSurface | null {
    return this.addressedTarget;
  }

  /**
   * Register the mounted OVE surface that renders a document panel. A remounted
   * surface (pane move, tab switch, authority rebuild) also restores the core
   * selection it already owns.
   */
  register(surfaceId: string, handle: OveSurfaceHandle, panel: DocumentPanel): () => void {
    if (handle.surfaceId !== surfaceId) {
      throw new Error(`Surface handle ${handle.surfaceId} cannot be registered as ${surfaceId}`);
    }
    // Both maps must be written before the restore and the refresh below:
    // `resolve` and the refresh's surface lookup read the panel entry, and an
    // unregistered panel resolves to the default surface, i.e. the wrong pane.
    this.handles.set(surfaceId, handle);
    this.panels.set(surfaceId, panel);
    this.hooks.restoreSurfaceSelection(handle, surfaceId);
    this.hooks.refresh(true);
    return (): void => {
      // Identity check: an old unmount must never delete a replacement handle
      // that reused the same surface id.
      if (this.handles.get(surfaceId) === handle) {
        this.handles.delete(surfaceId);
        this.panels.delete(surfaceId);
      }
    };
  }

  /** Point the shell at the focused pane's document surface. */
  setAddressed(documentId: string, surfaceId: string): void {
    const current = this.addressedTarget;
    if (current !== null && current.documentId === documentId && current.surfaceId === surfaceId) {
      return;
    }
    this.addressedTarget = { documentId, surfaceId };
    // The refresh is part of addressing, not an optimisation: the selection
    // fan-out gives the addressed surface priority when two panes change in one
    // tick, and the selection tests depend on the refreshed snapshot.
    this.hooks.refresh(true);
  }

  clearAddressed(): void {
    if (this.addressedTarget === null) return;
    this.addressedTarget = null;
    this.hooks.refresh(true);
  }

  /**
   * Drop the addressed surface when its document closes. It does not refresh:
   * the caller owns that pass, and forcing one here would change when the shell
   * publishes during a close.
   */
  forgetAddressedDocument(documentId: string): void {
    if (this.addressedTarget?.documentId === documentId) this.addressedTarget = null;
  }

  /**
   * Resolve the surface for a document panel, preferring the addressed surface
   * when it renders that panel. A duplicated document's second pane therefore
   * keeps its own selection for shell gestures.
   */
  resolve(documentId: string, panel: DocumentPanel): string {
    const addressed = this.addressedTarget;
    if (
      addressed !== null &&
      addressed.documentId === documentId &&
      this.panels.get(addressed.surfaceId) === panel
    ) {
      return addressed.surfaceId;
    }
    for (const [surfaceId, handle] of this.handles) {
      if (handle.documentId === documentId && this.panels.get(surfaceId) === panel) {
        return surfaceId;
      }
    }
    return surfaceIdFor(documentId, panel);
  }

  /**
   * Bring a panel's mounted surface to the current core selection. The sequence
   * row scrolls; a linear map centres; a circular map keeps its rotation and
   * draws the selection arc.
   */
  reveal(documentId: string, panel: DocumentPanel): void {
    const surfaceId = this.resolve(documentId, panel);
    const handle = this.handles.get(surfaceId);
    if (handle === undefined || handle.documentId !== documentId) return;
    try {
      handle.revealSelection();
    } catch (error) {
      if (error instanceof SurfaceDisposedError) {
        this.handles.delete(surfaceId);
        return;
      }
      throw error;
    }
  }

  /** The addressed document's surface for its active panel, or null with no tab. */
  addressed(): AddressedSurface | null {
    const documentId = this.hooks.activeDocumentId();
    if (documentId === null) return null;
    return {
      documentId,
      surfaceId: this.resolve(documentId, this.hooks.activePanel()),
    };
  }

  addressedSurfaceId(): string | null {
    const target = this.addressed();
    return target === null ? null : target.surfaceId;
  }

  /** A mounted surface of one document, preferring the addressed pane. */
  alignmentSurface(documentId: string): OveSurfaceHandle | null {
    const addressed = this.addressedTarget;
    if (addressed !== null && addressed.documentId === documentId) {
      const handle = this.handles.get(addressed.surfaceId);
      if (handle !== undefined && handle.documentId === documentId) return handle;
    }
    for (const handle of this.handles.values()) {
      if (handle.documentId === documentId) return handle;
    }
    return null;
  }

  /** True when a handle is mounted for this surface. */
  hasSurface(surfaceId: string): boolean {
    return this.handles.has(surfaceId);
  }

  /**
   * Forget a handle OVE reported as disposed. The panel entry stays: this is the
   * same asymmetry `applyViewSelection` keeps, and removing both is a behaviour
   * change outside this extraction.
   */
  forgetSurface(surfaceId: string): void {
    this.handles.delete(surfaceId);
  }

  /**
   * Write a selection into one surface's view. A disposed handle is forgotten so
   * the next refresh resolves elsewhere; the panel entry is deliberately left
   * behind (see `forgetSurface`).
   */
  applyViewSelection(target: AddressedSurface, selection: AdapterSelection | null): boolean {
    const handle = this.handles.get(target.surfaceId);
    if (handle === undefined || handle.documentId !== target.documentId) return false;
    try {
      handle.setViewSelection(selection);
      return true;
    } catch (error) {
      if (error instanceof SurfaceDisposedError) {
        this.handles.delete(target.surfaceId);
        return false;
      }
      if (error instanceof OveConversionError) {
        // The view layer was cleared before the authoritative write; OVE's
        // single selection layer cannot represent this selection, so the view
        // stays without a layer while core keeps every span.
        return false;
      }
      throw error;
    }
  }
}
