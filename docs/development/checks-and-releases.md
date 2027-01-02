# Checks and releases

## Before review

Push related changes to one working branch. Use a draft for early feedback.
Run affected tests locally and check links for Markdown changes. Broad or
sensitive changes can trigger additional checks.

`npm run check:cycles` (also run by `npm run check`) verifies that the
maintained `apps/*/src` and `packages/*/src` runtime import graph has no static
module cycles and runs the cycle-check tests. It follows relative imports,
package exports and subpaths, and reexports, while ignoring `import type`,
`export type` and dynamic edges; brace-enclosed type specifiers still emit
runtime module statements and count as edges.

Follow the [merge checklist](../../CONTRIBUTING.md#before-merge). Confirm
the exact revision and inspect the job list in [CI](../../.github/workflows/ci.yml).
A focused test result cannot qualify a feature for merge. Review
[path classification](../../scripts/ci/classify.mjs) if the selected jobs
look unexpected. [Scheduled maintenance](../../.github/workflows/maintenance.yml)
covers additional regression and performance checks.

## Build packages

Run `npm run package` to build and verify the five platform/architecture
directories, including Linux x64 and arm64.
The first build may download Electron archives. Use the commands below for
specific packages.

| Package  | Command                            | Tool                 |
| -------- | ---------------------------------- | -------------------- |
| Debian   | `npm run desktop:package:deb`      | `dpkg-deb`           |
| RPM      | `npm run desktop:package:rpm`      | `rpmbuild`           |
| AppImage | `npm run desktop:package:appimage` | `appimagetool`       |
| Flatpak  | `npm run desktop:package:flatpak`  | Flatpak CLI          |
| Windows  | `npm run desktop:package:windows`  | NSIS (`makensis`)    |
| macOS    | `npm run desktop:package:dmg`      | macOS with `hdiutil` |

## Prepare a release

1. Choose a commit on `main`. Confirm the [release workflow](../../.github/workflows/release.yml)
   can verify the complete Linux test suite and all five platform builds
   for the exact contents you plan to release. Release evidence accepts a
   successful manual CI dispatch on `main`, a matching pull-request validation,
   or a successful `merge_group` run whose head SHA is that exact commit
   (normally the queue merge commit on `main`). Investigate missing evidence
   before proceeding.
2. Start **Release** for that commit with `create_draft` set to `false`.
   This stages a checksum-verified candidate artifact without creating a tag
   or release. Because the repository is public, the workflow artifact is public.
3. Verify the package list, notices, software inventories and `SHA256SUMS`.
   [Test the installed packages](../platform-support.md) on each target.
   Record the commit, platform, artifact hash, signing status and results.
4. Resolve release blockers and repeat the checks for changed artifacts.
   Update the [changelog](../../CHANGELOG.md) and download instructions.
5. With owner authorization, use an existing `v`-prefixed tag pointing to the
   validated commit and the `release-draft` environment with required reviewers.
   Opting into draft creation does not publish a release. Check the actual
   draft files before requesting publication approval.
