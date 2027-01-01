import { contextBridge, ipcRenderer, webUtils } from "electron";
import type {
  BatchConvertPayload,
  BatchPlanPayload,
  ClipboardReadResponse,
  ClipboardWritePayload,
  CollectionIdPayload,
  CreateDocumentPayload,
  CreateGelDocumentPayload,
  CrisprTsvExportPayload,
  DocumentExportPayload,
  DocumentHybridizationPayload,
  DocumentIdPayload,
  DocumentSavePayload,
  DocumentOpenAnyResponse,
  DroppedFile,
  EnzymeSetExportPayload,
  FeatureExportWritePayload,
  GelFragmentExportPayload,
  HistoryExportPayload,
  HistoryExportResponse,
  HistoryPrintPayload,
  HistoryPrintResponse,
  HistoryTrimPlanPayload,
  ImportFeaturesPayload,
  NativeMenuDefinition,
  SlapGeneBridge,
  OpenRecordsPayload,
  OperationResponse,
  OsOpenRequest,
  OsOpenRequestPayload,
  PrimerExportWritePayload,
  PrimerLibraryIdPayload,
  PrimerLibraryImportPayload,
  PrimerLibraryInput,
  PrimerLibraryUpdatePayload,
  RecentIdPayload,
  RecoveryIdPayload,
  RegisterRecoveredAncestorPayload,
  ResolvedTheme,
  SaveGelDocumentPayload,
  SaveSelectedHistoryTrimPayload,
  SettingsValues,
  ThemeAppliedResponse,
  ThemeSnapshot,
  WindowCloseConfirmationPayload,
  WindowCloseConfirmationResponse,
  WindowCloseRequest,
} from "../shared/ipc";

// Sandboxed preload scripts may not use ESM imports or require local modules.
// The channel names are therefore repeated as literals; the annotations make
// the compiler reject a mismatch with the shared contract. Every other shared
// import is type-only and erased, so the built preload requires only `electron`.
const SHELL_INFO_CHANNEL: (typeof import("../shared/ipc"))["SHELL_INFO_CHANNEL"] =
  "slapgene:shell-info";

const EXTERNAL_LINK_CHANNEL: (typeof import("../shared/external-links"))["EXTERNAL_LINK_CHANNEL"] =
  "slapgene:open-external";

const DOCUMENT_CHANNELS: (typeof import("../shared/ipc"))["DOCUMENT_CHANNELS"] = Object.freeze({
  create: "slapgene:document-create",
  open: "slapgene:document-open",
  openDroppedFile: "slapgene:document-open-dropped-file",
  save: "slapgene:document-save",
  saveAs: "slapgene:document-save-as",
  export: "slapgene:document-export",
  autosave: "slapgene:document-autosave",
  recoveryList: "slapgene:recovery-list",
  recoveryRestore: "slapgene:recovery-restore",
  recoveryDiscard: "slapgene:recovery-discard",
  close: "slapgene:document-close",
  inspect: "slapgene:document-inspect",
  openRecords: "slapgene:document-open-records",
  registerRecoveredAncestor: "slapgene:document-register-recovered-ancestor",
  setHybridization: "slapgene:document-set-hybridization",
});

const OS_OPEN_CHANNELS: (typeof import("../shared/ipc"))["OS_OPEN_CHANNELS"] = Object.freeze({
  requested: "slapgene:os-open-requested",
  ready: "slapgene:os-open-ready",
  open: "slapgene:os-open-file",
});

const CRISPR_CHANNELS: (typeof import("../shared/ipc"))["CRISPR_CHANNELS"] = Object.freeze({
  exportTsv: "slapgene:crispr-export-tsv",
});

const FEATURE_CHANNELS: (typeof import("../shared/ipc"))["FEATURE_CHANNELS"] = Object.freeze({
  import: "slapgene:feature-import",
});

const FEATURE_EXPORT_CHANNELS: (typeof import("../shared/ipc"))["FEATURE_EXPORT_CHANNELS"] =
  Object.freeze({ write: "slapgene:feature-export-write" });

const PRIMER_EXPORT_CHANNELS: (typeof import("../shared/ipc"))["PRIMER_EXPORT_CHANNELS"] =
  Object.freeze({ write: "slapgene:primer-export-write" });

const GEL_CHANNELS: (typeof import("../shared/ipc"))["GEL_CHANNELS"] = Object.freeze({
  create: "slapgene:gel-create",
  save: "slapgene:gel-save",
  saveAs: "slapgene:gel-save-as",
});

const GEL_EXPORT_CHANNELS: (typeof import("../shared/ipc"))["GEL_EXPORT_CHANNELS"] = Object.freeze({
  fragments: "slapgene:gel-export-fragments",
});

const BATCH_CHANNELS: (typeof import("../shared/ipc"))["BATCH_CHANNELS"] = Object.freeze({
  plan: "slapgene:batch-plan",
  run: "slapgene:batch-run",
  planHistoryTrim: "slapgene:batch-history-trim-plan",
  saveSelectedHistoryTrim: "slapgene:batch-history-trim-save-selected",
});

const COLLECTION_CHANNELS: (typeof import("../shared/ipc"))["COLLECTION_CHANNELS"] = Object.freeze({
  list: "slapgene:collection-list",
  addCurrent: "slapgene:collection-add-current",
  remove: "slapgene:collection-remove",
  open: "slapgene:collection-open",
});

const RECENT_CHANNELS: (typeof import("../shared/ipc"))["RECENT_CHANNELS"] = Object.freeze({
  list: "slapgene:recent-list",
  open: "slapgene:recent-open",
});

const PRIMER_LIBRARY_CHANNELS: (typeof import("../shared/ipc"))["PRIMER_LIBRARY_CHANNELS"] =
  Object.freeze({
    list: "slapgene:primer-library-list",
    add: "slapgene:primer-library-add",
    update: "slapgene:primer-library-update",
    remove: "slapgene:primer-library-remove",
    importDocument: "slapgene:primer-library-import-document",
    importCsv: "slapgene:primer-library-import-csv",
    exportCsv: "slapgene:primer-library-export-csv",
  });

const SETTINGS_CHANNELS: (typeof import("../shared/ipc"))["SETTINGS_CHANNELS"] = Object.freeze({
  read: "slapgene:settings-read",
  update: "slapgene:settings-update",
});

const THEME_CHANNELS: (typeof import("../shared/ipc"))["THEME_CHANNELS"] = Object.freeze({
  changed: "slapgene:theme-changed",
  applied: "slapgene:theme-applied",
});

const WINDOW_CLOSE_CHANNELS: (typeof import("../shared/ipc"))["WINDOW_CLOSE_CHANNELS"] =
  Object.freeze({
    request: "slapgene:window-close-request",
    confirm: "slapgene:window-close-confirm",
  });

const MENU_CHANNELS: (typeof import("../shared/ipc"))["MENU_CHANNELS"] = Object.freeze({
  update: "slapgene:menu-update",
  action: "slapgene:menu-action",
});

const MENU_ACTION_LIMIT = 160;
const MENU_ACTION_PATTERN = /^[a-z][a-z0-9-]*:[A-Za-z0-9_.:-]+$/u;

function isNativeMenuAction(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MENU_ACTION_LIMIT &&
    MENU_ACTION_PATTERN.test(value)
  );
}

function isWindowCloseRequestId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 128 &&
    /^[A-Za-z0-9_-]+$/u.test(value)
  );
}

function isOsOpenRequestId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 128 &&
    /^[A-Za-z0-9_-]+$/u.test(value)
  );
}

/**
 * Validate the close confirmation locally before it crosses IPC. Only the two
 * contract fields are forwarded, so a malformed caller cannot smuggle a path
 * or any other data into Main.
 */
function parseWindowCloseConfirmation(payload: unknown): WindowCloseConfirmationPayload | null {
  if (typeof payload !== "object" || payload === null) return null;
  const keys = Object.keys(payload);
  if (keys.length !== 2 || !keys.includes("requestId") || !keys.includes("decision")) {
    return null;
  }
  const candidate = payload as { readonly requestId?: unknown; readonly decision?: unknown };
  if (!isWindowCloseRequestId(candidate.requestId)) return null;
  if (candidate.decision !== "allow" && candidate.decision !== "cancel") return null;
  return { requestId: candidate.requestId, decision: candidate.decision };
}

const THEME_STARTUP_ARGUMENT: (typeof import("../shared/ipc"))["THEME_STARTUP_ARGUMENT"] =
  "--slapgene-theme=";

/**
 * The theme main resolved before this window was created, passed through
 * `additionalArguments` so this read is synchronous: the renderer applies it
 * before React mounts and nothing light paints first. A missing or unexpected
 * argument falls back to the light default `index.html` documents.
 */
function readStartupTheme(): ResolvedTheme {
  for (const argument of process.argv) {
    if (!argument.startsWith(THEME_STARTUP_ARGUMENT)) continue;
    const value = argument.slice(THEME_STARTUP_ARGUMENT.length);
    return value === "dark" ? "dark" : "light";
  }
  return "light";
}

const TRACE_CHANNELS: (typeof import("../shared/ipc"))["TRACE_CHANNELS"] = Object.freeze({
  import: "slapgene:trace-import",
});

const ENZYME_SET_CHANNELS: (typeof import("../shared/ipc"))["ENZYME_SET_CHANNELS"] = Object.freeze({
  export: "slapgene:enzyme-set-export",
  import: "slapgene:enzyme-set-import",
});

const CLIPBOARD_CHANNELS: (typeof import("../shared/ipc"))["CLIPBOARD_CHANNELS"] = Object.freeze({
  writeText: "slapgene:clipboard-write-text",
  readText: "slapgene:clipboard-read-text",
});

const HISTORY_CHANNELS: (typeof import("../shared/ipc"))["HISTORY_CHANNELS"] = Object.freeze({
  exportText: "slapgene:history-export-text",
  print: "slapgene:history-print",
});

const LICENCE_CHANNELS: (typeof import("../shared/ipc"))["LICENCE_CHANNELS"] = Object.freeze({
  read: "slapgene:licence-data",
});

const bridge: SlapGeneBridge = Object.freeze({
  initialTheme: readStartupTheme(),
  onThemeChanged: (listener: (snapshot: ThemeSnapshot) => void): (() => void) => {
    const forward = (_event: Electron.IpcRendererEvent, snapshot: ThemeSnapshot): void => {
      listener(snapshot);
    };
    ipcRenderer.on(THEME_CHANNELS.changed, forward);
    return () => {
      ipcRenderer.removeListener(THEME_CHANNELS.changed, forward);
    };
  },
  reportThemeApplied: (theme: ResolvedTheme): Promise<ThemeAppliedResponse> =>
    ipcRenderer.invoke(THEME_CHANNELS.applied, { theme }),
  onWindowCloseRequested: (listener: (request: WindowCloseRequest) => void): (() => void) => {
    const forward = (_event: Electron.IpcRendererEvent, request: unknown): void => {
      if (typeof request !== "object" || request === null) return;
      const requestId = (request as { readonly requestId?: unknown }).requestId;
      if (!isWindowCloseRequestId(requestId)) return;
      // Forward only the correlation id; no other field can reach the page.
      listener({ requestId });
    };
    ipcRenderer.on(WINDOW_CLOSE_CHANNELS.request, forward);
    return () => {
      ipcRenderer.removeListener(WINDOW_CLOSE_CHANNELS.request, forward);
    };
  },
  confirmWindowClose: (
    payload: WindowCloseConfirmationPayload,
  ): Promise<WindowCloseConfirmationResponse> => {
    const parsed = parseWindowCloseConfirmation(payload);
    if (parsed === null) {
      return Promise.resolve({
        ok: false,
        code: "invalid-payload",
        message: "The window close confirmation must carry exactly requestId and decision",
        diagnostics: [],
      });
    }
    return ipcRenderer.invoke(WINDOW_CLOSE_CHANNELS.confirm, parsed);
  },
  getShellInfo: () => ipcRenderer.invoke(SHELL_INFO_CHANNEL),
  copyText: (payload: ClipboardWritePayload) =>
    ipcRenderer.invoke(CLIPBOARD_CHANNELS.writeText, payload),
  readClipboardText: (): Promise<ClipboardReadResponse> =>
    ipcRenderer.invoke(CLIPBOARD_CHANNELS.readText),
  exportHistoryText: (payload: HistoryExportPayload): Promise<HistoryExportResponse> =>
    ipcRenderer.invoke(HISTORY_CHANNELS.exportText, payload),
  printHistory: (payload: HistoryPrintPayload): Promise<HistoryPrintResponse> =>
    ipcRenderer.invoke(HISTORY_CHANNELS.print, payload),
  createDocument: (payload: CreateDocumentPayload) =>
    ipcRenderer.invoke(DOCUMENT_CHANNELS.create, payload),
  openDocument: () => ipcRenderer.invoke(DOCUMENT_CHANNELS.open),
  openDroppedFile: (file: DroppedFile): Promise<DocumentOpenAnyResponse> => {
    // `File.path` was removed in Electron 32. `webUtils.getPathForFile` is the
    // supported replacement and is available here, in the sandboxed preload.
    // It resolves one DOM File to its backing path; the path never crosses back
    // to the page, only the ordinary document-open response does.
    let path: string;
    try {
      path = webUtils.getPathForFile(file as unknown as File);
    } catch {
      path = "";
    }
    if (typeof path !== "string" || path.length === 0) {
      return Promise.resolve({
        ok: false,
        code: "invalid-payload",
        message: "The dropped file has no backing path on disk",
        diagnostics: [],
      });
    }
    return ipcRenderer.invoke(DOCUMENT_CHANNELS.openDroppedFile, { path });
  },
  onOsOpenRequested: (listener: (request: OsOpenRequest) => void): (() => void) => {
    const forward = (_event: Electron.IpcRendererEvent, request: unknown): void => {
      if (typeof request !== "object" || request === null) return;
      const requestId = (request as { readonly requestId?: unknown }).requestId;
      if (!isOsOpenRequestId(requestId)) return;
      // Forward only the opaque id; no path or other field can reach the page.
      listener({ requestId });
    };
    ipcRenderer.on(OS_OPEN_CHANNELS.requested, forward);
    return () => {
      ipcRenderer.removeListener(OS_OPEN_CHANNELS.requested, forward);
    };
  },
  reportOsOpenReady: (): Promise<OperationResponse> => ipcRenderer.invoke(OS_OPEN_CHANNELS.ready),
  openOsFile: (payload: OsOpenRequestPayload): Promise<DocumentOpenAnyResponse> => {
    const requestId =
      typeof payload === "object" && payload !== null ? payload.requestId : undefined;
    if (!isOsOpenRequestId(requestId)) {
      return Promise.resolve({
        ok: false,
        code: "invalid-payload",
        message: "The OS open request must carry a valid requestId",
        diagnostics: [],
      });
    }
    return ipcRenderer.invoke(OS_OPEN_CHANNELS.open, { requestId });
  },
  inspectRecords: () => ipcRenderer.invoke(DOCUMENT_CHANNELS.inspect),
  openRecords: (payload: OpenRecordsPayload) =>
    ipcRenderer.invoke(DOCUMENT_CHANNELS.openRecords, payload),
  registerRecoveredAncestor: (payload: RegisterRecoveredAncestorPayload) =>
    ipcRenderer.invoke(DOCUMENT_CHANNELS.registerRecoveredAncestor, payload),
  importFeatures: (payload: ImportFeaturesPayload) =>
    ipcRenderer.invoke(FEATURE_CHANNELS.import, payload),
  createGelDocument: (payload: CreateGelDocumentPayload) =>
    ipcRenderer.invoke(GEL_CHANNELS.create, payload),
  saveGelDocument: (payload: SaveGelDocumentPayload) =>
    ipcRenderer.invoke(GEL_CHANNELS.save, payload),
  saveGelDocumentAs: (payload: SaveGelDocumentPayload) =>
    ipcRenderer.invoke(GEL_CHANNELS.saveAs, payload),
  exportGelFragments: (payload: GelFragmentExportPayload) =>
    ipcRenderer.invoke(GEL_EXPORT_CHANNELS.fragments, payload),
  saveDocument: (payload: DocumentSavePayload) =>
    ipcRenderer.invoke(DOCUMENT_CHANNELS.save, payload),
  saveDocumentAs: (payload: DocumentSavePayload) =>
    ipcRenderer.invoke(DOCUMENT_CHANNELS.saveAs, payload),
  exportDocument: (payload: DocumentExportPayload) =>
    ipcRenderer.invoke(DOCUMENT_CHANNELS.export, payload),
  writeFeatureExport: (payload: FeatureExportWritePayload) =>
    ipcRenderer.invoke(FEATURE_EXPORT_CHANNELS.write, payload),
  writePrimerExport: (payload: PrimerExportWritePayload) =>
    ipcRenderer.invoke(PRIMER_EXPORT_CHANNELS.write, payload),
  exportCrisprTsv: (payload: CrisprTsvExportPayload) =>
    ipcRenderer.invoke(CRISPR_CHANNELS.exportTsv, payload),
  autosaveDocument: (payload: DocumentSavePayload) =>
    ipcRenderer.invoke(DOCUMENT_CHANNELS.autosave, payload),
  listRecoveryEntries: () => ipcRenderer.invoke(DOCUMENT_CHANNELS.recoveryList),
  restoreRecoveryEntry: (payload: RecoveryIdPayload) =>
    ipcRenderer.invoke(DOCUMENT_CHANNELS.recoveryRestore, payload),
  discardRecoveryEntry: (payload: RecoveryIdPayload) =>
    ipcRenderer.invoke(DOCUMENT_CHANNELS.recoveryDiscard, payload),
  closeDocument: (payload: DocumentIdPayload) =>
    ipcRenderer.invoke(DOCUMENT_CHANNELS.close, payload),
  setDocumentHybridization: (payload: DocumentHybridizationPayload) =>
    ipcRenderer.invoke(DOCUMENT_CHANNELS.setHybridization, payload),
  planBatchConversion: (payload: BatchPlanPayload) =>
    ipcRenderer.invoke(BATCH_CHANNELS.plan, payload),
  runBatchConversion: (payload: BatchConvertPayload) =>
    ipcRenderer.invoke(BATCH_CHANNELS.run, payload),
  planBatchHistoryTrim: (payload: HistoryTrimPlanPayload) =>
    ipcRenderer.invoke(BATCH_CHANNELS.planHistoryTrim, payload),
  saveSelectedBatchHistoryTrim: (payload: SaveSelectedHistoryTrimPayload) =>
    ipcRenderer.invoke(BATCH_CHANNELS.saveSelectedHistoryTrim, payload),
  listCollection: () => ipcRenderer.invoke(COLLECTION_CHANNELS.list),
  addCurrentToCollection: (payload: DocumentIdPayload) =>
    ipcRenderer.invoke(COLLECTION_CHANNELS.addCurrent, payload),
  removeFromCollection: (payload: CollectionIdPayload) =>
    ipcRenderer.invoke(COLLECTION_CHANNELS.remove, payload),
  openCollectionEntry: (payload: CollectionIdPayload) =>
    ipcRenderer.invoke(COLLECTION_CHANNELS.open, payload),
  listRecentFiles: () => ipcRenderer.invoke(RECENT_CHANNELS.list),
  openRecentFile: (payload: RecentIdPayload) => ipcRenderer.invoke(RECENT_CHANNELS.open, payload),
  listPrimerLibrary: () => ipcRenderer.invoke(PRIMER_LIBRARY_CHANNELS.list),
  addLibraryPrimer: (payload: PrimerLibraryInput) =>
    ipcRenderer.invoke(PRIMER_LIBRARY_CHANNELS.add, payload),
  updateLibraryPrimer: (payload: PrimerLibraryUpdatePayload) =>
    ipcRenderer.invoke(PRIMER_LIBRARY_CHANNELS.update, payload),
  removeLibraryPrimer: (payload: PrimerLibraryIdPayload) =>
    ipcRenderer.invoke(PRIMER_LIBRARY_CHANNELS.remove, payload),
  importPrimersFromDocument: (payload: PrimerLibraryImportPayload) =>
    ipcRenderer.invoke(PRIMER_LIBRARY_CHANNELS.importDocument, payload),
  importPrimerLibraryCsv: () => ipcRenderer.invoke(PRIMER_LIBRARY_CHANNELS.importCsv),
  exportPrimerLibraryCsv: () => ipcRenderer.invoke(PRIMER_LIBRARY_CHANNELS.exportCsv),
  importTrace: () => ipcRenderer.invoke(TRACE_CHANNELS.import),
  exportEnzymeSets: (payload: EnzymeSetExportPayload) =>
    ipcRenderer.invoke(ENZYME_SET_CHANNELS.export, payload),
  importEnzymeSets: () => ipcRenderer.invoke(ENZYME_SET_CHANNELS.import),
  readLicenceInventory: () => ipcRenderer.invoke(LICENCE_CHANNELS.read),
  openExternal: (url: string): Promise<OperationResponse> =>
    ipcRenderer.invoke(EXTERNAL_LINK_CHANNEL, { url }),
  readSettings: () => ipcRenderer.invoke(SETTINGS_CHANNELS.read),
  updateSettings: (payload: SettingsValues) =>
    ipcRenderer.invoke(SETTINGS_CHANNELS.update, payload),
  platform: process.platform,
  updateNativeMenu: (menus: readonly NativeMenuDefinition[]) =>
    ipcRenderer.invoke(MENU_CHANNELS.update, menus),
  onNativeMenuAction: (listener: (action: string) => void): (() => void) => {
    const forward = (_event: Electron.IpcRendererEvent, action: unknown): void => {
      if (!isNativeMenuAction(action)) return;
      listener(action);
    };
    ipcRenderer.on(MENU_CHANNELS.action, forward);
    return () => {
      ipcRenderer.removeListener(MENU_CHANNELS.action, forward);
    };
  },
});

contextBridge.exposeInMainWorld("slapgene", bridge);
