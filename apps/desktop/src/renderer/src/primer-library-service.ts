/**
 * Renderer primer-library feature service over the preload bridge.
 *
 * Extracted from `DocumentStore` because the library's error handling is a
 * feature policy, not document lifecycle: with no bridge every call returns
 * `null`; a refused response publishes `response.message` or the library's
 * default refusal line; a thrown error publishes the error's message and
 * returns `null`. The store supplies the shell reads it borrows (the bridge,
 * the publish channel, the addressed document and its runtimes) as ports, and
 * keeps its own public method names as thin delegations.
 */
import type {
  SlapGeneBridge,
  PrimerLibraryExportResponse,
  PrimerLibraryIdPayload,
  PrimerLibraryImportPayload,
  PrimerLibraryImportResponse,
  PrimerLibraryInput,
  PrimerLibraryListResponse,
  PrimerLibraryMutationResponse,
  PrimerLibraryUpdatePayload,
} from "../../shared/ipc";

/** Status line published when main refuses a library request without one. */
const REFUSAL_MESSAGE = "The primer library refused the request";

/** The shell reads the service borrows; the store supplies all four. */
export interface PrimerLibraryPorts {
  /** The preload bridge, or null when the shell has none. */
  readonly bridge: () => SlapGeneBridge | null;
  /** Publish one thrown error as the shell status line. */
  readonly reportError: (error: unknown) => void;
  /** Publish one refusal message as the shell status line. */
  readonly reportRefusal: (message: string) => void;
  /** The addressed document's runtime token and primers, or null. */
  readonly addressedPrimers: () => PrimerLibraryImportPayload | null;
}

export class PrimerLibraryService {
  private readonly ports: PrimerLibraryPorts;

  constructor(ports: PrimerLibraryPorts) {
    this.ports = ports;
  }

  async listPrimerLibrary(): Promise<PrimerLibraryListResponse | null> {
    const bridge = this.ports.bridge();
    if (bridge === null) return null;
    try {
      return await bridge.listPrimerLibrary();
    } catch (error) {
      this.ports.reportError(error);
      return null;
    }
  }

  /** Publish a refused response's message, or the library's default line. */
  private publishRefusal(response: { readonly ok: boolean; readonly message?: string }): void {
    if (!response.ok) {
      this.ports.reportRefusal(response.message ?? REFUSAL_MESSAGE);
    }
  }

  async addLibraryPrimer(
    payload: PrimerLibraryInput,
  ): Promise<PrimerLibraryMutationResponse | null> {
    const bridge = this.ports.bridge();
    if (bridge === null) return null;
    try {
      const response = await bridge.addLibraryPrimer(payload);
      this.publishRefusal(response);
      return response;
    } catch (error) {
      this.ports.reportError(error);
      return null;
    }
  }

  async updateLibraryPrimer(
    payload: PrimerLibraryUpdatePayload,
  ): Promise<PrimerLibraryMutationResponse | null> {
    const bridge = this.ports.bridge();
    if (bridge === null) return null;
    try {
      const response = await bridge.updateLibraryPrimer(payload);
      this.publishRefusal(response);
      return response;
    } catch (error) {
      this.ports.reportError(error);
      return null;
    }
  }

  async removeLibraryPrimer(
    payload: PrimerLibraryIdPayload,
  ): Promise<PrimerLibraryMutationResponse | null> {
    const bridge = this.ports.bridge();
    if (bridge === null) return null;
    try {
      const response = await bridge.removeLibraryPrimer(payload);
      this.publishRefusal(response);
      return response;
    } catch (error) {
      this.ports.reportError(error);
      return null;
    }
  }

  async importPrimersFromDocument(): Promise<PrimerLibraryImportResponse | null> {
    const bridge = this.ports.bridge();
    if (bridge === null) return null;
    try {
      // Reason: the store read the addressed document inside its try block, so
      // a disposed workspace surfaces as a published error instead of throwing
      // out of the call. The port read keeps that boundary.
      const addressed = this.ports.addressedPrimers();
      if (addressed === null) return null;
      const response = await bridge.importPrimersFromDocument(addressed);
      this.publishRefusal(response);
      return response;
    } catch (error) {
      this.ports.reportError(error);
      return null;
    }
  }

  async importPrimerLibraryCsv(): Promise<PrimerLibraryImportResponse | null> {
    const bridge = this.ports.bridge();
    if (bridge === null) return null;
    try {
      const response = await bridge.importPrimerLibraryCsv();
      this.publishRefusal(response);
      return response;
    } catch (error) {
      this.ports.reportError(error);
      return null;
    }
  }

  async exportPrimerLibraryCsv(): Promise<PrimerLibraryExportResponse | null> {
    const bridge = this.ports.bridge();
    if (bridge === null) return null;
    try {
      const response = await bridge.exportPrimerLibraryCsv();
      this.publishRefusal(response);
      return response;
    } catch (error) {
      this.ports.reportError(error);
      return null;
    }
  }
}
