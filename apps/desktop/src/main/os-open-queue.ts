/**
 * Bounded, order-preserving queue for operating-system file-open requests.
 *
 * Main owns every path. The renderer receives only an opaque request token and
 * asks Main to open it through the normal document service, so a path never
 * crosses the preload bridge. This module is Electron-free so its ordering,
 * deduplication, bounds and argument handling can be unit-tested directly.
 */
import path from "node:path";

import { detectDocumentFormat } from "./document-format";

/** Upper bound on queued requests, including the one in flight. */
export const OS_OPEN_QUEUE_LIMIT = 32;

/** Longest OS-supplied path candidate accepted from argv or an open event. */
export const OS_OPEN_PATH_CHARACTER_LIMIT = 4096;

export interface OsOpenArgumentOptions {
  readonly platform?: NodeJS.Platform;
  readonly workingDirectory?: string;
  readonly appPath?: string | null;
  readonly executablePath?: string | null;
}

function pathModuleFor(platform: NodeJS.Platform): typeof path.posix {
  return platform === "win32" ? path.win32 : path.posix;
}

function isSupportedPath(candidate: string): boolean {
  return detectDocumentFormat(candidate) !== null;
}

/**
 * Resolve one candidate path against the launching process's working
 * directory and accept it only when its extension names a supported document.
 * Flags, empty values, NUL bytes and the retired `.opengene` extension are
 * refused; the file contents are validated later by the document service.
 */
export function normalizeOsOpenPath(
  candidate: string,
  options: OsOpenArgumentOptions = {},
): string | null {
  if (
    candidate.length === 0 ||
    candidate.length > OS_OPEN_PATH_CHARACTER_LIMIT ||
    candidate.startsWith("-")
  ) {
    return null;
  }
  // eslint-disable-next-line no-control-regex -- a filesystem path must reject NUL
  if (/\u0000/u.test(candidate)) return null;
  const platform = options.platform ?? process.platform;
  const pathApi = pathModuleFor(platform);
  const workingDirectory = options.workingDirectory ?? process.cwd();
  const resolved = pathApi.resolve(workingDirectory, candidate);
  if (!pathApi.isAbsolute(resolved)) return null;
  if (!isSupportedPath(resolved)) return null;
  return resolved;
}

function ignoredOsOpenPaths(options: OsOpenArgumentOptions): ReadonlySet<string> {
  const platform = options.platform ?? process.platform;
  const pathApi = pathModuleFor(platform);
  const workingDirectory = options.workingDirectory ?? process.cwd();
  const ignored = new Set<string>();
  for (const value of [options.appPath, options.executablePath]) {
    if (typeof value === "string" && value.length > 0) {
      ignored.add(pathApi.resolve(workingDirectory, value));
    }
  }
  return ignored;
}

function appendAcceptedOsOpenPath(
  paths: string[],
  argument: string,
  options: OsOpenArgumentOptions,
  ignored: ReadonlySet<string>,
): void {
  const normalized = normalizeOsOpenPath(argument, options);
  if (normalized === null || ignored.has(normalized)) return;
  paths.push(normalized);
}

/**
 * Extract accepted file paths from a full process argv (the first entry is the
 * executable). Unrelated flags, the executable, the application directory and
 * unsupported paths are ignored. A `--` separator ends flag parsing.
 */
export function parseOsOpenArguments(
  argv: readonly string[],
  options: OsOpenArgumentOptions = {},
): readonly string[] {
  const ignored = ignoredOsOpenPaths(options);
  const paths: string[] = [];
  let endOfOptions = false;
  for (let index = 1; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === undefined) continue;
    if (!endOfOptions && argument === "--") {
      endOfOptions = true;
      continue;
    }
    if (!endOfOptions && argument.startsWith("-")) continue;
    appendAcceptedOsOpenPath(paths, argument, options, ignored);
  }
  return paths;
}

export interface OsOpenPendingRequest {
  readonly requestId: string;
  readonly path: string;
}

/**
 * Pending paths stay in arrival order and are de-duplicated while pending or in
 * flight. `startNext` reserves the head without removing it; `complete` removes
 * it exactly once for the matching token. `cancelActive` releases a reservation
 * without losing the path, so a recreated renderer can receive it again.
 */
export class OsOpenQueue {
  private readonly pending: string[] = [];
  private readonly pendingSet = new Set<string>();
  private active: OsOpenPendingRequest | null = null;

  get size(): number {
    return this.pending.length;
  }

  pendingPaths(): readonly string[] {
    return [...this.pending];
  }

  activeRequest(): OsOpenPendingRequest | null {
    return this.active;
  }

  enqueue(paths: readonly string[]): number {
    let added = 0;
    for (const candidate of paths) {
      if (this.pending.length >= OS_OPEN_QUEUE_LIMIT) break;
      if (
        candidate.length === 0 ||
        candidate.length > OS_OPEN_PATH_CHARACTER_LIMIT ||
        // eslint-disable-next-line no-control-regex -- a filesystem path must reject NUL
        /\u0000/u.test(candidate) ||
        !isSupportedPath(candidate)
      ) {
        continue;
      }
      if (this.pendingSet.has(candidate) || this.active?.path === candidate) continue;
      this.pending.push(candidate);
      this.pendingSet.add(candidate);
      added += 1;
    }
    return added;
  }

  startNext(requestId: string): OsOpenPendingRequest | null {
    if (this.active !== null) return null;
    const head = this.pending[0];
    if (head === undefined) return null;
    this.active = { requestId, path: head };
    return this.active;
  }

  pathForRequest(requestId: string): string | null {
    return this.active?.requestId === requestId ? this.active.path : null;
  }

  complete(requestId: string): string | null {
    if (this.active?.requestId !== requestId) return null;
    const completed = this.active.path;
    this.active = null;
    const removed = this.pending.shift();
    if (removed !== undefined) this.pendingSet.delete(removed);
    return completed;
  }

  cancelActive(): string | null {
    if (this.active === null) return null;
    const path = this.active.path;
    this.active = null;
    return path;
  }

  clear(): void {
    this.pending.length = 0;
    this.pendingSet.clear();
    this.active = null;
  }
}

export interface FocusableWindow {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  isVisible(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
}

/**
 * Restore and focus the primary window for an OS-open or second-instance event.
 * A hidden startup window is only shown when its theme gate has allowed it, so
 * a second-instance event cannot reveal an unthemed first frame.
 */
export function focusOrRestoreWindow(window: FocusableWindow, allowShow: boolean): boolean {
  if (window.isDestroyed()) return false;
  if (window.isMinimized()) window.restore();
  if (!window.isVisible()) {
    if (!allowShow) return false;
    window.show();
  }
  window.focus();
  return true;
}
