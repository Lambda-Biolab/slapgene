/**
 * Renderer library list/mutation feature service over the preload bridge.
 *
 * The library's list and collection-mutation policy moved here out of
 * `DocumentStore`: with no bridge every call returns `null`; a thrown error is
 * reported through the error port unchanged and returns `null`; a refused
 * mutation publishes `response.message` and still returns the response.
 * Opening a library entry stays the store's document-open path because it
 * changes the workspace, the busy state and the status line together. The
 * store supplies the shell reads the service borrows (the bridge, the
 * addressed document's runtime token and the publish channel) as ports.
 */
import type {
  CollectionIdPayload,
  CollectionListResponse,
  DocumentIdPayload,
  SlapGeneBridge,
  OperationResponse,
  RecentListResponse,
} from "../../shared/ipc";

/** The shell reads the service borrows; the store supplies all four. */
export interface LibraryServicePorts {
  /** The preload bridge, or null when the shell has none. */
  readonly bridge: () => SlapGeneBridge | null;
  /** The addressed document's runtime token, or null when none is addressed. */
  readonly addressedToken: () => string | null;
  /** Publish one thrown error as the shell status line. */
  readonly reportError: (error: unknown) => void;
  /** Publish one refusal message as the shell status line. */
  readonly reportRefusal: (message: string) => void;
}

export class LibraryService {
  private readonly ports: LibraryServicePorts;

  constructor(ports: LibraryServicePorts) {
    this.ports = ports;
  }

  async listCollection(): Promise<CollectionListResponse | null> {
    const bridge = this.ports.bridge();
    if (bridge === null) return null;
    try {
      return await bridge.listCollection();
    } catch (error) {
      this.ports.reportError(error);
      return null;
    }
  }

  async listRecent(): Promise<RecentListResponse | null> {
    const bridge = this.ports.bridge();
    if (bridge === null) return null;
    try {
      return await bridge.listRecentFiles();
    } catch (error) {
      this.ports.reportError(error);
      return null;
    }
  }

  async addActiveToCollection(): Promise<OperationResponse | null> {
    const bridge = this.ports.bridge();
    if (bridge === null) return null;
    const token = this.ports.addressedToken();
    if (token === null) return null;
    const payload: DocumentIdPayload = { documentId: token };
    try {
      const response = await bridge.addCurrentToCollection(payload);
      if (!response.ok) this.ports.reportRefusal(response.message);
      return response;
    } catch (error) {
      this.ports.reportError(error);
      return null;
    }
  }

  async removeCollectionEntry(collectionId: string): Promise<OperationResponse | null> {
    const bridge = this.ports.bridge();
    if (bridge === null) return null;
    const payload: CollectionIdPayload = { collectionId };
    try {
      const response = await bridge.removeFromCollection(payload);
      if (!response.ok) this.ports.reportRefusal(response.message);
      return response;
    } catch (error) {
      this.ports.reportError(error);
      return null;
    }
  }
}
