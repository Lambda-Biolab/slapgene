import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import {
  NATIVE_ASSOCIATION,
  allExtensions,
  linuxMimeTypes,
  macosExtendInfo,
} from "../../scripts/platform-associations.mjs";

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const temporaryDirectories: string[] = [];
// Host-specific package builders reject other targets; keep their tests from
// failing the cross-platform workspace check on unsupported hosts.
const linuxIt = it.skipIf(process.platform !== "linux");
const notWindowsIt = it.skipIf(process.platform === "win32");
const notDarwinIt = it.skipIf(process.platform === "darwin");

function tempDir(): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), "slapgene-packaging-"));
  temporaryDirectories.push(directory);
  return directory;
}

function writeText(filePath: string, content: string, mode?: number): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, content, "utf8");
  if (mode !== undefined) chmodSync(filePath, mode);
}

function writeExecutable(filePath: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, "#!/bin/sh\nexit 0\n", "utf8");
  chmodSync(filePath, 0o755);
}

function linuxFixture(): string {
  const payload = path.join(tempDir(), "SlapGene-linux-x64");
  writeExecutable(path.join(payload, "slapgene"));
  writeText(path.join(payload, "resources", "app", "package.json"), "{}\n");
  return payload;
}

function windowsFixture(): string {
  const payload = path.join(tempDir(), "SlapGene-win32-x64");
  writeText(path.join(payload, "slapgene.exe"), "MZ fixture\n");
  for (const script of ["register-sdna.ps1", "unregister-sdna.ps1"]) {
    cpSync(path.join(appRoot, "packaging", "windows", script), path.join(payload, script));
  }
  writeText(path.join(payload, "resources", "app", "package.json"), "{}\n");
  writeText(
    path.join(payload, "resources", "licences", "third-party-notices.md"),
    "notices fixture\n",
  );
  return payload;
}

function macInfoPlist(): string {
  const extendInfo = macosExtendInfo();
  const documentTypes = extendInfo.CFBundleDocumentTypes.map((entry) => {
    const contentTypes = entry.LSItemContentTypes
      ? `<key>LSItemContentTypes</key><array>${entry.LSItemContentTypes.map(
          (value) => `<string>${value}</string>`,
        ).join("")}</array>`
      : "";
    return [
      "<dict>",
      `<key>CFBundleTypeName</key><string>${entry.CFBundleTypeName}</string>`,
      `<key>LSHandlerRank</key><string>${entry.LSHandlerRank}</string>`,
      contentTypes,
      `<key>CFBundleTypeExtensions</key><array>${entry.CFBundleTypeExtensions.map(
        (extension) => `<string>${extension}</string>`,
      ).join("")}</array>`,
      "</dict>",
    ].join("");
  }).join("");
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<plist version="1.0"><dict>',
    "<key>CFBundleIdentifier</key><string>io.github.lambda-biolab.SlapGene</string>",
    `<key>CFBundleDocumentTypes</key><array>${documentTypes}</array>`,
    "<key>UTExportedTypeDeclarations</key><array><dict>",
    `<key>UTTypeIdentifier</key><string>${NATIVE_ASSOCIATION.macosUti}</string>`,
    "</dict></array>",
    "</dict></plist>",
    "",
  ].join("\n");
}

function macFixture(): string {
  const payload = path.join(tempDir(), "SlapGene-darwin-x64");
  const contents = path.join(payload, "SlapGene.app", "Contents");
  writeExecutable(path.join(contents, "MacOS", "slapgene"));
  writeText(path.join(contents, "Info.plist"), macInfoPlist());
  return payload;
}

function runScript(script: string, args: readonly string[], env: NodeJS.ProcessEnv = process.env) {
  return spawnSync(process.execPath, [path.join(appRoot, "scripts", script), ...args], {
    cwd: appRoot,
    encoding: "utf8",
    env,
  });
}

function writeRecordingFlatpak(binDir: string): void {
  mkdirSync(binDir, { recursive: true });
  const executable = path.join(binDir, "flatpak");
  writeFileSync(
    executable,
    [
      "#!/bin/sh",
      'printf \'%s\\n\' "$*" >> "$FLATPAK_TEST_LOG"',
      'if [ "$1" = "build-bundle" ]; then printf fixture > "$4"; fi',
      "exit 0",
      "",
    ].join("\n"),
    "utf8",
  );
  chmodSync(executable, 0o755);
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("platform package builders", () => {
  linuxIt("stages a Debian root with all associations, icons and maintainer scripts", () => {
    const payload = linuxFixture();
    const root = path.join(tempDir(), "deb-root");
    const result = runScript("package-deb.mjs", [
      "--stage-only",
      "--payload",
      payload,
      "--root",
      root,
      "--version",
      "9.9.9",
    ]);

    expect(result.status, result.stderr).toBe(0);
    const control = readFileSync(path.join(root, "DEBIAN", "control"), "utf8");
    expect(control).toContain("Package: slapgene");
    expect(control).toContain("Version: 9.9.9");
    expect(control).toContain("libasound2t64 | libasound2");
    expect(control).toContain("libgtk-3-0 | libgtk-3-0t64");
    expect(statSync(path.join(root, "DEBIAN", "postinst")).mode & 0o111).toBeGreaterThan(0);
    expect(readFileSync(path.join(root, "DEBIAN", "postinst"), "utf8")).toContain(
      "update-mime-database",
    );
    const desktop = readFileSync(
      path.join(root, "usr", "share", "applications", "io.github.lambda_biolab.SlapGene.desktop"),
      "utf8",
    );
    for (const mimeType of linuxMimeTypes()) expect(desktop).toContain(mimeType);
    const mime = readFileSync(
      path.join(root, "usr", "share", "mime", "packages", "io.github.lambda_biolab.SlapGene.xml"),
      "utf8",
    );
    for (const extension of allExtensions().filter((ext) => ext !== "txt")) {
      expect(mime).toContain(`*.${extension}`);
    }
    expect(mime).not.toContain(".opengene");
    expect(
      existsSync(
        path.join(
          root,
          "usr",
          "share",
          "icons",
          "hicolor",
          "16x16",
          "apps",
          "io.github.lambda_biolab.SlapGene.png",
        ),
      ),
    ).toBe(true);
    expect(
      existsSync(
        path.join(
          root,
          "usr",
          "share",
          "icons",
          "hicolor",
          "512x512",
          "apps",
          "io.github.lambda_biolab.SlapGene.png",
        ),
      ),
    ).toBe(true);
    expect(
      existsSync(
        path.join(
          root,
          "usr",
          "share",
          "icons",
          "hicolor",
          "scalable",
          "apps",
          "io.github.lambda_biolab.SlapGene.svg",
        ),
      ),
    ).toBe(true);
    expect(existsSync(path.join(root, "etc", "apparmor.d", "slapgene"))).toBe(true);
    expect(lstatSync(path.join(root, "usr", "bin", "slapgene")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(path.join(root, "usr", "bin", "slapgene"))).toBe("/opt/slapgene/slapgene");
  });

  linuxIt("stages an RPM spec covering the packaged payload and desktop integration", () => {
    const payload = linuxFixture();
    const root = path.join(tempDir(), "rpmbuild");
    const result = runScript("package-rpm.mjs", [
      "--stage-only",
      "--payload",
      payload,
      "--root",
      root,
      "--version",
      "9.9.9",
    ]);

    expect(result.status, result.stderr).toBe(0);
    const spec = readFileSync(path.join(root, "SPECS", "slapgene.spec"), "utf8");
    expect(spec).toContain("Name: slapgene");
    expect(spec).toContain("Version: 9.9.9");
    expect(spec).toContain("AutoReqProv: no");
    expect(spec).toContain("/opt/slapgene");
    expect(spec).toContain("io.github.lambda_biolab.SlapGene.desktop");
    expect(spec).toContain("io.github.lambda_biolab.SlapGene.xml");
    expect(spec).toContain("update-mime-database");
    expect(spec).toContain("%postun");
    expect(spec).not.toContain(".opengene");

    const missing = runScript("package-rpm.mjs", [
      "--stage-only",
      "--payload",
      path.join(tempDir(), "missing"),
      "--root",
      path.join(tempDir(), "rpm-missing"),
    ]);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("missing payload executable");
  });

  linuxIt("stages an AppImage AppDir with executable launcher, desktop entry and icons", () => {
    const payload = linuxFixture();
    const appDir = path.join(tempDir(), "SlapGene.AppDir");
    const result = runScript("package-appimage.mjs", [
      "--skip-image",
      "--payload",
      payload,
      "--appdir",
      appDir,
      "--version",
      "9.9.9",
    ]);

    expect(result.status, result.stderr).toBe(0);
    const appRun = path.join(appDir, "AppRun");
    expect(readFileSync(appRun, "utf8")).toContain('exec "$APPDIR/slapgene" "$@"');
    expect(statSync(appRun).mode & 0o111).toBeGreaterThan(0);
    const desktop = readFileSync(
      path.join(appDir, "io.github.lambda_biolab.SlapGene.desktop"),
      "utf8",
    );
    expect(desktop).toContain("Exec=slapgene %U");
    expect(desktop).toContain("X-AppImage-Version=9.9.9");
    for (const mimeType of linuxMimeTypes()) expect(desktop).toContain(mimeType);
    expect(existsSync(path.join(appDir, ".DirIcon"))).toBe(true);
    expect(existsSync(path.join(appDir, "io.github.lambda_biolab.SlapGene.png"))).toBe(true);
    expect(
      existsSync(
        path.join(
          appDir,
          "usr",
          "share",
          "mime",
          "packages",
          "io.github.lambda_biolab.SlapGene.xml",
        ),
      ),
    ).toBe(true);
    expect(
      readFileSync(path.join(appDir, "io.github.lambda_biolab.SlapGene.desktop"), "utf8"),
    ).not.toContain(".opengene");

    const noTool = runScript("package-appimage.mjs", [
      "--payload",
      payload,
      "--appdir",
      path.join(tempDir(), "AppDir-no-tool"),
      "--out",
      path.join(tempDir(), "SlapGene.AppImage"),
    ]);
    expect(noTool.status).toBe(1);
    expect(noTool.stderr).toContain("appimagetool not found");
  });

  linuxIt(
    "stages a Flatpak source tree with desktop metadata and visible manifest contract",
    () => {
      const payload = linuxFixture();
      const source = path.join(tempDir(), "flatpak-source");
      const result = runScript("package-flatpak.mjs", [
        "--stage-only",
        "--payload",
        payload,
        "--source",
        source,
        "--version",
        "9.9.9",
      ]);

      expect(result.status, result.stderr).toBe(0);
      expect(existsSync(path.join(source, "payload", "slapgene"))).toBe(true);
      const desktop = readFileSync(path.join(source, "desktop"), "utf8");
      expect(desktop).toContain("Exec=slapgene %U");
      for (const mimeType of linuxMimeTypes()) expect(desktop).toContain(mimeType);
      expect(readFileSync(path.join(source, "mime"), "utf8")).toContain('pattern="*.sdna"');
      expect(readFileSync(path.join(source, "mime"), "utf8")).not.toContain(".opengene");
      for (const size of [16, 32, 48, 64, 128, 256, 512]) {
        expect(existsSync(path.join(source, "icons", `icon-${size}.png`))).toBe(true);
      }
      const manifest = readFileSync(
        path.join(appRoot, "packaging", "flatpak", "io.github.lambda_biolab.SlapGene.yml"),
        "utf8",
      );
      expect(manifest).toContain("base: org.electronjs.Electron2.BaseApp");
      expect(manifest).toContain("base-version: '25.08'");
      expect(manifest).toContain('exec zypak-wrapper /app/opt/slapgene/slapgene "$@"');
      expect(manifest).not.toContain("--no-sandbox");
    },
  );

  linuxIt("builds Flatpak through the CLI fallback with the base app and Zypak wrapper", () => {
    const payload = linuxFixture();
    const temp = tempDir();
    const binDir = path.join(temp, "bin");
    const logPath = path.join(temp, "flatpak.log");
    writeRecordingFlatpak(binDir);
    const out = path.join(temp, "SlapGene.flatpak");
    const result = runScript(
      "package-flatpak.mjs",
      [
        "--payload",
        payload,
        "--source",
        path.join(temp, "flatpak-source"),
        "--build-dir",
        path.join(temp, "flatpak-build"),
        "--repo",
        path.join(temp, "flatpak-repo"),
        "--out",
        out,
        "--version",
        "9.9.9",
      ],
      {
        ...process.env,
        PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`,
        FLATPAK_TEST_LOG: logPath,
      },
    );

    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(out)).toBe(true);
    const log = readFileSync(logPath, "utf8");
    const lines = log.split("\n");
    const buildInit = lines.find((line) => line.startsWith("build-init "));
    expect(buildInit).toContain("--base=org.electronjs.Electron2.BaseApp");
    expect(buildInit).toContain("--base-version=25.08");
    expect(log).toContain('exec zypak-wrapper /app/opt/slapgene/slapgene "$@"');
    expect(log).toContain("rm -f /app/opt/slapgene/chrome-sandbox");
    expect(log).not.toContain("ln -s ../opt/slapgene/slapgene /app/bin/slapgene");
    expect(log).not.toContain("--no-sandbox");
    expect(log).toContain("build-finish --command=slapgene");
    expect(log).not.toContain("--filesystem=host");
    expect(log).not.toContain("--device=all");
  });

  notWindowsIt(
    "stages a DMG layout and rejects a bundle without the Open-With document types",
    () => {
      const payload = macFixture();
      const stage = path.join(tempDir(), "dmg-stage");
      const result = runScript("package-dmg.mjs", [
        "--stage-only",
        "--arch",
        "x64",
        "--payload",
        payload,
        "--stage",
        stage,
      ]);

      expect(result.status, result.stderr).toBe(0);
      expect(existsSync(path.join(stage, "SlapGene.app", "Contents", "MacOS", "slapgene"))).toBe(
        true,
      );
      expect(lstatSync(path.join(stage, "Applications")).isSymbolicLink()).toBe(true);
      expect(readlinkSync(path.join(stage, "Applications"))).toBe("/Applications");

      const broken = macFixture();
      const plistPath = path.join(broken, "SlapGene.app", "Contents", "Info.plist");
      writeText(plistPath, readFileSync(plistPath, "utf8").replace("<string>gb</string>", ""));
      const rejected = runScript("package-dmg.mjs", [
        "--stage-only",
        "--arch",
        "x64",
        "--payload",
        broken,
        "--stage",
        path.join(tempDir(), "dmg-broken"),
      ]);
      expect(rejected.status).toBe(1);
      expect(rejected.stderr).toContain("Open-With extension gb");
    },
  );

  notDarwinIt(
    "validates Windows helpers, packages portable zip, and keeps installer optional",
    () => {
      const payload = windowsFixture();
      const valid = runScript("package-windows.mjs", ["--validate-only", "--payload", payload]);
      expect(valid.status, valid.stderr).toBe(0);
      expect(valid.stdout).toContain("validated");

      const broken = windowsFixture();
      const registerPath = path.join(broken, "register-sdna.ps1");
      writeText(registerPath, readFileSync(registerPath, "utf8").replace("'.gb',", ""));
      const invalid = runScript("package-windows.mjs", ["--validate-only", "--payload", broken]);
      expect(invalid.status).toBe(1);
      expect(invalid.stderr).toContain(".gb");

      const zipCheck = spawnSync("zip", ["-v"], { encoding: "utf8" });
      if (process.platform === "win32" || zipCheck.status === 0) {
        const portableOut = path.join(tempDir(), "portable.zip");
        const portable = runScript("package-windows.mjs", [
          "--skip-installer",
          "--payload",
          payload,
          "--portable-out",
          portableOut,
          "--version",
          "9.9.9",
        ]);
        expect(portable.status, portable.stderr).toBe(0);
        expect(statSync(portableOut).size).toBeGreaterThan(0);
        expect(readFileSync(portableOut).subarray(0, 4)).toEqual(
          Buffer.from([0x50, 0x4b, 0x03, 0x04]),
        );
      }
    },
  );
});
