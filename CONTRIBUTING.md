# Contributing

## Development setup

Use Node.js `24.13.1` and npm `11.8.0`. OVE's inherited Blueprint 3 peer range
does not declare React 18 compatibility, so the project `.npmrc` enables legacy
peer resolution. It does not change the locked versions.

```sh
make setup
make check
make vendor-check
make assets-check
make build
```

`make e2e` builds the application and runs the full Electron suite. On a headless
Linux host it uses Xvfb when available. A successful build is not proof of
native installation or runtime behavior on another platform. See
[`docs/development/setup.md`](./docs/development/setup.md) for the full command reference and packaging
limits.

## Making changes

- Keep the application working through the existing Core, Formats, Science and
  OVE adapter boundaries. Do not redesign persistence or introduce another
  native format. See [`docs/architecture.md`](./docs/architecture.md).
- Add or update behavioral tests for changed save/open, recovery, History,
  editor, identity, security or packaging behavior. Do not weaken assertions or
  skip existing tests to make a change pass.
- `.sdna` is the native project extension. Preserve the serialized
  `opengene-project` wire identifier unless a separately reviewed compatibility
  change is approved. Rejecting legacy `.opengene` paths is intentional.
- Treat input files, project containers and renderer IPC payloads as untrusted
  input. Keep privileged file and process operations in the Electron main
  process behind named channels and the existing sender checks.
- The OVE source is vendored under `web/ove/` at an exact recorded upstream
  revision. Update its public upstream revision, source manifest and file hashes
  together. Do not add a submodule, private source URL or dependency on Yarn.
- Keep unrelated OpenGene history, private evidence and local files out of
  SlapGene commits. Do not add proprietary code, assets or research data.
- Avoid dependency upgrades unless required for a documented security or
  compatibility fix. Review the lockfile diff and the resulting audit. Report
  vulnerabilities privately as described in [`SECURITY.md`](./SECURITY.md).
- Update [`CHANGELOG.md`](./CHANGELOG.md) for non-trivial user-visible changes.
  Keep status and evidence records current where the change belongs to a
  tracked programme.

## Pull requests

### Before merge

Keep `main` working. Resolve review findings, update the branch against the
latest base and confirm required checks passed on the final candidate. Once
required checks pass, a ready pull request can be added to the merge queue with
`gh pr merge <number>` (no merge strategy needed when a queue is required) or
the GitHub UI. Auto-merge is disabled in this repository, so enqueue only after
required checks pass. The queue merges the pull request onto the current base
itself, validates the combined merge group and requires the same `validate`
check on `merge_group`. See
[CI details](./docs/ci.md) and
[checks and releases](./docs/development/checks-and-releases.md).

Use short-lived branches and focused pull requests against `main`. Include the
tested revision, relevant commands and any platform gaps. Do not claim that
queued CI, cross-platform compilation or artifact inspection is a native launch
or installation test.

Pull request checks gate on one required `validate` check: a docs-only change
runs whitespace and local Markdown link checks without installing dependencies;
a draft code change runs affected workspace checks, or the full `make check`
gate when the change is broad, plus mapped Electron smoke and Linux package
verification when packaging inputs change. A ready code pull request, a merge
queue group or a manual dispatch runs the explicit comprehensive gate and the
native OS package matrix; a draft does not supply a passing `validate` check,
and ready-for-review or draft conversions retrigger validation. No label is
required. Ready code pull requests validate and build on four entries: Ubuntu
x64 and arm64, Windows x64 and macOS ARM64. A macOS x64 entry is included only
when the change touches packaging inputs (desktop packaging scripts or
resources, dependency manifests, lockfiles or build configuration, shipped
assets or licence, notice and SBOM inventory, or the CI workflow and
classifier); ordinary source and test changes do not trigger it. Merge queue
groups and manual dispatch always run all five entries. The matrix
validates and builds installables on Ubuntu x64 and arm64 (portable archive,
`.deb`, RPM and AppImage), Windows
(portable ZIP and NSIS installer) and macOS (DMG) and uploads short-lived
workflow artifacts. The Ubuntu jobs install RPM tooling and verify
SHA-256-pinned official AppImage x86_64/aarch64 tool and matching Type 2
runtime assets before use. The Linux arm64 entry uses `ubuntu-24.04-arm`; its
native packaged smoke must pass before claiming native ARM64 qualification. A
hosted build, content check or checksum is not native install or launch
qualification.

Contributors may optionally install the local pre-commit hooks documented in
[`.pre-commit-config.yaml`](./.pre-commit-config.yaml). They require Python
`pre-commit`, but the product build and tests do not require Python or `uv`.

## Community and security

Read [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md) for participation
expectations. Do not disclose vulnerability details in a public issue, pull
request or discussion; follow the reporting instructions in [`SECURITY.md`](./SECURITY.md).

## Releases and distribution

Only maintainers with explicit owner authorization may create a release tag or
publish a release. The [`Release`](./.github/workflows/release.yml) workflow is
manual and nonpublishing by default: its preflight requires the comprehensive
gate and all five platform package entries from `main` CI (Linux x64 and arm64,
Windows x64, macOS x64 and arm64), then native Ubuntu x64/arm64, Windows and
macOS jobs build and verify installables, including Debian `.deb`, RPM and
AppImage packages from the Ubuntu jobs. A PR run selecting only the four
baseline platform entries cannot satisfy that five-entry requirement; if no
matching `merge_group` run covers the release commit, run **CI → Run workflow**
on `main` for the release commit before starting **Release** so the manual run
supplies all five entries. A workflow candidate artifact carries
the twelve packaged artifacts plus licence and notice files, SBOMs and a
checksum-verified `SHA256SUMS`; it is not a release. Draft creation is a separate
opt-in that requires an existing tag at the validated commit and the configured
`release-draft` environment. Do not treat a successful workflow artifact or
draft as a published release.
