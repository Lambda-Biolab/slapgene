import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const appRoot = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    // The GenBank codec consumes the pinned `web/ove` source and maps the fork's
    // workspace packages exactly as `packages/formats/vitest.config.ts` does.
    alias: [
      // Unit tests never mount an OVE surface. The adapter barrel imports the
      // fork's Editor for `registerSurface`, and those deep specifiers are not
      // node-resolvable, so a test-only stub keeps the real workspace and core
      // authority importable headless. The regex form collapses every
      // `@teselagen/ove/...` deep import onto the one stub file.
      {
        find: /^@teselagen\/ove(?:\/.*)?$/,
        replacement: path.resolve(appRoot, "test/unit/stubs/teselagen-ove.ts"),
      },
      {
        find: /^redux-form$/,
        replacement: path.resolve(appRoot, "test/unit/stubs/teselagen-ove.ts"),
      },
      {
        find: /^react-redux$/,
        replacement: path.resolve(appRoot, "test/unit/stubs/teselagen-ove.ts"),
      },
      {
        find: /^redux-thunk$/,
        replacement: path.resolve(appRoot, "test/unit/stubs/teselagen-ove.ts"),
      },
      {
        find: "@slapgene/ove-adapter/primer-binding",
        replacement: path.resolve(appRoot, "../../packages/ove-adapter/src/primer-binding.ts"),
      },
      {
        find: "lodash-es",
        replacement: path.resolve(appRoot, "../../node_modules/lodash-es"),
      },
      {
        find: "@teselagen/sequence-utils",
        replacement: path.resolve(appRoot, "../../packages/formats/src/vendor/sequence-utils.ts"),
      },
      {
        find: "@teselagen/range-utils",
        replacement: path.resolve(appRoot, "../../web/ove/packages/range-utils/src/index.js"),
      },
    ],
  },
  test: {
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "json-summary"],
      reportsDirectory: "coverage",
      include: ["src/**/*.ts", "src/**/*.tsx"],
      exclude: ["**/node_modules/**", "**/*.d.ts", "**/*.test.ts", "**/*.test.tsx"],
      thresholds: { lines: 46, branches: 39 },
    },
    include: ["test/unit/**/*.test.ts"],
    environment: "node",
    reporters: ["default"],
  },
});
