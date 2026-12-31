#!/usr/bin/env node
/**
 * Build an AppImage AppDir and, when appimagetool is available, the .AppImage.
 *
 * The AppDir uses the packaged Linux x64 Electron artifact and keeps the
 * localized desktop/MIME/icon metadata used by the Debian and RPM packages.
 * `APPIMAGE_TOOL` or `--tool` selects an appimagetool binary. Use
 * `--skip-image` to stage and inspect only the AppDir on hosts without it.
 */
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { allExtensions, linuxMimeTypes } from "./platform-associations.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, "..");
const packagingRoot = path.join(appRoot, "packaging", "linux");
const assetsRoot = path.resolve(appRoot, "../../assets/slapgene");
const APP_ID = "io.github.lambda_biolab.SlapGene";
const ICON_SIZES = [16, 32, 48, 64, 128, 256, 512];
const APPIMAGE_ARCHITECTURES = { x64: "x86_64", arm64: "aarch64" };

function requireValue(argv, index, flag) {
  const value = argv[index];
  if (value === undefined) throw new Error(`${flag} needs a value`);
  return value;
}

export function parseArgs(argv) {
  const state = {
    arch: "x64",
    payload: undefined,
    appDir: undefined,
    out: undefined,
    version: undefined,
    tool: process.env.APPIMAGE_TOOL,
    skipImage: false,
  };
  const handlers = new Map([
    ["--arch", (args, values, index) => setValue(args, "arch", values, index, "--arch")],
    ["--payload", (args, values, index) => setPath(args, "payload", values, index, "--payload")],
    ["--appdir", (args, values, index) => setPath(args, "appDir", values, index, "--appdir")],
    ["--out", (args, values, index) => setPath(args, "out", values, index, "--out")],
    ["--version", (args, values, index) => setValue(args, "version", values, index, "--version")],
    ["--tool", (args, values, index) => setPath(args, "tool", values, index, "--tool")],
    ["--skip-image", (args) => setFlag(args, "skipImage")],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const handler = handlers.get(arg);
    if (handler === undefined) throw new Error(`unexpected argument ${arg}`);
    index += handler(state, argv, index);
  }
  if (!Object.hasOwn(APPIMAGE_ARCHITECTURES, state.arch)) {
    throw new Error(`unsupported Linux architecture ${state.arch}; expected x64 or arm64`);
  }
  state.payload ??= path.join(appRoot, "dist", "package", `SlapGene-linux-${state.arch}`);
  state.appDir ??= path.join(
    appRoot,
    "dist",
    "package",
    state.arch === "x64" ? "SlapGene.AppDir" : `SlapGene-${state.arch}.AppDir`,
  );
  return state;
}

function setValue(state, field, argv, index, flag) {
  state[field] = requireValue(argv, index + 1, flag);
  return 1;
}

function setPath(state, field, argv, index, flag) {
  state[field] = path.resolve(requireValue(argv, index + 1, flag));
  return 1;
}

function setFlag(state, field) {
  state[field] = true;
  return 0;
}

function versionFromManifest() {
  const manifest = JSON.parse(readFileSync(path.join(appRoot, "package.json"), "utf8"));
  if (typeof manifest.version !== "string" || !/^\d+\.\d+\.\d+$/.test(manifest.version)) {
    throw new Error(`expected an exact version in ${path.join(appRoot, "package.json")}`);
  }
  return manifest.version;
}

export function appRunScript() {
  return [
    "#!/bin/sh",
    "set -eu",
    'APPDIR="$(CDPATH= cd -- "$(dirname -- "$(readlink -f -- "$0")")" && pwd)"',
    "export APPDIR",
    'exec "$APPDIR/slapgene" "$@"',
    "",
  ].join("\n");
}

export function appImageDesktopText(baseDesktopText, version) {
  const lines = baseDesktopText
    .split("\n")
    .map((line) => (line.startsWith("Exec=") ? "Exec=slapgene %U" : line));
  const hasVersion = lines.some((line) => line.startsWith("X-AppImage-Version="));
  if (!hasVersion) {
    const insertAt = lines.findIndex((line) => line.startsWith("StartupWMClass="));
    lines.splice(insertAt < 0 ? lines.length : insertAt, 0, `X-AppImage-Version=${version}`);
  }
  return lines.join("\n");
}

export function validateAppImageMetadata(desktopText, mimeText) {
  for (const mimeType of linuxMimeTypes()) {
    if (!desktopText.includes(mimeType)) {
      throw new Error(`AppImage desktop entry does not offer ${mimeType} in Open With`);
    }
  }
  if (!desktopText.includes("Exec=slapgene %U")) {
    throw new Error("AppImage desktop entry does not accept file arguments with %U");
  }
  for (const extension of allExtensions().filter((ext) => ext !== "txt")) {
    if (!mimeText.includes(`pattern="*.${extension}"`)) {
      throw new Error(`AppImage MIME definition does not register .${extension}`);
    }
  }
  if (desktopText.includes(".opengene") || mimeText.includes(".opengene")) {
    throw new Error("AppImage association metadata must not register .opengene");
  }
}

function installAppDirIcons(target) {
  for (const size of ICON_SIZES) {
    const directory = path.join(
      target,
      "usr",
      "share",
      "icons",
      "hicolor",
      `${size}x${size}`,
      "apps",
    );
    mkdirSync(directory, { recursive: true });
    cpSync(path.join(assetsRoot, `icon-${size}.png`), path.join(directory, `${APP_ID}.png`));
  }
  const scalable = path.join(target, "usr", "share", "icons", "hicolor", "scalable", "apps");
  mkdirSync(scalable, { recursive: true });
  cpSync(path.join(assetsRoot, "icon.svg"), path.join(scalable, `${APP_ID}.svg`));
}

function validatePayloadArch(payload, arch) {
  const base = path.basename(payload);
  const expected = `SlapGene-linux-${arch}`;
  if (/^SlapGene-linux-(?:x64|arm64)$/.test(base) && base !== expected) {
    throw new Error(
      `payload directory ${base} does not match --arch ${arch} (expected ${expected})`,
    );
  }
}

export function buildAppDir({ payload, appDir, version, arch = "x64" }) {
  validatePayloadArch(payload, arch);
  const executable = path.join(payload, "slapgene");
  if (!existsSync(executable)) {
    throw new Error(
      `missing payload executable ${executable}; run 'node scripts/package.mjs --target linux/${arch}' first`,
    );
  }
  const baseDesktopPath = path.join(packagingRoot, `${APP_ID}.desktop`);
  const mimePath = path.join(packagingRoot, `${APP_ID}.xml`);
  const desktopText = appImageDesktopText(readFileSync(baseDesktopPath, "utf8"), version);
  const mimeText = readFileSync(mimePath, "utf8");
  validateAppImageMetadata(desktopText, mimeText);

  rmSync(appDir, { recursive: true, force: true });
  mkdirSync(appDir, { recursive: true });
  cpSync(payload, appDir, { recursive: true });
  writeFileSync(path.join(appDir, "AppRun"), appRunScript(), "utf8");
  chmodSync(path.join(appDir, "AppRun"), 0o755);
  writeFileSync(path.join(appDir, `${APP_ID}.desktop`), desktopText, "utf8");
  cpSync(path.join(assetsRoot, "icon-512.png"), path.join(appDir, `${APP_ID}.png`));
  cpSync(path.join(appDir, `${APP_ID}.png`), path.join(appDir, ".DirIcon"));
  mkdirSync(path.join(appDir, "usr", "share", "applications"), { recursive: true });
  writeFileSync(
    path.join(appDir, "usr", "share", "applications", `${APP_ID}.desktop`),
    desktopText,
  );
  mkdirSync(path.join(appDir, "usr", "share", "mime", "packages"), { recursive: true });
  writeFileSync(path.join(appDir, "usr", "share", "mime", "packages", `${APP_ID}.xml`), mimeText);
  installAppDirIcons(appDir);
  return { appDir, desktopText, mimeText };
}

export function appImageToolArgs(appDir, out) {
  return ["--no-appstream", appDir, out];
}

function main(argv) {
  const args = parseArgs(argv);
  if (process.platform !== "linux")
    throw new Error("the AppImage target can only be built on Linux");
  const version = args.version ?? versionFromManifest();
  const appImageArch = APPIMAGE_ARCHITECTURES[args.arch];
  const out =
    args.out ??
    path.join(appRoot, "dist", "package", `SlapGene-${version}-${appImageArch}.AppImage`);
  const staged = buildAppDir({
    payload: args.payload,
    appDir: args.appDir,
    version,
    arch: args.arch,
  });
  if (args.skipImage) {
    console.log(`package:appimage: staged ${staged.appDir}`);
    return;
  }
  const tool = args.tool;
  if (typeof tool !== "string" || tool.length === 0 || !existsSync(tool)) {
    throw new Error(
      "appimagetool not found; install it, set APPIMAGE_TOOL/--tool, or pass --skip-image",
    );
  }
  rmSync(out, { force: true });
  mkdirSync(path.dirname(out), { recursive: true });
  execFileSync(tool, appImageToolArgs(args.appDir, out), {
    stdio: "inherit",
    env: { ...process.env, ARCH: appImageArch, APPIMAGE_EXTRACT_AND_RUN: "1" },
  });
  if (!existsSync(out)) throw new Error(`appimagetool did not produce ${out}`);
  const mebibytes = Number((statSync(out).size / (1024 * 1024)).toFixed(1));
  console.log(`package:appimage: ${out} (${mebibytes} MiB)`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`package:appimage: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
