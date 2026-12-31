#!/usr/bin/env node
/**
 * Build a Debian package from the packaged Linux desktop artifact.
 *
 * The payload is the directory produced by `apps/desktop/scripts/package.mjs`
 * for linux/x64. The package installs it under /opt/slapgene, adds a launcher,
 * a desktop entry, and the AppArmor compatibility profile that lets Chromium's
 * sandbox create unprivileged user namespaces on Ubuntu 24.04 and newer.
 *
 * Requirements: `dpkg-deb` on PATH (Debian/Ubuntu host or container).
 *
 * Usage:
 *   node scripts/package-deb.mjs
 *   node scripts/package-deb.mjs --payload dist/package/SlapGene-linux-x64
 *   node scripts/package-deb.mjs --version 0.2.0 --out dist/package/slapgene.deb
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
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { allExtensions, linuxMimeTypes } from "./platform-associations.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, "..");
const packagingRoot = path.join(appRoot, "packaging", "linux");
const DEB_ARCHITECTURES = { x64: "amd64", arm64: "arm64" };

function fail(message) {
  console.error(`package:deb: ${message}`);
  process.exit(1);
}

function takeValue(argv, index, flag) {
  const value = argv[index];
  if (value === undefined) fail(`${flag} needs a value`);
  return value;
}

const DEB_ARG_HANDLERS = new Map([
  [
    "--payload",
    (state, argv, index) => {
      state.payload = path.resolve(takeValue(argv, index + 1, "--payload"));
      return 1;
    },
  ],
  [
    "--out",
    (state, argv, index) => {
      state.out = path.resolve(takeValue(argv, index + 1, "--out"));
      return 1;
    },
  ],
  [
    "--arch",
    (state, argv, index) => {
      state.arch = takeValue(argv, index + 1, "--arch");
      return 1;
    },
  ],
  [
    "--version",
    (state, argv, index) => {
      state.version = takeValue(argv, index + 1, "--version");
      return 1;
    },
  ],
  [
    "--root",
    (state, argv, index) => {
      state.root = path.resolve(takeValue(argv, index + 1, "--root"));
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
    "--keep-root",
    (state) => {
      state.keepRoot = true;
      return 0;
    },
  ],
]);

function parseArgs(argv) {
  const state = {
    arch: "x64",
    payload: undefined,
    out: undefined,
    version: undefined,
    keepRoot: false,
    stageOnly: false,
    root: undefined,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const handler = DEB_ARG_HANDLERS.get(arg);
    if (handler === undefined) fail(`unexpected argument ${arg}`);
    index += handler(state, argv, index);
  }
  if (!Object.hasOwn(DEB_ARCHITECTURES, state.arch)) {
    fail(`unsupported Linux architecture ${state.arch}; expected x64 or arm64`);
  }
  state.payload ??= path.join(appRoot, "dist", "package", `SlapGene-linux-${state.arch}`);
  return state;
}

function requireTool(tool) {
  try {
    execFileSync(tool, ["--version"], { stdio: "ignore" });
  } catch {
    fail(`${tool} is required; build the package on Debian/Ubuntu or in a container`);
  }
}

function versionFromManifest() {
  const manifest = JSON.parse(readFileSync(path.join(appRoot, "package.json"), "utf8"));
  const version = manifest.version;
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) {
    fail(`expected an exact version in ${path.join(appRoot, "package.json")}`);
  }
  return version;
}

function writeControl(root, version, architecture) {
  const control = [
    "Package: slapgene",
    `Version: ${version}`,
    "Section: science",
    "Priority: optional",
    `Architecture: ${architecture}`,
    "Maintainer: Lambda Biolab",
    "Depends: libnss3, libgbm1, libgtk-3-0 | libgtk-3-0t64, libasound2t64 | libasound2, libnotify4, libxss1, libxtst6, xdg-utils",
    "Description: SlapGene desktop",
    " Open-source sequence editing that slaps.",
    "",
  ].join("\n");
  writeFileSync(path.join(root, "DEBIAN", "control"), control, "utf8");
}

function writeMaintainerScripts(root) {
  writeFileSync(
    path.join(root, "DEBIAN", "postinst"),
    [
      "#!/bin/sh",
      "set -e",
      "if command -v apparmor_parser >/dev/null 2>&1; then",
      "  apparmor_parser -r /etc/apparmor.d/slapgene 2>/dev/null || true",
      "fi",
      "if command -v update-mime-database >/dev/null 2>&1; then",
      "  update-mime-database /usr/share/mime 2>/dev/null || true",
      "fi",
      "if command -v update-desktop-database >/dev/null 2>&1; then",
      "  update-desktop-database /usr/share/applications 2>/dev/null || true",
      "fi",
      "exit 0",
      "",
    ].join("\n"),
    "utf8",
  );
  writeFileSync(
    path.join(root, "DEBIAN", "prerm"),
    [
      "#!/bin/sh",
      "set -e",
      "if command -v apparmor_parser >/dev/null 2>&1; then",
      "  apparmor_parser -R /etc/apparmor.d/slapgene 2>/dev/null || true",
      "fi",
      "exit 0",
      "",
    ].join("\n"),
    "utf8",
  );
  writeFileSync(
    path.join(root, "DEBIAN", "postrm"),
    [
      "#!/bin/sh",
      "set -e",
      "if command -v update-mime-database >/dev/null 2>&1; then",
      "  update-mime-database /usr/share/mime 2>/dev/null || true",
      "fi",
      "if command -v update-desktop-database >/dev/null 2>&1; then",
      "  update-desktop-database /usr/share/applications 2>/dev/null || true",
      "fi",
      "exit 0",
      "",
    ].join("\n"),
    "utf8",
  );
  chmodSync(path.join(root, "DEBIAN", "postinst"), 0o755);
  chmodSync(path.join(root, "DEBIAN", "prerm"), 0o755);
  chmodSync(path.join(root, "DEBIAN", "postrm"), 0o755);
}

const ICON_SIZES = [16, 32, 48, 64, 128, 256, 512];

function installIcons(root) {
  const iconsRoot = path.resolve(appRoot, "../../assets/slapgene");
  for (const size of ICON_SIZES) {
    const directory = path.join(
      root,
      "usr",
      "share",
      "icons",
      "hicolor",
      `${size}x${size}`,
      "apps",
    );
    mkdirSync(directory, { recursive: true });
    cpSync(
      path.join(iconsRoot, `icon-${size}.png`),
      path.join(directory, "io.github.lambda_biolab.SlapGene.png"),
    );
  }
  const scalable = path.join(root, "usr", "share", "icons", "hicolor", "scalable", "apps");
  mkdirSync(scalable, { recursive: true });
  cpSync(
    path.join(iconsRoot, "icon.svg"),
    path.join(scalable, "io.github.lambda_biolab.SlapGene.svg"),
  );
}

function validateAssociationMetadata(desktopEntry, mimeInfo, desktopText, mimeText) {
  for (const mimeType of linuxMimeTypes()) {
    if (!desktopText.includes(mimeType)) {
      fail(`${desktopEntry} does not offer ${mimeType} in Open With`);
    }
  }
  for (const extension of allExtensions().filter((ext) => ext !== "txt")) {
    if (!mimeText.includes(`pattern="*.${extension}"`)) {
      fail(`${mimeInfo} does not register the .${extension} extension for Open With`);
    }
  }
  if (desktopText.includes(".opengene") || mimeText.includes(".opengene")) {
    fail("association metadata must not register the retired .opengene extension");
  }
}

function validatePayloadArch(payload, arch) {
  const base = path.basename(payload);
  const expected = `SlapGene-linux-${arch}`;
  if (/^SlapGene-linux-(?:x64|arm64)$/.test(base) && base !== expected) {
    fail(`payload directory ${base} does not match --arch ${arch} (expected ${expected})`);
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (process.platform !== "linux") fail("the .deb target can only be built on Linux");
  validatePayloadArch(args.payload, args.arch);

  const executable = path.join(args.payload, "slapgene");
  if (!existsSync(executable)) {
    fail(
      `missing payload executable ${executable}; run 'node scripts/package.mjs --target linux/${args.arch}' first`,
    );
  }
  const profile = path.join(packagingRoot, "slapgene.apparmor");
  const desktopEntry = path.join(packagingRoot, "io.github.lambda_biolab.SlapGene.desktop");
  const mimeInfo = path.join(packagingRoot, "io.github.lambda_biolab.SlapGene.xml");
  for (const file of [profile, desktopEntry, mimeInfo]) {
    if (!existsSync(file)) fail(`missing packaging file ${file}`);
  }
  const desktopText = readFileSync(desktopEntry, "utf8");
  const mimeText = readFileSync(mimeInfo, "utf8");
  validateAssociationMetadata(desktopEntry, mimeInfo, desktopText, mimeText);

  const version = args.version ?? versionFromManifest();
  const debArch = DEB_ARCHITECTURES[args.arch];
  const out =
    args.out ?? path.join(appRoot, "dist", "package", `slapgene_${version}_${debArch}.deb`);
  const root = args.root ?? path.join(appRoot, "dist", "package", "deb-root");
  rmSync(root, { recursive: true, force: true });
  mkdirSync(path.join(root, "DEBIAN"), { recursive: true });
  mkdirSync(path.join(root, "opt"), { recursive: true });
  mkdirSync(path.join(root, "usr", "bin"), { recursive: true });
  mkdirSync(path.join(root, "usr", "share", "applications"), { recursive: true });
  mkdirSync(path.join(root, "usr", "share", "mime", "packages"), { recursive: true });
  mkdirSync(path.join(root, "etc", "apparmor.d"), { recursive: true });

  console.log(`package:deb: staging ${args.payload}`);
  const installRoot = path.join(root, "opt", "slapgene");
  cpSync(args.payload, installRoot, { recursive: true });
  // The packaged artifact directory is created 0700; the installed tree must be
  // traversable by the desktop user who launches it.
  chmodSync(installRoot, 0o755);
  symlinkSync("/opt/slapgene/slapgene", path.join(root, "usr", "bin", "slapgene"));
  cpSync(
    desktopEntry,
    path.join(root, "usr", "share", "applications", "io.github.lambda_biolab.SlapGene.desktop"),
  );
  cpSync(
    mimeInfo,
    path.join(root, "usr", "share", "mime", "packages", "io.github.lambda_biolab.SlapGene.xml"),
  );
  installIcons(root);
  cpSync(profile, path.join(root, "etc", "apparmor.d", "slapgene"));

  writeControl(root, version, debArch);
  writeMaintainerScripts(root);

  if (args.stageOnly) {
    console.log(`package:deb: staged ${root}`);
    return;
  }
  requireTool("dpkg-deb");
  rmSync(out, { force: true });
  mkdirSync(path.dirname(out), { recursive: true });
  execFileSync("dpkg-deb", ["--build", "--root-owner-group", root, out], { stdio: "inherit" });
  if (!args.keepRoot) rmSync(root, { recursive: true, force: true });

  const mebibytes = Number((statSync(out).size / (1024 * 1024)).toFixed(1));
  console.log(`package:deb: ${out} (${mebibytes} MiB)`);
}

main();
