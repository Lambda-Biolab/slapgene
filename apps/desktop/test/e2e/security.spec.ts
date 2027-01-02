import { existsSync } from "node:fs";
import path from "node:path";
import type { WebPreferences } from "electron";
import { TEST_BUILD_ID, expect, test } from "./fixtures";

test.describe("renderer security boundary", () => {
  test("runs with sandbox, context isolation and Node integration disabled", async ({
    electronApp,
    appWindow,
  }) => {
    const posture = await electronApp.evaluate(({ app, webContents }) => {
      const windowContents = webContents.getAllWebContents().find((contents) => {
        return contents.getType() === "window";
      });
      const preferences =
        (
          windowContents as unknown as { getLastWebPreferences(): WebPreferences } | undefined
        )?.getLastWebPreferences() ?? null;
      return {
        noSandboxSwitch: app.commandLine.hasSwitch("no-sandbox"),
        disableWebSecuritySwitch: app.commandLine.hasSwitch("disable-web-security"),
        preferences:
          preferences === null
            ? null
            : {
                sandbox: preferences.sandbox,
                contextIsolation: preferences.contextIsolation,
                nodeIntegration: preferences.nodeIntegration,
                nodeIntegrationInWorker: preferences.nodeIntegrationInWorker,
                webSecurity: preferences.webSecurity,
                allowRunningInsecureContent: preferences.allowRunningInsecureContent,
                webviewTag: preferences.webviewTag,
              },
      };
    });

    expect(posture.noSandboxSwitch).toBe(false);
    expect(posture.disableWebSecuritySwitch).toBe(false);
    expect(posture.preferences).toEqual({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
    });

    expect(appWindow.url().startsWith("app://bundle/")).toBe(true);
  });

  test("exposes only the frozen typed preload bridge and no Node primitives", async ({
    appWindow,
  }) => {
    const boundary = await appWindow.evaluate(() => {
      const scope = window as unknown as Record<string, unknown>;
      const bridge = window.slapgene;
      return {
        requireType: typeof scope["require"],
        processType: typeof scope["process"],
        moduleType: typeof scope["module"],
        electronType: typeof scope["electron"],
        bufferType: typeof scope["Buffer"],
        globalType: typeof scope["global"],
        bridgeKeys: bridge === undefined ? null : Object.keys(bridge),
        bridgeFrozen: bridge === undefined ? null : Object.isFrozen(bridge),
      };
    });

    expect(boundary).toEqual({
      requireType: "undefined",
      processType: "undefined",
      moduleType: "undefined",
      electronType: "undefined",
      bufferType: "undefined",
      globalType: "undefined",
      bridgeKeys: [
        "initialTheme",
        "onThemeChanged",
        "reportThemeApplied",
        "onWindowCloseRequested",
        "confirmWindowClose",
        "getShellInfo",
        "copyText",
        "readClipboardText",
        "exportHistoryText",
        "printHistory",
        "createDocument",
        "openDocument",
        "openDroppedFile",
        "onOsOpenRequested",
        "reportOsOpenReady",
        "openOsFile",
        "inspectRecords",
        "openRecords",
        "registerRecoveredAncestor",
        "importFeatures",
        "createGelDocument",
        "saveGelDocument",
        "saveGelDocumentAs",
        "exportGelFragments",
        "saveDocument",
        "saveDocumentAs",
        "exportDocument",
        "writeFeatureExport",
        "writePrimerExport",
        "exportCrisprTsv",
        "autosaveDocument",
        "listRecoveryEntries",
        "restoreRecoveryEntry",
        "discardRecoveryEntry",
        "closeDocument",
        "setDocumentHybridization",
        "planBatchConversion",
        "runBatchConversion",
        "planBatchHistoryTrim",
        "saveSelectedBatchHistoryTrim",
        "listCollection",
        "addCurrentToCollection",
        "removeFromCollection",
        "openCollectionEntry",
        "listRecentFiles",
        "openRecentFile",
        "listPrimerLibrary",
        "addLibraryPrimer",
        "updateLibraryPrimer",
        "removeLibraryPrimer",
        "importPrimersFromDocument",
        "importPrimerLibraryCsv",
        "exportPrimerLibraryCsv",
        "importTrace",
        "exportEnzymeSets",
        "importEnzymeSets",
        "readLicenceInventory",
        "openExternal",
        "readSettings",
        "updateSettings",
        "platform",
        "updateNativeMenu",
        "onNativeMenuAction",
      ],
      bridgeFrozen: true,
    });

    // The clipboard pair is sender-gated: the write refuses an empty payload and
    // the read returns system text without touching the document.
    const emptyCopy = await appWindow.evaluate(async () => window.slapgene?.copyText({ text: "" }));
    expect(emptyCopy).toEqual({
      ok: false,
      code: "clipboard.invalid-text",
      message: "Clipboard text must be a non-empty string of at most 100000 characters",
    });

    const info = await appWindow.evaluate(async () => window.slapgene?.getShellInfo());
    expect(info?.buildId).toBe(TEST_BUILD_ID);
    expect(info?.security).toEqual({
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      networkDenied: true,
      telemetry: false,
    });
  });

  test("blocks external network requests and serves a restrictive CSP", async ({
    appWindow,
    electronApp,
  }) => {
    const requestUrls: string[] = [];
    const failedUrls: string[] = [];
    const responseUrls: string[] = [];
    const onRequest = (request: { url(): string }): void => {
      requestUrls.push(request.url());
    };
    const onRequestFailed = (request: { url(): string }): void => {
      failedUrls.push(request.url());
    };
    const onResponse = (response: { url(): string }): void => {
      responseUrls.push(response.url());
    };
    appWindow.on("request", onRequest);
    appWindow.on("requestfailed", onRequestFailed);
    appWindow.on("response", onResponse);

    const fetchOutcome = await appWindow.evaluate(async () => {
      try {
        await fetch("https://example.com/probe");
        return "resolved";
      } catch (error) {
        return error instanceof Error ? error.name : "unknown-error";
      }
    });
    expect(fetchOutcome).toBe("TypeError");

    const imageOutcome = await appWindow.evaluate(
      () =>
        new Promise<string>((resolve) => {
          const image = new Image();
          image.onload = () => {
            resolve("loaded");
          };
          image.onerror = () => {
            resolve("blocked");
          };
          image.src = "https://example.com/pixel.png";
        }),
    );
    expect(imageOutcome).toBe("blocked");

    await appWindow.waitForTimeout(300);
    appWindow.off("request", onRequest);
    appWindow.off("requestfailed", onRequestFailed);
    appWindow.off("response", onResponse);

    // A blocked attempt may still be observable as a request event, but it must
    // never produce an external response, and the CSP must reject it in-renderer.
    expect(responseUrls.filter((url) => url.startsWith("http"))).toEqual([]);
    expect(
      [...requestUrls, ...failedUrls].filter((url) => url.startsWith("http")).length,
    ).toBeGreaterThan(0);

    const document = await electronApp.evaluate(async ({ net }) => {
      const response = await net.fetch("app://bundle/index.html");
      return {
        status: response.status,
        contentType: response.headers.get("content-type"),
        csp: response.headers.get("content-security-policy"),
        noSniff: response.headers.get("x-content-type-options"),
      };
    });
    expect(document.status).toBe(200);
    expect(document.contentType).toContain("text/html");
    expect(document.csp).toContain("default-src 'none'");
    expect(document.csp).toContain("script-src 'self'");
    expect(document.csp).toContain("connect-src 'none'");
    expect(document.csp).not.toContain("unsafe-inline");
    expect(document.noSniff).toBe("nosniff");
  });

  test("rejects protocol traversal, hidden files and non-allowlisted assets", async ({
    electronApp,
  }) => {
    const results = await electronApp.evaluate(async ({ net }) => {
      const urls = [
        "app://bundle/%2e%2e%2fsecret.txt",
        "app://bundle/assets/%2e%2e/%2e%2e/package.json",
        "app://bundle/../package.json",
        "app://bundle/.env",
        "app://bundle/assets/app.js.map",
        "app://bundle/index.html",
        "app://bundle/assets/index-does-not-exist.js",
      ];
      const outcomes: Array<{ url: string; status: number | string }> = [];
      for (const url of urls) {
        try {
          const response = await net.fetch(url);
          outcomes.push({ url, status: response.status });
        } catch {
          outcomes.push({ url, status: "threw" });
        }
      }
      return outcomes;
    });

    const byUrl = new Map(results.map((result) => [result.url, result.status]));
    expect(byUrl.get("app://bundle/index.html")).toBe(200);
    expect(byUrl.get("app://bundle/%2e%2e%2fsecret.txt")).not.toBe(200);
    expect(byUrl.get("app://bundle/assets/%2e%2e/%2e%2e/package.json")).not.toBe(200);
    expect(byUrl.get("app://bundle/../package.json")).not.toBe(200);
    expect(byUrl.get("app://bundle/.env")).not.toBe(200);
    expect(byUrl.get("app://bundle/assets/app.js.map")).not.toBe(200);
    expect(byUrl.get("app://bundle/assets/index-does-not-exist.js")).not.toBe(200);
  });

  test("denies permission requests and downloads", async ({
    appWindow,
    electronApp,
    userDataDir,
  }) => {
    const permission = await appWindow.evaluate(async () => {
      const status = await navigator.permissions.query({ name: "geolocation" });
      return status.state;
    });
    expect(permission).toBe("denied");

    const blockedPath = path.join(userDataDir, "blocked-download.html");
    expect(existsSync(blockedPath)).toBe(false);
    await electronApp.evaluate(({ session }, savePath) => {
      const state = globalThis as unknown as {
        __openGeneDownloadProbe?: {
          eventDefaultPrevented?: boolean;
          stateAtEvent?: string;
          doneState?: string;
          savePath?: string;
          done: boolean;
        };
      };
      state.__openGeneDownloadProbe = { done: false };
      // Set a deterministic target before the production listener runs so the
      // filesystem assertion below can prove nothing was written.
      session.defaultSession.prependListener("will-download", (_event, item) => {
        item.setSavePath(savePath);
      });
      session.defaultSession.on("will-download", (event, item) => {
        const probe = state.__openGeneDownloadProbe;
        if (probe === undefined) return;
        probe.eventDefaultPrevented = event.defaultPrevented;
        probe.stateAtEvent = item.getState();
        probe.savePath = item.getSavePath();
        item.once("done", (_doneEvent, doneState) => {
          probe.done = true;
          probe.doneState = doneState;
          probe.savePath = item.getSavePath();
        });
      });
    }, blockedPath);

    await appWindow.evaluate(() => {
      const link = document.createElement("a");
      link.href = "app://bundle/index.html";
      link.download = "blocked-download.html";
      document.body.append(link);
      link.click();
      link.remove();
    });

    // The production `will-download` listener runs before this observation
    // listener, so the event must already be default-prevented.
    await expect
      .poll(
        () =>
          electronApp.evaluate(() => {
            const state = globalThis as unknown as {
              __openGeneDownloadProbe?: { eventDefaultPrevented?: boolean };
            };
            return state.__openGeneDownloadProbe?.eventDefaultPrevented ?? null;
          }),
        { timeout: 5_000 },
      )
      .toBe(true);

    await appWindow.waitForTimeout(750);

    const probe = await electronApp.evaluate(() => {
      const state = globalThis as unknown as {
        __openGeneDownloadProbe?: {
          eventDefaultPrevented?: boolean;
          stateAtEvent?: string;
          doneState?: string;
          savePath?: string;
          done: boolean;
        };
      };
      return state.__openGeneDownloadProbe ?? null;
    });

    expect(probe).not.toBeNull();
    expect(probe?.eventDefaultPrevented).toBe(true);
    expect(probe?.savePath).toBe(blockedPath);
    expect(probe?.doneState).not.toBe("completed");
    expect(existsSync(blockedPath)).toBe(false);
  });
});
