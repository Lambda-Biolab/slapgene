# Checks and releases

## When checks run

| Event | What runs |
| --- | --- |
| Push to a working branch without a PR | Run focused tests locally. The main CI workflow does not start. |
| Open or update a PR against `main` | The `validate` job selects checks from the changed paths. Superseded PR runs are canceled. |
| PR with `ci:comprehensive` | Full Linux checks, Electron tests and the platform matrix in addition to PR validation. New pushes repeat them while the label is present. |
| Push to `main` or manual CI run | Comprehensive checks and platform matrix. |
| Scheduled maintenance | Weekly full Electron and adapter runs, performance measurements and mutation tests. |

Ordinary Markdown changes get whitespace and link checks. Code changes run
checks for affected workspaces, with selected Electron and packaging tests
where relevant. Broad, sensitive or unrecognized changes get wider checks.

Apply the full label only for final review. The [merge checklist](../../CONTRIBUTING.md#before-merge)
is a contributor rule. The workflow does not automatically apply the label
or prevent a merge without it.

See [CI](../../.github/workflows/ci.yml), [path classification](../../scripts/ci/classify.mjs)
and [maintenance](../../.github/workflows/maintenance.yml).

## Build packages

Run `npm run package` to build and verify the four platform directories.
The first build may download Electron archives. Use the commands below for
specific packages.

| Package | Command | Tool |
| --- | --- | --- |
| Debian | `npm run desktop:package:deb` | `dpkg-deb` |
| RPM | `npm run desktop:package:rpm` | `rpmbuild` |
| AppImage | `npm run desktop:package:appimage` | `appimagetool` |
| Flatpak | `npm run desktop:package:flatpak` | Flatpak CLI |
| Windows | `npm run desktop:package:windows` | NSIS (`makensis`) |
| macOS | `npm run desktop:package:dmg` | macOS with `hdiutil` |

## Prepare a release

1. Choose a commit on `main`. Confirm its **push** run passed the
   comprehensive job and all four platform jobs. A manual or PR run alone
   cannot satisfy the [release workflow](../../.github/workflows/release.yml).
2. Start **Release** for that commit with `create_draft` set to `false`.
   This stages a private candidate without creating a tag or release.
3. Verify the package list, notices, software inventories and `SHA256SUMS`.
   [Test the installed packages](../platform-support.md) on each target.
   Record the commit, platform, artifact hash, signing status and results.
4. Resolve release blockers and repeat the checks for changed artifacts.
   Update the [changelog](../../CHANGELOG.md) and download instructions.
5. With owner authorization, use an existing `v`-prefixed tag pointing to the
   validated commit and the `release-draft` environment with required reviewers.
   Opting into draft creation does not publish a release. Check the actual
   draft files before requesting publication approval.
