#!/usr/bin/env node
/**
 * Produce the Windows portable archive and, when makensis is available, the
 * per-user NSIS installer from the packaged win32/x64 directory artifact.
 *
 * The installer runs as the current user and delegates association handling to
 * the signed-along register/unregister PowerShell helpers, so it never needs
 * administrator privileges and removes only app-owned registration.
 */
import { execFileSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { allExtensions, openWithExtensions } from "./platform-associations.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, "..");
const defaultPayload = path.join(appRoot, "dist", "package", "SlapGene-win32-x64");
const installerScript = path.join(appRoot, "packaging", "windows", "installer.nsi");

function requireValue(argv, index, flag) {
  const value = argv[index];
  if (value === undefined) throw new Error(`${flag} needs a value`);
  return value;
}

export function parseArgs(argv) {
  const state = {
    payload: defaultPayload,
    portableOut: undefined,
    installerOut: undefined,
    version: undefined,
    skipInstaller: false,
    skipPortable: false,
    validateOnly: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--payload") state.payload = path.resolve(requireValue(argv, ++index, "--payload"));
    else if (arg === "--portable-out")
      state.portableOut = path.resolve(requireValue(argv, ++index, "--portable-out"));
    else if (arg === "--installer-out")
      state.installerOut = path.resolve(requireValue(argv, ++index, "--installer-out"));
    else if (arg === "--version") state.version = requireValue(argv, ++index, "--version");
    else if (arg === "--skip-installer") state.skipInstaller = true;
    else if (arg === "--skip-portable") state.skipPortable = true;
    else if (arg === "--validate-only") state.validateOnly = true;
    else throw new Error(`unexpected argument ${arg}`);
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

const REQUIRED_WINDOWS_FILES = [
  "slapgene.exe",
  "register-sdna.ps1",
  "unregister-sdna.ps1",
  "resources/app/package.json",
  "resources/licences/third-party-notices.md",
];

function requireWindowsFiles(payload) {
  for (const required of REQUIRED_WINDOWS_FILES) {
    if (!existsSync(path.join(payload, required))) {
      throw new Error(`missing Windows payload file ${required}`);
    }
  }
}

function assertHelperExtensions(name, text, extensions, includeNative) {
  for (const extension of extensions) {
    if (!includeNative && extension === "sdna") continue;
    if (!text.includes(`'.${extension}'`)) {
      throw new Error(`${name} is missing supported extension .${extension}`);
    }
  }
  if (text.includes(".opengene")) {
    throw new Error("Windows association helpers must not register .opengene");
  }
}

export function validateWindowsPayload(payload) {
  requireWindowsFiles(payload);
  const register = readFileSync(path.join(payload, "register-sdna.ps1"), "utf8");
  const unregister = readFileSync(path.join(payload, "unregister-sdna.ps1"), "utf8");
  assertHelperExtensions("register-sdna.ps1", register, allExtensions(), false);
  assertHelperExtensions("unregister-sdna.ps1", unregister, openWithExtensions(), true);
  if (!register.includes("OpenWithProgids") || !unregister.includes("DeleteValue")) {
    throw new Error(
      "Windows helpers must preserve defaults and remove only app-owned registration",
    );
  }
}

// Git Bash on Windows puts GNU tar ahead of System32\tar.exe on PATH, and
// GNU tar cannot write a ZIP archive. Prefer the in-box bsdtar explicitly.
function windowsZipTarCommand(env) {
  const systemRoot = env.SystemRoot ?? env.windir ?? "C:\\Windows";
  const systemTar = path.join(systemRoot, "System32", "tar.exe");
  return existsSync(systemTar) ? systemTar : "tar";
}

export function portableZipInvocation({
  payload,
  out,
  platform = process.platform,
  env = process.env,
}) {
  const parent = path.dirname(payload);
  const base = path.basename(payload);
  if (platform === "win32") {
    return {
      command: windowsZipTarCommand(env),
      args: ["-a", "-c", "-f", out, "-C", parent, base],
    };
  }
  return { command: "zip", args: ["-qr", out, base], cwd: parent };
}

function assertZipArchive(file) {
  const header = Buffer.alloc(4);
  const descriptor = openSync(file, "r");
  try {
    readSync(descriptor, header, 0, 4, 0);
  } finally {
    closeSync(descriptor);
  }
  const localHeader =
    header[0] === 0x50 && header[1] === 0x4b && header[2] === 0x03 && header[3] === 0x04;
  const emptyArchive =
    header[0] === 0x50 && header[1] === 0x4b && header[2] === 0x05 && header[3] === 0x06;
  if (!localHeader && !emptyArchive) {
    throw new Error(`portable archive is not a ZIP file: ${file}`);
  }
}

export function nsisArgs({ payload, out, version }) {
  return [`-DVERSION=${version}`, `-DARTIFACT=${payload}`, `-DOUTFILE=${out}`, installerScript];
}

function executableOnPath(command) {
  const paths = (process.env.PATH ?? "").split(path.delimiter);
  const suffix = process.platform === "win32" ? ".exe" : "";
  return paths.some((directory) => existsSync(path.join(directory, `${command}${suffix}`)));
}

function buildPortable({ payload, out }) {
  rmSync(out, { force: true });
  mkdirSync(path.dirname(out), { recursive: true });
  const invocation = portableZipInvocation({ payload, out });
  execFileSync(invocation.command, invocation.args, {
    cwd: invocation.cwd,
    stdio: "inherit",
  });
  if (!existsSync(out)) throw new Error(`portable archive was not created: ${out}`);
  assertZipArchive(out);
  const mebibytes = Number((statSync(out).size / (1024 * 1024)).toFixed(1));
  console.log(`package:windows: portable ${out} (${mebibytes} MiB)`);
}

function buildInstaller({ payload, out, version }) {
  if (!executableOnPath("makensis")) {
    console.log(
      "package:windows: installer skipped: makensis not found (portable archive remains available)",
    );
    return false;
  }
  rmSync(out, { force: true });
  mkdirSync(path.dirname(out), { recursive: true });
  execFileSync("makensis", nsisArgs({ payload, out, version }), { stdio: "inherit" });
  if (!existsSync(out)) throw new Error(`NSIS installer was not created: ${out}`);
  const mebibytes = Number((statSync(out).size / (1024 * 1024)).toFixed(1));
  console.log(`package:windows: installer ${out} (${mebibytes} MiB)`);
  return true;
}

function main(argv) {
  const args = parseArgs(argv);
  if (process.platform !== "win32" && process.platform !== "linux") {
    throw new Error("the Windows packaging helpers can only run on Windows or Linux");
  }
  validateWindowsPayload(args.payload);
  if (args.validateOnly) {
    console.log(`package:windows: validated ${args.payload}`);
    return;
  }
  const version = args.version ?? versionFromManifest();
  if (!args.skipPortable) {
    const out =
      args.portableOut ??
      path.join(appRoot, "dist", "package", `SlapGene-${version}-win32-x64-portable.zip`);
    buildPortable({ payload: args.payload, out });
  }
  if (!args.skipInstaller) {
    const out =
      args.installerOut ??
      path.join(appRoot, "dist", "package", `SlapGene-${version}-win32-x64-setup.exe`);
    buildInstaller({ payload: args.payload, out, version });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`package:windows: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
