/**
 * Renderer settings feature service over the preload bridge.
 *
 * Extracted from `DocumentStore` because the settings read/save policy is a
 * feature policy, not document lifecycle. The policy that moved here: with no
 * bridge both calls return `null`; a refused settings update publishes
 * `response.message` or the settings default refusal line; a thrown error is
 * reported through the error port unchanged and returns `null`. The store
 * supplies the shell reads the service borrows (the bridge and the publish
 * channel) as ports.
 */
import type { SlapGeneBridge, SettingsResponse, SettingsValues } from "../../shared/ipc";

/** Status line published when main refuses a settings request without one. */
const REFUSAL_MESSAGE = "The settings service refused the request";

/** The shell reads the service borrows; the store supplies all three. */
export interface SettingsServicePorts {
  /** The preload bridge, or null when the shell has none. */
  readonly bridge: () => SlapGeneBridge | null;
  /** Publish one thrown error as the shell status line. */
  readonly reportError: (error: unknown) => void;
  /** Publish one refusal message as the shell status line. */
  readonly reportRefusal: (message: string) => void;
}

export class SettingsService {
  private readonly ports: SettingsServicePorts;

  constructor(ports: SettingsServicePorts) {
    this.ports = ports;
  }

  async readSettings(): Promise<SettingsResponse | null> {
    const bridge = this.ports.bridge();
    if (bridge === null) return null;
    try {
      return await bridge.readSettings();
    } catch (error) {
      this.ports.reportError(error);
      return null;
    }
  }

  async updateSettings(payload: SettingsValues): Promise<SettingsResponse | null> {
    const bridge = this.ports.bridge();
    if (bridge === null) return null;
    try {
      const response = await bridge.updateSettings(payload);
      this.publishRefusal(response);
      return response;
    } catch (error) {
      this.ports.reportError(error);
      return null;
    }
  }

  /** Publish a refused response's message, or the settings default line. */
  private publishRefusal(response: { readonly ok: boolean; readonly message?: string }): void {
    if (!response.ok) {
      this.ports.reportRefusal(response.message ?? REFUSAL_MESSAGE);
    }
  }
}
