/**
 * Documented dialog test seam.
 *
 * A native dialog cannot be driven by Playwright. The seam is therefore a
 * main-process-only object that supplies the next open/save path to the real
 * dialog port. It exists only when all of the following hold:
 *
 * 1. `app.isPackaged === false` (the packaged artifact never creates it), and
 * 2. the dedicated `SLAPGENE_E2E_DIALOG_SEAM=1` environment variable is set.
 *
 * It is published on the main process's `globalThis` for Playwright's
 * `electronApp.evaluate`, never through IPC and never through the preload
 * bridge, so renderer code cannot reach it. When it is absent, the port falls
 * back to the real Electron dialogs.
 */
import type { BatchDirectoryPort } from "./batch-service";
import type { DocumentDialogPort } from "./document-service";
import type { HistoryPrintDialogPort, TextSaveDialogPort } from "./history-ipc";
import type { EnzymeSetDialogPort } from "./enzyme-set-service";
import type { PrimerLibraryDialogPort } from "./primer-library";
import type { TraceDialogPort } from "./trace-service";

export const DIALOG_SEAM_ENV = "SLAPGENE_E2E_DIALOG_SEAM";
export const DIALOG_SEAM_USER_DATA_ENV = "SLAPGENE_E2E_USER_DATA_DIR";

export interface DialogSeamControls {
  setNextOpenPath(path: string | null): void;
  setNextSavePath(path: string | null): void;
  setNextDirectoryPath(path: string | null): void;
  setNextCsvPath(path: string | null): void;
  clear(): void;
}

export interface DialogSeam
  extends DocumentDialogPort,
    BatchDirectoryPort,
    PrimerLibraryDialogPort,
    TraceDialogPort,
    TextSaveDialogPort,
    HistoryPrintDialogPort,
    EnzymeSetDialogPort,
    DialogSeamControls {
  /** Test-only user-data override; applied before `app.whenReady()`. */
  readonly userDataDir: string | null;
  publish(): void;
}

export interface DialogSeamInput {
  readonly isPackaged: boolean;
  readonly seamEnabled: boolean;
  readonly userDataDir: string | null;
}

export function createDialogSeam(input: DialogSeamInput): DialogSeam | null {
  if (input.isPackaged || !input.seamEnabled) return null;

  let nextOpenPath: string | null = null;
  let nextSavePath: string | null = null;
  let nextDirectoryPath: string | null = null;
  let nextCsvPath: string | null = null;

  const seam: DialogSeam = {
    userDataDir: input.userDataDir,
    pickOpenPath: async (): Promise<string | null> => {
      const chosen = nextOpenPath;
      nextOpenPath = null;
      return chosen;
    },
    // Feature import shares the open-path slot: one published path is consumed
    // by whichever open-style operation asks next.
    pickFeatureTrackPath: async (): Promise<string | null> => {
      const chosen = nextOpenPath;
      nextOpenPath = null;
      return chosen;
    },
    pickSavePath: async (): Promise<string | null> => {
      const chosen = nextSavePath;
      nextSavePath = null;
      return chosen;
    },
    // Text exports share the save-path slot so the test seam has one save
    // queue, exactly like a user sees one save dialog at a time.
    pickTextSavePath: async (): Promise<string | null> => {
      const chosen = nextSavePath;
      nextSavePath = null;
      return chosen;
    },
    // PDF export shares the one save-dialog queue with the other text exports.
    pickHistoryPdfPath: async (): Promise<string | null> => {
      const chosen = nextSavePath;
      nextSavePath = null;
      return chosen;
    },
    pickTsvSavePath: async (): Promise<string | null> => {
      const chosen = nextSavePath;
      nextSavePath = null;
      return chosen;
    },
    // The gel fragment list shares the same one-save-dialog slot.
    pickGelFragmentSavePath: async (): Promise<string | null> => {
      const chosen = nextSavePath;
      nextSavePath = null;
      return chosen;
    },
    pickDirectory: async (): Promise<string | null> => {
      const chosen = nextDirectoryPath;
      nextDirectoryPath = null;
      return chosen;
    },
    pickCsvOpenPath: async (): Promise<string | null> => {
      const chosen = nextCsvPath;
      nextCsvPath = null;
      return chosen;
    },
    // Trace import shares the open-path slot: a test publishes one next path and
    // the operation that asks next consumes it, exactly like the document open.
    pickTraceOpenPath: async (): Promise<string | null> => {
      const chosen = nextOpenPath;
      nextOpenPath = null;
      return chosen;
    },
    // Enzyme set export shares the save-path slot; import shares the open slot.
    pickEnzymeSetSavePath: async (): Promise<string | null> => {
      const chosen = nextSavePath;
      nextSavePath = null;
      return chosen;
    },
    pickEnzymeSetOpenPath: async (): Promise<string | null> => {
      const chosen = nextOpenPath;
      nextOpenPath = null;
      return chosen;
    },
    pickCsvSavePath: async (): Promise<string | null> => {
      const chosen = nextCsvPath;
      nextCsvPath = null;
      return chosen;
    },
    setNextOpenPath: (path: string | null): void => {
      nextOpenPath = path;
    },
    setNextSavePath: (path: string | null): void => {
      nextSavePath = path;
    },
    setNextDirectoryPath: (path: string | null): void => {
      nextDirectoryPath = path;
    },
    setNextCsvPath: (path: string | null): void => {
      nextCsvPath = path;
    },
    clear: (): void => {
      nextOpenPath = null;
      nextSavePath = null;
      nextDirectoryPath = null;
      nextCsvPath = null;
    },
    publish: (): void => {
      (
        globalThis as typeof globalThis & { __slapgeneTestSeam?: DialogSeamControls }
      ).__slapgeneTestSeam = Object.freeze({
        setNextOpenPath: (path: string | null): void => seam.setNextOpenPath(path),
        setNextSavePath: (path: string | null): void => seam.setNextSavePath(path),
        setNextDirectoryPath: (path: string | null): void => seam.setNextDirectoryPath(path),
        setNextCsvPath: (path: string | null): void => seam.setNextCsvPath(path),
        clear: (): void => seam.clear(),
      });
    },
  };
  return seam;
}
