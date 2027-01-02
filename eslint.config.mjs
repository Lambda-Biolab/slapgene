// ESLint flat config.
//
// Two tiers, on purpose:
//   * every TS/TSX file gets the type-free `recommended` rules;
//   * source trees get `recommendedTypeChecked`, which is where the rules that
//     actually catch bugs in this app live (`no-floating-promises` for the IPC
//     surface, `no-misused-promises` in React handlers, `await-thenable`).
//
// Type-aware linting needs a TypeScript program per file. The workspaces split
// TS across ten tsconfigs by process (main / preload / renderer / tests) rather
// than one project each, so the mapping is declared explicitly below instead of
// relying on `projectService` discovery. `projectService` was measured first and
// reported 198 "file was not found by the project service" errors, because
// apps/desktop has no root tsconfig for discovery to start from.
//
// Files without a type-aware ESLint mapping (Playwright and Vite configs, the
// Electron build scripts) still get the type-free tier. The e2e suite is
// typechecked by tsconfig.e2e.json but keeps the type-free ESLint tier until
// its remaining type-aware findings are addressed; adding it to a typed project
// is a separate decision, not a silent gap.
import js from "@eslint/js";
import { builtinModules } from "node:module";
import reactHooks from "eslint-plugin-react-hooks";
import project from "./scripts/lint/complexity.mjs";
import globals from "globals";
import tseslint from "typescript-eslint";

const tsconfigRootDir = import.meta.dirname;

/** Every workspace package, in dependency-declaration order. */
const PACKAGES = ["core", "science", "formats", "ove-adapter", "ui"];

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

const NODE_BUILTIN_PATTERN = `^(?:node:|(?:${builtinModules
  .filter((name) => !name.startsWith("node:"))
  .map(escapeRegExp)
  .join("|")})(?:/|$))`;

const VENDOR_PACKAGE_MESSAGE =
  "OVE vendor packages are confined to the adapter and documented vendor shims";
const VENDOR_TREE_MESSAGE =
  "web/ove is vendored OVE source; import it only through documented vendor shims or @slapgene/ove-adapter";

function noNodeBuiltins(message) {
  return { regex: NODE_BUILTIN_PATTERN, message };
}

function noElectronReact(message) {
  return {
    group: [
      "electron",
      "electron/*",
      "@electron",
      "@electron/*",
      "react",
      "react/*",
      "react-dom",
      "react-dom/*",
      "jsdom",
    ],
    message,
  };
}

function vendorPackagePattern(message = VENDOR_PACKAGE_MESSAGE) {
  return {
    group: ["@teselagen", "@teselagen/**", "react-redux", "react-redux/*"],
    message,
  };
}

function vendorTreePattern(message = VENDOR_TREE_MESSAGE) {
  return { regex: "^(?:\\.\\./)+web/ove(?:/|$)", message };
}

/** Source-only platform restrictions, layered on top of the package zone. */
const SOURCE_EXTRAS = {
  core: () => [
    noElectronReact("Core must remain independent of Electron, React and DOM runtimes."),
    noNodeBuiltins("Core must remain independent of Node builtins, including filesystem APIs."),
  ],
  science: () => [
    noElectronReact("Science must remain independent of Electron, React and DOM runtimes."),
  ],
  formats: () => [
    noElectronReact("Codecs must remain independent of Electron, React and DOM runtimes."),
  ],
  ui: () => [
    noNodeBuiltins(
      "Presentation code must use adapter interfaces instead of direct filesystem or Node access.",
    ),
  ],
  "ove-adapter": () => [
    noNodeBuiltins(
      "Presentation code must use adapter interfaces instead of direct filesystem or Node access.",
    ),
  ],
};

/**
 * One dependency-direction zone. `allowed` is the package's import allow-list;
 * the forbidden specifier set and the sibling-escape list derive from it, so
 * the allow-list is the single source of truth. A package never forbids
 * itself, and `apps/desktop` (which may import every package) is not a zone.
 * Zones cover both production source and test trees so package specifiers
 * cannot bypass the layer rules through a test import.
 */
function packageBoundaryPatterns(pkg, allowed, options = {}) {
  const { allowVendorTreeImports = false, allowFormatProjectTestImport = false } = options;
  const siblings = PACKAGES.filter((name) => name !== pkg);
  const forbidden = [...siblings.filter((name) => !allowed.includes(name)), "desktop"];
  const may =
    allowed.length > 0
      ? `may import ${allowed.map((name) => `@slapgene/${name}`).join(" and ")} only`
      : "imports no other @slapgene package";
  const siblingEscape = allowFormatProjectTestImport
    ? `^(?:\\.\\./)+(?!formats/src/project\\.js$)(?:${siblings.join("|")})/src(?:/|$)`
    : `^(?:\\.\\./)+(?:${siblings.join("|")})/src(?:/|$)`;
  const patterns = [
    {
      group: forbidden.flatMap((name) => [`@slapgene/${name}`, `@slapgene/${name}/*`]),
      message: `@slapgene/${pkg} ${may}.`,
    },
    {
      regex: "^(?:\\.\\./)+packages/",
      message:
        "imports that escape into packages/ must go through the package's @slapgene specifier",
    },
    {
      regex: siblingEscape,
      message:
        "imports that escape into a sibling package's src/ must go through its @slapgene specifier",
    },
    {
      regex: "^(?:\\.\\./)+apps/[^/]+/src(?:/|$)",
      message: "packages must not import application source; the direction is apps to packages",
    },
  ];
  if (pkg !== "ove-adapter") patterns.push(vendorPackagePattern());
  if (!allowVendorTreeImports) patterns.push(vendorTreePattern());
  return patterns;
}

function packagePatterns(pkg, allowed, options = {}) {
  const extras = SOURCE_EXTRAS[pkg];
  const base = packageBoundaryPatterns(pkg, allowed, options);
  return extras === undefined ? base : [...base, ...extras()];
}

function testPatterns(pkg, allowed, options) {
  const patterns = packageBoundaryPatterns(pkg, allowed, options);
  if (["core", "science", "formats"].includes(pkg)) {
    patterns.push(
      noElectronReact(
        `@slapgene/${pkg} tests must remain independent of Electron, React and DOM runtimes.`,
      ),
    );
  }
  return patterns;
}

function restrictedConfig(files, patterns) {
  return {
    files,
    rules: {
      "no-restricted-imports": ["error", { patterns }],
    },
  };
}

function zone(pkg, allowed) {
  return [
    restrictedConfig([`packages/${pkg}/src/**/*.{ts,tsx}`], packagePatterns(pkg, allowed)),
    restrictedConfig(
      [`packages/${pkg}/test/**/*.{ts,tsx}`],
      testPatterns(pkg, allowed, {
        // Reason: packages/ove-adapter/test/annotation-id.test.ts deliberately
        // imports the project container module instead of the codec barrel so
        // the adapter unit suite never pulls the pinned OVE resolution.
        allowFormatProjectTestImport: pkg === "ove-adapter",
      }),
    ),
  ];
}

function appPatterns() {
  return [
    vendorPackagePattern(),
    vendorTreePattern(
      "web/ove is vendored OVE source; the desktop app imports it through @slapgene/ove-adapter or documented vendor shims",
    ),
  ];
}

/** Type-checked tier for one workspace project. */
function typed(files, projects) {
  return {
    files,
    languageOptions: {
      parserOptions: {
        project: projects,
        tsconfigRootDir,
      },
    },
    extends: [...tseslint.configs.recommendedTypeChecked],
    rules: {
      // Reason: IPC handlers and dialog seams are `async` because the channel
      // contract returns a promise, not because every body awaits. Removing
      // `async` would mean returning `Promise.resolve(...)` at ~119 sites with
      // no behavioural gain. Promise misuse is still caught by
      // no-misused-promises / no-floating-promises, which stay on.
      "@typescript-eslint/require-await": "off",
    },
  };
}

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/artifacts/**",
      "**/test-results/**",
      "**/playwright-report/**",
      "web/**",
      "mutants/**",
      ".stryker-tmp*/**",
      "reports/**",
      ".venv/**",
      "evidence/**",
      "build/**",
      "htmlcov/**",
      ".opencode/**",
      ".pytest_cache/**",
      ".ruff_cache/**",
      ".complexipy_cache/**",
      "captures/**",
      "**/*.d.ts",
    ],
  },
  {
    files: ["**/*.js", "**/*.mjs", "**/*.cjs"],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: { ...globals.node, ...globals.browser },
    },
    rules: {
      ...js.configs.recommended.rules,
      complexity: ["error", 10],
      "project/cognitive-complexity": ["error", 15],
    },
    plugins: { project },
  },
  {
    files: ["**/*.ts", "**/*.tsx"],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    plugins: { project },
    rules: {
      // Reason: the codebase marks intentionally-unused bindings with a leading
      // underscore (destructured IPC payload keys, ignored event arguments).
      // Without these patterns the rule reports every one of them as dead code.
      complexity: ["error", 10],
      // Reason: cyclomatic ignores nesting, so ten flat guards and ten nested
      // guards score the same. This is the rule Python enforces through
      // complexipy at 15; the two together are the parity bar.
      "project/cognitive-complexity": ["error", 15],
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
        },
      ],
    },
  },
  typed(["packages/core/**/*.ts"], ["packages/core/tsconfig.json"]),
  typed(
    ["packages/formats/**/*.ts", "tests/rewrite/formats/**/*.ts"],
    ["packages/formats/tsconfig.json"],
  ),
  typed(
    ["packages/science/**/*.ts", "tests/rewrite/science/**/*.ts"],
    ["packages/science/tsconfig.json"],
  ),
  typed(
    ["packages/ove-adapter/**/*.ts", "packages/ove-adapter/**/*.tsx"],
    ["packages/ove-adapter/tsconfig.json"],
  ),
  typed(["packages/ui/**/*.ts", "packages/ui/**/*.tsx"], ["packages/ui/tsconfig.json"]),
  typed(
    ["apps/desktop/src/main/**/*.ts", "apps/desktop/src/shared/**/*.ts"],
    ["apps/desktop/tsconfig.node.json"],
  ),
  typed(["apps/desktop/src/preload/**/*.ts"], ["apps/desktop/tsconfig.preload.json"]),
  typed(
    ["apps/desktop/src/renderer/**/*.ts", "apps/desktop/src/renderer/**/*.tsx"],
    ["apps/desktop/tsconfig.renderer.json"],
  ),
  typed(
    ["apps/desktop/test/unit/**/*.ts", "apps/desktop/test/unit/**/*.tsx"],
    ["apps/desktop/tsconfig.test.json", "apps/desktop/tsconfig.test.renderer.json"],
  ),
  typed(["apps/desktop/test/perf/**/*.ts"], ["apps/desktop/test/perf/tsconfig.json"]),
  // Dependency-direction zones: the declared layering, enforced by lint
  // instead of review. An inverted dependency fails `npm run lint` where every
  // PR already runs it.
  //
  //   @slapgene/ui           leaf presentation primitives, imports no workspace package
  //   @slapgene/core         leaf domain core, imports no workspace package
  //   @slapgene/science      may import core
  //   @slapgene/formats      may import core
  //   @slapgene/ove-adapter  may import core and science
  //   apps/desktop           may import every package, so it is not a zone
  //
  // The vendored `web/ove` tree is ignored above. Its only relative-import
  // seams are the documented `packages/formats/src/vendor` shims; OVE package
  // specifiers (`@teselagen/*`, react-redux) are adapter-internal. Core and
  // codecs stay platform-free, presentation code stays out of Node/filesystem
  // APIs, and zones cover both `src/` and `test/` so test imports cannot
  // bypass package direction rules.
  ...zone("core", []),
  ...zone("science", ["core"]),
  ...zone("formats", ["core"]),
  restrictedConfig(
    ["packages/formats/src/vendor/**/*.{ts,tsx}"],
    packagePatterns("formats", ["core"], { allowVendorTreeImports: true }),
  ),
  ...zone("ove-adapter", ["core", "science"]),
  ...zone("ui", []),
  restrictedConfig(
    ["apps/desktop/src/**/*.{ts,tsx}", "apps/desktop/test/**/*.{ts,tsx}"],
    appPatterns(),
  ),
  {
    // Reason: CU02 moved every read-only map/row preview behind
    // `@slapgene/ove-adapter`, the single OVE boundary. The pinned
    // `@teselagen/ove` fork, its `react-redux`, and the vendored `web/ove`
    // reference tree must never re-enter the production renderer graph; the
    // adapter re-exports what the renderer needs and owns the fork's
    // dependencies. The renderer is presentation code, so it reaches the
    // filesystem only through desktop/preload adapters, never Node builtins or
    // Electron directly. `@slapgene/*` workspace packages stay importable here
    // because apps/desktop is not a zone (see above).
    files: ["apps/desktop/src/renderer/**/*.ts", "apps/desktop/src/renderer/**/*.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            vendorPackagePattern(
              "the production renderer reaches OVE only through @slapgene/ove-adapter; the pinned fork and react-redux are adapter-internal (CU02 boundary)",
            ),
            vendorTreePattern(
              "web/ove is the vendored reference tree; the renderer imports it only through @slapgene/ove-adapter",
            ),
            {
              group: ["@slapgene/desktop", "@slapgene/desktop/*"],
              message: "the renderer must not import the desktop application package",
            },
            noNodeBuiltins(
              "presentation code must use adapter interfaces instead of direct filesystem or Node access",
            ),
            {
              group: ["electron", "electron/*"],
              message: "the production renderer has no Electron access",
            },
            {
              regex: "^(?:\\.\\./)+main(?:/|$)",
              message: "the renderer may reach the main process only through the preload bridge",
            },
          ],
        },
      ],
    },
  },
  {
    // Reason: test doubles and Playwright harnesses pass `any` through mocks,
    // stubs and `page.evaluate` by design; the unsafe-* family then reports the
    // double, not the product. Production files keep the rules on. Type-aware
    // linting of tests is already a separate adoption wave (pyright on tests
    // reports 6,284 errors), so this is scoped rather than dropped.
    files: [
      "**/test/**/*.ts",
      "**/test/**/*.tsx",
      "**/e2e/**/*.ts",
      "**/*.test.ts",
      "**/*.test.tsx",
    ],
    rules: {
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-argument": "off",
      "@typescript-eslint/no-unsafe-return": "off",
      "@typescript-eslint/no-unsafe-call": "off",
    },
  },
  {
    // Reason: eslint-plugin-react-hooks 7 enables the React Compiler rules in
    // `recommended` (set-state-in-effect, refs, purity, immutability, ...).
    // This app is React 18.3.1 without the compiler, where those rules flag
    // working patterns: measured 70 findings, almost all false for this
    // runtime. The two rules that catch real React 18 bugs stay on, and the
    // compiler set should be reconsidered with the React 19 upgrade.
    files: ["apps/desktop/src/renderer/**/*.ts", "apps/desktop/src/renderer/**/*.tsx"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error",
    },
  },
  {
    // Reason: IPC handlers fail closed by declaring `trusted = false` and
    // overwriting it in both the try and the catch. `no-useless-assignment`
    // flags the initialiser as unread; keeping it is the point, because a
    // reader must see the fail-closed default without reasoning about the
    // catch block.
    files: ["apps/desktop/src/main/**/*.ts"],
    rules: { "no-useless-assignment": "off" },
  },
);
