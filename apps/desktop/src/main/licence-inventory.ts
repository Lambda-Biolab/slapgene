/**
 * Main-process reader for the committed licence inventory (R8j).
 *
 * The About/licences dialog must not carry the legacy Qt/Python package names
 * in the application payload: `verify-package.mjs` scans `resources/app` for
 * those tokens to prove no Qt/Python runtime ships. The generated notices
 * document legitimately names them, so it ships as a read-only resource beside
 * the payload (like Electron's own `LICENSE`) and main reads it here. The
 * renderer receives text only; no filesystem path crosses the bridge.
 */
import {
  documentRefusal,
  LICENCE_SOURCE_IDS,
  LICENCE_SOURCE_LABELS,
  type LicenceInventoryResponse,
  type LicenceInventorySource,
} from "../shared/ipc";

/** Upper bound per file; the committed inventory is well under 1 MiB. */
export const LICENCE_MAX_BYTES = 4 * 1024 * 1024;

export interface LicenceFilePort {
  /** UTF-8 text, or a thrown error when the file is missing or unreadable. */
  readText(targetPath: string): string;
}

export interface LicenceInventoryPaths {
  readonly notices: string;
  readonly projectLicence: string;
  readonly npm: string;
  readonly ove: string;
}

export interface LicenceInventoryService {
  read(): LicenceInventoryResponse;
}

export interface LicenceInventoryOptions {
  readonly paths: LicenceInventoryPaths;
  readonly files: LicenceFilePort;
}

function bounded(port: LicenceFilePort, targetPath: string): string | null {
  const text = port.readText(targetPath);
  return text.length > LICENCE_MAX_BYTES ? null : text;
}

export function createLicenceInventory(options: LicenceInventoryOptions): LicenceInventoryService {
  return {
    read(): LicenceInventoryResponse {
      try {
        const notices = bounded(options.files, options.paths.notices);
        const projectLicence = bounded(options.files, options.paths.projectLicence);
        const sources: LicenceInventorySource[] = [];
        for (const id of LICENCE_SOURCE_IDS) {
          const text = bounded(options.files, options.paths[id]);
          if (text === null) {
            return documentRefusal(
              "licence-unreadable",
              "The bundled licence inventory is too large to display",
            );
          }
          sources.push({ id, source: LICENCE_SOURCE_LABELS[id], text });
        }
        if (notices === null || projectLicence === null) {
          return documentRefusal(
            "licence-unreadable",
            "The bundled licence inventory is too large to display",
          );
        }
        return { ok: true, notices, projectLicence, sources };
      } catch {
        // A read failure may embed an absolute path; never return it.
        return documentRefusal(
          "licence-unreadable",
          "The bundled licence inventory could not be read",
        );
      }
    },
  };
}
