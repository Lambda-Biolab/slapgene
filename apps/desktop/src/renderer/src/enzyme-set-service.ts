/**
 * Renderer enzyme-set file feature service over the preload bridge.
 *
 * Extracted from `DocumentStore` because the enzyme-set file channel policy is
 * a feature policy, not document lifecycle. The policy that moved here: with no
 * bridge both calls return `null`; a thrown error is reported through the error
 * port unchanged and returns `null`. No refusal is published here: the response
 * is returned and the caller maps it. Parsing, merging, validation and export
 * text stay in `enzyme-set-model.ts`. The store supplies the shell reads the
 * service borrows (the bridge and the publish channel) as ports.
 */
import type {
  EnzymeSetExportPayload,
  EnzymeSetExportResponse,
  EnzymeSetImportResponse,
  SlapGeneBridge,
} from "../../shared/ipc";

/** The shell reads the service borrows; the store supplies both. */
export interface EnzymeSetServicePorts {
  /** The preload bridge, or null when the shell has none. */
  readonly bridge: () => SlapGeneBridge | null;
  /** Publish one thrown error as the shell status line. */
  readonly reportError: (error: unknown) => void;
}

export class EnzymeSetService {
  private readonly ports: EnzymeSetServicePorts;

  constructor(ports: EnzymeSetServicePorts) {
    this.ports = ports;
  }

  /** Write one enzyme set file through main; the path never reaches here. */
  async exportEnzymeSets(payload: EnzymeSetExportPayload): Promise<EnzymeSetExportResponse | null> {
    const bridge = this.ports.bridge();
    if (bridge === null) return null;
    try {
      return await bridge.exportEnzymeSets(payload);
    } catch (error) {
      this.ports.reportError(error);
      return null;
    }
  }

  /** Read one enzyme set file through main; cancel is a `cancelled` refusal. */
  async importEnzymeSets(): Promise<EnzymeSetImportResponse | null> {
    const bridge = this.ports.bridge();
    if (bridge === null) return null;
    try {
      return await bridge.importEnzymeSets();
    } catch (error) {
      this.ports.reportError(error);
      return null;
    }
  }
}
