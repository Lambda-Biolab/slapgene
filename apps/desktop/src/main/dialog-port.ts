/**
 * Electron dialog adapter for the document service. The real dialogs are used
 * unless the main-only test seam is active (see `dialog-seam.ts`).
 *
 * Document filter lists come from the shared format catalogue; no document
 * dialog repeats an extension table. The tabular feature export is not a
 * document format, so its text extensions are declared here.
 */
import { extname } from "node:path";

import { dialog, type BrowserWindow } from "electron";

import type { BatchDirectoryPort } from "./batch-service";
import type { DocumentDialogPort } from "./document-service";
import type { HistoryPrintDialogPort, TextSaveDialogPort } from "./history-ipc";
import type { EnzymeSetDialogPort } from "./enzyme-set-service";
import type { PrimerLibraryDialogPort } from "./primer-library";
import type { TraceDialogPort } from "./trace-service";
import {
  EXPORT_FORMATS,
  FORMAT_CATALOGUE,
  formatExtensions,
  IMPORT_FORMATS,
} from "../shared/format-catalogue";

function withoutDot(extension: string): string {
  return extension.startsWith(".") ? extension.slice(1) : extension;
}

function combinedExtensions(formatIds: readonly (typeof IMPORT_FORMATS)[number][]): string[] {
  return [...new Set(formatIds.flatMap((formatId) => formatExtensions(formatId).map(withoutDot)))];
}

const OPEN_FILTERS: Electron.FileFilter[] = [
  { name: "Genes and projects", extensions: combinedExtensions(IMPORT_FORMATS) },
  ...FORMAT_CATALOGUE.filter((entry) => entry.importable).map((entry) => ({
    name: entry.label,
    extensions: entry.extensions.map(withoutDot),
  })),
];

const SAVE_FILTERS: Electron.FileFilter[] = [
  // Save targets are the writable formats only: plain text is importable but has
  // no writer, so offering `.txt` here would invite a save that is refused.
  { name: "SlapGene sequence files", extensions: combinedExtensions(EXPORT_FORMATS) },
  ...FORMAT_CATALOGUE.filter((entry) => entry.exportable).map((entry) => ({
    name: entry.label,
    extensions: entry.extensions.map(withoutDot),
  })),
];

const PRIMER_CSV_FILTER: Electron.FileFilter = {
  name: "Primer CSV",
  extensions: ["csv"],
};

/** CRISPR guide-table export; the file is tab-separated text. */
const TSV_FILTER: Electron.FileFilter = {
  name: "Tab-separated values",
  extensions: ["tsv"],
};

/** Sanger trace import: the two decoders the science reader supports. */
const TRACE_FILTER: Electron.FileFilter = {
  name: "Sanger traces (.ab1, .scf)",
  extensions: ["ab1", "scf"],
};

/** One enzyme set file is tab-separated text with a `.txt` suffix. */
const ENZYME_SET_FILTER: Electron.FileFilter = {
  name: "Enzyme set files (.txt)",
  extensions: ["txt"],
};

/** Annotation tracks for Features ▸ Import Features…. */
const FEATURE_TRACK_FILTER: Electron.FileFilter = {
  name: "Feature tracks (.gff3, .gff, .bed)",
  extensions: ["gff3", "gff", "bed"],
};

/**
 * Tabular text exports are not document formats. Feature export offers tab or
 * comma and the suggested name carries the matching extension; a primer order
 * is always tab-delimited. The save sheet must accept the extension instead of
 * the gene-file filters.
 */
const TAB_DELIMITED_FILTER: Electron.FileFilter = {
  name: "Tab-delimited values",
  extensions: ["txt"],
};
const FEATURE_EXPORT_COMMA_FILTER: Electron.FileFilter = {
  name: "Comma-separated values",
  extensions: ["csv"],
};

function featureExportSaveFilters(suggestedName: string): Electron.FileFilter[] | null {
  const extension = extname(suggestedName).toLowerCase();
  if (extension === ".csv") {
    return [FEATURE_EXPORT_COMMA_FILTER, TAB_DELIMITED_FILTER];
  }
  if (extension === ".txt") {
    return [TAB_DELIMITED_FILTER, FEATURE_EXPORT_COMMA_FILTER];
  }
  return null;
}

export function createElectronDialogPort(
  getWindow: () => BrowserWindow | null,
): DocumentDialogPort &
  BatchDirectoryPort &
  PrimerLibraryDialogPort &
  TraceDialogPort &
  TextSaveDialogPort &
  HistoryPrintDialogPort &
  EnzymeSetDialogPort {
  return {
    async pickOpenPath(): Promise<string | null> {
      const window = getWindow();
      const options: Electron.OpenDialogOptions = {
        title: "Open SlapGene File",
        properties: ["openFile"],
        filters: OPEN_FILTERS,
      };
      const result =
        window === null
          ? await dialog.showOpenDialog(options)
          : await dialog.showOpenDialog(window, options);
      if (result.canceled) return null;
      return result.filePaths[0] ?? null;
    },

    async pickFeatureTrackPath(): Promise<string | null> {
      const window = getWindow();
      const options: Electron.OpenDialogOptions = {
        title: "Import Features",
        properties: ["openFile"],
        filters: [FEATURE_TRACK_FILTER],
      };
      const result =
        window === null
          ? await dialog.showOpenDialog(options)
          : await dialog.showOpenDialog(window, options);
      if (result.canceled) return null;
      return result.filePaths[0] ?? null;
    },

    async pickSavePath(suggestedName: string, purpose?: "primer-export"): Promise<string | null> {
      const window = getWindow();
      // A primer order is tab-delimited only; the feature export keeps both
      // filters because its model can write either delimiter.
      const tabularFilters =
        purpose === "primer-export"
          ? [TAB_DELIMITED_FILTER]
          : featureExportSaveFilters(suggestedName);
      const options: Electron.SaveDialogOptions = {
        title:
          purpose === "primer-export"
            ? "Export Primer Data"
            : tabularFilters === null
              ? "Save SlapGene File"
              : "Export Feature Data",
        defaultPath: suggestedName,
        filters: tabularFilters ?? SAVE_FILTERS,
      };
      const result =
        window === null
          ? await dialog.showSaveDialog(options)
          : await dialog.showSaveDialog(window, options);
      if (result.canceled) return null;
      return result.filePath ?? null;
    },

    async pickTextSavePath(suggestedName: string): Promise<string | null> {
      const window = getWindow();
      const options: Electron.SaveDialogOptions = {
        title: "Export History",
        defaultPath: suggestedName,
        filters: [{ name: "Text", extensions: ["txt"] }],
      };
      const result =
        window === null
          ? await dialog.showSaveDialog(options)
          : await dialog.showSaveDialog(window, options);
      if (result.canceled) return null;
      return result.filePath ?? null;
    },

    async pickHistoryPdfPath(suggestedName: string): Promise<string | null> {
      const window = getWindow();
      const options: Electron.SaveDialogOptions = {
        title: "Export History as PDF",
        defaultPath: suggestedName,
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      };
      const result =
        window === null
          ? await dialog.showSaveDialog(options)
          : await dialog.showSaveDialog(window, options);
      if (result.canceled) return null;
      return result.filePath ?? null;
    },

    async pickTsvSavePath(suggestedName: string): Promise<string | null> {
      const window = getWindow();
      const options: Electron.SaveDialogOptions = {
        title: "Export CRISPR Guides",
        defaultPath: suggestedName,
        filters: [TSV_FILTER],
      };
      const result =
        window === null
          ? await dialog.showSaveDialog(options)
          : await dialog.showSaveDialog(window, options);
      if (result.canceled) return null;
      return result.filePath ?? null;
    },

    async pickGelFragmentSavePath(suggestedName: string): Promise<string | null> {
      const window = getWindow();
      const options: Electron.SaveDialogOptions = {
        title: "Export Fragment List",
        defaultPath: suggestedName,
        filters: [TSV_FILTER],
      };
      const result =
        window === null
          ? await dialog.showSaveDialog(options)
          : await dialog.showSaveDialog(window, options);
      if (result.canceled) return null;
      return result.filePath ?? null;
    },

    async pickCsvOpenPath(): Promise<string | null> {
      const window = getWindow();
      const options: Electron.OpenDialogOptions = {
        title: "Import Primer CSV",
        properties: ["openFile"],
        filters: [PRIMER_CSV_FILTER],
      };
      const result =
        window === null
          ? await dialog.showOpenDialog(options)
          : await dialog.showOpenDialog(window, options);
      if (result.canceled) return null;
      return result.filePaths[0] ?? null;
    },

    async pickCsvSavePath(suggestedName: string): Promise<string | null> {
      const window = getWindow();
      const options: Electron.SaveDialogOptions = {
        title: "Export Primer CSV",
        defaultPath: suggestedName,
        filters: [PRIMER_CSV_FILTER],
      };
      const result =
        window === null
          ? await dialog.showSaveDialog(options)
          : await dialog.showSaveDialog(window, options);
      if (result.canceled) return null;
      return result.filePath ?? null;
    },

    async pickDirectory(): Promise<string | null> {
      const window = getWindow();
      const options: Electron.OpenDialogOptions = {
        title: "Choose Folder to Convert",
        properties: ["openDirectory"],
      };
      const result =
        window === null
          ? await dialog.showOpenDialog(options)
          : await dialog.showOpenDialog(window, options);
      if (result.canceled) return null;
      return result.filePaths[0] ?? null;
    },

    async pickTraceOpenPath(): Promise<string | null> {
      const window = getWindow();
      const options: Electron.OpenDialogOptions = {
        title: "Open Sanger Trace",
        properties: ["openFile"],
        filters: [TRACE_FILTER],
      };
      const result =
        window === null
          ? await dialog.showOpenDialog(options)
          : await dialog.showOpenDialog(window, options);
      if (result.canceled) return null;
      return result.filePaths[0] ?? null;
    },

    async pickEnzymeSetSavePath(suggestedName: string): Promise<string | null> {
      const window = getWindow();
      const options: Electron.SaveDialogOptions = {
        title: "Export Enzyme Set",
        defaultPath: suggestedName,
        filters: [ENZYME_SET_FILTER],
      };
      const result =
        window === null
          ? await dialog.showSaveDialog(options)
          : await dialog.showSaveDialog(window, options);
      if (result.canceled) return null;
      return result.filePath ?? null;
    },

    async pickEnzymeSetOpenPath(): Promise<string | null> {
      const window = getWindow();
      const options: Electron.OpenDialogOptions = {
        title: "Import Enzyme Sets",
        properties: ["openFile"],
        filters: [ENZYME_SET_FILTER],
      };
      const result =
        window === null
          ? await dialog.showOpenDialog(options)
          : await dialog.showOpenDialog(window, options);
      if (result.canceled) return null;
      return result.filePaths[0] ?? null;
    },
  };
}
