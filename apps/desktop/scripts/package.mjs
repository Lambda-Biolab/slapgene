/**
 * Package the desktop shell for every release target.
 *
 * The application payload (main bundle, preload, renderer) is platform
 * independent, so it is built and staged once and then repackaged per
 * platform/arch. `@electron/packager` downloads the matching Electron archive
 * through `@electron/get` on first use. `@electron/get` caches it under its
 * default cache root (`$XDG_CACHE_HOME/electron`, or `~/.cache/electron` when
 * that is unset, on Linux); `ELECTRON_CACHE` is not consulted.
 *
 * This produces directory artifacts only. It does not sign, notarize, build an
 * installer, or launch anything; see `docs/platform-support.md`.
 */
import { execFileSync } from "node:child_process";
import {
  cpSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { packager } from "@electron/packager";
import { macosExtendInfo } from "./platform-associations.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, "..");
const artifactName = "SlapGene";
const executableName = "slapgene";

// Explicit release targets. Adding an entry here is the only way to produce a
// new artifact, and `electronVersion` stays derived from the desktop manifest.
const TARGETS = [
  { platform: "linux", arch: "x64" },
  { platform: "linux", arch: "arm64" },
  { platform: "win32", arch: "x64" },
  { platform: "darwin", arch: "x64" },
  { platform: "darwin", arch: "arm64" },
];

const stageRoot = path.join(appRoot, "dist", "package-stage");
const outRoot = path.join(appRoot, "dist", "package");
const reportRoot = path.join(outRoot, "reports");

// Runtime entry points only. The main and preload processes are esbuild
// bundles (with workspace packages and their dependencies inlined), and the
// renderer is bundled by Vite, so no `node_modules` ships.
const buildOutputs = ["dist/main", "dist/preload", "dist/renderer"];

// The licence inventory ships beside the application payload, exactly like
// Electron's own notices: the generated notices, licence texts and SBOMs are
// standalone resources validated by `verify-package.mjs` rather than bundled
// application code. Main reads these copies through `process.resourcesPath`.
const licenceInventoryFiles = [
  ["third-party-notices.md", "../../THIRD-PARTY-NOTICES.md"],
  ["third-party-license-texts.txt", "../../THIRD-PARTY-LICENSE-TEXTS.txt"],
  ["LICENSE", "../../LICENSE"],
  ["NOTICE", "../../NOTICE"],
  ["sbom-npm.cdx.json", "../../docs/sbom-npm.cdx.json"],
  ["sbom-ove.cdx.json", "../../docs/sbom-ove.cdx.json"],
];
const extraRoot = path.join(appRoot, "dist", "package-extra");
const licenceStageRoot = path.join(extraRoot, "licences");

// The macOS Info.plist merge declares the native `.sdna` document type plus
// Open-With-only entries for the other supported formats. Electron Packager
// merges `extendInfo` into the app bundle's Info.plist during packaging.
const macosDocumentInfo = macosExtendInfo();

// Portable Windows directory artifacts have no installer. The per-user helper
// scripts ship beside the executable and resolve their own path at run time.
const windowsAssociationHelpers = ["register-sdna.ps1", "unregister-sdna.ps1"];
const windowsPackagingRoot = path.join(appRoot, "packaging", "windows");

// Defence in depth: the staged directory already contains only runtime files, so
// these patterns guard against a future change copying project sources or a
// dependency tree into the artifact.
const ignorePatterns = [
  /^\/dist\/package($|\/)/,
  /^\/dist\/package-stage($|\/)/,
  /^\/node_modules($|\/)/,
  /^\/src($|\/)/,
  /^\/test($|\/)/,
  /^\/scripts($|\/)/,
  /^\/test-results($|\/)/,
  /^\/playwright-report($|\/)/,
  /^\/(?:vite|vitest|playwright)\.config\.(?:mts|ts)$/,
  /^\/tsconfig[^/]*\.json$/,
];

function fail(message) {
  console.error(`package: ${message}`);
  process.exitCode = 1;
}

function selectAllTargets(state) {
  if (state.allSelected || state.selected.length > 0) {
    throw new Error("--all cannot be combined with --target");
  }
  state.allSelected = true;
  for (const target of TARGETS) state.selected.push(target);
}

function addSelectedTarget(state, argv, index) {
  if (state.allSelected) throw new Error("--all cannot be combined with --target");
  const value = argv[index + 1];
  if (value === undefined) throw new Error("--target requires platform/arch");
  const target = parseTarget(value);
  const alreadySelected = state.selected.some(
    (entry) => entry.platform === target.platform && entry.arch === target.arch,
  );
  if (!alreadySelected) {
    state.selected.push(target);
  }
}

function printUsage() {
  console.log(
    "usage: node scripts/package.mjs [--all] [--target <platform/arch>]... [--skip-build]",
  );
  console.log(`targets: ${TARGETS.map(formatTarget).join(", ")}`);
  process.exit(0);
}

const PACKAGE_ARG_HANDLERS = new Map([
  [
    "--all",
    (state) => {
      selectAllTargets(state);
      return 0;
    },
  ],
  [
    "--skip-build",
    (state) => {
      state.skipBuild = true;
      return 0;
    },
  ],
  [
    "--target",
    (state, argv, index) => {
      addSelectedTarget(state, argv, index);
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

function parseArgs(argv) {
  const state = { selected: [], skipBuild: false, allSelected: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const handler = PACKAGE_ARG_HANDLERS.get(argument);
    if (handler !== undefined) {
      index += handler(state, argv, index);
      continue;
    }
    if (argument.startsWith("--")) {
      throw new Error(`unknown option ${argument}`);
    }
    throw new Error(`unexpected argument ${argument}; use --target platform/arch`);
  }
  return {
    targets: state.selected.length > 0 ? state.selected : TARGETS,
    skipBuild: state.skipBuild,
  };
}

function parseTarget(value) {
  const target = TARGETS.find((entry) => formatTarget(entry) === value);
  if (target === undefined) {
    throw new Error(
      `unsupported target ${value}; expected one of ${TARGETS.map(formatTarget).join(", ")}`,
    );
  }
  return target;
}

function formatTarget({ platform, arch }) {
  return `${platform}/${arch}`;
}

function artifactDirectory(target) {
  return path.join(outRoot, `${artifactName}-${target.platform}-${target.arch}`);
}

function readDesktopPackage() {
  const manifestPath = path.join(appRoot, "package.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const electronVersion = manifest.devDependencies?.electron;
  if (typeof electronVersion !== "string" || !/^\d+\.\d+\.\d+$/.test(electronVersion)) {
    fail(`expected an exact electron devDependency in ${manifestPath}`);
    process.exit(1);
  }
  return { manifest, electronVersion };
}

function buildDesktop() {
  // Reason: npm is a .cmd shim on Windows and Node refuses to execute it
  // directly without a shell. The argument list is fixed and contains no
  // user-controlled text, so shell quoting is not a concern.
  const windows = process.platform === "win32";
  console.log("package: building desktop once (npm run build)");
  execFileSync(windows ? "npm.cmd" : "npm", ["run", "build"], {
    cwd: appRoot,
    stdio: "inherit",
    shell: windows,
  });
}

function stageRuntimeFiles() {
  rmSync(stageRoot, { recursive: true, force: true });
  mkdirSync(stageRoot, { recursive: true });
  cpSync(path.join(appRoot, "package.json"), path.join(stageRoot, "package.json"));
  for (const output of buildOutputs) {
    const source = path.join(appRoot, output);
    if (!statSync(source, { throwIfNoEntry: false })?.isDirectory()) {
      fail(`missing build output ${output}`);
      process.exit(1);
    }
    cpSync(source, path.join(stageRoot, output), { recursive: true });
  }
}

function stageWindowsAssociationHelpers(target, artifactPath) {
  if (target.platform !== "win32") return;
  for (const name of windowsAssociationHelpers) {
    const source = path.join(windowsPackagingRoot, name);
    if (!statSync(source, { throwIfNoEntry: false })?.isFile()) {
      fail(`missing Windows association helper ${source}`);
      process.exit(1);
    }
    cpSync(source, path.join(artifactPath, name));
  }
}

function stageLicenceInventory() {
  rmSync(licenceStageRoot, { recursive: true, force: true });
  mkdirSync(licenceStageRoot, { recursive: true });
  for (const [name, source] of licenceInventoryFiles) {
    const from = path.join(appRoot, source);
    if (!statSync(from, { throwIfNoEntry: false })?.isFile()) {
      fail(`missing licence inventory file ${source}`);
      process.exit(1);
    }
    const destination = path.join(licenceStageRoot, name);
    mkdirSync(path.dirname(destination), { recursive: true });
    cpSync(from, destination);
  }
}

function artifactSize(root) {
  let bytes = 0;
  let files = 0;
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const entryPath = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(entryPath);
      else {
        // Count symlinked framework entries (present in the macOS bundle) as
        // files without following them.
        bytes += lstatSync(entryPath).size;
        files += 1;
      }
    }
  };
  walk(root);
  return { bytes, files };
}

function writeBuildReport(target, artifactPath) {
  const { bytes, files } = artifactSize(artifactPath);
  const mebibytes = Number((bytes / (1024 * 1024)).toFixed(1));
  const report = {
    platform: target.platform,
    arch: target.arch,
    artifact: artifactPath,
    executable: executablePathFor(target, artifactPath),
    bytes,
    mebibytes,
    files,
  };
  mkdirSync(reportRoot, { recursive: true });
  const reportPath = path.join(reportRoot, `build-${path.basename(artifactPath)}.json`);
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  return { ...report, reportPath };
}

function iconPathFor(target) {
  const iconName = target.platform === "win32" ? "icon.ico" : "icon.icns";
  return path.resolve(appRoot, "../../assets/slapgene", iconName);
}

function executablePathFor(target, artifactPath) {
  if (target.platform === "darwin") {
    return path.join(artifactPath, `${artifactName}.app`, "Contents", "MacOS", executableName);
  }
  if (target.platform === "win32") return path.join(artifactPath, `${executableName}.exe`);
  return path.join(artifactPath, executableName);
}

async function packageTarget(target, electronVersion, appVersion) {
  const artifactPath = artifactDirectory(target);
  rmSync(artifactPath, { recursive: true, force: true });
  console.log(`package: packaging ${formatTarget(target)}`);
  const outputPaths = await packager({
    dir: stageRoot,
    out: outRoot,
    platform: target.platform,
    arch: target.arch,
    electronVersion,
    appVersion,
    name: artifactName,
    executableName,
    ...(target.platform === "darwin"
      ? { appBundleId: "io.github.lambda-biolab.SlapGene", extendInfo: macosDocumentInfo }
      : {}),
    ...(target.platform === "linux" ? {} : { icon: iconPathFor(target) }),
    // Windows metadata is supplied explicitly so packaging on Linux does not
    // depend on an inferred `author` field. This is version metadata, not signing.
    win32metadata: {
      CompanyName: artifactName,
      FileDescription: `${artifactName} Desktop`,
      OriginalFilename: `${executableName}.exe`,
      ProductName: artifactName,
      InternalName: executableName,
    },
    asar: false,
    prune: true,
    junk: true,
    overwrite: true,
    extraResource: [licenceStageRoot],
    ignore: ignorePatterns,
  });

  if (outputPaths.length !== 1) {
    throw new Error(
      `expected exactly one packaged artifact for ${formatTarget(target)}, got ${outputPaths.length}`,
    );
  }
  const packagedPath = outputPaths[0];
  if (path.resolve(packagedPath) !== path.resolve(artifactPath)) {
    throw new Error(`unexpected artifact path ${packagedPath} (expected ${artifactPath})`);
  }
  stageWindowsAssociationHelpers(target, packagedPath);
  const executablePath = executablePathFor(target, packagedPath);
  if (!statSync(executablePath, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`packaged executable not found at ${executablePath}`);
  }
  return packageResult(target, packagedPath);
}

function packageResult(target, artifactPath) {
  const report = writeBuildReport(target, artifactPath);
  console.log(
    `package: ${formatTarget(target)} -> ${report.artifact} ` +
      `(${report.bytes} bytes, ${report.mebibytes} MiB, ${report.files} files)`,
  );
  console.log(`package: ${formatTarget(target)} executable ${report.executable}`);
  return report;
}

async function main() {
  const { targets, skipBuild } = parseArgs(process.argv.slice(2));
  const { manifest, electronVersion } = readDesktopPackage();
  if (!skipBuild) buildDesktop();
  stageRuntimeFiles();
  stageLicenceInventory();
  mkdirSync(outRoot, { recursive: true });

  const reports = [];
  for (const target of targets) {
    reports.push(await packageTarget(target, electronVersion, manifest.version));
  }

  console.log("package: summary");
  for (const report of reports) {
    console.log(
      `package:   ${report.platform}/${report.arch}  ${report.mebibytes} MiB  ` +
        `${report.files} files  ${report.artifact}`,
    );
  }
  console.log(`package: ${reports.length} artifact(s), reports in ${reportRoot}`);
}

try {
  await main();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
