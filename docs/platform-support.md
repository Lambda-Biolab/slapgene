# Platform packaging and qualification

No official SlapGene 0.1.0 release has been published. Packaging targets and
test evidence are not the same as native operating-system qualification. Hosted CI
builds Ubuntu x64 and arm64 (portable archive, `.deb`, RPM and AppImage), Windows
x64 (portable ZIP and NSIS installer) and macOS x64/arm64 (bundle and DMG)
candidates on hosted runners and stages checksum-verified workflow artifacts. As
the repository is public, workflow logs and artifacts are public too. The Linux
package jobs download the official AppImage project x86_64 or aarch64 `appimagetool` and
matching AppImage Type 2 runtime to runner temp and verify both pinned SHA-256
digests before setting `APPIMAGE_TOOL` and `APPIMAGETOOL_RUNTIME_FILE`. Linux
arm64 uses the public GitHub-hosted `ubuntu-24.04-arm` runner. The
[PR #27 hosted run](https://github.com/Lambda-Biolab/slapgene/actions/runs/53206592095)
on 1 January 2027 passed all five platform package jobs and the hosted smoke
checks described below. A hosted build, content check, checksum or packaged smoke
is not native install, desktop-session or release qualification. Rebuild and
rerun the applicable checks on the final combined candidate before making a
release-support claim. For downloads and build options, see
[Installation](installation.md).

## Targets

| Platform target                | Packaging target                    | Current evidence                                                                                                                                                                                                                                                                                                                                                | Remaining qualification                                                                                                                                                                                               |
| ------------------------------ | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux x64                      | Portable directory                  | Hosted PR #27 run (1 January 2027): comprehensive Linux x64 packaged Electron smoke passed under Xvfb, and the linux/x64 job built and verified the portable bundle. Earlier local final packaged Electron smoke passed under Xvfb; OS-open tests passed in the earlier packaging lane, but the final-candidate OS-open rerun could not start Xvfb on the host. | Hosted smoke is an automated payload execution rather than native desktop-session qualification. Re-run OS-open under a working Xvfb session and qualify native desktop-session behavior.                             |
| Linux arm64                    | Portable directory                  | Hosted PR #27 run on `ubuntu-24.04-arm` built and verified the arm64 portable bundle and passed the arm64 AppImage packaged smoke under Xvfb with `APPIMAGE_EXTRACT_AND_RUN=1`. No direct arm64 portable-bundle launch recorded.                                                                                                                                | Direct arm64 portable-bundle launch, OS-open, installed `.deb`/RPM and native desktop-session qualification.                                                                                                          |
| Debian / Ubuntu x64            | `.deb`                              | Hosted PR #27 run built and uploaded the x64 `.deb`. Earlier local final `.deb` built in a Debian 12 container; dependency alternatives were verified by install/remove in Debian 12 and Ubuntu 24.04 containers. Earlier extracted-payload smoke passed under Xvfb.                                                                                            | No native host GUI launch or AppArmor enforcement. Container install is package-manager validation, not desktop runtime qualification; hosted smoke launched the AppImage, not the `.deb`.                            |
| Debian / Ubuntu arm64          | `.deb`                              | Hosted PR #27 run on `ubuntu-24.04-arm` built and uploaded the arm64 `.deb`; builder emits `Architecture: arm64` and an `arm64` filename. No native ARM64 install or launch executed.                                                                                                                                                                           | Native ARM64 `.deb` install, launch and AppArmor qualification.                                                                                                                                                       |
| Fedora / RHEL-compatible x64   | `.rpm`                              | Hosted PR #27 run built and uploaded the x64 `.rpm`. Earlier local final RPM built on Fedora 44; container install/remove passed in a disposable Fedora 44 rootless container after installing declared runtime dependencies. Earlier lane extracted payload passed packaged smoke under Xvfb.                                                                  | No native host install or launch; extracted-payload, container and hosted-build checks do not replace native host testing.                                                                                            |
| Fedora / RHEL-compatible arm64 | `.rpm`                              | Hosted PR #27 run on `ubuntu-24.04-arm` built and uploaded the aarch64 `.rpm`; builder emits `BuildArch: aarch64` and an `aarch64` filename. No native ARM64 install or launch executed.                                                                                                                                                                        | Native ARM64 `.rpm` install and launch qualification.                                                                                                                                                                 |
| General Linux x64              | AppImage                            | Hosted PR #27 run built the AppImage with the pinned `appimagetool` and Type 2 runtime and passed packaged smoke under Xvfb with `APPIMAGE_EXTRACT_AND_RUN=1`. Earlier local lane also launched it that way and passed packaged smoke under Xvfb.                                                                                                               | FUSE mount behavior and signing have not been tested; hosted smoke is extract-and-run, not a FUSE mount or native desktop-session qualification.                                                                      |
| General Linux arm64            | AppImage                            | Hosted PR #27 run on `ubuntu-24.04-arm` built the `aarch64` AppImage with the SHA-256-pinned `appimagetool` and Type 2 runtime and passed packaged smoke under Xvfb with `APPIMAGE_EXTRACT_AND_RUN=1`.                                                                                                                                                          | FUSE mount behavior and signing have not been tested; extract-and-run smoke is not a FUSE mount or native desktop-session qualification.                                                                              |
| Sandboxed Linux x64            | Flatpak                             | Bundle built with Electron BaseApp 25.08 and the Zypak wrapper; installed with `flatpak install --user` and launched under Xvfb. The SlapGene window opened and the Chromium renderer reported `--enable-sandbox`; no `--no-sandbox` switch was used.                                                                                                           | Native desktop-session launch (X11/Wayland) has not been separately tested; re-run on the final combined candidate.                                                                                                   |
| Windows x64                    | Portable ZIP and per-user installer | Hosted PR #27 run on native Windows x64 ensured NSIS installer tooling was available, built the portable ZIP and NSIS installer, verified the installer was produced and passed packaged smoke against the portable executable. Earlier local portable ZIP build and archive integrity passed; NSIS installer script and per-user association helpers are present.                    | The NSIS installer has not been installed, launched, association-tested or uninstalled; the hosted smoke launched the portable executable, not the installer.                                                         |
| macOS x64 / arm64              | Application bundles and DMG         | Hosted PR #27 run built DMGs for both darwin/x64 and darwin/arm64, built and verified both bundles, and passed packaged smoke for the arm64 bundle on the native ARM64 runner; the x64 smoke step was skipped on that runner. Earlier local bundles and association metadata were content-checked; DMG was staged on Linux but not created.                     | No macOS x64 bundle execution, DMG open/install, installed association activation, or broader native menu/full-screen and desktop-session qualification. Signing, notarization and Gatekeeper checks remain separate. |

The Linux arm64 targets match the x64 release formats (portable tarball, `.deb`,
RPM and AppImage); 32-bit ARM (`armv7l`) is excluded. Flatpak remains x64-only
and outside the release candidate.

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

The CI platform matrix runs `packaged.spec.ts` against the Linux x64 and
arm64 AppImages, Windows packaged executable and macOS bundle that matches the
native runner architecture. The smoke step checks the runner's Node
`process.arch` against the matrix architecture before launch. Linux AppImage
smokes run under Xvfb with `APPIMAGE_EXTRACT_AND_RUN=1`; the Windows step launches
the portable executable, and the macOS step runs the native-architecture bundle.
The comprehensive job also runs `packaged.spec.ts` against a Linux x64 portable
packaged executable under Xvfb. These checks validate launch, packaged identity, security posture, and
the app shell from the artifact rather than the development checkout. These
checks do not install or uninstall the NSIS installer or DMG, activate installed
file associations, or prove native menu/full-screen and desktop session behavior.
See [CI runs](https://github.com/Lambda-Biolab/slapgene/actions/workflows/ci.yml)
for current hosted evidence.

## Release candidate checks

Record each package hash, OS version, CPU, test method and outcome with the
candidate. On each supported target, test installation or extraction, launch,
file opening, editing, save/reopen, and unsaved-change handling. ARM64 builds
must be tested on native ARM64, not inferred from an x64 cross-build.

## Signing and release

No Windows Authenticode or Apple Developer ID signing, macOS notarization,
Gatekeeper verification, or updater qualification is claimed. These require
separate platform credentials and owner authorization. The manual release
workflow is nonpublishing by default; repository visibility and release
publication remain owner-controlled.
