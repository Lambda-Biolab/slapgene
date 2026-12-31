# Contributing to SlapGene

Bug reports, clearer instructions and code changes are welcome. Please follow
the [code of conduct](CODE_OF_CONDUCT.md). For vulnerabilities, use the
[private reporting process](SECURITY.md).

## Report a problem

[Check existing issues](https://github.com/Lambda-Biolab/slapgene/issues)
first. Include the app version or commit, operating system, steps to reproduce,
expected result and what happened instead. For file problems, include the
format and any warning text. Use a small synthetic example if possible.
Remove private data from files, filenames, logs and screenshots.

## Make a change

1. [Set up the app](DEVELOPMENT.md). Discuss substantial changes in an issue
   first so reviewers know what success looks like.
2. Start a branch from current `main` for one deliverable. Use a name such as
   `feature/history-search`, `fix/window-focus` or `docs/first-project`.
   External contributors can use a branch in their fork.
3. Commit useful checkpoints and push to the same branch as you work.
   Run focused tests with each change. Keep work in progress off `main`.
4. Open **one pull request for the complete change**. Keep review fixes,
   tests and documentation on that PR. Use a draft for early feedback.
   Separate unrelated changes that can be reviewed and shipped independently.

## What to include

- Explain the user impact, what you tested and any gaps. Include a screenshot
  for a visual change and update the [changelog](CHANGELOG.md) for user-facing changes.
- Add a regression test for a bug. For file changes, save and reopen the file
  and check the contents. Preserve the [project format](docs/formats/sdna-v2.md).
- Respect [workspace boundaries](ARCHITECTURE.md). Treat files and messages
  from the renderer as untrusted. Keep privileged operations in Electron main.
- Use only code, data and assets we can redistribute. Keep private research,
  credentials and local evidence out of commits.
- Limit dependency upgrades to documented security or compatibility fixes.
  Review the lockfile, audit results and [attribution records](docs/attribution.md).
  For editor updates, keep the public upstream revision, patch inventory and
  file hashes together. Leave the source vendored in `web/ove/`.

## Before merge

Keep `main` working. Resolve review findings, update the branch against the
latest base and confirm the required checks passed on the final candidate.

- For documentation alone, verify the wording, links and examples. Follow
  the checks selected by CI for sensitive paths.
- For features, fixes and runtime or packaging changes, verify the behavior
  and run full validation before merging. Ask a maintainer to apply
  `ci:comprehensive` once the PR is ready. Wait for `validate`, the full
  Electron suite and the platform jobs to pass. Review skipped tests.
- If more work is needed, remove the label during development and reapply
  it for the revised candidate. Earlier results do not cover later changes.
- Report unresolved failures and missing platform checks. Leave unfinished
  changes on their branch.

See [checks and releases](docs/development/checks-and-releases.md) for CI
details. Only maintainers with owner authorization may tag or publish a release.

## Packaging checks

The platform matrix builds installable packages on
Ubuntu (portable archive, `.deb`, RPM and AppImage), Windows (portable ZIP and
NSIS installer) and macOS (DMG) and uploads short-lived workflow artifacts. The
Ubuntu job installs RPM tooling and verifies a SHA-256-pinned official AppImage
tool before use. A hosted build, content check or checksum is not native install
or launch qualification.
