/**
 * Shared module-alias maps for the OVE adapter build and the desktop renderer.
 *
 * The renderer mounts the vendored OVE source through `@slapgene/ove-adapter`, so
 * both consumers must resolve the same aliases: `@teselagen/*` to vendored
 * workspace source, React to the root lockfile's single 18.3.1 copy, and the workspace
 * packages to their TypeScript sources. One map here is the only guard against
 * the two configs drifting apart.
 */
import { join } from "node:path";

/**
 * Aliases shared by `packages/ove-adapter/build.mjs` and the desktop renderer.
 *
 * @param {string} repoRoot Absolute path to the repository root.
 * @returns {Record<string, string>}
 */
export function sharedAliases(repoRoot) {
  const oveRoot = join(repoRoot, "web/ove");
  const ovePackages = join(oveRoot, "packages");
  const oveNodeModules = join(repoRoot, "node_modules");
  return {
    // Reason: the vendored OVE bio-parser XML converters import
    // `fast-xml-parser`; resolve it to the root lock's patched version so all
    // bundles share one copy.
    "fast-xml-parser": join(repoRoot, "node_modules/fast-xml-parser"),
    // Reason: the vendored OVE packages and SlapGene workspaces must resolve the
    // same audit-fixed lodash-es version from the root lock.
    "lodash-es": join(repoRoot, "node_modules/lodash-es"),
    // OVE's `shortid` mints a crypto-random id per restriction cut site, which
    // dominates large-document loads. Alias it to a cheap monotonic generator
    // for the whole renderer and the browser harness; the pinned fork itself is
    // never edited.
    shortid: join(repoRoot, "packages/ove-adapter/src/shortid.ts"),
    "@slapgene/core": join(repoRoot, "packages/core/src/index.ts"),
    // The gel tool calls the science operations in-process, so both consumers
    // resolve the workspace science sources to their TypeScript entries.
    "@slapgene/science": join(repoRoot, "packages/science/src/index.ts"),
    "@teselagen/ove": join(ovePackages, "ove/src"),
    "@teselagen/ui": join(ovePackages, "ui/src"),
    "@teselagen/range-utils": join(ovePackages, "range-utils/src"),
    "@teselagen/sequence-utils": join(ovePackages, "sequence-utils/src"),
    "@teselagen/bio-parsers": join(ovePackages, "bio-parsers/src"),
    "@teselagen/file-utils": join(ovePackages, "file-utils/src"),
    react: join(oveNodeModules, "react"),
    "react-dom": join(oveNodeModules, "react-dom"),
    "react-redux": join(oveNodeModules, "react-redux"),
    redux: join(oveNodeModules, "redux"),
    "redux-form": join(oveNodeModules, "redux-form"),
    "redux-thunk": join(oveNodeModules, "redux-thunk"),
    "@blueprintjs/core": join(oveNodeModules, "@blueprintjs/core"),
    "@blueprintjs/icons": join(oveNodeModules, "@blueprintjs/icons"),
  };
}

/**
 * Desktop renderer aliases: the shared map plus the renderer-only entries.
 *
 * @param {string} repoRoot Absolute path to the repository root.
 * @returns {Record<string, string>}
 */
export function desktopAliases(repoRoot) {
  return {
    ...sharedAliases(repoRoot),
    // The Primer table reads the projection's own binding resolver, so the entry
    // is a pure module instead of the root barrel, which mounts the OVE surface.
    "@slapgene/ove-adapter/primer-binding": join(
      repoRoot,
      "packages/ove-adapter/src/primer-binding.ts",
    ),
    "@slapgene/ove-adapter": join(repoRoot, "packages/ove-adapter/src/index.ts"),
    events: join(repoRoot, "packages/ove-adapter/node_modules/events"),
  };
}
