#!/usr/bin/env node
/**
 * Build an RPM from the packaged Linux desktop artifact.
 *
 * The payload is the directory produced by `apps/desktop/scripts/package.mjs`
 * for linux/x64. The package installs it under /opt/slapgene and adds the
 * launcher, desktop entry, shared MIME definitions and icon theme files.
 *
 * Requirements: `rpmbuild` on PATH (Fedora/RHEL or a container).
 *
 * Usage:
 *   node scripts/package-rpm.mjs
 *   node scripts/package-rpm.mjs --payload dist/package/SlapGene-linux-x64
 *   node scripts/package-rpm.mjs --version 0.2.0 --out dist/package/slapgene-0.2.0-1.x86_64.rpm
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
import { allExtensions, linuxMimeTypes } from "./platform-associations.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, "..");
const defaultPayload = path.join(appRoot, "dist", "package", "SlapGene-linux-x64");
const packagingRoot = path.join(appRoot, "packaging", "linux");
const iconsRoot = path.resolve(appRoot, "../../assets/slapgene");

export function parseArgs(argv, defaults = {}) {
  const state = {
    payload: defaults.payload ?? defaultPayload,
    out: undefined,
    version: undefined,
    root: undefined,
    keepRoot: false,
    stageOnly: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--payload") state.payload = path.resolve(requireValue(argv, ++index, "--payload"));
    else if (arg === "--out") state.out = path.resolve(requireValue(argv, ++index, "--out"));
    else if (arg === "--version") state.version = requireValue(argv, ++index, "--version");
    else if (arg === "--root") state.root = path.resolve(requireValue(argv, ++index, "--root"));
    else if (arg === "--keep-root") state.keepRoot = true;
    else if (arg === "--stage-only") state.stageOnly = true;
    else throw new Error(`unexpected argument ${arg}`);
  }
  return state;
}

function requireValue(argv, index, flag) {
  const value = argv[index];
  if (value === undefined) throw new Error(`${flag} needs a value`);
  return value;
}

function versionFromManifest() {
  const manifest = JSON.parse(readFileSync(path.join(appRoot, "package.json"), "utf8"));
  if (typeof manifest.version !== "string" || !/^\d+\.\d+\.\d+$/.test(manifest.version)) {
    throw new Error(`expected an exact version in ${path.join(appRoot, "package.json")}`);
  }
  return manifest.version;
}

export function buildSpec({ version }) {
  return [
    "%global debug_package %{nil}",
    "%global _build_id_links none",
    "Name: slapgene",
    `Version: ${version}`,
    "Release: 1",
    "Summary: SlapGene desktop",
    "License: Apache-2.0",
    "URL: https://github.com/lambda-biolab/slapgene",
    "BuildArch: x86_64",
    "AutoReqProv: no",
    "Requires: nss",
    "Requires: gtk3",
    "Requires: alsa-lib",
    "Requires: libnotify",
    "Requires: libXScrnSaver",
    "Requires: libXtst",
    "Requires: mesa-libgbm",
    "Requires: xdg-utils",
    "",
    "%description",
    "SlapGene is an open-source molecular biology desktop workspace.",
    "This package installs the Linux x64 desktop payload under /opt/slapgene.",
    "",
    "%install",
    'mkdir -p "%{buildroot}/opt/slapgene"',
    'cp -a "%{_payload}/." "%{buildroot}/opt/slapgene/"',
    'chmod 0755 "%{buildroot}/opt/slapgene"',
    "install -d %{buildroot}%{_bindir}",
    "ln -s /opt/slapgene/slapgene %{buildroot}%{_bindir}/slapgene",
    "install -d %{buildroot}%{_datadir}/applications",
    "install -m 0644 %{_desktop} %{buildroot}%{_datadir}/applications/io.github.lambda_biolab.SlapGene.desktop",
    "install -d %{buildroot}%{_datadir}/mime/packages",
    "install -m 0644 %{_mime} %{buildroot}%{_datadir}/mime/packages/io.github.lambda_biolab.SlapGene.xml",
    "for size in 16 32 48 64 128 256 512; do",
    '  install -Dm0644 "%{_icons}/icon-${size}.png" "%{buildroot}%{_datadir}/icons/hicolor/${size}x${size}/apps/io.github.lambda_biolab.SlapGene.png"',
    "done",
    'install -Dm0644 "%{_icons}/icon.svg" "%{buildroot}%{_datadir}/icons/hicolor/scalable/apps/io.github.lambda_biolab.SlapGene.svg"',
    "install -d %{buildroot}%{_docdir}/slapgene",
    'install -m 0644 "%{_payload}/resources/licences/"* "%{buildroot}%{_docdir}/slapgene/"',
    "",
    "%files",
    "/opt/slapgene",
    "%{_bindir}/slapgene",
    "%{_datadir}/applications/io.github.lambda_biolab.SlapGene.desktop",
    "%{_datadir}/mime/packages/io.github.lambda_biolab.SlapGene.xml",
    "%{_datadir}/icons/hicolor/*/apps/io.github.lambda_biolab.SlapGene.*",
    "%{_docdir}/slapgene",
    "",
    "%post",
    "if command -v update-mime-database >/dev/null 2>&1; then",
    "  update-mime-database /usr/share/mime >/dev/null 2>&1 || :",
    "fi",
    "if command -v update-desktop-database >/dev/null 2>&1; then",
    "  update-desktop-database /usr/share/applications >/dev/null 2>&1 || :",
    "fi",
    "",
    "%postun",
    "if command -v update-mime-database >/dev/null 2>&1; then",
    "  update-mime-database /usr/share/mime >/dev/null 2>&1 || :",
    "fi",
    "if command -v update-desktop-database >/dev/null 2>&1; then",
    "  update-desktop-database /usr/share/applications >/dev/null 2>&1 || :",
    "fi",
    "",
  ].join("\n");
}

export function validateMetadata(desktopText, mimeText) {
  for (const mimeType of linuxMimeTypes()) {
    if (!desktopText.includes(mimeType)) {
      throw new Error(`desktop entry does not offer ${mimeType} in Open With`);
    }
  }
  for (const extension of allExtensions().filter((ext) => ext !== "txt")) {
    if (!mimeText.includes(`pattern="*.${extension}"`)) {
      throw new Error(`MIME definition does not register .${extension} for Open With`);
    }
  }
  if (desktopText.includes(".opengene") || mimeText.includes(".opengene")) {
    throw new Error("association metadata must not register .opengene");
  }
}

function requireFiles(payload) {
  const executable = path.join(payload, "slapgene");
  if (!existsSync(executable)) {
    throw new Error(
      `missing payload executable ${executable}; run 'node scripts/package.mjs --target linux/x64' first`,
    );
  }
  const desktopEntry = path.join(packagingRoot, "io.github.lambda_biolab.SlapGene.desktop");
  const mimeInfo = path.join(packagingRoot, "io.github.lambda_biolab.SlapGene.xml");
  for (const file of [desktopEntry, mimeInfo]) {
    if (!existsSync(file)) throw new Error(`missing packaging file ${file}`);
  }
  validateMetadata(readFileSync(desktopEntry, "utf8"), readFileSync(mimeInfo, "utf8"));
  return { desktopEntry, mimeInfo };
}

export function stageRpm({ payload, root, version }) {
  const { desktopEntry, mimeInfo } = requireFiles(payload);
  rmSync(root, { recursive: true, force: true });
  for (const directory of ["BUILD", "RPMS", "SOURCES", "SPECS", "SRPMS"]) {
    mkdirSync(path.join(root, directory), { recursive: true });
  }
  const specPath = path.join(root, "SPECS", "slapgene.spec");
  writeFileSync(specPath, buildSpec({ version }), "utf8");
  return { specPath, desktopEntry, mimeInfo };
}

export function rpmbuildArgs({ specPath, root, payload, desktopEntry, mimeInfo }) {
  return [
    "-bb",
    "--define",
    `_topdir ${root}`,
    "--define",
    `_payload ${payload}`,
    "--define",
    `_desktop ${desktopEntry}`,
    "--define",
    `_mime ${mimeInfo}`,
    "--define",
    `_icons ${iconsRoot}`,
    specPath,
  ];
}

function main(argv) {
  const args = parseArgs(argv);
  if (process.platform !== "linux") throw new Error("the RPM target can only be built on Linux");
  const version = args.version ?? versionFromManifest();
  const root = args.root ?? path.join(appRoot, "dist", "package", "rpmbuild");
  const out = args.out ?? path.join(appRoot, "dist", "package", `slapgene-${version}-1.x86_64.rpm`);
  const staged = stageRpm({ payload: args.payload, root, version });
  if (args.stageOnly) {
    console.log(`package:rpm: staged ${staged.specPath}`);
    return;
  }
  if (!executableOnPath("rpmbuild")) {
    throw new Error("rpmbuild is required; build the package on Fedora/RHEL or in a container");
  }
  execFileSync("rpmbuild", rpmbuildArgs({ ...staged, root, payload: args.payload }), {
    stdio: "inherit",
  });
  const built = path.join(root, "RPMS", "x86_64", `slapgene-${version}-1.x86_64.rpm`);
  if (!existsSync(built)) throw new Error(`rpmbuild did not produce ${built}`);
  rmSync(out, { force: true });
  mkdirSync(path.dirname(out), { recursive: true });
  cpSync(built, out);
  if (!args.keepRoot) rmSync(root, { recursive: true, force: true });
  const mebibytes = Number((statSync(out).size / (1024 * 1024)).toFixed(1));
  console.log(`package:rpm: ${out} (${mebibytes} MiB)`);
}

function executableOnPath(command) {
  const paths = (process.env.PATH ?? "").split(path.delimiter);
  return paths.some((directory) => existsSync(path.join(directory, command)));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`package:rpm: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
