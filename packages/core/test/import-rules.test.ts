import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const SRC_DIR = fileURLToPath(new URL("../src", import.meta.url));
const PACKAGE_JSON = fileURLToPath(new URL("../package.json", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

const FORBIDDEN_IMPORT =
  /(?:from\s*|import\s*\(\s*|require\s*\(\s*)["'](?:node:|electron|react|react-dom|@electron|@teselagen|react-redux|@slapgene\/|jsdom|fs|path|os|child_process)/u;

function walk(directory: string): readonly string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = join(directory, entry.name);
    return entry.isDirectory() ? walk(fullPath) : [fullPath];
  });
}

const PROBE_PATHS = {
  coreSrc: join("packages", "core", "src", "index.ts"),
  coreTest: join("packages", "core", "test", "helpers.ts"),
  scienceSrc: join("packages", "science", "src", "index.ts"),
  scienceTest: join("packages", "science", "test", "helpers.ts"),
  formatsSrc: join("packages", "formats", "src", "index.ts"),
  formatsTest: join("packages", "formats", "test", "helpers", "project.ts"),
  formatsVendor: join("packages", "formats", "src", "vendor", "bio-parsers.ts"),
  adapterSrc: join("packages", "ove-adapter", "src", "index.ts"),
  adapterTest: join("packages", "ove-adapter", "test", "alignment.test.ts"),
  uiSrc: join("packages", "ui", "src", "index.ts"),
  rendererSrc: join("apps", "desktop", "src", "renderer", "src", "main.tsx"),
} as const;

type ProbeKey = keyof typeof PROBE_PATHS;

interface ImportCase {
  readonly key: ProbeKey;
  readonly code: string;
}

const FORBIDDEN_CASES: readonly ImportCase[] = [
  { key: "coreSrc", code: 'import "@slapgene/science";' },
  { key: "coreSrc", code: 'import "electron";' },
  { key: "coreSrc", code: 'import "react";' },
  { key: "coreSrc", code: 'import "node:fs";' },
  { key: "coreSrc", code: 'import "../../science/src/index.js";' },
  { key: "coreSrc", code: 'import "../../../apps/desktop/src/main/main.js";' },
  { key: "coreSrc", code: 'import "@teselagen/ove/Editor/index.js";' },
  { key: "coreSrc", code: 'import "../../../web/ove/packages/ove/src/index.js";' },
  { key: "coreTest", code: 'import "@slapgene/science";' },
  { key: "coreTest", code: 'import "electron";' },
  { key: "coreTest", code: 'import "react";' },
  { key: "coreTest", code: 'import "../../science/src/index.js";' },
  { key: "coreTest", code: 'import "../../../apps/desktop/src/main/main.js";' },
  { key: "scienceSrc", code: 'import "@slapgene/formats";' },
  { key: "scienceSrc", code: 'import "@slapgene/ui";' },
  { key: "scienceSrc", code: 'import "@slapgene/ove-adapter";' },
  { key: "scienceSrc", code: 'import "@slapgene/desktop";' },
  { key: "scienceSrc", code: 'import "@teselagen/ove";' },
  { key: "scienceSrc", code: 'import "../../../apps/desktop/src/main/main.js";' },
  { key: "scienceTest", code: 'import "@slapgene/ui";' },
  { key: "scienceTest", code: 'import "@slapgene/ove-adapter";' },
  { key: "scienceTest", code: 'import "react";' },
  { key: "scienceTest", code: 'import "../../../apps/desktop/src/main/main.js";' },
  { key: "formatsSrc", code: 'import "@slapgene/science";' },
  { key: "formatsSrc", code: 'import "@slapgene/ui";' },
  { key: "formatsSrc", code: 'import "@slapgene/ove-adapter";' },
  { key: "formatsSrc", code: 'import "@slapgene/desktop";' },
  { key: "formatsSrc", code: 'import "@teselagen/ove";' },
  { key: "formatsSrc", code: 'import "../../../web/ove/packages/ove/src/index.js";' },
  { key: "formatsSrc", code: 'import "../../../apps/desktop/src/main/main.js";' },
  { key: "formatsTest", code: 'import "@slapgene/science";' },
  { key: "formatsTest", code: 'import "../../../apps/desktop/src/main/main.js";' },
  { key: "formatsVendor", code: 'import "@slapgene/ui";' },
  { key: "formatsVendor", code: 'import "@teselagen/ove";' },
  { key: "adapterSrc", code: 'import "@slapgene/formats";' },
  { key: "adapterSrc", code: 'import "@slapgene/ui";' },
  { key: "adapterSrc", code: 'import "@slapgene/desktop";' },
  { key: "adapterSrc", code: 'import "node:fs";' },
  { key: "adapterSrc", code: 'import "../../formats/src/index.js";' },
  { key: "adapterSrc", code: 'import "../../../web/ove/packages/ove/src/index.js";' },
  { key: "adapterTest", code: 'import "@slapgene/formats";' },
  { key: "adapterTest", code: 'import "../../formats/src/index.js";' },
  { key: "adapterTest", code: 'import "@slapgene/ui";' },
  { key: "uiSrc", code: 'import "@slapgene/core";' },
  { key: "uiSrc", code: 'import "@slapgene/science";' },
  { key: "uiSrc", code: 'import "@teselagen/ove";' },
  { key: "uiSrc", code: 'import "node:fs";' },
  { key: "uiSrc", code: 'import "fs/promises";' },
  { key: "rendererSrc", code: 'import "node:fs";' },
  { key: "rendererSrc", code: 'import "fs";' },
  { key: "rendererSrc", code: 'import "electron";' },
  { key: "rendererSrc", code: 'import "@teselagen/ove";' },
  { key: "rendererSrc", code: 'import "react-redux";' },
  { key: "rendererSrc", code: 'import "@slapgene/desktop";' },
  {
    key: "rendererSrc",
    code: 'import "../../../../../web/ove/packages/ove/src/index.js";',
  },
];

const SUPPORTED_CASES: readonly ImportCase[] = [
  { key: "coreSrc", code: 'import "./index.js";' },
  { key: "coreTest", code: 'import "node:fs";\nimport "../src/index.js";' },
  { key: "scienceSrc", code: 'import "@slapgene/core";' },
  {
    key: "scienceTest",
    code: 'import "@slapgene/core";\nimport "node:fs";\nimport "../../../apps/desktop/test/fixtures/gibson-gx/oracles";',
  },
  {
    key: "formatsSrc",
    code: 'import "@slapgene/core";\nimport "node:crypto";\nimport "./vendor/bio-parsers.js";',
  },
  { key: "formatsTest", code: 'import "@slapgene/core";\nimport "node:fs";' },
  {
    key: "formatsVendor",
    code: 'import "../../../../web/ove/packages/bio-parsers/src/genbankToJson.js";\nimport "@slapgene/core";',
  },
  {
    key: "adapterSrc",
    code: 'import "@slapgene/core";\nimport "@slapgene/science";\nimport "react";\nimport "react-redux";\nimport "@teselagen/ove/Editor/index.js";',
  },
  {
    key: "adapterTest",
    code: 'import "@slapgene/core";\nimport "@slapgene/science";\nimport "node:fs";\nimport "../../formats/src/project.js";',
  },
  { key: "uiSrc", code: 'import "react";\nimport "./primitives.js";' },
  {
    key: "rendererSrc",
    code: 'import "react";\nimport "@slapgene/ui";\nimport "@slapgene/ove-adapter";\nimport "../../shared/ipc";',
  },
];

const probeFile = (key: ProbeKey): string => join(REPO_ROOT, PROBE_PATHS[key]);
// Reason: with CI=true, typescript-eslint automatically infers a single-run
// project program. The first lintText() probe then reads the on-disk source
// path instead of the supplied virtual text, so the unused-vars regression
// probe silently observes no diagnostic. Disable only that heuristic for this
// probe instance; the repository lint run keeps its default behaviour.
const eslint = new ESLint({
  cwd: REPO_ROOT,
  overrideConfig: {
    languageOptions: {
      parserOptions: {
        disallowAutomaticSingleRunInference: true,
      },
    },
  },
});

async function lintProbe(key: ProbeKey, code: string) {
  const [result] = await eslint.lintText(code, { filePath: probeFile(key) });
  if (result === undefined) throw new Error(`ESLint returned no result for ${key}`);
  const fatal = result.messages.find((message) => message.fatal === true);
  if (fatal !== undefined) throw new Error(`${key} probe failed to parse: ${fatal.message}`);
  return result;
}

function restrictedMessages(result: Awaited<ReturnType<typeof lintProbe>>) {
  return result.messages.filter((message) => message.ruleId === "no-restricted-imports");
}

describe("core package import rules", () => {
  it("does not import Electron, React, DOM, OVE or Node filesystem modules", () => {
    const offenders = walk(SRC_DIR)
      .filter((file) => file.endsWith(".ts"))
      .filter((file) => FORBIDDEN_IMPORT.test(readFileSync(file, "utf8")));

    expect(offenders).toEqual([]);
  });

  it("has no runtime dependency other than the validation library", () => {
    const manifest: unknown = JSON.parse(readFileSync(PACKAGE_JSON, "utf8"));
    if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) {
      throw new TypeError("package.json must be an object");
    }
    const dependencies = (manifest as Record<string, unknown>)["dependencies"];
    expect(dependencies).toEqual({ zod: "4.6.7" });
  });

  it("is an ESM package with a source entry point and no side effects", () => {
    const manifest: unknown = JSON.parse(readFileSync(PACKAGE_JSON, "utf8"));
    if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) {
      throw new TypeError("package.json must be an object");
    }
    const record = manifest as Record<string, unknown>;
    expect(record["type"]).toBe("module");
    expect(record["sideEffects"]).toBe(false);
    expect(record["types"]).toBe("./src/index.ts");
    expect(record["exports"]).toEqual({
      ".": {
        types: "./src/index.ts",
        default: "./src/index.ts",
      },
    });
  });
});

describe("workspace architecture boundary lint rules", () => {
  it("lints every representative path and recognizes an active rule violation", async () => {
    for (const key of Object.keys(PROBE_PATHS) as ProbeKey[]) {
      const result = await lintProbe(key, "const unused = 1;\nexport const ok = true;\n");
      expect(
        result.messages.map((message) => message.ruleId),
        `ESLint did not recognize a probe under ${PROBE_PATHS[key]}`,
      ).toContain("@typescript-eslint/no-unused-vars");
    }
  }, 60_000);

  it.each(SUPPORTED_CASES)(
    "allows supported import in $key: $code",
    async ({ key, code }) => {
      const messages = restrictedMessages(await lintProbe(key, code));
      expect(messages, `${key} should allow ${code}`).toEqual([]);
    },
    30_000,
  );

  it.each(FORBIDDEN_CASES)(
    "rejects forbidden import in $key: $code",
    async ({ key, code }) => {
      const messages = restrictedMessages(await lintProbe(key, code));
      expect(messages.length, `${key} should reject ${code}`).toBeGreaterThan(0);
      expect(messages[0]?.severity, `${key} rejection of ${code} should be an error`).toBe(2);
    },
    30_000,
  );
});
