import { createDocumentRepository } from "@slapgene/formats";
import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  Menu,
  nativeTheme,
  session,
  shell,
} from "electron";
import { mkdirSync } from "node:fs";
import path from "node:path";
import {
  CLIPBOARD_CHANNELS,
  CLIPBOARD_TEXT_LIMIT,
  MENU_CHANNELS,
  SHELL_INFO_CHANNEL,
  OS_OPEN_CHANNELS,
  THEME_CHANNELS,
  THEME_STARTUP_ARGUMENT,
  WINDOW_CLOSE_CHANNELS,
  clipboardReadResponse,
  documentRefusal,
  isResolvedTheme,
  resolveTheme,
  type ClipboardReadResponse,
  type ClipboardWriteResponse,
  type NativeMenuDefinition,
  type OperationResponse,
  type ResolvedTheme,
  type SettingsValues,
  type ShellInfo,
  type ThemeAppliedResponse,
  type ThemePreference,
  type ThemeSnapshot,
} from "../shared/ipc";
import { slapGeneSessionDataPath, slapGeneUserDataPath } from "./app-paths";
import { createBatchService } from "./batch-service";
import { createDialogSeam } from "./dialog-seam";
import { createElectronDialogPort } from "./dialog-port";
import { registerCrisprExportIpc } from "./crispr-export-ipc";
import { registerEnzymeSetIpc } from "./enzyme-set-ipc";
import { createEnzymeSetService } from "./enzyme-set-service";
import { registerDocumentIpc } from "./document-ipc";
import { createDocumentLibrary } from "./document-library";
import { createDocumentService, type DocumentService } from "./document-service";
import { registerExternalLinkIpc } from "./external-link-ipc";
import { registerFeatureExportIpc } from "./feature-export-ipc";
import { registerGelExportIpc } from "./gel-export-ipc";
import { registerHistoryIpc } from "./history-ipc";
import type { HistoryPrintOptions } from "./history-print";
import { registerLibraryIpc } from "./library-ipc";
import { createLicenceInventory, type LicenceInventoryPaths } from "./licence-inventory";
import { registerLicenceIpc } from "./licence-ipc";
import { buildNativeMenuTemplate, parseNativeMenus } from "./native-menu";
import { registerOsOpenIpc } from "./os-open-ipc";
import {
  OsOpenQueue,
  focusOrRestoreWindow,
  normalizeOsOpenPath,
  parseOsOpenArguments,
  type OsOpenArgumentOptions,
} from "./os-open-queue";
import { registerPrimerExportIpc } from "./primer-export-ipc";
import { createRemoteClient } from "./remote-client";
import { registerRemoteIpc } from "./remote-ipc";
import { createNodeRemoteTransport } from "./remote-transport";
import {
  createClockPort,
  createDocumentIdPort,
  createLibraryFilePort,
  createLicenceFilePort,
  createNodeBatchFilePort,
  createNodeFilePort,
  createPrimerLibraryFilePort,
  createPrimerLibraryIdPort,
  createRecoveryIndexPort,
  createSettingsFilePort,
} from "./node-ports";
import { createPrimerLibrary } from "./primer-library";
import { registerPrimerLibraryIpc } from "./primer-library-ipc";
import { APP_ENTRY_URL, registerAppProtocol, registerAppSchemePrivileges } from "./protocol";
import { createSettings, DEFAULT_SETTINGS } from "./settings";
import { registerSettingsIpc } from "./settings-ipc";
import { isTrustedIpcSender } from "./sender-policy";
import { registerTraceIpc } from "./trace-ipc";
import { createTraceImportService } from "./trace-service";
import { SECURE_WEB_PREFERENCES, createWebPreferences, shouldBlockRequest } from "./window-policy";
import {
  createDefaultWindowCloseGuard,
  registerWindowCloseIpc,
  type WindowCloseGuard,
} from "./window-close-guard";

const WINDOW_TITLE = "SlapGene";
const DEFAULT_BUILD_ID = "r1a-foundation";

app.setName("SlapGene");
if (process.platform === "win32") app.setAppUserModelId("LambdaBiolab.SlapGene");
if (process.platform === "linux") app.setDesktopName("io.github.lambda_biolab.SlapGene");
registerAppSchemePrivileges();

/**
 * The dialog seam is created before `ready` because its user-data override must
 * be applied before Electron resolves the userData path. It never exists in a
 * packaged build, regardless of environment variables.
 */
const dialogSeam = createDialogSeam({
  isPackaged: app.isPackaged,
  seamEnabled: process.env.SLAPGENE_E2E_DIALOG_SEAM === "1",
  userDataDir: process.env.SLAPGENE_E2E_USER_DATA_DIR ?? null,
});
if (dialogSeam !== null) dialogSeam.publish();
const userDataPath = dialogSeam?.userDataDir ?? slapGeneUserDataPath(app.getPath("appData"));
const sessionDataPath = slapGeneSessionDataPath(userDataPath);
mkdirSync(userDataPath, { recursive: true });
mkdirSync(sessionDataPath, { recursive: true });
app.setPath("userData", userDataPath);
app.setPath("sessionData", sessionDataPath);

let mainWindow: BrowserWindow | null = null;
/** Pending whole-window close handshake for the current main window only. */
let windowCloseGuard: WindowCloseGuard | null = null;

/** Bounded queue of OS file-open requests; Main owns every path. */
const osOpenQueue = new OsOpenQueue();
let osOpenRendererReady = false;
let osOpenRequestSequence = 0;
let focusWindowWhenReady = false;
let windowRevealed = false;
/** Set inside `whenReady`; lets an open-file event create the first window. */
let activateMainWindow: (() => void) | null = null;

function osOpenArgumentOptions(): OsOpenArgumentOptions {
  return {
    platform: process.platform,
    workingDirectory: process.cwd(),
    appPath: app.getAppPath(),
    executablePath: process.execPath,
  };
}

function nextOsOpenRequestId(): string {
  osOpenRequestSequence += 1;
  return `os_open_${String(osOpenRequestSequence)}`;
}

/** Deliver the head request once, after the renderer acknowledges readiness. */
function notifyNextOsOpen(): void {
  if (!osOpenRendererReady) return;
  const window = mainWindow;
  if (window === null || window.isDestroyed() || window.webContents.isDestroyed()) return;
  if (osOpenQueue.activeRequest() !== null) return;
  const next = osOpenQueue.startNext(nextOsOpenRequestId());
  if (next === null) return;
  window.webContents.send(OS_OPEN_CHANNELS.requested, { requestId: next.requestId });
}

function acceptOsOpenPaths(paths: readonly string[]): number {
  const added = osOpenQueue.enqueue(paths);
  if (added > 0) notifyNextOsOpen();
  return added;
}

/**
 * Whether an OS-open focus/restore may reveal the primary window. The startup
 * window stays hidden until the renderer acknowledges the theme main resolved;
 * once revealed normally, later hide/show cycles are not gated again.
 */
function windowMayBeShown(): boolean {
  if (windowRevealed) return true;
  return rendererReadyToShow && acknowledgedTheme === themeSnapshot.resolved;
}

function focusOrCreatePrimaryWindow(): void {
  const window = mainWindow;
  if (window !== null && !window.isDestroyed()) {
    if (focusOrRestoreWindow(window, windowMayBeShown())) return;
    focusWindowWhenReady = true;
    return;
  }
  focusWindowWhenReady = true;
  activateMainWindow?.();
}

/**
 * The theme the window should be showing. Main owns the OS signal: the stored
 * preference is written to `nativeTheme`, so Chromium's own surfaces (form
 * controls, scrollbars) and `prefers-color-scheme` agree with the shell, and
 * `system` is resolved here rather than guessed by a renderer.
 */
let themeSnapshot: ThemeSnapshot = { preference: "light", resolved: "light" };

/**
 * Window surfaces behind the renderer. They follow the resolved theme so a
 * resize, or a first paint slower than the frame, cannot reveal a light surface
 * under a dark shell. The values come from the frozen palette anchors.
 */
const WINDOW_LIGHT_BACKGROUND = "#f4f4f4";
const WINDOW_DARK_BACKGROUND = "#17181a";

/** The native window surface for a resolved theme. */
function windowBackground(theme: ResolvedTheme): string {
  return theme === "dark" ? WINDOW_DARK_BACKGROUND : WINDOW_LIGHT_BACKGROUND;
}

/** Resolve the stored preference against what the OS currently reports. */
function resolveThemeSnapshot(preference: ThemePreference): ThemeSnapshot {
  return { preference, resolved: resolveTheme(preference, nativeTheme.shouldUseDarkColors) };
}

function applyAppearance(preference: ThemePreference): ThemeSnapshot {
  // Reason: assigning `themeSource` emits `updated` synchronously, and that
  // handler pushes the snapshot. Writing the new preference first means the
  // event can never broadcast the previous one out of order.
  themeSnapshot = {
    preference,
    resolved: resolveTheme(preference, nativeTheme.shouldUseDarkColors),
  };
  nativeTheme.themeSource = preference;
  themeSnapshot = resolveThemeSnapshot(preference);
  return themeSnapshot;
}

/** Re-resolve after an OS appearance change; an explicit preference is unaffected. */
function refreshAppearance(): void {
  themeSnapshot = resolveThemeSnapshot(themeSnapshot.preference);
  broadcastTheme();
}

/** Push the resolved theme; the renderer applies it without a remount. */
function broadcastTheme(): void {
  if (mainWindow === null || mainWindow.isDestroyed()) return;
  // Reason: the native surface behind the renderer must follow a runtime theme
  // change too, or a resize or a paint slower than the frame reveals the other
  // theme under the page.
  mainWindow.setBackgroundColor(windowBackground(themeSnapshot.resolved));
  mainWindow.webContents.send(THEME_CHANNELS.changed, themeSnapshot);
}

/**
 * How long main waits for the renderer to acknowledge the applied theme before
 * showing the window anyway. A renderer that cannot report must not leave the
 * window permanently hidden.
 */
const THEME_ACK_TIMEOUT_MS = 500;

/** Bounded re-pushes when the renderer acknowledges a superseded theme. */
const THEME_ACK_MAX_RESENDS = 3;

/**
 * The longest main waits at startup for the native appearance reading to settle
 * before choosing the theme it passes to the renderer. Correctness does not
 * depend on this (the acknowledgement gate below covers a late settle); it keeps
 * the startup argument and the very first frame accurate too.
 */
const THEME_SETTLE_TIMEOUT_MS = 120;

let rendererReadyToShow = false;
let acknowledgedTheme: ResolvedTheme | null = null;
let themeResendCount = 0;
let showFallback: ReturnType<typeof setTimeout> | null = null;

function clearShowFallback(): void {
  if (showFallback === null) return;
  clearTimeout(showFallback);
  showFallback = null;
}

/** Show the window only once the renderer has applied the resolved theme. */
function maybeShowWindow(): void {
  const window = mainWindow;
  if (window === null || window.isDestroyed()) return;
  // Reason: the show gate only owns the first reveal. Once the window has been
  // revealed, a hidden window was hidden deliberately (an OS-open/second-
  // instance restore must be the thing that shows it), so a late or duplicate
  // startup theme acknowledgement must not bring it back.
  if (windowRevealed) return;
  if (!rendererReadyToShow || window.isVisible()) return;
  if (acknowledgedTheme !== themeSnapshot.resolved) return;
  clearShowFallback();
  window.show();
  windowRevealed = true;
  if (focusWindowWhenReady) {
    focusWindowWhenReady = false;
    window.focus();
  }
}

/**
 * Record the theme the renderer actually applied. A mismatch means the renderer
 * applied a value main has already superseded (the native reading settled after
 * the push), so push the current value again and wait for the next
 * acknowledgement. The resend is bounded; the show fallback covers the rest.
 */
function recordAcknowledgedTheme(theme: ResolvedTheme): void {
  acknowledgedTheme = theme;
  if (theme === themeSnapshot.resolved) {
    maybeShowWindow();
    return;
  }
  if (themeResendCount >= THEME_ACK_MAX_RESENDS) return;
  themeResendCount += 1;
  broadcastTheme();
}

function startShowFallback(window: BrowserWindow): void {
  clearShowFallback();
  showFallback = setTimeout(() => {
    showFallback = null;
    if (window.isDestroyed() || window.isVisible()) return;
    // Nothing renderer- or filesystem-specific is logged: no path and no payload.
    console.warn("slapgene: the renderer did not acknowledge the applied theme");
    window.show();
    windowRevealed = true;
    if (focusWindowWhenReady) {
      focusWindowWhenReady = false;
      window.focus();
    }
  }, THEME_ACK_TIMEOUT_MS);
}

/**
 * Wait, bounded, for the native appearance reading to stop changing. Electron
 * starts from Chromium's light default and only then reads the toolkit theme, so
 * the first `shouldUseDarkColors` on a dark desktop is a pre-settle `false`.
 * The `updated` event is that settle signal; the timeout keeps a platform that
 * never emits it from delaying the window.
 */
async function waitForNativeAppearance(): Promise<void> {
  if (nativeTheme.shouldUseDarkColors) return;
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      nativeTheme.removeListener("updated", finish);
      resolve();
    };
    const timer = setTimeout(finish, THEME_SETTLE_TIMEOUT_MS);
    nativeTheme.once("updated", finish);
  });
}

/**
 * The theme the window is created with. An explicit preference is exact at once;
 * `system` gets the bounded settle so the startup argument matches the desktop.
 */
async function resolveStartupAppearance(preference: ThemePreference): Promise<ThemeSnapshot> {
  applyAppearance(preference);
  if (preference === "system") await waitForNativeAppearance();
  themeSnapshot = resolveThemeSnapshot(preference);
  return themeSnapshot;
}

function buildShellInfo(): ShellInfo {
  return {
    name: "SlapGene",
    version: app.getVersion(),
    buildId: process.env.SLAPGENE_BUILD_ID ?? DEFAULT_BUILD_ID,
    platform: process.platform,
    runtime: {
      electron: process.versions.electron ?? "unknown",
      chrome: process.versions.chrome ?? "unknown",
      node: process.versions.node ?? "unknown",
    },
    security: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      networkDenied: true,
      telemetry: false,
    },
  };
}

/**
 * Every IPC handler validates the sender frame, origin, main-frame status and
 * the owning `webContents` before returning data.
 */
function isTrustedSender(event: Electron.IpcMainInvokeEvent): boolean {
  if (mainWindow === null || event.sender !== mainWindow.webContents) return false;
  const frame = event.senderFrame;
  if (frame === null) return false;
  return isTrustedIpcSender({
    senderIsMainWindow: true,
    frameIsTop: frame.parent === null,
    frameUrl: frame.url,
  });
}

/** Longest text the clipboard write accepts, in code units. */
const CLIPBOARD_WRITE_LIMIT = CLIPBOARD_TEXT_LIMIT;

/**
 * History printing uses its own in-memory session and a hidden, script-disabled
 * window. Renderer HTML is untrusted data: JavaScript is off, there is no
 * preload, navigation and new windows are denied, and every network request is
 * cancelled by the session filter.
 */
let historyPrintSessionInstance: Electron.Session | null = null;

function historyPrintSession(): Electron.Session {
  if (historyPrintSessionInstance !== null) return historyPrintSessionInstance;
  const printSession = session.fromPartition("slapgene-history-print", { cache: false });
  printSession.setPermissionRequestHandler((_contents, _permission, callback) => {
    callback(false);
  });
  printSession.setPermissionCheckHandler(() => false);
  printSession.setDevicePermissionHandler(() => false);
  printSession.setSpellCheckerEnabled(false);
  printSession.on("will-download", (event) => {
    event.preventDefault();
  });
  printSession.webRequest.onBeforeRequest({ urls: ["*://*/*"] }, (_details, callback) => {
    callback({ cancel: true });
  });
  historyPrintSessionInstance = printSession;
  return printSession;
}

function historyPrintWebPreferences(): Electron.WebPreferences {
  return {
    ...SECURE_WEB_PREFERENCES,
    javascript: false,
    disableDialogs: true,
    session: historyPrintSession(),
  };
}

function hardenHistoryPrintContents(contents: Electron.WebContents): void {
  contents.on("will-navigate", (event) => {
    event.preventDefault();
  });
  contents.on("will-redirect", (event) => {
    event.preventDefault();
  });
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-attach-webview", (event) => {
    event.preventDefault();
  });
}

async function withHistoryPrintContents<T>(
  html: string,
  task: (contents: Electron.WebContents) => Promise<T>,
): Promise<T> {
  const printWindow = new BrowserWindow({
    show: false,
    width: 100,
    height: 100,
    webPreferences: historyPrintWebPreferences(),
  });
  hardenHistoryPrintContents(printWindow.webContents);
  try {
    await printWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    return await task(printWindow.webContents);
  } finally {
    if (!printWindow.isDestroyed()) printWindow.destroy();
  }
}

function createHistoryPrintRenderer(): HistoryPrintOptions["renderer"] {
  return {
    async printHtml(html: string): Promise<"printed" | "cancelled"> {
      return withHistoryPrintContents(html, (contents) => {
        return new Promise<"printed" | "cancelled">((resolve, reject) => {
          try {
            contents.print({ silent: false, printBackground: true }, (success, failureReason) => {
              if (success) {
                resolve("printed");
                return;
              }
              if (/cancel/iu.test(failureReason ?? "")) {
                resolve("cancelled");
                return;
              }
              reject(new Error("History printing failed"));
            });
          } catch (error) {
            reject(error instanceof Error ? error : new Error("History printing failed"));
          }
        });
      });
    },
    async renderPdf(html: string): Promise<Uint8Array> {
      return withHistoryPrintContents(html, async (contents) => {
        const bytes = await contents.printToPDF({ printBackground: true });
        return new Uint8Array(bytes);
      });
    },
  };
}

/** Rebuild the application menu from the validated renderer command tree. */
function applyNativeMenu(menus: readonly NativeMenuDefinition[]): void {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      buildNativeMenuTemplate(process.platform, menus, (action) => {
        const window = mainWindow;
        if (window === null || window.isDestroyed() || window.webContents.isDestroyed()) return;
        window.webContents.send(MENU_CHANNELS.action, action);
      }),
    ),
  );
}

/**
 * The macOS native menu mirror. The renderer owns the menu model, so it sends
 * the current tree whenever capabilities change; Main validates and rebuilds
 * the native menu. Selection travels back by action id over the same pair of
 * trusted, path-free channels.
 */
function registerNativeMenuHandlers(): void {
  ipcMain.handle(MENU_CHANNELS.update, (event, payload: unknown): OperationResponse => {
    if (!isTrustedSender(event)) {
      return documentRefusal(
        "untrusted-sender",
        "The native menu did not come from the application window",
      );
    }
    if (process.platform !== "darwin") return { ok: true };
    const menus = parseNativeMenus(payload);
    if (menus === null) {
      return documentRefusal("invalid-payload", "The native menu payload is invalid");
    }
    applyNativeMenu(menus);
    return { ok: true };
  });
}

function registerShellIpc(): void {
  ipcMain.handle(SHELL_INFO_CHANNEL, (event): ShellInfo => {
    if (!isTrustedSender(event)) throw new Error("slapgene: untrusted IPC sender");
    return buildShellInfo();
  });
  ipcMain.handle(
    CLIPBOARD_CHANNELS.writeText,
    async (event, payload: unknown): Promise<ClipboardWriteResponse> => {
      if (!isTrustedSender(event)) throw new Error("slapgene: untrusted IPC sender");
      const text =
        typeof payload === "object" && payload !== null && "text" in payload
          ? payload.text
          : undefined;
      if (typeof text !== "string" || text.length === 0 || text.length > CLIPBOARD_WRITE_LIMIT) {
        return {
          ok: false,
          code: "clipboard.invalid-text",
          message: `Clipboard text must be a non-empty string of at most ${String(CLIPBOARD_WRITE_LIMIT)} characters`,
        };
      }
      try {
        await clipboard.writeText(text);
      } catch {
        return {
          ok: false,
          code: "clipboard.failed",
          message: "The system clipboard refused the write",
        };
      }
      return { ok: true };
    },
  );
  ipcMain.handle(CLIPBOARD_CHANNELS.readText, async (event): Promise<ClipboardReadResponse> => {
    if (!isTrustedSender(event)) throw new Error("slapgene: untrusted IPC sender");
    try {
      const text = await clipboard.readText();
      return clipboardReadResponse(typeof text === "string" ? text : String(text));
    } catch {
      return {
        ok: false,
        code: "clipboard.failed",
        message: "The system clipboard refused the read",
      };
    }
  });
}

/**
 * The licence inventory ships beside the application payload, not inside it:
 * the generated notices document names the legacy Qt/Python packages, and
 * `verify-package.mjs` rejects those tokens in `resources/app`. Packaged builds
 * read the copies `package.mjs` stages under `resources/licences`; a checkout
 * reads the same committed files. Only text crosses IPC.
 */
function licenceInventoryPaths(): LicenceInventoryPaths {
  if (app.isPackaged) {
    const root = path.join(process.resourcesPath, "licences");
    return {
      notices: path.join(root, "third-party-notices.md"),
      projectLicence: path.join(root, "LICENSE"),
      npm: path.join(root, "sbom-npm.cdx.json"),
      ove: path.join(root, "sbom-ove.cdx.json"),
    };
  }
  const repoRoot = path.resolve(app.getAppPath(), "../..");
  return {
    projectLicence: path.join(repoRoot, "LICENSE"),
    npm: path.join(repoRoot, "docs/sbom-npm.cdx.json"),
    ove: path.join(repoRoot, "docs/sbom-ove.cdx.json"),
    notices: path.join(repoRoot, "THIRD-PARTY-NOTICES.md"),
  };
}

function registerLicenceHandlers(): void {
  const handle = (
    channel: string,
    listener: (event: unknown, payload: unknown) => unknown,
  ): void => {
    ipcMain.handle(channel, (event, ...args) => listener(event, args[0]));
  };
  registerLicenceIpc({
    handle,
    isTrustedSender: (event) => isTrustedSender(event as Electron.IpcMainInvokeEvent),
    service: createLicenceInventory({
      paths: licenceInventoryPaths(),
      files: createLicenceFilePort(),
    }),
  });
}

function registerExternalLinkHandlers(): void {
  registerExternalLinkIpc({
    handle: (channel, listener) => {
      ipcMain.handle(channel, (event, ...args) => listener(event, args[0]));
    },
    isTrustedSender: (event) => isTrustedSender(event as Electron.IpcMainInvokeEvent),
    openExternal: async (url) => {
      await shell.openExternal(url);
    },
  });
}

function registerDocumentHandlers(): DocumentService {
  const ids = createDocumentIdPort();
  const clock = createClockPort();
  const userDataDirectory = app.getPath("userData");
  const dialogs = dialogSeam ?? createElectronDialogPort(() => mainWindow);
  const files = createNodeFilePort();

  let documentService: DocumentService | null = null;
  const library = createDocumentLibrary({
    files: createLibraryFilePort(userDataDirectory),
    documents: {
      info: (documentId) => documentService?.sessionInfo(documentId) ?? null,
      openPath: async (targetPath) =>
        documentService === null
          ? documentRefusal("internal-error", "The document service is not ready")
          : documentService.openPath(targetPath),
    },
    ids: {
      collectionId: () => ids.collectionId(),
      recentId: () => ids.recentId(),
    },
    clock,
  });

  documentService = createDocumentService({
    files,
    dialogs,
    clock,
    userData: createRecoveryIndexPort(userDataDirectory),
    ids,
    createRepository: createDocumentRepository,
    onOpened: (session) => {
      library.recordRecent(session);
    },
  });

  const primerLibrary = createPrimerLibrary({
    files: createPrimerLibraryFilePort(userDataDirectory),
    documents: {
      info: (documentId) => documentService?.sessionInfo(documentId) ?? null,
    },
    dialogs,
    ids: createPrimerLibraryIdPort(),
    clock,
  });

  const service = documentService;
  const batch = createBatchService({
    files: createNodeBatchFilePort(),
    dialogs,
    clock,
    ids: {
      batchId: () => ids.documentToken(),
      writeToken: () => ids.writeToken(),
      documentId: () => `batch_${ids.writeToken()}`,
    },
    createRepository: createDocumentRepository,
    isTargetOpen: (targetPath) => service.isTargetOpen(targetPath),
  });
  const trace = createTraceImportService({ files, dialogs });
  const enzymeSets = createEnzymeSetService({ dialogs });

  const handle = (
    channel: string,
    listener: (event: unknown, payload: unknown) => unknown,
  ): void => {
    ipcMain.handle(channel, (event, ...args) => listener(event, args[0]));
  };
  const isTrusted = (event: unknown): boolean =>
    isTrustedSender(event as Electron.IpcMainInvokeEvent);

  registerDocumentIpc({
    handle,
    isTrustedSender: isTrusted,
    service,
  });
  registerFeatureExportIpc({
    handle,
    isTrustedSender: isTrusted,
    dialogs,
    files,
  });
  registerPrimerExportIpc({
    handle,
    isTrustedSender: isTrusted,
    dialogs,
    files,
  });
  registerCrisprExportIpc({
    handle,
    isTrustedSender: isTrusted,
    dialogs,
    files,
  });
  registerGelExportIpc({
    handle,
    isTrustedSender: isTrusted,
    dialogs,
    files,
  });
  registerHistoryIpc({
    handle,
    isTrustedSender: isTrusted,
    dialogs,
    files,
    sourceBinding: (documentId) => service.sourceBinding(documentId),
    print: {
      renderer: createHistoryPrintRenderer(),
      dialogs: {
        pickHistoryPdfPath: (suggestedName) => dialogs.pickHistoryPdfPath(suggestedName),
      },
      files,
      sourceBinding: (documentId) => service.sourceBinding(documentId),
    },
  });
  registerLibraryIpc({
    handle,
    isTrustedSender: isTrusted,
    batch,
    library,
  });

  // Opt-in remote integrations. Creating the client and the transport opens no
  // socket; a request is possible only through the explicit channel below.
  const remote = createRemoteClient({
    transport: createNodeRemoteTransport(),
    ids: { documentId: () => `remote_${ids.documentToken()}` },
  });
  registerRemoteIpc({ handle, isTrustedSender: isTrusted, client: remote });
  registerPrimerLibraryIpc({
    handle,
    isTrustedSender: isTrusted,
    library: primerLibrary,
  });
  registerTraceIpc({
    handle,
    isTrustedSender: isTrusted,
    service: trace,
  });
  registerEnzymeSetIpc({
    handle,
    isTrustedSender: isTrusted,
    service: enzymeSets,
  });
  return service;
}

function registerSettingsHandlers(
  settings: ReturnType<typeof createSettings>,
  onUpdated: (values: SettingsValues) => void,
): void {
  const handle = (
    channel: string,
    listener: (event: unknown, payload: unknown) => unknown,
  ): void => {
    ipcMain.handle(channel, (event, ...args) => listener(event, args[0]));
  };
  registerSettingsIpc({
    handle,
    isTrustedSender: (event) => isTrustedSender(event as Electron.IpcMainInvokeEvent),
    settings,
    onUpdated,
  });
}

/**
 * The renderer's applied-theme acknowledgement, behind the same trusted-sender
 * policy as every other channel. The payload is one of two literals, so a forged
 * report can only ever repeat a theme the renderer may show.
 */
function registerThemeIpc(): void {
  ipcMain.handle(THEME_CHANNELS.applied, (event, payload: unknown): ThemeAppliedResponse => {
    if (!isTrustedSender(event)) {
      return documentRefusal(
        "untrusted-sender",
        "The request did not come from the application window",
      );
    }
    const theme =
      typeof payload === "object" && payload !== null && "theme" in payload
        ? payload.theme
        : undefined;
    if (!isResolvedTheme(theme)) {
      return documentRefusal("invalid-payload", "The applied theme must be light or dark");
    }
    recordAcknowledgedTheme(theme);
    return { ok: true };
  });
}

/**
 * The whole-window close confirmation uses the same trusted-sender policy and
 * resolves only the current main window's pending request.
 */
function registerWindowCloseHandlers(): void {
  registerWindowCloseIpc({
    handle: (channel, listener) => {
      ipcMain.handle(channel, (event, ...args) => listener(event, args[0]));
    },
    isTrustedSender: (event) => isTrustedSender(event as Electron.IpcMainInvokeEvent),
    guard: () => windowCloseGuard,
  });
}

function hardenSession(): void {
  const defaultSession = session.defaultSession;

  defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
  defaultSession.setPermissionCheckHandler(() => false);
  defaultSession.setDevicePermissionHandler(() => false);
  defaultSession.setSpellCheckerEnabled(false);

  defaultSession.on("will-download", (event) => {
    event.preventDefault();
  });

  // `*://*/*` covers http, https, ws and wss. Custom `app:` assets are served by
  // the protocol handler; any other scheme is blocked by CSP and navigation
  // denial below, and never reaches this filter.
  defaultSession.webRequest.onBeforeRequest({ urls: ["*://*/*"] }, (details, callback) => {
    callback({ cancel: shouldBlockRequest(details.url) });
  });
}

function hardenWebContents(contents: Electron.WebContents): void {
  contents.on("will-navigate", (event) => {
    event.preventDefault();
  });
  contents.on("will-redirect", (event) => {
    event.preventDefault();
  });
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-attach-webview", (event) => {
    event.preventDefault();
  });
}

function createMainWindow(openFilesFullScreen: boolean, theme: ResolvedTheme): BrowserWindow {
  // A new window starts unacknowledged: it stays hidden until the renderer
  // reports the theme it applied for this window. Any in-flight OS-open token
  // belonged to the previous renderer and is re-issued after the new ready ack.
  rendererReadyToShow = false;
  windowRevealed = false;
  osOpenRendererReady = false;
  osOpenQueue.cancelActive();
  acknowledgedTheme = null;
  themeResendCount = 0;

  const window = new BrowserWindow({
    icon: path.join(__dirname, "..", "renderer", "icon.png"),
    width: 1280,
    height: 800,
    // Reason: width/height are the renderer viewport contract. Keep the same
    // usable document area after adding the native operating-system menu.
    useContentSize: true,
    minWidth: 960,
    minHeight: 640,
    fullscreen: openFilesFullScreen,
    show: false,
    title: WINDOW_TITLE,
    backgroundColor: windowBackground(theme),
    autoHideMenuBar: false,
    webPreferences: {
      ...createWebPreferences(path.join(__dirname, "..", "preload", "preload.cjs")),
      // Reason: the preload reads this synchronously, so `src/main.tsx` can
      // apply the theme before React mounts and no light frame is shown.
      additionalArguments: [`${THEME_STARTUP_ARGUMENT}${theme}`],
    },
  });

  // One guard per main window: its pending request is bound only to this
  // BrowserWindow and its trusted sender confirms through the shared IPC.
  const closeGuard = createDefaultWindowCloseGuard({
    sendRequest: (request) => {
      if (window.isDestroyed() || window.webContents.isDestroyed()) return;
      window.webContents.send(WINDOW_CLOSE_CHANNELS.request, request);
    },
    closeWindow: () => {
      if (window.isDestroyed()) return;
      window.close();
    },
  });
  windowCloseGuard = closeGuard;
  window.on("close", closeGuard.onCloseAttempt);

  window.webContents.on("did-finish-load", () => {
    // Reason: `nativeTheme` can settle after `whenReady` (observed on Linux,
    // where `shouldUseDarkColors` flips once Chromium reads the toolkit theme),
    // so the value behind the startup argument may predate the real OS reading.
    // Re-resolve and push while the window is still hidden.
    refreshAppearance();
  });

  window.once("ready-to-show", () => {
    // A last re-resolve while the window is hidden, then the acknowledgement
    // gate: the first visible frame carries the theme the renderer reported, so
    // a late native settle cannot reveal a light surface.
    refreshAppearance();
    rendererReadyToShow = true;
    startShowFallback(window);
    maybeShowWindow();
  });

  window.on("closed", () => {
    closeGuard.dispose();
    if (windowCloseGuard === closeGuard) windowCloseGuard = null;
    clearShowFallback();
    osOpenRendererReady = false;
    osOpenQueue.cancelActive();
    mainWindow = null;
  });

  // Assigned before the navigation starts so the renderer's startup
  // acknowledgement is already attributable to this window when it arrives.
  mainWindow = window;
  void window.loadURL(APP_ENTRY_URL);
  return window;
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  // A second process hands its argv to the primary through `second-instance`.
  app.quit();
} else {
  // Register before readiness: macOS can emit `open-file` before `whenReady`.
  app.on("open-file", (event, filePath) => {
    event.preventDefault();
    const normalized = normalizeOsOpenPath(filePath, osOpenArgumentOptions());
    if (normalized !== null) acceptOsOpenPaths([normalized]);
    focusOrCreatePrimaryWindow();
  });

  app.on("second-instance", (_event, argv, workingDirectory) => {
    const paths = parseOsOpenArguments(argv, {
      ...osOpenArgumentOptions(),
      workingDirectory,
    });
    acceptOsOpenPaths(paths);
    focusOrCreatePrimaryWindow();
  });

  // Initial-launch file arguments are queued before the renderer exists and
  // drained after its ready acknowledgement.
  acceptOsOpenPaths(parseOsOpenArguments(process.argv, osOpenArgumentOptions()));

  void app.whenReady().then(async () => {
    applyNativeMenu([]);
    hardenSession();
    registerAppProtocol(path.join(app.getAppPath(), "dist", "renderer"));
    registerShellIpc();
    registerNativeMenuHandlers();
    registerThemeIpc();
    registerWindowCloseHandlers();
    registerLicenceHandlers();
    registerExternalLinkHandlers();
    const documentService = registerDocumentHandlers();
    registerOsOpenIpc({
      handle: (channel, listener) => {
        ipcMain.handle(channel, (event, ...args) => listener(event, args[0]));
      },
      isTrustedSender: (event) => isTrustedSender(event as Electron.IpcMainInvokeEvent),
      reportReady: () => {
        osOpenRendererReady = true;
        notifyNextOsOpen();
      },
      openRequest: async (requestId) => {
        const targetPath = osOpenQueue.pathForRequest(requestId);
        if (targetPath === null) {
          return documentRefusal("invalid-payload", "The OS open request is no longer pending");
        }
        try {
          return await documentService.openOsPath(targetPath);
        } catch (error) {
          console.error("slapgene: OS open failed", error);
          return documentRefusal("internal-error", "The document operation failed");
        } finally {
          osOpenQueue.complete(requestId);
          notifyNextOsOpen();
        }
      },
    });

    const settingsService = createSettings({
      files: createSettingsFilePort(app.getPath("userData")),
    });
    registerSettingsHandlers(settingsService, (values) => {
      applyAppearance(values.display.appearance);
      broadcastTheme();
    });
    // A corrupt settings file is a refusal for the dialog, but the window still
    // opens with defaults; the file is never overwritten by that fallback.
    const currentSettings = (): SettingsValues => {
      const current = settingsService.read();
      return current.ok ? current.settings : DEFAULT_SETTINGS;
    };
    const fullScreenDefault = (): boolean => currentSettings().general.openFilesFullScreen;

    // Applied before the window exists so Chromium picks the right appearance for
    // its own surfaces and the first paint is already themed. `system` gets a
    // bounded settle so the theme passed to the renderer is the desktop's real
    // reading rather than Chromium's pre-settle default.
    const startupTheme = await resolveStartupAppearance(currentSettings().display.appearance);
    nativeTheme.on("updated", () => {
      refreshAppearance();
    });

    app.on("web-contents-created", (_event, contents) => {
      hardenWebContents(contents);
    });

    app.on("certificate-error", (event) => {
      event.preventDefault();
    });
    app.on("select-client-certificate", (event) => {
      event.preventDefault();
    });

    mainWindow = createMainWindow(fullScreenDefault(), startupTheme.resolved);

    const createWindowForActivate = (): void => {
      if (BrowserWindow.getAllWindows().length !== 0) return;
      const theme = applyAppearance(currentSettings().display.appearance);
      mainWindow = createMainWindow(fullScreenDefault(), theme.resolved);
    };
    activateMainWindow = createWindowForActivate;

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindowForActivate();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
