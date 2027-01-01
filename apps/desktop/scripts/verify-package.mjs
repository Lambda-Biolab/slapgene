/**
 * Verify packaged desktop artifacts per platform.
 *
 * Every check is a content check: the artifact contains the expected Electron
 * runtime layout for its platform, ships only the compiled application payload,
 * and contains no Qt, PySide, QWebEngine, QWebChannel, Python or bundled
 * `node_modules` payload. Passing does not prove that Windows or macOS can run
 * the artifact; only Linux is launched in this slice.
 */
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  NATIVE_ASSOCIATION,
  OPEN_WITH_ASSOCIATIONS,
  allExtensions,
  linuxMimeTypes,
  openWithExtensions,
} from "./platform-associations.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, "..");
const packageRoot = path.join(appRoot, "dist", "package");
const reportRoot = path.join(packageRoot, "reports");
const artifactName = "SlapGene";
const executableName = "slapgene";

const TARGETS = [
  { platform: "linux", arch: "x64" },
  { platform: "linux", arch: "arm64" },
  { platform: "win32", arch: "x64" },
  { platform: "darwin", arch: "x64" },
  { platform: "darwin", arch: "arm64" },
];

const FORBIDDEN_NAME_PATTERNS = [
  { id: "Qt5", pattern: /qt5/i },
  { id: "Qt6", pattern: /qt6/i },
  { id: "PySide2", pattern: /pyside2/i },
  { id: "PySide6", pattern: /pyside6/i },
  { id: "PyQt", pattern: /pyqt/i },
  { id: "QWebEngine", pattern: /qwebengine/i },
  { id: "QWebChannel", pattern: /qwebchannel/i },
  { id: "libQt", pattern: /libqt/i },
  { id: "python3", pattern: /python3/i },
  { id: "python.exe", pattern: /python\.exe/i },
  { id: "python interpreter", pattern: /(^|[/\\])python(\.exe)?$/i },
  { id: "libpython", pattern: /libpython/i },
  { id: ".py runtime payload", pattern: /\.(py|pyc|pyd|pyo)$/i },
  { id: "node_modules tree", pattern: /(^|[/\\])node_modules([/\\]|$)/ },
];

// A Qt/Python dependency can only be *used* if the application payload mentions
// it. Scan the app payload (not the Electron/Chromium binaries) for these tokens.
const FORBIDDEN_CONTENT_TOKENS = [
  "qt6",
  "pyside2",
  "pyside6",
  "pyqt5",
  "pyqt6",
  "qwebengine",
  "qwebchannel",
  "libqt",
  "libpython",
  "python3",
  "python.exe",
];

const APP_DIST_ENTRIES = ["main", "preload", "renderer"];
const APP_ENTRYPOINTS = [
  "dist/main/main.mjs",
  "dist/preload/preload.cjs",
  "dist/renderer/index.html",
];

// Reason: @electron/packager copies Electron's own notices from the runtime
// archive into the artifact root on every platform. The macOS copies sit beside
// SlapGene.app rather than inside Contents/Resources, so the root is the
// platform-correct location for all three layouts. Both files are mandatory
// release obligations; a missing or truncated copy fails verification.
const ELECTRON_LICENCE_FILES = [
  {
    name: "LICENSE",
    minBytes: 512,
    contains: ["Electron contributors", "Permission is hereby granted"],
  },
  {
    name: "LICENSES.chromium.html",
    minBytes: 1_000_000,
    contains: ["<!doctype html>", "licenses.py"],
  },
];

// The licence inventory ships from the app's resources directory, beside (not
// inside) `resources/app`, because the generated notices document names the
// legacy Qt/Python packages that the payload content scan forbids. These copies
// are release obligations too, including the full third-party license texts.
const LICENCE_INVENTORY_FILES = [
  {
    name: "third-party-notices.md",
    minBytes: 10_000,
    contains: ["Third-party notices", "build-time-only/not redistributed", "needs-owner-decision"],
  },
  {
    name: "third-party-license-texts.txt",
    minBytes: 100_000,
    contains: [
      "SlapGene third-party license texts",
      "Copyright (c) 2023 Teselagen Biotechnology, Inc.",
      "Permission is hereby granted",
      "Apache License",
      "jszip@3.10.2",
      "zod@4.6.7",
      "fallback evidence:",
      "scripts/rewrite/license-evidence.json",
    ],
  },
  {
    name: "LICENSE",
    minBytes: 512,
    contains: ["Apache License", "Version 2.0"],
  },
  {
    name: "NOTICE",
    minBytes: 200,
    contains: ["Apache-2.0", "Teselagen Biotechnology"],
  },
  {
    name: "sbom-npm.cdx.json",
    minBytes: 1_000,
    contains: ['"bomFormat": "CycloneDX"', "slapgene:license-verdict"],
  },
  {
    name: "sbom-ove.cdx.json",
    minBytes: 1_000,
    contains: ['"bomFormat": "CycloneDX"', "slapgene:upstream-revision"],
  },
];

const LICENCE_INVENTORY_NAMES = LICENCE_INVENTORY_FILES.map((file) => file.name).sort();

// The resource split must not become a hiding place. Besides the app payload,
// Electron's runtime owns the entries in the resources directory: macOS ships
// locale folders and electron.icns, while Linux and Windows ship only `app`.
// Anything else was not staged by this slice and fails the inventory check.
function unexpectedResourceEntries(platform, entries) {
  if (platform === "darwin") {
    const runtimeEntries = new Set(["app", "licences", "electron.icns"]);
    return entries.filter(
      (name) =>
        !runtimeEntries.has(name) && !/^[a-z]{2,3}(?:_[A-Za-z0-9]{2,4})?\.lproj$/u.test(name),
    );
  }
  return entries.filter((name) => name !== "app" && name !== "licences");
}

const PLATFORM_LAYOUTS = {
  linux: {
    label: "Linux directory artifact",
    executable: executableName,
    appDir: "resources/app",
    asarPaths: ["resources/app.asar"],
    licenceRoot: ".",
    requiredFiles: [
      executableName,
      "resources.pak",
      "icudtl.dat",
      "snapshot_blob.bin",
      "v8_context_snapshot.bin",
      "chrome_100_percent.pak",
      "chrome_200_percent.pak",
    ],
    requiredDirectories: ["locales", "resources"],
    requiredPatterns: [{ id: "shared library", pattern: /^lib[^/]+\.so(\.\d+)*$/ }],
    unexpectedRoot: [
      { id: "Windows launcher", pattern: /^slapgene\.exe$/ },
      { id: "macOS bundle", pattern: /^SlapGene\.app(\/|$)/ },
    ],
  },
  win32: {
    label: "Windows directory artifact",
    executable: `${executableName}.exe`,
    appDir: "resources/app",
    asarPaths: ["resources/app.asar"],
    licenceRoot: ".",
    requiredFiles: [
      `${executableName}.exe`,
      "ffmpeg.dll",
      "electron_wer.dll",
      "vk_swiftshader.dll",
      "vulkan-1.dll",
      "d3dcompiler_47.dll",
      "dxcompiler.dll",
      "resources.pak",
      "icudtl.dat",
      "snapshot_blob.bin",
      "v8_context_snapshot.bin",
      "version",
      "register-sdna.ps1",
      "unregister-sdna.ps1",
    ],
    requiredDirectories: ["locales", "resources"],
    requiredPatterns: [{ id: "Windows DLL", pattern: /^[^/]+\.dll$/ }],
    unexpectedRoot: [
      { id: "Linux launcher", pattern: /^slapgene$/ },
      { id: "Linux shared library", pattern: /^lib[^/]+\.so(\.\d+)*$/ },
      { id: "macOS bundle", pattern: /^SlapGene\.app(\/|$)/ },
    ],
  },
  darwin: {
    label: "macOS application bundle",
    executable: `${artifactName}.app/Contents/MacOS/${executableName}`,
    appDir: `${artifactName}.app/Contents/Resources/app`,
    asarPaths: [`${artifactName}.app/Contents/Resources/app.asar`],
    // Reason: the packaged macOS artifact keeps Electron's notices beside
    // SlapGene.app, not inside Contents/Resources; verified on both Darwin
    // targets at this base.
    licenceRoot: ".",
    requiredFiles: [
      `${artifactName}.app/Contents/Info.plist`,
      `${artifactName}.app/Contents/MacOS/${executableName}`,
      `${artifactName}.app/Contents/Resources/electron.icns`,
      `${artifactName}.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework`,
      `${artifactName}.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/Info.plist`,
    ],
    requiredDirectories: [
      `${artifactName}.app/Contents/Frameworks`,
      `${artifactName}.app/Contents/Resources`,
    ],
    requiredPatterns: [
      {
        id: "Electron helper app",
        pattern:
          /^SlapGene\.app\/Contents\/Frameworks\/SlapGene Helper[^/]*\.app\/Contents\/Info\.plist$/,
      },
    ],
    unexpectedRoot: [
      { id: "unbundled Linux launcher", pattern: /^slapgene$/ },
      { id: "unbundled Windows launcher", pattern: /^slapgene\.exe$/ },
      { id: "unbundled resources directory", pattern: /^resources(\/|$)/ },
      { id: "Linux shared library", pattern: /^lib[^/]+\.so(\.\d+)*$/ },
    ],
  },
};

function formatTarget({ platform, arch }) {
  return `${platform}/${arch}`;
}

function artifactDirectory({ platform, arch }) {
  return path.join(packageRoot, `${artifactName}-${platform}-${arch}`);
}

function targetFor(platform, arch) {
  const target = TARGETS.find((entry) => entry.platform === platform && entry.arch === arch);
  if (target === undefined) throw new Error(`unsupported target ${platform}/${arch}`);
  return target;
}

function createArgState() {
  return {
    artifact: null,
    platform: null,
    arch: null,
    reportPath: null,
    all: false,
    targets: [],
  };
}

function requireValue(argv, index, message) {
  const value = argv[index + 1];
  if (value === undefined) throw new Error(message);
  return value;
}

function printUsage() {
  console.log(
    "usage: node scripts/verify-package.mjs [artifact-dir] [--platform <p>] [--arch <a>] " +
      "[--all | --target <platform/arch>]... [--report <path>]",
  );
  console.log(`targets: ${TARGETS.map(formatTarget).join(", ")}`);
  process.exit(0);
}

const ARG_HANDLERS = new Map([
  [
    "--all",
    (state) => {
      state.all = true;
      return 0;
    },
  ],
  [
    "--target",
    (state, argv, index) => {
      const value = requireValue(argv, index, "--target requires platform/arch");
      const [targetPlatform, targetArch] = value.split("/");
      state.targets.push(targetFor(targetPlatform, targetArch));
      return 1;
    },
  ],
  [
    "--platform",
    (state, argv, index) => {
      state.platform = requireValue(argv, index, "--platform requires a value");
      return 1;
    },
  ],
  [
    "--arch",
    (state, argv, index) => {
      state.arch = requireValue(argv, index, "--arch requires a value");
      return 1;
    },
  ],
  [
    "--report",
    (state, argv, index) => {
      state.reportPath = path.resolve(requireValue(argv, index, "--report requires a path"));
      return 1;
    },
  ],
  [
    "--help",
    () => {
      printUsage();
      return 0;
    },
  ],
  [
    "-h",
    () => {
      printUsage();
      return 0;
    },
  ],
]);

function assertAllCompatible(state) {
  if (!state.all) return;
  if (state.artifact !== null || state.targets.length > 0) {
    throw new Error("--all cannot be combined with an artifact or --target");
  }
}

function assertTargetCompatible(state) {
  if (state.targets.length === 0) return;
  if (state.artifact !== null || state.platform !== null || state.arch !== null) {
    throw new Error("--target cannot be combined with an artifact, --platform or --arch");
  }
}

function pushAllTargets(targets) {
  for (const target of TARGETS) targets.push(target);
}

function artifactTarget(state) {
  return targetFor(
    state.platform ?? inferPlatform(state.artifact),
    state.arch ?? inferArch(state.artifact),
  );
}

function defaultTarget(state) {
  return targetFor(state.platform ?? "linux", state.arch ?? "x64");
}

function resolveTargets(state) {
  assertAllCompatible(state);
  assertTargetCompatible(state);
  if (state.all) {
    pushAllTargets(state.targets);
  }
  if (state.artifact !== null) {
    state.targets.push(artifactTarget(state));
  }
  if (state.targets.length === 0) {
    state.targets.push(defaultTarget(state));
  }
  if (state.reportPath !== null && state.targets.length !== 1) {
    throw new Error("--report requires exactly one artifact");
  }
}

function parseArgs(argv) {
  const state = createArgState();
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const handler = ARG_HANDLERS.get(argument);
    if (handler !== undefined) {
      index += handler(state, argv, index);
      continue;
    }
    if (argument.startsWith("--")) {
      throw new Error(`unknown option ${argument}`);
    }
    if (state.artifact !== null) {
      throw new Error("only one artifact directory may be given");
    }
    state.artifact = path.resolve(argument);
  }

  resolveTargets(state);
  return { artifact: state.artifact, targets: state.targets, reportPath: state.reportPath };
}

function inferPlatform(artifact) {
  if (existsSync(path.join(artifact, `${artifactName}.app`))) return "darwin";
  if (existsSync(path.join(artifact, `${executableName}.exe`))) return "win32";
  return "linux";
}

function inferArch(artifact) {
  const match = /-(x64|arm64)$/.exec(path.basename(artifact));
  return match?.[1] ?? "x64";
}

function walk(root, relative = "", files = [], links = []) {
  for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
    const entryRelative = relative === "" ? entry.name : path.posix.join(relative, entry.name);
    if (entry.isDirectory()) walk(root, entryRelative, files, links);
    else if (entry.isSymbolicLink()) links.push(entryRelative);
    else if (entry.isFile()) files.push(entryRelative);
  }
  return { files, links };
}

function listDirectory(directory) {
  return readdirSync(directory, { withFileTypes: true })
    .map((entry) => entry.name)
    .sort();
}

function artifactSize(root) {
  let bytes = 0;
  let files = 0;
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(entryPath);
      else {
        bytes += lstatSync(entryPath).size;
        files += 1;
      }
    }
  };
  visit(root);
  return { bytes, files };
}

function readHeader(filePath, length = 20) {
  const buffer = Buffer.alloc(length);
  const descriptor = openSync(filePath, "r");
  try {
    readSync(descriptor, buffer, 0, length, 0);
  } finally {
    closeSync(descriptor);
  }
  return buffer;
}

function missingDirectoryProblem(relativeDir, absolutePath) {
  return statSync(absolutePath, { throwIfNoEntry: false })?.isDirectory()
    ? null
    : `missing directory ${relativeDir}`;
}

function inventoryDiffProblem(unexpectedFiles, missingFiles) {
  if (unexpectedFiles.length === 0 && missingFiles.length === 0) {
    return [];
  }
  const unexpected =
    unexpectedFiles.length > 0 ? `; unexpected: ${unexpectedFiles.join(", ")}` : "";
  const missing = missingFiles.length > 0 ? `; missing: ${missingFiles.join(", ")}` : "";
  return [`licence inventory entries differ from the staged set${unexpected}${missing}`];
}

function licenceInventoryProblems(resourcesDir, resourcesPath) {
  const licenceDir = path.posix.join(resourcesDir, "licences");
  const licenceDirectory = path.join(resourcesPath, "licences");
  const missing = missingDirectoryProblem(licenceDir, licenceDirectory);
  if (missing !== null) {
    return [missing];
  }
  const entries = listDirectory(licenceDirectory).sort();
  const unexpectedFiles = entries.filter((name) => !LICENCE_INVENTORY_NAMES.includes(name));
  const missingFiles = LICENCE_INVENTORY_NAMES.filter((name) => !entries.includes(name));
  return inventoryDiffProblem(unexpectedFiles, missingFiles);
}

function resourceEntryProblems(resourcesDir, resourcesPath, platform) {
  const problems = [];
  const unexpected = unexpectedResourceEntries(platform, listDirectory(resourcesPath).sort());
  if (unexpected.length > 0) {
    problems.push(`unexpected entries in ${resourcesDir}: ${unexpected.join(", ")}`);
  }
  problems.push(...licenceInventoryProblems(resourcesDir, resourcesPath));
  return problems;
}

function fileContentProblems(relative, absolute, file) {
  if (!existsSync(absolute)) {
    return [`missing ${relative}`];
  }
  const stats = statSync(absolute);
  if (!stats.isFile()) {
    return [`${relative} is not a file`];
  }
  if (stats.size < file.minBytes) {
    return [`${relative} is ${stats.size} bytes; expected at least ${file.minBytes}`];
  }
  const text = readFileSync(absolute, "utf8");
  return file.contains
    .filter((marker) => !text.includes(marker))
    .map((marker) => `${relative} does not contain ${JSON.stringify(marker)}`);
}

function licenceFileProblems(resourcesDir, artifactPath) {
  const problems = [];
  for (const file of LICENCE_INVENTORY_FILES) {
    const relative = path.posix.join(resourcesDir, "licences", file.name);
    problems.push(...fileContentProblems(relative, path.join(artifactPath, relative), file));
  }
  return problems;
}

function licenceInventoryReport(artifactPath, resourcesDir, platform) {
  const resourcesPath = path.join(artifactPath, resourcesDir);
  const problems = [];
  const missing = missingDirectoryProblem(resourcesDir, resourcesPath);
  if (missing !== null) {
    problems.push(missing);
  } else {
    problems.push(...resourceEntryProblems(resourcesDir, resourcesPath, platform));
  }
  problems.push(...licenceFileProblems(resourcesDir, artifactPath));
  if (problems.length > 0) throw new Error(problems.join("; "));
  return `${LICENCE_INVENTORY_FILES.length} files under ${path.posix.join(resourcesDir, "licences")}`;
}

const MACHO_LITTLE_ENDIAN = [0xcf, 0xfa, 0xed, 0xfe];
const MACHO_BIG_ENDIAN = [0xfe, 0xed, 0xfa, 0xcf];
const ELF_MAGIC = [0x7f, 0x45, 0x4c, 0x46];
const PE_MAGIC = [0x4d, 0x5a];

function matchesMagic(header, magic) {
  return magic.every((byte, index) => header[index] === byte);
}

const ELF_MACHINES = { x64: 62, arm64: 183 };

function elfFormat(header, arch) {
  if (!matchesMagic(header, ELF_MAGIC)) {
    throw new Error("executable does not start with the ELF magic");
  }
  if (header[4] !== 2) {
    throw new Error(`ELF class ${header[4]} is not 64-bit`);
  }
  const littleEndian = header[5] === 1;
  const bigEndian = header[5] === 2;
  if (!littleEndian && !bigEndian) {
    throw new Error("ELF header has an invalid data encoding");
  }
  const expectedMachine = ELF_MACHINES[arch];
  if (expectedMachine === undefined) {
    throw new Error(`unsupported ELF architecture ${arch}`);
  }
  const machine = littleEndian ? header.readUInt16LE(18) : header.readUInt16BE(18);
  if (machine !== expectedMachine) {
    throw new Error(`ELF machine ${machine} does not match ${arch}`);
  }
  return `ELF ${arch}`;
}

function peFormat(header) {
  if (!matchesMagic(header, PE_MAGIC)) {
    throw new Error("executable does not start with the MZ magic");
  }
  return "PE/MZ";
}

function machOFormat(header, arch) {
  const littleEndian = matchesMagic(header, MACHO_LITTLE_ENDIAN);
  const bigEndian = matchesMagic(header, MACHO_BIG_ENDIAN);
  if (!littleEndian && !bigEndian) {
    throw new Error("executable is not a Mach-O binary");
  }
  const cpuType = littleEndian ? header.readUInt32LE(4) : header.readUInt32BE(4);
  const expectedCpuType = arch === "arm64" ? 0x0100000c : 0x01000007;
  if (cpuType !== expectedCpuType) {
    throw new Error(`Mach-O CPU type ${cpuType.toString(16)} does not match ${arch}`);
  }
  return `Mach-O ${arch}`;
}

function requirePlistMatch(plist, pattern, message) {
  if (!pattern.test(plist)) throw new Error(message);
}

function assertMacosInfoPlist(plist) {
  requirePlistMatch(
    plist,
    /<key>CFBundleExecutable<\/key>\s*<string>slapgene<\/string>/u,
    "CFBundleExecutable is not slapgene",
  );
  requirePlistMatch(
    plist,
    /<key>CFBundleIdentifier<\/key>\s*<string>io\.github\.lambda-biolab\.SlapGene<\/string>/u,
    "CFBundleIdentifier does not match SlapGene's macOS identity",
  );
  if (!/<key>CFBundleDocumentTypes<\/key>/u.test(plist) || !/<string>sdna<\/string>/u.test(plist)) {
    throw new Error("CFBundleDocumentTypes does not declare the .sdna document type");
  }
  if (
    !/<key>UTExportedTypeDeclarations<\/key>/u.test(plist) ||
    !plist.includes(`<string>${NATIVE_ASSOCIATION.macosUti}</string>`)
  ) {
    throw new Error("UTExportedTypeDeclarations does not declare the SlapGene project UTI");
  }
  if ((plist.match(/<key>LSHandlerRank<\/key>\s*<string>Owner<\/string>/gu) ?? []).length !== 1) {
    throw new Error("macOS must declare exactly one Owner document type (.sdna)");
  }
  if (plist.includes(".opengene")) {
    throw new Error("macOS document types must not register the retired .opengene extension");
  }
}

function assertMacosOpenWithExtensions(plist) {
  for (const extension of allExtensions().filter((ext) => ext !== "sdna")) {
    if (!plist.includes(`<string>${extension}</string>`)) {
      throw new Error(`CFBundleDocumentTypes is missing Open-With extension ${extension}`);
    }
  }
}

function verifyMacosInfoPlist(plist) {
  assertMacosInfoPlist(plist);
  assertMacosOpenWithExtensions(plist);
  return "CFBundleExecutable=slapgene; CFBundleDocumentTypes=sdna owner + open-with";
}

function assertWindowsHelperTarget(name, text) {
  if (!text.includes("HKCU:\\Software\\Classes") || !text.includes(".sdna")) {
    throw new Error(`${name} does not target the per-user .sdna association`);
  }
  if (text.includes(".opengene")) {
    throw new Error(`${name} must not register the retired .opengene extension`);
  }
}

function assertWindowsHelperExtensions(name, text) {
  for (const extension of openWithExtensions()) {
    if (!text.includes(`'.${extension}'`)) {
      throw new Error(`${name} does not cover the supported ${extension} extension`);
    }
  }
}

function assertWindowsRegisterPolicy(register) {
  if (!register.includes("Join-Path $PSScriptRoot 'slapgene.exe'")) {
    throw new Error("register-sdna.ps1 does not resolve slapgene.exe beside itself");
  }
  if (!register.includes('"{0}" "%1"')) {
    throw new Error("register-sdna.ps1 does not quote the executable and file argument");
  }
  if (
    !register.includes("OpenWithProgids") ||
    !register.includes(
      "if ([string]::IsNullOrEmpty($existingDefault) -or $existingDefault -eq $progId)",
    )
  ) {
    throw new Error("register-sdna.ps1 must preserve existing user defaults for Open With");
  }
}

function assertWindowsUnregisterPolicy(unregister) {
  if (
    !unregister.includes("Remove-Item") ||
    !unregister.includes("GetValueNames") ||
    !unregister.includes("DeleteValue") ||
    !unregister.includes("(Get-DefaultValue $nativePath) -eq $progId")
  ) {
    throw new Error("unregister-sdna.ps1 must remove only app-owned registration");
  }
}

function verifyWindowsAssociationScripts(register, unregister) {
  for (const [name, text] of [
    ["register-sdna.ps1", register],
    ["unregister-sdna.ps1", unregister],
  ]) {
    assertWindowsHelperTarget(name, text);
    assertWindowsHelperExtensions(name, text);
  }
  assertWindowsRegisterPolicy(register);
  assertWindowsUnregisterPolicy(unregister);
  return "register-sdna.ps1, unregister-sdna.ps1";
}

function verifyArtifact({ artifact, target }) {
  const layout = PLATFORM_LAYOUTS[target.platform];
  const checks = [];
  const forbiddenMatches = [];

  const check = (id, detail, action) => {
    try {
      const result = action();
      checks.push({ id, passed: true, detail: `${detail}${result ? `: ${result}` : ""}` });
    } catch (error) {
      checks.push({
        id,
        passed: false,
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  };

  check("artifact-directory", artifact, () => {
    if (!statSync(artifact, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`artifact directory not found: ${artifact}`);
    }
    return "";
  });

  if (!statSync(artifact, { throwIfNoEntry: false })?.isDirectory()) {
    return {
      platform: target.platform,
      arch: target.arch,
      layout: layout.label,
      artifact,
      executable: path.join(artifact, layout.executable),
      passed: false,
      scannedFiles: 0,
      checks,
      forbiddenMatches,
      error: "artifact directory not found; run scripts/package.mjs first",
    };
  }

  const requirePath = (relative) => {
    const targetPath = path.join(artifact, relative);
    if (!existsSync(targetPath)) throw new Error(`missing ${relative}`);
    return targetPath;
  };

  const appDir = path.join(artifact, layout.appDir);
  const scanned = walk(artifact);
  const files = scanned.files;
  const relativeFiles = [...files, ...scanned.links];

  check("no-forbidden-payloads", `${relativeFiles.length} files scanned by name`, () => {
    for (const relative of relativeFiles) {
      for (const { id, pattern } of FORBIDDEN_NAME_PATTERNS) {
        if (pattern.test(relative)) forbiddenMatches.push({ id, file: relative });
      }
    }
    if (forbiddenMatches.length > 0) {
      throw new Error(
        `forbidden payloads: ${forbiddenMatches
          .map((match) => `${match.id} (${match.file})`)
          .join(", ")}`,
      );
    }
    return "none found";
  });

  check("no-node-modules-tree", "within artifact", () => {
    const trees = relativeFiles.filter((relative) => /(^|\/)node_modules(\/|$)/.test(relative));
    if (trees.length > 0) throw new Error(`node_modules present: ${trees.slice(0, 5).join(", ")}`);
    return "absent";
  });

  check("app-payload-content", "application files scanned for Qt/Python references", () => {
    if (!statSync(appDir, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`missing ${layout.appDir}`);
    }
    const appFiles = walk(appDir).files;
    const hits = [];
    for (const relative of appFiles) {
      const content = readFileSync(path.join(appDir, relative)).toString("utf8").toLowerCase();
      for (const token of FORBIDDEN_CONTENT_TOKENS) {
        if (content.includes(token)) {
          hits.push({ token, file: path.posix.join(layout.appDir, relative) });
        }
      }
    }
    if (hits.length > 0) {
      throw new Error(
        `forbidden content: ${hits.map((hit) => `${hit.token} (${hit.file})`).join(", ")}`,
      );
    }
    return `${appFiles.length} files clean`;
  });

  check("platform-layout", layout.label, () => {
    for (const relative of layout.requiredFiles) requirePath(relative);
    for (const relative of layout.requiredDirectories) {
      if (!statSync(path.join(artifact, relative), { throwIfNoEntry: false })?.isDirectory()) {
        throw new Error(`missing directory ${relative}`);
      }
    }
    for (const requirement of layout.requiredPatterns) {
      if (!relativeFiles.some((relative) => requirement.pattern.test(relative))) {
        throw new Error(`missing ${requirement.id}`);
      }
    }
    return `${layout.requiredFiles.length} files, ${layout.requiredDirectories.length} directories, ${layout.requiredPatterns.length} patterns`;
  });

  check("electron-licenses", "Electron LICENSE and Chromium third-party notices", () => {
    const problems = [];
    for (const file of ELECTRON_LICENCE_FILES) {
      const relative = path.posix.join(layout.licenceRoot, file.name);
      const absolute = path.join(artifact, relative);
      if (!existsSync(absolute)) {
        problems.push(`missing ${relative}`);
        continue;
      }
      const stats = statSync(absolute);
      if (!stats.isFile()) {
        problems.push(`${relative} is not a file`);
        continue;
      }
      if (stats.size < file.minBytes) {
        problems.push(`${relative} is ${stats.size} bytes; expected at least ${file.minBytes}`);
        continue;
      }
      const text = readFileSync(absolute, "utf8");
      for (const marker of file.contains) {
        if (!text.includes(marker))
          problems.push(`${relative} does not contain ${JSON.stringify(marker)}`);
      }
    }
    if (problems.length > 0) throw new Error(problems.join("; "));
    return ELECTRON_LICENCE_FILES.map((file) =>
      path.posix.join(layout.licenceRoot, file.name),
    ).join(", ");
  });

  check("licence-inventory", "bundled third-party notices, SBOMs and project licence", () => {
    const resourcesDir = path.posix.dirname(layout.appDir);
    return licenceInventoryReport(artifact, resourcesDir, target.platform);
  });

  check("platform-isolation", "no foreign-platform runtime files", () => {
    const foreign = layout.unexpectedRoot.filter((entry) =>
      relativeFiles.some((relative) => entry.pattern.test(relative)),
    );
    if (foreign.length > 0) {
      throw new Error(
        `foreign platform files: ${foreign
          .map((entry) => `${entry.id} (${entry.pattern})`)
          .join(", ")}`,
      );
    }
    return "none detected";
  });

  check("executable", layout.executable, () => {
    const executable = requirePath(layout.executable);
    if (!statSync(executable).isFile()) throw new Error(`${layout.executable} is not a file`);
    return "present";
  });

  check("binary-format", layout.executable, () => {
    const header = readHeader(path.join(artifact, layout.executable));
    if (target.platform === "linux") {
      return elfFormat(header, target.arch);
    }
    if (target.platform === "win32") {
      return peFormat(header);
    }
    return machOFormat(header, target.arch);
  });

  if (target.platform === "darwin") {
    check("macos-info-plist", `${artifactName}.app/Contents/Info.plist`, () => {
      const plistPath = requirePath(
        path.posix.join(`${artifactName}.app`, "Contents", "Info.plist"),
      );
      return verifyMacosInfoPlist(readFileSync(plistPath, "utf8"));
    });
  }

  if (target.platform === "win32") {
    check("windows-document-association", "per-user .sdna and Open-With helper scripts", () => {
      const register = readFileSync(requirePath("register-sdna.ps1"), "utf8");
      const unregister = readFileSync(requirePath("unregister-sdna.ps1"), "utf8");
      return verifyWindowsAssociationScripts(register, unregister);
    });
  }

  if (target.platform === "linux") {
    check("linux-document-association-metadata", "shared MIME and desktop entry", () => {
      const desktopPath = path.join(
        appRoot,
        "packaging",
        "linux",
        "io.github.lambda_biolab.SlapGene.desktop",
      );
      const mimePath = path.join(
        appRoot,
        "packaging",
        "linux",
        "io.github.lambda_biolab.SlapGene.xml",
      );
      const desktop = readFileSync(desktopPath, "utf8");
      const mime = readFileSync(mimePath, "utf8");
      if (!desktop.includes("MimeType=application/x-slapgene-project;")) {
        throw new Error("Linux desktop entry does not declare the SlapGene MIME type");
      }
      for (const mimeType of linuxMimeTypes()) {
        if (!desktop.includes(mimeType)) {
          throw new Error(`Linux desktop entry does not offer ${mimeType} in Open With`);
        }
      }
      if (!desktop.includes("%U")) {
        throw new Error("Linux desktop entry does not accept file arguments with %U");
      }
      if (!mime.includes('pattern="*.sdna"')) {
        throw new Error("Linux MIME definition does not register .sdna");
      }
      for (const extension of allExtensions().filter((ext) => ext !== "txt")) {
        if (!mime.includes(`pattern="*.${extension}"`)) {
          throw new Error(`Linux MIME definition is missing ${extension} for Open With`);
        }
      }
      if (mime.includes(".opengene") || desktop.includes(".opengene")) {
        throw new Error("Linux association metadata must not register .opengene");
      }
      return `application/x-slapgene-project (.sdna) + ${OPEN_WITH_ASSOCIATIONS.length} Open-With formats`;
    });
  }

  check("app-package-json", `${layout.appDir}/package.json`, () => {
    const manifestPath = requirePath(path.posix.join(layout.appDir, "package.json"));
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (typeof manifest.main !== "string" || manifest.main.length === 0) {
      throw new Error("app package.json has no main entry");
    }
    if (!existsSync(path.join(appDir, manifest.main))) {
      throw new Error(`main entry target missing: ${manifest.main}`);
    }
    return `main=${manifest.main} version=${String(manifest.version)}`;
  });

  check("runtime-entrypoints", "main, preload, renderer", () => {
    for (const relative of APP_ENTRYPOINTS) {
      requirePath(path.posix.join(layout.appDir, relative));
    }
    return "present";
  });

  check("main-bundle-self-contained", "dist/main/main.mjs", () => {
    const bundlePath = path.join(appDir, "dist", "main", "main.mjs");
    const bundle = readFileSync(bundlePath, "utf8");
    if (bundle.length < 100_000) {
      throw new Error(`main bundle is unexpectedly small (${bundle.length} bytes)`);
    }
    if (/require\(\s*["']@slapgene\//u.test(bundle) || /from\s+["']@slapgene\//u.test(bundle)) {
      throw new Error("main bundle leaves a workspace package external");
    }
    if (!bundle.includes("opengene-project")) {
      throw new Error("main bundle does not contain the formats codec marker");
    }
    return `${bundle.length} bytes`;
  });

  check("preload-require-only-electron", "dist/preload/preload.cjs", () => {
    const preload = readFileSync(path.join(appDir, "dist", "preload", "preload.cjs"), "utf8");
    const requires = [...preload.matchAll(/require\(\s*["']([^"']+)["']\s*\)/gu)].map(
      (match) => match[1],
    );
    if (requires.length === 0) throw new Error("preload has no electron require");
    const unexpected = requires.filter((name) => name !== "electron");
    if (unexpected.length > 0) {
      throw new Error(`preload requires non-Electron modules: ${unexpected.join(", ")}`);
    }
    return `requires ${requires.join(", ")}`;
  });

  check("renderer-assets", "referenced by index.html", () => {
    const rendererDir = path.join(appDir, "dist", "renderer");
    const html = readFileSync(path.join(rendererDir, "index.html"), "utf8");
    const references = [...html.matchAll(/(?:src|href)="([^"]+)"/g)]
      .map((match) => match[1])
      .filter((reference) => !/^(?:[a-z]+:|#|\/\/)/i.test(reference))
      .map((reference) => reference.replace(/^\.\//, ""));
    if (references.length === 0) throw new Error("index.html references no local assets");
    if (!existsSync(path.join(rendererDir, "icon.png"))) {
      throw new Error("approved SlapGene window icon is missing from the renderer output");
    }
    for (const logo of ["slapgene.svg", "slapgene-dark.svg", "lambda-biolab.png"]) {
      if (!existsSync(path.join(rendererDir, logo))) {
        throw new Error(`approved SlapGene artwork is missing from the renderer output: ${logo}`);
      }
    }
    for (const reference of references) {
      if (!existsSync(path.join(rendererDir, reference))) {
        throw new Error(`missing renderer asset ${reference}`);
      }
    }
    return references.join(", ");
  });

  check("app-payload-allowlist", "only package.json and compiled dist outputs ship", () => {
    const appEntries = listDirectory(appDir);
    const expectedAppEntries = ["dist", "package.json"];
    if (JSON.stringify(appEntries) !== JSON.stringify(expectedAppEntries)) {
      throw new Error(`unexpected app entries: ${appEntries.join(", ")}`);
    }
    const distEntries = listDirectory(path.join(appDir, "dist"));
    if (JSON.stringify(distEntries) !== JSON.stringify(APP_DIST_ENTRIES)) {
      throw new Error(`unexpected app dist entries: ${distEntries.join(", ")}`);
    }
    return `package.json, dist/{${APP_DIST_ENTRIES.join(",")}}`;
  });

  check("no-asar", "directory payload, not an archive", () => {
    for (const asarPath of layout.asarPaths) {
      if (existsSync(path.join(artifact, asarPath))) {
        throw new Error(`${asarPath} is present; this slice packages a directory`);
      }
    }
    return "absent";
  });

  const size = artifactSize(artifact);
  const failed = checks.filter((entry) => entry.passed === false);
  return {
    platform: target.platform,
    arch: target.arch,
    layout: layout.label,
    artifact,
    executable: path.join(artifact, layout.executable),
    bytes: size.bytes,
    mebibytes: Number((size.bytes / (1024 * 1024)).toFixed(1)),
    scannedFiles: files.length,
    passed: failed.length === 0,
    checks,
    forbiddenMatches,
  };
}

function writeReport(reportPath, report) {
  mkdirSync(path.dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
}

function finish(report) {
  for (const entry of report.checks) {
    if (!entry.passed) console.error(`verify-package: FAIL ${entry.id}: ${entry.detail}`);
  }
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) {
    console.error(
      `verify-package: FAILED (${report.checks.filter((entry) => !entry.passed).length} checks)`,
    );
    process.exitCode = 1;
  } else {
    console.log(
      `verify-package: PASS (${report.checks.length} checks, ${report.scannedFiles} files)`,
    );
  }
}

function main() {
  const { artifact, targets, reportPath } = parseArgs(process.argv.slice(2));
  const results = [];
  for (const target of targets) {
    const artifactPath = artifact ?? artifactDirectory(target);
    const report = verifyArtifact({ artifact: artifactPath, target });
    const resolvedReportPath =
      reportPath ?? path.join(reportRoot, `verify-${path.basename(artifactPath)}.json`);
    writeReport(resolvedReportPath, report);
    console.log(
      `verify-package: ${formatTarget(target)} artifact ${artifactPath}; report ${resolvedReportPath}`,
    );
    finish(report);
    results.push(report);
  }

  const failed = results.filter((report) => !report.passed);
  if (failed.length > 0) {
    console.error(
      `verify-package: ${failed.length}/${results.length} artifact(s) failed: ` +
        failed.map((report) => `${report.platform}/${report.arch}`).join(", "),
    );
    process.exitCode = 1;
  } else {
    console.log(`verify-package: all ${results.length} artifact(s) passed content verification`);
  }
  if (results.length > 1) console.log(`verify-package: reports in ${reportRoot}`);
}

try {
  main();
} catch (error) {
  console.error(`verify-package: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
