import type { WebPreferences } from "electron";

/**
 * Security keys are constants rather than call-site options so a future window
 * cannot silently omit or weaken them. `sandbox: true` is verified by the real
 * Electron E2E run, not just by this object.
 */
export const SECURE_WEB_PREFERENCES = Object.freeze({
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  experimentalFeatures: false,
  webviewTag: false,
  spellcheck: false,
  devTools: false,
  safeDialogs: true,
  navigateOnDragDrop: false,
} as const);

export function createWebPreferences(preloadPath: string): WebPreferences {
  return {
    ...SECURE_WEB_PREFERENCES,
    preload: preloadPath,
  };
}

/** The shell never navigates away from its single packaged entry document. */
export function isAllowedNavigation(_targetUrl: string): false {
  return false;
}

/**
 * Only the privileged `app:` scheme may be requested. Everything else,
 * including HTTPS, WebSocket and file URLs, is cancelled at the session layer.
 */
export function shouldBlockRequest(targetUrl: string): boolean {
  try {
    const url = new URL(targetUrl);
    return url.protocol !== "app:" || url.hostname !== "bundle";
  } catch {
    return true;
  }
}
