# Platform packaging and qualification

SlapGene 0.1.0 binaries have not been released. Packaging targets and test
evidence are not the same as native operating-system qualification. Hosted CI
workflow definitions build native Ubuntu x64 and arm64 (portable archive, `.deb`,
RPM and AppImage), Windows x64 and macOS x64/arm64 candidates and stage a private
checksum-verified workflow artifact. The Linux package jobs download the
official AppImage project x86_64 or aarch64 `appimagetool` and matching AppImage
Type 2 runtime to runner temp and verify both pinned SHA-256 digests before
setting `APPIMAGE_TOOL` and `APPIMAGETOOL_RUNTIME_FILE`. Linux arm64 uses the
`ubuntu-24.04-arm` GitHub-hosted runner; its included ARM quota is unverified,
those jobs have not been launched, and native ARM64 qualification is pending.
Hosted execution has not run and a hosted build, content check or checksum is not
native install or launch qualification. Rebuild and rerun the applicable checks
on the final combined candidate before making a release-support claim.

## Targets

| Platform target              | Packaging target                    | Current evidence                                                                                                                                                                                                            | Remaining qualification                                                                                                                  |
| ---------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Linux x64                    | Portable directory                  | Final packaged Electron smoke passed under Xvfb. OS-open tests passed in the earlier packaging lane; the final-candidate OS-open rerun could not start Xvfb on the host.                                                    | Native desktop-session behavior has not been separately qualified. Re-run OS-open under a working Xvfb session.                          |
| Linux arm64                  | Portable directory                  | Packaging target and verification CLI configuration added; no native `ubuntu-24.04-arm` run executed.                                                                                                                     | Native ARM64 packaged smoke, OS-open and desktop-session qualification; confirm included GitHub-hosted ARM quota.                        |
| Debian / Ubuntu x64          | `.deb`                              | Final `.deb` built in a Debian 12 container; dependency alternatives were verified by install/remove in Debian 12 and Ubuntu 24.04 containers. Earlier extracted-payload smoke passed under Xvfb.                           | No native host GUI launch or AppArmor enforcement. Container install is package-manager validation, not desktop runtime qualification.   |
| Debian / Ubuntu arm64        | `.deb`                              | Builder emits `Architecture: arm64` and an `arm64` filename; no native ARM64 install or launch executed.                                                                                                                     | Native ARM64 install, launch and AppArmor qualification.                                                                                 |
| Fedora / RHEL-compatible x64 | `.rpm`                              | Final RPM built on Fedora 44; container install/remove passed in a disposable Fedora 44 rootless container after installing declared runtime dependencies. Earlier lane extracted payload passed packaged smoke under Xvfb. | No native host install or launch; extracted-payload and container checks do not replace native host testing.                             |
| Fedora / RHEL-compatible arm64 | `.rpm`                            | Builder emits `BuildArch: aarch64` and an `aarch64` filename; no native ARM64 build, install or launch executed.                                                                                                             | Native ARM64 build, install and launch qualification.                                                                                    |
| General Linux x64            | AppImage                            | Final AppImage built with `appimagetool`; earlier lane launched it with `APPIMAGE_EXTRACT_AND_RUN=1` and passed packaged smoke under Xvfb.                                                                                  | Final-candidate launch after the last integration was not rerun; FUSE mount behavior and signing have not been tested.                   |
| General Linux arm64          | AppImage                            | Builder configured for `ARCH=aarch64` with SHA-256-pinned aarch64 `appimagetool` and Type 2 runtime; no native ARM64 build or launch executed.                                                                             | Native ARM64 AppImage build, launch, FUSE behavior and signing qualification.                                                            |
| Sandboxed Linux x64          | Flatpak                             | Bundle built with Electron BaseApp 25.08 and the Zypak wrapper; installed with `flatpak install --user` and launched under Xvfb. The SlapGene window opened and the Chromium renderer reported `--enable-sandbox`; no `--no-sandbox` switch was used. | Native desktop-session launch (X11/Wayland) has not been separately tested; re-run on the final combined candidate.                      |
| Windows x64                  | Portable ZIP and per-user installer | Final portable ZIP built and archive integrity passed; NSIS installer script and per-user association helpers are present. The NSIS installer was not built (`makensis` absent).                                            | No Windows host, PowerShell or `makensis` was available. Install, launch, association and uninstall have not been run natively.          |
| macOS x64 / arm64            | Application bundles and DMG         | Final bundles and association metadata were content-checked; DMG was staged on Linux but not created.                                                                                                                       | No macOS launch, system menu or install test. DMG creation needs `hdiutil`; signing, notarization and Gatekeeper checks remain separate. |

The Linux arm64 targets match the x64 release formats (portable tarball, `.deb`,
RPM and AppImage); 32-bit ARM (`armv7l`) is excluded. Flatpak remains x64-only
and outside the release candidate. The Linux smoke results are automated payload
executions, not native desktop session evidence. Windows and macOS are content
checks only. RPM extracted-payload and container checks do not replace native
host installation and launch testing. No ARM64 row above represents a native ARM
run.

## File associations

`.sdna` is the native owned association. The current packaging metadata offers
other supported standalone formats through Open With, without replacing their
default handlers. Windows per-user registration is intended for the installer;
portable users may register manually. Uninstall removes only SlapGene-owned
registration. Details on file-format behavior and preservation limits are in
the [compatibility guide](formats/compatibility.md).

## Flatpak sandbox

The Flatpak build uses the original Chromium sandbox rather than `--no-sandbox`.
The manifest pins `org.electronjs.Electron2.BaseApp` `25.08` and launches
`/app/bin/slapgene` through that base app's `zypak-wrapper`; the packaged
`chrome-sandbox` helper is removed because the Zypak path replaces it. The
wrapper is generated by both the manifest and the CLI fallback in
`package-flatpak.mjs`. A packaged bundle installed to a temporary user
installation launched under Xvfb, opened the SlapGene window, and showed the
Chromium renderer running with `--enable-sandbox`. Native desktop-session launch
(X11/Wayland) and the final combined-candidate rerun remain to be checked; do
not claim broader Flatpak qualification beyond that evidence.

## Hosted packaged smoke

The private CI platform matrix runs `packaged.spec.ts` against the Linux x64 and
arm64 AppImages, Windows packaged executable and macOS bundle that matches the
native runner architecture. The smoke step checks the runner's Node
`process.arch` against the matrix architecture before launch. This validates
launch, packaged identity, security posture, and the app shell from the artifact
rather than the development checkout. The `ubuntu-24.04-arm` matrix entry is
configured but has not been run because included GitHub-hosted ARM quota is
unverified; no native ARM64 smoke is claimed. The workflow change is not yet
hosted, so no passing Windows/macOS smoke is claimed. These checks do not install
or uninstall the NSIS installer or DMG, activate installed file associations, or
prove native menu/full-screen and desktop session behavior.

## Signing and release

No Windows Authenticode or Apple Developer ID signing, macOS notarization,
Gatekeeper verification, or updater qualification is claimed. These require
separate platform credentials and owner authorization. The manual release
workflow is nonpublishing by default; repository visibility and release
publication remain owner-controlled.
