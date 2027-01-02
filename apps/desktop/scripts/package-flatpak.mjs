#!/usr/bin/env node
/**
 * Stage and build a Flatpak bundle from the packaged Linux x64 artifact.
 *
 * The staging directory matches the committed Flatpak manifest source path and
 * keeps the same desktop, MIME and icon files as the Debian/RPM packages. Both
 * build paths use the Electron BaseApp's pinned Zypak wrapper so Chromium keeps
 * its sandbox intact. When `flatpak-builder` is on PATH it builds from the
 * manifest; otherwise the installed `flatpak` CLI initializes and exports the
 * app directly.
 */
import { execFileSync } from "node:child_process";
import {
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
import { validatePayloadArch } from "./payload-validation.mjs";
import { allExtensions, linuxMimeTypes } from "./platform-associations.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, "..");
const defaultPayload = path.join(appRoot, "dist", "package", "SlapGene-linux-x64");
const defaultSource = path.join(appRoot, "dist", "package", "flatpak-source");
const packagingRoot = path.join(appRoot, "packaging", "linux");
const manifestPath = path.join(
  appRoot,
  "packaging",
  "flatpak",
  "io.github.lambda_biolab.SlapGene.yml",
);
const assetsRoot = path.resolve(appRoot, "../../assets/slapgene");
const APP_ID = "io.github.lambda_biolab.SlapGene";
const RUNTIME_VERSION = "25.08";
const SDK_ID = "org.freedesktop.Sdk";
const RUNTIME_ID = "org.freedesktop.Platform";
const BASE_APP_ID = "org.electronjs.Electron2.BaseApp";
const BASE_APP_VERSION = "25.08";
const ICON_SIZES = [16, 32, 48, 64, 128, 256, 512];

function requireValue(argv, index, flag) {
  const value = argv[index];
  if (value === undefined) throw new Error(`${flag} needs a value`);
  return value;
}

const FLATPAK_ARG_HANDLERS = new Map([
  [
    "--payload",
    (state, argv, index) => {
      state.payload = path.resolve(requireValue(argv, index + 1, "--payload"));
      return 1;
    },
  ],
  [
    "--source",
    (state, argv, index) => {
      state.source = path.resolve(requireValue(argv, index + 1, "--source"));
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
    "--build-dir",
    (state, argv, index) => {
      state.buildDir = path.resolve(requireValue(argv, index + 1, "--build-dir"));
      return 1;
    },
  ],
  [
    "--repo",
    (state, argv, index) => {
      state.repo = path.resolve(requireValue(argv, index + 1, "--repo"));
      return 1;
    },
  ],
  [
    "--branch",
    (state, argv, index) => {
      state.branch = requireValue(argv, index + 1, "--branch");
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
  [
    "--keep-build",
    (state) => {
      state.keepBuild = true;
      return 0;
    },
  ],
]);

export function parseArgs(argv) {
  const state = {
    payload: defaultPayload,
    source: defaultSource,
    out: undefined,
    version: undefined,
    buildDir: path.join(appRoot, "dist", "package", "flatpak-build"),
    repo: path.join(appRoot, "dist", "package", "flatpak-repo"),
    branch: "stable",
    stageOnly: false,
    keepBuild: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const handler = FLATPAK_ARG_HANDLERS.get(arg);
    if (handler === undefined) throw new Error(`unexpected argument ${arg}`);
    index += handler(state, argv, index);
  }
  return state;
}

function versionFromManifest() {
  const manifest = JSON.parse(readFileSync(path.join(appRoot, "package.json"), "utf8"));
  if (typeof manifest.version !== "string" || !/^\d+\.\d+\.\d+$/.test(manifest.version)) {
    throw new Error(`expected an exact version in ${path.join(appRoot, "package.json")}`);
  }
  return manifest.version;
}

function flatpakDesktopText(baseText) {
  return baseText.replace(/^Exec=.*$/m, "Exec=slapgene %U");
}

export function validateMetadata(desktopText, mimeText) {
  for (const mimeType of linuxMimeTypes()) {
    if (!desktopText.includes(mimeType)) {
      throw new Error(`Flatpak desktop entry does not offer ${mimeType} in Open With`);
    }
  }
  if (!desktopText.includes("Exec=slapgene %U")) {
    throw new Error("Flatpak desktop entry does not accept file arguments with %U");
  }
  for (const extension of allExtensions().filter((ext) => ext !== "txt")) {
    if (!mimeText.includes(`pattern="*.${extension}"`)) {
      throw new Error(`Flatpak MIME definition does not register .${extension}`);
    }
  }
  if (desktopText.includes(".opengene") || mimeText.includes(".opengene")) {
    throw new Error("Flatpak association metadata must not register .opengene");
  }
}

export function stageFlatpakSource({ payload, source }) {
  validatePayloadArch(payload, "x64");
  const executable = path.join(payload, "slapgene");
  if (!existsSync(executable)) {
    throw new Error(
      `missing payload executable ${executable}; run 'node scripts/package.mjs --target linux/x64' first`,
    );
  }
  const desktopPath = path.join(packagingRoot, `${APP_ID}.desktop`);
  const mimePath = path.join(packagingRoot, `${APP_ID}.xml`);
  const desktopText = flatpakDesktopText(readFileSync(desktopPath, "utf8"));
  const mimeText = readFileSync(mimePath, "utf8");
  validateMetadata(desktopText, mimeText);

  rmSync(source, { recursive: true, force: true });
  mkdirSync(path.join(source, "payload"), { recursive: true });
  mkdirSync(path.join(source, "icons"), { recursive: true });
  cpSync(payload, path.join(source, "payload"), { recursive: true });
  writeFileSync(path.join(source, "desktop"), desktopText, "utf8");
  writeFileSync(path.join(source, "mime"), mimeText, "utf8");
  for (const size of ICON_SIZES) {
    cpSync(
      path.join(assetsRoot, `icon-${size}.png`),
      path.join(source, "icons", `icon-${size}.png`),
    );
  }
  cpSync(path.join(assetsRoot, "icon.svg"), path.join(source, "icons", "icon.svg"));
  return { source, desktopText, mimeText };
}

export function installScriptFromHost() {
  return [
    "set -eu",
    "install -d /app/opt/slapgene /app/bin /app/share/applications /app/share/mime/packages",
    "cp -a /run/slapgene-source/payload/. /app/opt/slapgene/",
    "chmod 0755 /app/opt/slapgene",
    "rm -f /app/opt/slapgene/chrome-sandbox",
    "cat > /app/bin/slapgene <<'EOF'",
    "#!/bin/sh",
    'exec zypak-wrapper /app/opt/slapgene/slapgene "$@"',
    "EOF",
    "chmod 0755 /app/bin/slapgene",
    `install -m 0644 /run/slapgene-source/desktop /app/share/applications/${APP_ID}.desktop`,
    `install -m 0644 /run/slapgene-source/mime /app/share/mime/packages/${APP_ID}.xml`,
    'for size in 16 32 48 64 128 256 512; do install -Dm0644 "/run/slapgene-source/icons/icon-${size}.png" "/app/share/icons/hicolor/${size}x${size}/apps/io.github.lambda_biolab.SlapGene.png"; done',
    `install -Dm0644 /run/slapgene-source/icons/icon.svg /app/share/icons/hicolor/scalable/apps/${APP_ID}.svg`,
    "",
  ].join("\n");
}

export function finishArgs() {
  return [
    "--command=slapgene",
    "--share=ipc",
    "--socket=fallback-x11",
    "--socket=wayland",
    "--device=dri",
    "--filesystem=home",
    "--filesystem=/tmp",
    "--talk-name=org.freedesktop.portal.Desktop",
  ];
}

function executableOnPath(command) {
  const paths = (process.env.PATH ?? "").split(path.delimiter);
  return paths.some((directory) => existsSync(path.join(directory, command)));
}

function runFlatpakCliBuild({ source, buildDir, repo, branch, out, version }) {
  rmSync(buildDir, { recursive: true, force: true });
  rmSync(repo, { recursive: true, force: true });
  mkdirSync(repo, { recursive: true });
  execFileSync(
    "flatpak",
    [
      "build-init",
      `--base=${BASE_APP_ID}`,
      `--base-version=${BASE_APP_VERSION}`,
      buildDir,
      APP_ID,
      SDK_ID,
      RUNTIME_ID,
      RUNTIME_VERSION,
    ],
    { stdio: "inherit" },
  );
  execFileSync(
    "flatpak",
    [
      "build",
      `--bind-mount=/run/slapgene-source=${source}`,
      buildDir,
      "sh",
      "-ec",
      installScriptFromHost(),
    ],
    { stdio: "inherit" },
  );
  execFileSync("flatpak", ["build-finish", ...finishArgs(), buildDir], { stdio: "inherit" });
  execFileSync(
    "flatpak",
    [
      "build-export",
      "--arch=x86_64",
      "--subject",
      `SlapGene ${version}`,
      "--body",
      "SlapGene desktop Linux bundle",
      repo,
      buildDir,
      branch,
    ],
    { stdio: "inherit" },
  );
  execFileSync("flatpak", ["build-bundle", "--arch=x86_64", repo, out, APP_ID, branch], {
    stdio: "inherit",
  });
}

function runFlatpakBuilder({ buildDir, repo, branch, out }) {
  rmSync(buildDir, { recursive: true, force: true });
  rmSync(repo, { recursive: true, force: true });
  mkdirSync(repo, { recursive: true });
  execFileSync(
    "flatpak-builder",
    [
      "--force-clean",
      `--repo=${repo}`,
      `--state-dir=${path.join(buildDir, "state")}`,
      buildDir,
      manifestPath,
    ],
    { stdio: "inherit" },
  );
  execFileSync("flatpak", ["build-bundle", "--arch=x86_64", repo, out, APP_ID, branch], {
    stdio: "inherit",
  });
}

function main(argv) {
  const args = parseArgs(argv);
  if (process.platform !== "linux") {
    throw new Error("the Flatpak target can only be built on Linux");
  }
  const version = args.version ?? versionFromManifest();
  const out =
    args.out ?? path.join(appRoot, "dist", "package", `SlapGene-${version}-x86_64.flatpak`);
  const staged = stageFlatpakSource({ payload: args.payload, source: args.source });
  if (args.stageOnly) {
    console.log(`package:flatpak: staged ${staged.source}; manifest ${manifestPath}`);
    return;
  }
  if (!executableOnPath("flatpak")) {
    throw new Error("flatpak is required; install it or pass --stage-only");
  }
  if (executableOnPath("flatpak-builder")) {
    runFlatpakBuilder({ buildDir: args.buildDir, repo: args.repo, branch: args.branch, out });
  } else {
    runFlatpakCliBuild({
      source: staged.source,
      buildDir: args.buildDir,
      repo: args.repo,
      branch: args.branch,
      out,
      version,
    });
  }
  if (!existsSync(out)) throw new Error(`flatpak build did not produce ${out}`);
  if (!args.keepBuild) rmSync(args.buildDir, { recursive: true, force: true });
  const mebibytes = Number((statSync(out).size / (1024 * 1024)).toFixed(1));
  console.log(`package:flatpak: ${out} (${mebibytes} MiB)`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`package:flatpak: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
