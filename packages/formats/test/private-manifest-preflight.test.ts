import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

const PREFLIGHT_SCRIPT = fileURLToPath(
  new URL("../scripts/private-manifest-preflight.mjs", import.meta.url),
);
const PACKAGE_ROOT = fileURLToPath(new URL("..", import.meta.url));
const DRIVE_MANIFEST_VARIABLE = "SLAPGENE_NATIVE_DRIVE_HISTORY_MANIFEST";
const LEGACY_DRIVE_MANIFEST_VARIABLE = "SLAPGENE_DRIVE_NATIVE_FIXTURE_MANIFEST";

const REQUIRED_MANIFEST_VARIABLES = [
  "SLAPGENE_NATIVE_HISTORY_WAVE_MANIFEST",
  DRIVE_MANIFEST_VARIABLE,
  "SLAPGENE_NATIVE_IMPORT_MANIFEST",
  "SLAPGENE_NATIVE_HISTORY_D_REFERENCE_MANIFEST",
  "SLAPGENE_D_POSITIVE_REFERENCE_MANIFEST",
  "SLAPGENE_D4_REFERENCE_RUN_MANIFEST",
  "SLAPGENE_D5A_REFERENCE_RUN_MANIFEST",
  "SLAPGENE_D5B_REFERENCE_ACCEPTANCE_RUN_MANIFEST",
  "SLAPGENE_NATIVE_PRESERVATION_ACCEPTANCE_MANIFEST",
] as const;

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const directory = mkdtempSync(path.join(tmpdir(), "formats-private-preflight-"));
  temporaryDirectories.push(directory);
  return directory;
}

function writeDummyFile(directory: string, name: string, contents = "{}\n"): string {
  const filePath = path.join(directory, name);
  writeFileSync(filePath, contents);
  return filePath;
}

function allConfiguredEnv(directory: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const variable of REQUIRED_MANIFEST_VARIABLES) {
    env[variable] = writeDummyFile(directory, `${variable}.json`);
  }
  return env;
}

function runPreflight(env: Readonly<Record<string, string>>): SpawnSyncReturns<string> {
  const result = spawnSync(process.execPath, [PREFLIGHT_SCRIPT], {
    cwd: PACKAGE_ROOT,
    env: {
      PATH: process.env.PATH ?? "",
      SystemRoot: process.env.SystemRoot ?? "",
      ...env,
    },
    encoding: "utf8",
    timeout: 15_000,
  });
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  return result;
}

describe("private manifest preflight", () => {
  it("passes when every manifest variable names a readable non-empty file", () => {
    const directory = makeTempDir();

    const result = runPreflight(allConfiguredEnv(directory));

    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
  });

  it("fails with every missing manifest variable name", () => {
    const result = runPreflight({});

    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    for (const variable of REQUIRED_MANIFEST_VARIABLES) {
      expect(result.stderr).toContain(variable);
    }
    expect(result.stderr).toContain(LEGACY_DRIVE_MANIFEST_VARIABLE);
  });

  it("lists all missing or unusable inputs without printing their values", () => {
    const directory = makeTempDir();
    const env = allConfiguredEnv(directory);
    delete env["SLAPGENE_NATIVE_IMPORT_MANIFEST"];
    env["SLAPGENE_NATIVE_HISTORY_WAVE_MANIFEST"] = " \t ";
    env["SLAPGENE_D_POSITIVE_REFERENCE_MANIFEST"] = path.join(
      directory,
      "secret-missing-manifest.json",
    );
    const directoryInput = path.join(directory, "secret-directory-input");
    mkdirSync(directoryInput);
    env["SLAPGENE_D4_REFERENCE_RUN_MANIFEST"] = directoryInput;
    env["SLAPGENE_D5A_REFERENCE_RUN_MANIFEST"] = writeDummyFile(
      directory,
      "secret-empty-manifest.json",
      "",
    );

    const result = runPreflight(env);

    expect(result.status).toBe(1);
    for (const variable of [
      "SLAPGENE_NATIVE_HISTORY_WAVE_MANIFEST",
      "SLAPGENE_NATIVE_IMPORT_MANIFEST",
      "SLAPGENE_D_POSITIVE_REFERENCE_MANIFEST",
      "SLAPGENE_D4_REFERENCE_RUN_MANIFEST",
      "SLAPGENE_D5A_REFERENCE_RUN_MANIFEST",
    ]) {
      expect(result.stderr).toContain(variable);
    }
    expect(result.stderr).not.toContain(directory);
  });

  it.skipIf(
    process.platform === "win32" || typeof process.getuid !== "function" || process.getuid() === 0,
  )("rejects an unreadable manifest file without printing its path", () => {
    const directory = makeTempDir();
    const env = allConfiguredEnv(directory);
    const unreadablePath = path.join(directory, "secret-unreadable-manifest.json");
    writeFileSync(unreadablePath, "{}\n");
    chmodSync(unreadablePath, 0o000);
    env["SLAPGENE_D5B_REFERENCE_ACCEPTANCE_RUN_MANIFEST"] = unreadablePath;

    const result = runPreflight(env);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("SLAPGENE_D5B_REFERENCE_ACCEPTANCE_RUN_MANIFEST");
    expect(result.stderr).not.toContain(unreadablePath);
  });

  it("prefers the canonical drive manifest over the legacy alias", () => {
    const directory = makeTempDir();
    const env = allConfiguredEnv(directory);
    env[DRIVE_MANIFEST_VARIABLE] = writeDummyFile(directory, "canonical-drive.json");
    env[LEGACY_DRIVE_MANIFEST_VARIABLE] = path.join(directory, "missing-legacy-drive.json");

    const result = runPreflight(env);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
  });

  it("does not fall back to the legacy drive alias when canonical is nonblank but unusable", () => {
    const directory = makeTempDir();
    const env = allConfiguredEnv(directory);
    const canonicalPath = path.join(directory, "secret-missing-canonical-drive.json");
    env[DRIVE_MANIFEST_VARIABLE] = canonicalPath;
    env[LEGACY_DRIVE_MANIFEST_VARIABLE] = writeDummyFile(directory, "legacy-drive.json");

    const result = runPreflight(env);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(DRIVE_MANIFEST_VARIABLE);
    expect(result.stderr).not.toContain(LEGACY_DRIVE_MANIFEST_VARIABLE);
    expect(result.stderr).not.toContain(canonicalPath);
  });

  it("uses the legacy drive alias when canonical is unset or blank", () => {
    const directory = makeTempDir();
    const legacyPath = writeDummyFile(directory, "legacy-drive.json");

    for (const canonical of [undefined, " \t "] as const) {
      const env = allConfiguredEnv(directory);
      if (canonical === undefined) {
        delete env[DRIVE_MANIFEST_VARIABLE];
      } else {
        env[DRIVE_MANIFEST_VARIABLE] = canonical;
      }
      env[LEGACY_DRIVE_MANIFEST_VARIABLE] = legacyPath;

      const result = runPreflight(env);

      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
    }
  });
});
