import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, transformWithOxc, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

import { desktopAliases } from "../../packages/ove-adapter/aliases.mjs";

const appRoot = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(appRoot, "../..");
const oveRoot = path.join(repoRoot, "web/ove");
const ovePackages = path.join(oveRoot, "packages");
const oveNodeModules = path.join(repoRoot, "node_modules");
const EXPECTED_OVE_UPSTREAM_REVISION = "a72264c8e681c3aa91050abbeafc635c429cbbae";
const oveManifest = JSON.parse(
  fs.readFileSync(path.join(oveRoot, "VENDORED-SOURCE.json"), "utf8"),
) as { readonly upstreamRepository: string; readonly upstreamRevision: string };
if (oveManifest.upstreamRevision !== EXPECTED_OVE_UPSTREAM_REVISION) {
  throw new Error(`unexpected vendored OVE upstream revision ${oveManifest.upstreamRevision}`);
}
if (oveManifest.upstreamRepository !== "https://github.com/TeselaGen/tg-oss") {
  throw new Error(`unexpected vendored OVE upstream repository ${oveManifest.upstreamRepository}`);
}

/**
 * The pinned OVE source is authored as `.js` files that contain JSX. Vite 8's
 * Oxc transform decides the language from the extension, so `.js` parses as
 * plain JavaScript and fails. Transform the pinned source explicitly as JSX
 * with the automatic runtime, exactly like the adapter's esbuild build.
 */
function oveJsxPlugin(): Plugin {
  const sourceRoot = `${normalized(ovePackages)}/`;
  return {
    name: "slapgene-ove-jsx",
    enforce: "pre",
    async transform(code, id) {
      const file = normalized(id.split("?")[0] ?? "");
      if (!file.startsWith(sourceRoot) || !/\.[jt]sx?$/u.test(file)) return null;
      if (!file.endsWith(".js") && !file.endsWith(".jsx")) return null;
      const result = await transformWithOxc(code, file, {
        lang: "jsx",
        jsx: { runtime: "automatic", importSource: "react" },
        sourcemap: true,
      });
      return { code: result.code, map: result.map ?? null };
    },
  };
}

/**
 * A few pinned CommonJS dependencies publish `exports.default = Constructor`.
 * esbuild/Rolldown interop turns that into `{ default: { default: Ctor } }`,
 * while the pinned OVE toolchain expects the constructor itself. Resolve those
 * two entries explicitly, exactly as `packages/ove-adapter/build.mjs` does.
 */
const CJS_DEFAULT_ENTRIES = new Map([
  ["node-interval-tree", path.join(oveNodeModules, "node-interval-tree/lib/index.js")],
  ["@teselagen/react-list", path.join(oveNodeModules, "@teselagen/react-list/react-list.js")],
]);

function cjsDefaultInteropPlugin(): Plugin {
  const prefix = "\0slapgene-cjs-default:";
  return {
    name: "slapgene-cjs-default-interop",
    enforce: "pre",
    resolveId(source) {
      return CJS_DEFAULT_ENTRIES.has(source) ? `${prefix}${source}` : null;
    },
    load(id) {
      if (!id.startsWith(prefix)) return null;
      const entry = CJS_DEFAULT_ENTRIES.get(id.slice(prefix.length));
      if (entry === undefined) return null;
      return {
        code: [
          `import * as mod from ${JSON.stringify(entry)};`,
          "const candidate = mod.default && mod.default.default ? mod.default.default : mod.default;",
          "export default candidate;",
          "",
        ].join("\n"),
        map: null,
      };
    },
  };
}

const MIN_OVE_SOURCE_MODULES = 400;

function normalized(value: string): string {
  return value.replace(/\\/gu, "/");
}

/**
 * Fail the build unless the renderer bundle contains exactly one React runtime
 * (the fork's locked copy) and the pinned OVE source tree. The check runs on
 * Rollup's module graph, not on a substring search, so a second installed copy
 * cannot hide behind a hashed asset name.
 */
function oveIsolationPlugin(): Plugin {
  return {
    name: "slapgene-ove-isolation",
    apply: "build",
    generateBundle(_options, bundle) {
      const modules = new Set<string>();
      let code = "";
      for (const output of Object.values(bundle)) {
        if (output.type !== "chunk") continue;
        code += output.code;
        for (const id of Object.keys(output.modules)) modules.add(normalized(id));
      }

      const runtimeRoots = new Set<string>();
      const runtimePackage =
        /\/node_modules\/(react|react-dom|react-redux|redux|redux-form|redux-thunk)(?:\/|$)/u;
      for (const id of modules) {
        const match = id.match(runtimePackage);
        const packageName = match?.[1];
        if (packageName === undefined) continue;
        const marker = `/node_modules/${packageName}`;
        const index = id.indexOf(marker);
        if (index >= 0) runtimeRoots.add(id.slice(0, index + marker.length));
      }
      const expectedReactRoots = new Set([
        normalized(path.join(oveNodeModules, "react")),
        normalized(path.join(oveNodeModules, "react-dom")),
        normalized(path.join(oveNodeModules, "react-redux")),
        normalized(path.join(oveNodeModules, "redux")),
        normalized(path.join(oveNodeModules, "redux-form")),
        normalized(path.join(oveNodeModules, "redux-thunk")),
      ]);
      const unexpected = [...runtimeRoots].filter((root) => !expectedReactRoots.has(root));
      if (unexpected.length > 0) {
        this.error(
          `renderer bundle includes a second React/Redux runtime: ${unexpected.join(", ")}`,
        );
      }
      for (const required of expectedReactRoots) {
        if (required.endsWith("/react") || required.endsWith("/react-dom")) {
          if (!runtimeRoots.has(required)) {
            this.error(`renderer bundle is missing the pinned runtime ${required}`);
          }
        }
      }

      const oveModules = [...modules].filter((id) => id.startsWith(`${normalized(ovePackages)}/`));
      if (oveModules.length < MIN_OVE_SOURCE_MODULES) {
        this.error(
          `renderer bundle includes only ${String(oveModules.length)} pinned OVE modules; expected at least ${String(MIN_OVE_SOURCE_MODULES)}`,
        );
      }
      if (code.includes("window.createVectorEditor")) {
        this.error("renderer bundle publishes the retired window.createVectorEditor host");
      }

      this.info(
        `OVE upstream revision ${EXPECTED_OVE_UPSTREAM_REVISION}: ${String(oveModules.length)} source modules, ${String(modules.size)} total modules, ${String(runtimeRoots.size)} runtime packages, single React 18.3.1 copy`,
      );
    },
  };
}

export default defineConfig({
  root: path.join(appRoot, "src/renderer"),
  base: "./",
  publicDir: path.join(repoRoot, "assets/slapgene/runtime"),
  plugins: [react(), cjsDefaultInteropPlugin(), oveJsxPlugin(), oveIsolationPlugin()],
  resolve: {
    alias: desktopAliases(repoRoot),
    dedupe: ["react", "react-dom"],
  },
  define: {
    global: "globalThis",
  },
  build: {
    outDir: path.join(appRoot, "dist/renderer"),
    emptyOutDir: true,
    sourcemap: false,
    assetsDir: "assets",
    target: "chrome120",
    cssMinify: false,
    commonjsOptions: {
      // The pinned tree mixes ESM and CommonJS; keep interop identical to the
      // adapter build instead of re-implementing it per dependency.
      transformMixedEsModules: true,
    },
  },
});
