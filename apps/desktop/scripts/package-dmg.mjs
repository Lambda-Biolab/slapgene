#!/usr/bin/env node
/**
 * Stage a macOS DMG layout and create the DMG with hdiutil when available.
 *
 * The input is the packaged `SlapGene-darwin-<arch>` directory artifact. The
 * stage contains SlapGene.app plus the standard /Applications drop target.
 * A real UDIF DMG requires macOS `hdiutil`; on other hosts use `--stage-only`
 * to inspect the payload and record the missing native builder.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  NATIVE_ASSOCIATION,
  OPEN_WITH_ASSOCIATIONS,
  allExtensions,
} from "./platform-associations.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, "..");
const BUNDLE_NAME = "SlapGene.app";

function requireValue(argv, index, flag) {
  const value = argv[index];
  if (value === undefined) throw new Error(`${flag} needs a value`);
  return value;
}

const DMG_ARG_HANDLERS = new Map([
  [
    "--arch",
    (state, argv, index) => {
      state.arch = requireValue(argv, index + 1, "--arch");
      return 1;
    },
  ],
  [
    "--payload",
    (state, argv, index) => {
      state.payload = path.resolve(requireValue(argv, index + 1, "--payload"));
      return 1;
    },
  ],
  [
    "--stage",
    (state, argv, index) => {
      state.stage = path.resolve(requireValue(argv, index + 1, "--stage"));
      return 1;
    },
  ],
  [
    "--out",
    (state, argv, index) => {
      state.out = path.resolve(requireValue(argv, index + 1, "--out"));
      return 1;
    },
  ],
  [
    "--version",
    (state, argv, index) => {
      state.version = requireValue(argv, index + 1, "--version");
      return 1;
    },
  ],
  [
    "--stage-only",
    (state) => {
      state.stageOnly = true;
      return 0;
    },
  ],
]);

export function parseArgs(argv) {
  const state = {
    arch: "x64",
    payload: undefined,
    stage: undefined,
    out: undefined,
    version: undefined,
    stageOnly: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const handler = DMG_ARG_HANDLERS.get(arg);
    if (handler === undefined) throw new Error(`unexpected argument ${arg}`);
    index += handler(state, argv, index);
  }
  if (!["x64", "arm64"].includes(state.arch)) {
    throw new Error(`unsupported macOS architecture ${state.arch}; expected x64 or arm64`);
  }
  state.payload ??= path.join(appRoot, "dist", "package", `SlapGene-darwin-${state.arch}`);
  state.stage ??= path.join(appRoot, "dist", "package", `dmg-stage-darwin-${state.arch}`);
  return state;
}

function versionFromManifest() {
  const manifest = JSON.parse(readFileSync(path.join(appRoot, "package.json"), "utf8"));
  if (typeof manifest.version !== "string" || !/^\d+\.\d+\.\d+$/.test(manifest.version)) {
    throw new Error(`expected an exact version in ${path.join(appRoot, "package.json")}`);
  }
  return manifest.version;
}

function requirePlistPattern(plistText, pattern, message) {
  if (!pattern.test(plistText)) throw new Error(message);
}

function assertOpenWithExtensions(plistText) {
  for (const extension of allExtensions().filter((ext) => ext !== "sdna")) {
    if (!plistText.includes(`<string>${extension}</string>`)) {
      throw new Error(`macOS bundle is missing Open-With extension ${extension}`);
    }
  }
}

function assertHandlerRanks(plistText) {
  const alternates = (
    plistText.match(/<key>LSHandlerRank<\/key>\s*<string>Alternate<\/string>/gu) ?? []
  ).length;
  if (alternates !== OPEN_WITH_ASSOCIATIONS.length) {
    throw new Error(
      `macOS bundle declares ${alternates} Alternate Open-With formats; expected ${OPEN_WITH_ASSOCIATIONS.length}`,
    );
  }
  if (
    (plistText.match(/<key>LSHandlerRank<\/key>\s*<string>Owner<\/string>/gu) ?? []).length !== 1
  ) {
    throw new Error("macOS bundle must declare exactly one Owner type (.sdna)");
  }
}

export function validateBundleInfoPlist(plistText) {
  requirePlistPattern(
    plistText,
    /<key>CFBundleIdentifier<\/key>\s*<string>io\.github\.lambda-biolab\.SlapGene<\/string>/u,
    "macOS bundle identifier does not match SlapGene",
  );
  if (
    !/<string>sdna<\/string>/u.test(plistText) ||
    !plistText.includes(NATIVE_ASSOCIATION.macosUti)
  ) {
    throw new Error("macOS bundle does not declare the .sdna project type and UTI");
  }
  assertOpenWithExtensions(plistText);
  assertHandlerRanks(plistText);
  if (plistText.includes(".opengene")) {
    throw new Error("macOS bundle must not register the retired .opengene extension");
  }
}

export function stageDmg({ payload, stage }) {
  const bundle = path.join(payload, BUNDLE_NAME);
  const plistPath = path.join(bundle, "Contents", "Info.plist");
  const executable = path.join(bundle, "Contents", "MacOS", "slapgene");
  if (!existsSync(bundle) || !existsSync(executable)) {
    throw new Error(
      `missing packaged macOS bundle ${bundle}; run 'node scripts/package.mjs --target darwin/<arch>' first`,
    );
  }
  validateBundleInfoPlist(readFileSync(plistPath, "utf8"));
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });
  execFileSync("cp", ["-a", bundle, path.join(stage, BUNDLE_NAME)], { stdio: "inherit" });
  symlinkSync("/Applications", path.join(stage, "Applications"));
  return { stage, bundle };
}

export function hdiutilArgs({ stage, out }) {
  return ["create", "-volname", "SlapGene", "-srcfolder", stage, "-ov", "-format", "UDZO", out];
}

function main(argv) {
  const args = parseArgs(argv);
  const version = args.version ?? versionFromManifest();
  const staged = stageDmg({ payload: args.payload, stage: args.stage });
  if (args.stageOnly) {
    console.log(`package:dmg: staged ${staged.stage}`);
    return;
  }
  if (!existsSync("/usr/bin/hdiutil")) {
    throw new Error(
      "hdiutil is required to create a macOS DMG; run this step on macOS or use --stage-only",
    );
  }
  const out =
    args.out ?? path.join(appRoot, "dist", "package", `SlapGene-${version}-${args.arch}.dmg`);
  rmSync(out, { force: true });
  mkdirSync(path.dirname(out), { recursive: true });
  execFileSync("/usr/bin/hdiutil", hdiutilArgs({ stage: staged.stage, out }), {
    stdio: "inherit",
  });
  if (!existsSync(out)) throw new Error(`hdiutil did not produce ${out}`);
  const mebibytes = Number((statSync(out).size / (1024 * 1024)).toFixed(1));
  console.log(`package:dmg: ${out} (${mebibytes} MiB)`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`package:dmg: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
