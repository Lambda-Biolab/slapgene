/**
 * Bundle the Electron main process and the sandboxed preload.
 *
 * esbuild inlines `@slapgene/core`, `@slapgene/formats` and their dependencies
 * into `dist/main/main.mjs`, so the packaged artifact ships no `node_modules`
 * while the main process can import the real workspace codecs. `electron` and
 * Node built-ins stay external.
 *
 * The preload is CommonJS: Electron runs sandboxed preloads as plain scripts
 * without an ESM loader, so `.mjs` would not execute. Bundling still means the
 * only runtime require is `electron`.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const shared = {
  bundle: true,
  platform: "node",
  target: "node22",
  external: ["electron"],
  sourcemap: false,
  legalComments: "none",
  logLevel: "info",
  absWorkingDir: appRoot,
  // The GenBank codec consumes the pinned `web/ove` source and maps the fork's
  // workspace packages exactly as `packages/formats/vite.config.ts` does. Without
  // these aliases esbuild would pull the fork's unrelated utility index and its
  // dependency tree into the main bundle.
  alias: {
    // Reason: `@slapgene/formats` imports the pinned `web/ove` GenBank source,
    // whose installed `web/ove/node_modules/lodash-es` would otherwise shadow
    // the locked workspace dependency in the inlined main bundle.
    "lodash-es": path.resolve(appRoot, "../../node_modules/lodash-es"),
    "@teselagen/sequence-utils": path.resolve(
      appRoot,
      "../../packages/formats/src/vendor/sequence-utils.ts",
    ),
    "@teselagen/range-utils": path.resolve(
      appRoot,
      "../../web/ove/packages/range-utils/src/index.js",
    ),
  },
};

await Promise.all([
  build({
    ...shared,
    entryPoints: ["src/main/main.ts"],
    outfile: "dist/main/main.mjs",
    format: "esm",
    // The source is authored with CommonJS-shaped `__dirname`. Map it to the
    // ESM equivalent supported by Electron's Node runtime.
    define: {
      __dirname: "import.meta.dirname",
      __filename: "import.meta.filename",
    },
  }),
  build({
    ...shared,
    entryPoints: ["src/preload/preload.ts"],
    outfile: "dist/preload/preload.cjs",
    format: "cjs",
  }),
]);
