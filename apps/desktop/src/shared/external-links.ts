/**
 * External links the About dialog may hand to the operating system browser.
 *
 * Main validates the exact URL against this allowlist before calling
 * `shell.openExternal`, so the sandboxed renderer cannot open arbitrary URLs
 * through the bridge. Keep this module free of Electron and Node imports: the
 * renderer, preload and main processes all read the same definitions.
 */
export const EXTERNAL_LINK_CHANNEL = "slapgene:open-external" as const;

export const EXTERNAL_LINKS = Object.freeze({
  slapgeneRepository: "https://github.com/Lambda-Biolab/slapgene",
  lambdaBiolab: "https://github.com/Lambda-Biolab",
  contributors: "https://github.com/Lambda-Biolab/slapgene/graphs/contributors",
  lambConsulting: "https://www.lambconsulting.bio/",
} as const);

const ALLOWED_EXTERNAL_URLS: ReadonlySet<string> = new Set(Object.values(EXTERNAL_LINKS));

export function isAllowedExternalUrl(value: unknown): value is string {
  return typeof value === "string" && ALLOWED_EXTERNAL_URLS.has(value);
}
