import { promises as fs } from "node:fs";
import path from "node:path";

export const APP_SCHEME = "app";
export const APP_HOST = "bundle";
export const APP_ENTRY_URL = `${APP_SCHEME}://${APP_HOST}/index.html`;

const ALLOWED_CONTENT_TYPES: ReadonlyMap<string, string> = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".ico", "image/x-icon"],
  [".woff2", "font/woff2"],
  [".json", "application/json; charset=utf-8"],
]);

export type AssetResolution =
  | {
      readonly ok: true;
      readonly filePath: string;
      readonly contentType: string;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly reason: string;
    };

type Denial = Extract<AssetResolution, { ok: false }>;

function deny(status: number, reason: string): Denial {
  return { ok: false, status, reason };
}

/** The URL is well formed and targets `app://bundle` with no port or credentials. */
function parseAssetUrl(rawUrl: string): { readonly ok: true; readonly url: URL } | Denial {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return deny(400, "malformed-url");
  }

  if (url.protocol !== `${APP_SCHEME}:`) return deny(404, "unknown-protocol");
  if (url.hostname !== APP_HOST) return deny(404, "unknown-host");
  if (url.port !== "") return deny(400, "unexpected-port");
  if (url.username !== "" || url.password !== "") return deny(400, "credentials-not-allowed");
  return { ok: true, url };
}

/**
 * The single decode plus the character and segment gate: NUL and backslash are
 * refused, and any dot-prefixed segment (which covers `..` and hidden files) is
 * refused. The empty path is the entry document.
 */
function decodeAssetPath(
  pathname: string,
): { readonly ok: true; readonly relativePath: string } | Denial {
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    return deny(400, "malformed-encoding");
  }

  if (decodedPath.includes("\0") || decodedPath.includes("\\")) {
    return deny(400, "illegal-path-character");
  }

  const segments = decodedPath.split("/").filter((segment) => segment !== "");
  if (segments.some((segment) => segment.startsWith("."))) {
    return deny(403, "path-traversal-or-hidden-file");
  }
  return { ok: true, relativePath: segments.length === 0 ? "index.html" : segments.join("/") };
}

function isOutsideRoot(rootReal: string, candidate: string): boolean {
  const relative = path.relative(rootReal, candidate);
  return relative.startsWith("..") || path.isAbsolute(relative);
}

/**
 * Lexical containment, regular-file check, then `realpath` containment so a
 * symlink cannot escape the packaged renderer directory.
 */
async function resolveInsideRoot(
  rootReal: string,
  candidate: string,
): Promise<{ readonly ok: true; readonly filePath: string } | Denial> {
  if (isOutsideRoot(rootReal, candidate)) return deny(403, "path-outside-root");

  let fileStats;
  try {
    fileStats = await fs.lstat(candidate);
  } catch {
    return deny(404, "not-found");
  }

  if (!fileStats.isFile() || fileStats.isSymbolicLink()) return deny(404, "not-a-regular-file");

  let candidateReal: string;
  try {
    candidateReal = await fs.realpath(candidate);
  } catch {
    return deny(404, "not-found");
  }

  if (isOutsideRoot(rootReal, candidateReal)) return deny(403, "symlink-escape");
  return { ok: true, filePath: candidateReal };
}

/**
 * Resolve an `app://bundle/...` request to a real file inside `rootDir`.
 *
 * Defences, in order: scheme/host/port allowlist; single URL decode with
 * malformed-encoding rejection; rejection of NUL, backslash and any dot-prefixed
 * path segment (which covers `..` and hidden files); extension allowlist;
 * lexical containment; regular-file check; `realpath` containment so a symlink
 * cannot escape the packaged renderer directory.
 */
export async function resolveAppAsset(rawUrl: string, rootDir: string): Promise<AssetResolution> {
  const parsed = parseAssetUrl(rawUrl);
  if (!parsed.ok) return parsed;

  const decoded = decodeAssetPath(parsed.url.pathname);
  if (!decoded.ok) return decoded;

  const contentType = ALLOWED_CONTENT_TYPES.get(path.extname(decoded.relativePath).toLowerCase());
  if (contentType === undefined) return deny(404, "extension-not-allowed");

  let rootReal: string;
  try {
    rootReal = await fs.realpath(rootDir);
  } catch {
    return deny(500, "renderer-root-missing");
  }

  const resolved = await resolveInsideRoot(rootReal, path.join(rootReal, decoded.relativePath));
  if (!resolved.ok) return resolved;
  return { ok: true, filePath: resolved.filePath, contentType };
}
