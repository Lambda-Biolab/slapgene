# Platform checks for maintainers

For downloads and build options, see [Installation](installation.md).

## Packaging baseline

For current package results, see the
[CI runs](https://github.com/Lambda-Biolab/slapgene/actions/workflows/ci.yml)
for your commit.

<details>
<summary>Historical packaging notes at the initial export</summary>

SlapGene 0.1.0 binaries have not been released. Packaging targets and test
evidence are not the same as native operating-system qualification. Hosted CI
workflow definitions build native Ubuntu (portable archive, `.deb`, RPM and
AppImage), Windows and macOS candidates and stage a private checksum-verified
workflow artifact, but hosted execution has not run and a hosted build, content
check or checksum is not native install or launch qualification. Rebuild and
rerun the applicable checks on the final combined candidate before making a
release-support claim.

</details>

## What to verify on a release candidate

Record each package hash, OS version, CPU, test method and outcome.
Keep the results with the candidate. Repeat affected checks when a package changes.

| Target | Test on the installed application |
| --- | --- |
| Windows x64 | Install NSIS as a regular user. Launch from Start, open a project, uninstall and check registration cleanup. Test the portable ZIP separately. |
| macOS Intel and Apple silicon | Install each DMG on the matching architecture. Launch from Finder, check the menu bar, Command shortcuts and full-screen entry and exit. |
| Debian and Ubuntu x64 | Install and remove the `.deb` with normal dependency resolution. Launch from the desktop and check file opening. |
| Fedora x64 | Install and remove the RPM. Check launch and file opening in a desktop session. |
| Linux x64 AppImage | Launch the downloaded file directly, close and relaunch. Record whether FUSE or extraction was used. |

For every target, open a project with the app closed and again with it running.
Try a path containing spaces and Unicode. Edit and save a copy, reopen it and
verify the changes and history. Check the unsaved-changes prompt. Open a
project saved on another operating system.

## File associations

Check that the installer registers `.sdna` for SlapGene. Offer other supported documents
through **Open With** without taking over existing defaults. Windows portable
users can register manually. Uninstall should remove only SlapGene registrations.
[File compatibility](formats/compatibility.md) describes what each format keeps.

## Automated checks and their limits

The packaged smoke test exercises the Linux AppImage, Windows executable
and matching macOS bundle. It checks startup, identity, security settings
and the application shell. It cannot establish installer behavior or native
menu, shortcut and full-screen behavior.

The initial checks covered Debian 12 and Ubuntu 24.04 container installs
and removals, a Fedora 44 container, Linux virtual-display tests, Windows
ZIP integrity and macOS bundle contents. Record native results separately.

## Flatpak

The experimental build uses Electron BaseApp 25.08 and its Zypak wrapper.
Keep Chromium sandboxing enabled. Check launch under X11 and Wayland before
advertising support. A virtual-display test alone cannot confirm either.

## Signing and release

Record Windows Authenticode, Apple Developer ID, notarization and Gatekeeper
results separately. Do not infer signing or update support from an archive
check. Follow the [release checklist](development/checks-and-releases.md#prepare-a-release).
