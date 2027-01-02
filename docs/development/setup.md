# Developer setup

This guide covers a clean checkout of the public SlapGene development tree.
No GitHub Release has been published and no platform is qualified for users.
For project conventions and contribution boundaries, read
[CONTRIBUTING.md](../../CONTRIBUTING.md), [README](../../README.md),
[the architecture guide](../architecture.md), the
[`.sdna` format specification](../formats/sdna-v2.md), and the vendored
editor's upstream revision and patch hashes in
[`web/ove/VENDORED-SOURCE.json`](../../web/ove/VENDORED-SOURCE.json).

## Prerequisites

- Node.js `24.13.1` and npm `11.8.0`. `.nvmrc` pins the Node version for
  version managers that read it; install the pinned npm with
  `npm install -g npm@11.8.0`. The root manifest enforces both through
  `engines` and `devEngines`.
- Git and a checkout of this repository. The vendored `web/ove` tree is tracked
  in the checkout; no separate submodule initialization is part of this
  sequence.
- `make` and a POSIX shell. On Windows, run the Makefile commands from WSL or
  Git Bash, or use the root npm commands directly (`npm ci`, `npm run launch`,
  `npm run check`).
- A local display session to launch the Electron desktop shell. On a headless
  Linux host, Electron tests can run under `xvfb-run`; the `Makefile` `e2e`
  target selects it when `DISPLAY` is unset and `xvfb-run` is available.

## Install and run from source

From a clean checkout:

```sh
make setup
make dev
```

`make setup` verifies the pinned toolchain and installs the locked workspace
dependencies. `make dev` builds the desktop bundles and launches the local
Electron app. Use `make check` to run the full validation gate and `make help`
to list every target.

The project `.npmrc` sets `legacy-peer-deps=true`. A pinned vendored OVE
dependency carries an inherited Blueprint 3 peer declaration that does not
declare React 18 compatibility, and npm otherwise refuses to install from the
lockfile. The setting does not change the locked versions. Do not use
`npm audit fix` as an install step and do not replace `npm ci` with a plain
`npm install`.

## Common commands

`make help` lists all targets. The root `package.json` aliases the workspace
commands, so the same checks run from the repository root or through `make`:

| Make target      | npm equivalent                                      | Purpose                                                               |
| ---------------- | --------------------------------------------------- | --------------------------------------------------------------------- |
| `make setup`     | `npm ci`                                            | Verify the toolchain and install locked workspace dependencies        |
| `make dev`       | `npm run dev`                                       | Build the desktop bundles and launch the local Electron app           |
| `make launch`    | `npm run launch`                                    | Launch the already-built desktop app (run `make build` first)         |
| `make check`     | `npm run check`                                     | Lint, format check, typecheck and all workspace unit tests            |
| `make lint`      | `npm run lint`                                      | Run the partitioned ESLint check and the dead-export ratchet          |
| `make format`    | `npm run format:check`                              | Check the maintained TypeScript formatting                            |
| `make typecheck` | `npm run typecheck`                                 | Typecheck the maintained workspaces                                   |
| `make test`      | `npm test`                                          | Run workspace unit tests                                              |
| `make build`     | `npm run build`                                     | Build the Electron main, preload and renderer bundles                 |
| `make e2e`       | `npm run test:e2e --workspace @slapgene/desktop`    | Build and run the full Electron acceptance suite                      |
| `make package`   | `npm run desktop:package`                           | Build the five directory artifacts and check each packaged executable |

`make vendor-check` verifies the vendored OVE source manifest and file hashes,
and `make assets-check` verifies the supplied artwork checksums. `npm run
check:exports` runs the dead-export gate's Node tests and the whole-tree export
ratchet; `npm run lint` runs it after ESLint. `npm run test:coverage` runs every
workspace with its configured line and branch coverage floors; the
comprehensive CI gate enforces those floors. On a headless
Linux host, `make e2e` wraps the Electron suite with `xvfb-run` when available.
A successful build or test run is not platform qualification or installer
evidence.

### Opt-in private format checks

Private SnapGene fixture validation is opt-in: `make check` and ordinary
`npm test` do not require these variables. The existing private test cases are
selector-gated and still run whenever their variables are set, including during
an ordinary test run. For the dedicated check, set each manifest variable to an
absolute path outside the checkout, because the workspace command runs with
`packages/formats` as its working directory, then run:

```sh
npm run check:private --workspace @slapgene/formats
```

The command first runs `packages/formats/scripts/private-manifest-preflight.mjs`,
then runs the existing private History tests through the normal workspace Vitest
configuration. Required manifest variables are
`SLAPGENE_NATIVE_HISTORY_WAVE_MANIFEST`, `SLAPGENE_NATIVE_IMPORT_MANIFEST`,
`SLAPGENE_NATIVE_HISTORY_D_REFERENCE_MANIFEST`,
`SLAPGENE_D_POSITIVE_REFERENCE_MANIFEST`,
`SLAPGENE_D4_REFERENCE_RUN_MANIFEST`, `SLAPGENE_D5A_REFERENCE_RUN_MANIFEST`,
`SLAPGENE_D5B_REFERENCE_ACCEPTANCE_RUN_MANIFEST` and
`SLAPGENE_NATIVE_PRESERVATION_ACCEPTANCE_MANIFEST`, plus the drive manifest from
`SLAPGENE_NATIVE_DRIVE_HISTORY_MANIFEST` (the legacy alias
`SLAPGENE_DRIVE_NATIVE_FIXTURE_MANIFEST` is used only when the canonical
variable is unset or blank).

The preflight rejects missing, blank, unreadable, empty or non-file inputs
before Vitest starts, lists every unusable variable name, and never prints
configured path values. The command then runs the four existing files
`history-snapgene-native-fixtures.test.ts`,
`history-snapgene-exchange.test.ts`,
`history-snapgene-positive-emitter.test.ts` and
`history-native-preservation-candidate.test.ts`, and propagates their failures.

## Packaging and qualification

`make package` (equivalent to `npm run desktop:package`) builds the five
directory artifacts: `linux/x64`, `linux/arm64`, `win32/x64`, `darwin/x64` and
`darwin/arm64`, and checks that each packaged executable exists. The root
`npm run package` runs the same build with `--all` and then the full package
verifier, which also checks artifact contents.
Additional platform targets are exposed as workspace scripts:

```sh
npm run package:deb --workspace @slapgene/desktop -- --arch x64
npm run package:deb --workspace @slapgene/desktop -- --arch arm64
npm run package:rpm --workspace @slapgene/desktop -- --arch arm64
npm run package:appimage --workspace @slapgene/desktop -- --arch arm64
npm run package:flatpak --workspace @slapgene/desktop
npm run package:windows --workspace @slapgene/desktop
npm run package:dmg --workspace @slapgene/desktop
```

The Linux `.deb`, RPM and AppImage builders accept `--arch x64` (the existing
default) or `--arch arm64`, and use architecture-specific metadata and output
names: `Architecture: amd64` or `arm64` for `.deb`, `BuildArch: x86_64` or
`aarch64` for RPM, and `ARCH=x86_64` or `aarch64` for AppImage. 32-bit ARM is
not a target. Flatpak packaging remains x64-only and is not part of the release
candidate.

Some commands depend on host tools: Debian packaging uses `dpkg-deb`, RPM uses
`rpmbuild`, AppImage uses `appimagetool`, Flatpak uses the Flatpak CLI, Windows
installer creation uses NSIS `makensis`, and DMG creation requires macOS
`hdiutil`. Windows and macOS packaging cannot be treated as native runtime tests
when built on Linux. Cross-target Electron archives may need a first-time
download through `@electron/get`; macOS packaging on Linux cannot sign or
notarize the bundle. A local cross-built Linux arm64 artifact is not a native
ARM64 runtime test.

Packaging and qualification evidence, the OS-open association policy, signing
limits and per-target gaps are recorded in
[`docs/platform-support.md`](../platform-support.md). A successful build,
content check or Xvfb run is not a blanket native-platform qualification.

## Release-candidate workflow

The `Release` workflow is started manually from a commit on `main`. Its
preflight requires a successful comprehensive CI gate and all five
platform package entries for that exact commit (Linux x64 and arm64, Windows x64,
macOS x64 and arm64). Ubuntu x64/arm64, Windows and macOS build jobs then build
and verify the portable Linux archives, `.deb`, RPM and AppImage packages,
Windows portable ZIP and NSIS installer, and macOS x64 and arm64 DMGs. Both
macOS matrix entries use `macos-latest`, so the x64 job does not imply native
Intel execution. The Ubuntu jobs install `rpmbuild` tooling and download the
official AppImage project x86_64 or aarch64 tool and matching AppImage Type 2
runtime only after checking both pinned SHA-256 digests, then set
`APPIMAGE_TOOL` and `APPIMAGETOOL_RUNTIME_FILE` so the tool does not fetch an
unpinned runtime. The candidate job stages the allowlisted twelve packages with
the licence and notice files, CycloneDX SBOMs and `SHA256SUMS`, verifies the
checksums, and uploads a short-lived workflow artifact. With the default
`create_draft: false`, it does not create a GitHub Release or tag. Draft
creation is a separate opt-in: the requested existing `v`-prefixed tag must
already point at the validated commit, and the `release-draft` environment must
be configured with owner-side required reviewers. Even that path creates a draft
release only. Hosted build, content and checksum checks are not native install or
launch qualification, and none of this authorizes a public release or signing
credentials.

For CI workflow details, including the full manual run, and release checks,
see [`docs/ci.md`](../ci.md) and
[`docs/development/checks-and-releases.md`](checks-and-releases.md).
