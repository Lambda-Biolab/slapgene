import { describe, expect, it } from "vitest";
import {
  SECURE_WEB_PREFERENCES,
  createWebPreferences,
  isAllowedNavigation,
  shouldBlockRequest,
} from "../../src/main/window-policy";

describe("secure window policy", () => {
  it("pins every renderer isolation setting", () => {
    expect(SECURE_WEB_PREFERENCES).toMatchObject({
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
    });
  });

  it("injects only the preload path over the secure defaults", () => {
    const preferences = createWebPreferences("/app/dist/preload/preload.js");
    expect(preferences).toEqual({
      ...SECURE_WEB_PREFERENCES,
      preload: "/app/dist/preload/preload.js",
    });
  });

  it("never allows renderer navigation", () => {
    expect(isAllowedNavigation("app://bundle/index.html")).toBe(false);
    expect(isAllowedNavigation("https://example.com")).toBe(false);
    expect(isAllowedNavigation("file:///etc/passwd")).toBe(false);
  });

  it("blocks every request outside the packaged app protocol", () => {
    expect(shouldBlockRequest("app://bundle/index.html")).toBe(false);
    expect(shouldBlockRequest("app://bundle/assets/app.js")).toBe(false);
    expect(shouldBlockRequest("https://example.com")).toBe(true);
    expect(shouldBlockRequest("http://127.0.0.1:8000")).toBe(true);
    expect(shouldBlockRequest("wss://example.com/socket")).toBe(true);
    expect(shouldBlockRequest("file:///etc/passwd")).toBe(true);
    expect(shouldBlockRequest("app://other/index.html")).toBe(true);
    expect(shouldBlockRequest("not a url")).toBe(true);
  });
});
