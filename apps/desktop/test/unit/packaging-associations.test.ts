import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { FORMAT_CATALOGUE } from "../../src/shared/format-catalogue";
import {
  NATIVE_ASSOCIATION,
  OPEN_WITH_ASSOCIATIONS,
  allExtensions,
  linuxMimeTypeLine,
  linuxMimeTypesXml,
  macosExtendInfo,
  openWithExtensions,
} from "../../scripts/platform-associations.mjs";

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function read(relativePath: string): string {
  return readFileSync(path.join(appRoot, relativePath), "utf8");
}

describe("platform association metadata", () => {
  it("mirrors every currently supported standalone desktop format and adds none", () => {
    const catalogueExtensions = FORMAT_CATALOGUE.flatMap((entry) =>
      entry.extensions.map((extension) => extension.replace(/^\./u, "")),
    ).sort();
    expect(allExtensions().sort()).toEqual(catalogueExtensions);
    expect(NATIVE_ASSOCIATION.extensions).toEqual(["sdna"]);
    expect(openWithExtensions()).not.toContain("sdna");
    expect(allExtensions()).not.toContain("opengene");
    expect(openWithExtensions()).not.toContain("ab1");
    expect(openWithExtensions()).not.toContain("scf");
  });

  it("declares the Linux MIME type, Open-With types and desktop entry from one table", () => {
    const desktop = read("packaging/linux/io.github.lambda_biolab.SlapGene.desktop");
    const mime = read("packaging/linux/io.github.lambda_biolab.SlapGene.xml");
    const debScript = read("scripts/package-deb.mjs");

    expect(desktop).toContain("Exec=/usr/bin/slapgene %U");
    expect(desktop).toContain(linuxMimeTypeLine());
    expect(mime).toBe(linuxMimeTypesXml());
    expect(mime).toContain('<glob pattern="*.sdna"/>');
    expect(mime).not.toContain(".opengene");
    for (const extension of allExtensions().filter((ext) => ext !== "txt")) {
      expect(mime).toContain(`<glob pattern="*.${extension}"/>`);
    }
    expect(debScript).toContain('"mime", "packages"');
    expect(debScript).toContain("io.github.lambda_biolab.SlapGene.xml");
    expect(debScript).toContain("update-mime-database");
  });

  it("ships Windows per-user helpers that preserve defaults and cover Open-With formats", () => {
    const register = read("packaging/windows/register-sdna.ps1");
    const unregister = read("packaging/windows/unregister-sdna.ps1");

    expect(register).toContain("Join-Path $PSScriptRoot 'slapgene.exe'");
    expect(register).toContain("HKCU:\\Software\\Classes");
    expect(register).toContain('"{0}" "%1"');
    expect(register).toContain("OpenWithProgids");
    expect(register).toContain("IsNullOrEmpty($existingDefault) -or $existingDefault -eq $progId");
    expect(register).not.toContain('Set-ItemProperty -Path "$classes\\$extension"');
    expect(register).not.toContain(".opengene");
    for (const extension of openWithExtensions()) {
      expect(register).toContain(`'.${extension}'`);
      expect(unregister).toContain(`'.${extension}'`);
    }
    expect(unregister).toContain("Remove-Item");
    expect(unregister).toContain(".sdna");
    expect(unregister).toContain("GetValueNames");
    expect(unregister).toContain("DeleteValue");
    expect(unregister).toContain("(Get-DefaultValue $nativePath) -eq $progId");
    expect(unregister).not.toContain(".opengene");
  });

  it("merges the macOS owner type and Open-With entries through Packager extendInfo", () => {
    const packageScript = read("scripts/package.mjs");
    const extendInfo = macosExtendInfo();

    expect(packageScript).toContain("extendInfo: macosDocumentInfo");
    expect(packageScript).toContain("macosExtendInfo()");
    expect(extendInfo.CFBundleDocumentTypes).toHaveLength(1 + OPEN_WITH_ASSOCIATIONS.length);
    expect(extendInfo.CFBundleDocumentTypes[0]).toMatchObject({
      LSHandlerRank: "Owner",
      LSItemContentTypes: [NATIVE_ASSOCIATION.macosUti],
      CFBundleTypeExtensions: ["sdna"],
    });
    expect(extendInfo.UTExportedTypeDeclarations).toHaveLength(1);
    expect(JSON.stringify(extendInfo)).not.toContain(".opengene");

    const openWithTypes = extendInfo.CFBundleDocumentTypes.slice(1);
    expect(openWithTypes.every((entry) => entry.LSHandlerRank === "Alternate")).toBe(true);
    expect(openWithTypes.flatMap((entry) => entry.CFBundleTypeExtensions).sort()).toEqual(
      openWithExtensions().sort(),
    );
    expect(
      openWithTypes.every(
        (entry) => entry.LSItemContentTypes === undefined && !("macosUti" in entry),
      ),
    ).toBe(true);
  });

  it("registers package commands for every declared platform target", () => {
    const scripts = JSON.parse(read("package.json")).scripts as Record<string, string>;
    expect(scripts["package:deb"]).toBe("node scripts/package-deb.mjs");
    expect(scripts["package:rpm"]).toBe("node scripts/package-rpm.mjs");
    expect(scripts["package:appimage"]).toBe("node scripts/package-appimage.mjs");
    expect(scripts["package:flatpak"]).toBe("node scripts/package-flatpak.mjs");
    expect(scripts["package:dmg"]).toBe("node scripts/package-dmg.mjs");
    expect(scripts["package:windows"]).toBe("node scripts/package-windows.mjs");
    for (const script of [
      "package-deb.mjs",
      "package-rpm.mjs",
      "package-appimage.mjs",
      "package-flatpak.mjs",
      "package-dmg.mjs",
      "package-windows.mjs",
    ]) {
      expect(() => read(`scripts/${script}`)).not.toThrow();
    }
    const flatpakManifest = read("packaging/flatpak/io.github.lambda_biolab.SlapGene.yml");
    expect(flatpakManifest).toContain("app-id: io.github.lambda_biolab.SlapGene");
    expect(flatpakManifest).toContain("runtime: org.freedesktop.Platform");
    expect(flatpakManifest).toContain("base: org.electronjs.Electron2.BaseApp");
    expect(flatpakManifest).toContain("base-version: '25.08'");
    expect(flatpakManifest).toContain("command: slapgene");
    expect(flatpakManifest).toContain('exec zypak-wrapper /app/opt/slapgene/slapgene "$@"');
    expect(flatpakManifest).toContain("install -Dm755 slapgene /app/bin/slapgene");
    expect(flatpakManifest).not.toContain("ln -s ../opt/slapgene/slapgene /app/bin/slapgene");
    expect(flatpakManifest).toContain("rm -f /app/opt/slapgene/chrome-sandbox");
    expect(flatpakManifest).not.toContain("--no-sandbox");
    expect(flatpakManifest).toContain("--filesystem=home");
    expect(flatpakManifest).toContain("--device=dri");
    expect(flatpakManifest).not.toContain("--share=network");
    expect(flatpakManifest).not.toContain("--device=all");
    expect(flatpakManifest).not.toContain("--filesystem=host");
    const nsis = read("packaging/windows/installer.nsi");
    expect(nsis).toContain("RequestExecutionLevel user");
    expect(nsis).toContain("register-sdna.ps1");
    expect(nsis).toContain("unregister-sdna.ps1");
    expect(nsis).not.toContain("RequestExecutionLevel admin");
  });
});
