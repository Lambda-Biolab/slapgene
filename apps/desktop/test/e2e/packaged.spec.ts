import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { WebPreferences } from "electron";
import {
  _electron as electron,
  expect,
  test as base,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import { isResourcesAppPayloadPath } from "./packaged-app-path";
import { launchPackagedShellWithRetry } from "./packaged-launch";
import { forceExit } from "./force-exit";
import { SBOM_SOURCES, buildLicenceData, type SbomInput } from "../../src/renderer/src/licences";

const REPO_ROOT = path.resolve(__dirname, "../../../..");

function readCommitted(relativePath: string): string {
  return readFileSync(path.join(REPO_ROOT, relativePath), "utf8");
}

const LICENCE_DATA = buildLicenceData(readCommitted("THIRD-PARTY-NOTICES.md"), [
  { id: "npm", source: SBOM_SOURCES.npm, text: readCommitted("docs/sbom-npm.cdx.json") },
  { id: "ove", source: SBOM_SOURCES.ove, text: readCommitted("docs/sbom-ove.cdx.json") },
] satisfies SbomInput[]);

const OVE_PIN = (
  JSON.parse(readCommitted("web/ove/VENDORED-SOURCE.json")) as {
    readonly upstreamRevision: string;
  }
).upstreamRevision;

/**
 * Packaged-artifact smoke test. It is opt-in so the normal suite stays fast:
 * `SLAPGENE_PACKAGED_BINARY=/abs/path/to/SlapGene-linux-x64/slapgene`.
 *
 * The assertions mirror `security.spec.ts` against the packaged binary instead
 * of the checkout. Switching the launch target must not weaken the posture.
 */
const packagedBinary = process.env.SLAPGENE_PACKAGED_BINARY;
const PACKAGED_BUILD_ID = "r8a-packaged-e2e";

base.skip(
  packagedBinary === undefined || packagedBinary.trim() === "",
  "SLAPGENE_PACKAGED_BINARY is not set; skipping packaged-artifact E2E",
);

function launchEnvironment(): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = PACKAGED_BUILD_ID;
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
  // Proves the packaged build ignores the test seam even when the env var is set.
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  return environment;
}

async function launchPackagedShell(timeoutMs: number): Promise<ElectronApplication> {
  const binary = packagedBinary;
  if (binary === undefined) throw new Error("packaged binary path is not configured");
  const executablePath = path.resolve(binary);
  if (!existsSync(executablePath)) {
    throw new Error(`SLAPGENE_PACKAGED_BINARY does not exist: ${executablePath}`);
  }
  return electron.launch({
    executablePath,
    args: [],
    cwd: path.dirname(executablePath),
    env: launchEnvironment(),
    // Packaged code must run under Chromium's OS sandbox, so opt back in instead
    // of accepting Playwright's default `--no-sandbox` injection.
    chromiumSandbox: true,
    timeout: timeoutMs,
  });
}

interface WorkerFixtures {
  readonly packagedApp: ElectronApplication;
  readonly packagedWindow: Page;
}

const test = base.extend<object, WorkerFixtures>({
  packagedApp: [
    // eslint-disable-next-line no-empty-pattern -- Playwright accepts only an object destructuring pattern here: a plain identifier fails with "First argument must use the object destructuring pattern" and a rest property fails with "Rest property is not supported", so `{}` is the only form.
    async ({}, use) => {
      // At most two 25 s attempts fit inside the 60 s fixture budget; the retry
      // only covers a dead X connection, never an app that keeps failing.
      const application = await launchPackagedShellWithRetry((timeoutMs) =>
        launchPackagedShell(timeoutMs),
      );
      await use(application);
      await forceExit(application);
    },
    { scope: "worker" },
  ],
  packagedWindow: [
    async ({ packagedApp }, use) => {
      const window = await packagedApp.firstWindow();
      await window.waitForLoadState("domcontentloaded");
      await use(window);
    },
    { scope: "worker" },
  ],
});

async function openHelpAbout(
  packagedApp: ElectronApplication,
  packagedWindow: Page,
): Promise<void> {
  if (process.platform === "darwin") {
    await expect
      .poll(() =>
        packagedApp.evaluate(({ Menu }) => {
          return Menu.getApplicationMenu()?.items.some((item) => item.label === "Help") ?? false;
        }),
      )
      .toBe(true);
    await packagedApp.evaluate(({ Menu }) => {
      const help = Menu.getApplicationMenu()?.items.find((item) => item.label === "Help");
      const about = help?.submenu?.items.find((item) => item.label === "About SlapGene");
      if (about === undefined) throw new Error("Help > About SlapGene is missing from the menu");
      about.click();
    });
    return;
  }
  const helpTrigger = packagedWindow
    .getByRole("menubar", { name: "Application menu" })
    .getByRole("menuitem", { name: "Help", exact: true });
  await helpTrigger.click();
  await packagedWindow.getByRole("menuitem", { name: "About SlapGene", exact: true }).click();
}

test.describe("packaged desktop artifact", () => {
  test("runs the packaged app and renders the app://bundle shell", async ({
    packagedApp,
    packagedWindow,
  }) => {
    const runtime = await packagedApp.evaluate(({ app }) => ({
      isPackaged: app.isPackaged,
      appPath: app.getAppPath(),
      name: app.getName(),
      version: app.getVersion(),
    }));
    expect(runtime.isPackaged).toBe(true);
    expect(isResourcesAppPayloadPath(runtime.appPath)).toBe(true);
    expect(runtime.name).toBe("SlapGene");
    expect(runtime.version).toBe("0.1.0");

    await expect(packagedWindow).toHaveTitle("SlapGene");
    expect(packagedWindow.url().startsWith("app://bundle/")).toBe(true);
    await expect(packagedWindow.getByRole("heading", { name: "Map view" })).toBeVisible();
    await expect(packagedWindow.getByRole("tab", { name: "Map" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  test("renders the same About and licence inventory from inside the artifact", async ({
    packagedApp,
    packagedWindow,
  }) => {
    await openHelpAbout(packagedApp, packagedWindow);

    await expect(packagedWindow.getByTestId("about-dialog")).toBeVisible();
    await expect(packagedWindow.getByTestId("about-version")).toHaveText("0.1.0");
    await expect(packagedWindow.getByTestId("about-build-id")).toHaveText(PACKAGED_BUILD_ID);
    await expect(packagedWindow.getByTestId("about-project-licence")).toContainText("Apache-2.0");

    await packagedWindow.getByTestId("about-tab-licences").click();
    await expect(packagedWindow.getByTestId("licences-summary")).toContainText(
      `${LICENCE_DATA.totals.packages} third-party packages`,
    );
    await expect(packagedWindow.getByTestId("licence-row")).toHaveCount(
      LICENCE_DATA.components.length,
    );
    await expect(
      packagedWindow.locator('[data-testid="licence-row"][data-verdict="needs-owner-decision"]'),
    ).toHaveCount(LICENCE_DATA.totals.needsOwnerDecision);
    await expect(
      packagedWindow.locator('[data-testid="licence-row"][data-verdict="build-time-only"]'),
    ).toHaveCount(LICENCE_DATA.totals.buildTimeOnly);
    await expect(packagedWindow.getByTestId("licences-ove-upstream-revision")).toHaveText(OVE_PIN);
    await expect(packagedWindow.getByTestId("licences-runtime")).toContainText(
      "LICENSES.chromium.html",
    );
  });

  test("runs with sandbox, context isolation and Node integration disabled", async ({
    packagedApp,
    packagedWindow,
  }) => {
    const posture = await packagedApp.evaluate(({ app, webContents }) => {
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

    expect(packagedWindow.url().startsWith("app://bundle/")).toBe(true);
  });

  test("exposes only the frozen typed preload bridge and no Node primitives", async ({
    packagedWindow,
  }) => {
    const boundary = await packagedWindow.evaluate(() => {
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

    const info = await packagedWindow.evaluate(async () => window.slapgene?.getShellInfo());
    expect(info?.buildId).toBe(PACKAGED_BUILD_ID);
    expect(info?.security).toEqual({
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      networkDenied: true,
      telemetry: false,
    });
  });

  test("never exposes the dialog test seam in a packaged build", async ({
    packagedApp,
    packagedWindow,
  }) => {
    const mainSeam = await packagedApp.evaluate(
      () =>
        (globalThis as typeof globalThis & { __slapgeneTestSeam?: unknown }).__slapgeneTestSeam !==
        undefined,
    );
    expect(mainSeam).toBe(false);
    const rendererSeam = await packagedWindow.evaluate(
      () =>
        (window as unknown as { __slapgeneTestSeam?: unknown }).__slapgeneTestSeam === undefined,
    );
    expect(rendererSeam).toBe(true);
  });

  test("blocks external network requests and serves a restrictive CSP", async ({
    packagedWindow,
    packagedApp,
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
    packagedWindow.on("request", onRequest);
    packagedWindow.on("requestfailed", onRequestFailed);
    packagedWindow.on("response", onResponse);

    const fetchOutcome = await packagedWindow.evaluate(async () => {
      try {
        await fetch("https://example.com/probe");
        return "resolved";
      } catch (error) {
        return error instanceof Error ? error.name : "unknown-error";
      }
    });
    expect(fetchOutcome).toBe("TypeError");

    const imageOutcome = await packagedWindow.evaluate(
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

    await packagedWindow.waitForTimeout(300);
    packagedWindow.off("request", onRequest);
    packagedWindow.off("requestfailed", onRequestFailed);
    packagedWindow.off("response", onResponse);

    expect(responseUrls.filter((url) => url.startsWith("http"))).toEqual([]);
    expect(
      [...requestUrls, ...failedUrls].filter((url) => url.startsWith("http")).length,
    ).toBeGreaterThan(0);

    const document = await packagedApp.evaluate(async ({ net }) => {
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
    packagedApp,
  }) => {
    const results = await packagedApp.evaluate(async ({ net }) => {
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
});
