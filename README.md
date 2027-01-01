<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/slapgene/slapgene-dark.svg">
    <img alt="SlapGene" width="480" src="./assets/slapgene/slapgene.svg">
  </picture>
</p>

[![CI](https://github.com/Lambda-Biolab/slapgene/actions/workflows/ci.yml/badge.svg?event=pull_request)](https://github.com/Lambda-Biolab/slapgene/actions/workflows/ci.yml?query=event%3Apull_request)
[![CodeQL](https://github.com/Lambda-Biolab/slapgene/actions/workflows/github-code-scanning/codeql/badge.svg)](https://github.com/Lambda-Biolab/slapgene/actions/workflows/github-code-scanning/codeql)
[![Dependency review](https://github.com/Lambda-Biolab/slapgene/actions/workflows/security.yml/badge.svg)](https://github.com/Lambda-Biolab/slapgene/actions/workflows/security.yml)
[![Dependabot](https://img.shields.io/badge/dependabot-configured-blue?logo=dependabot)](.github/dependabot.yml)
[![Platforms](https://img.shields.io/badge/platform-Linux%20%7C%20macOS%20%7C%20Windows-blue)](docs/development/checks-and-releases.md)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)

# SlapGene

**Open source sequence editing that slaps.**

SlapGene is a desktop editor for DNA and RNA sequences. Explore a plasmid
map, edit annotations, view sequencing traces and revisit earlier versions
of your work. Your projects stay on your computer.

**In development.** The first release is in testing. You can
[run SlapGene from source](DEVELOPMENT.md) now or watch
[Releases](https://github.com/Lambda-Biolab/slapgene/releases) for installers.

## Your first project

1. Choose **File → Open Files…** and select a sequence file.
2. Explore the map and sequence. Open **History** to see recorded changes.
3. Choose **File → Save As…** and save a SlapGene project (`.sdna`) to keep
   your edits and project history together.

**Opening a SnapGene file?** Keep the original `.dna`. SlapGene can read
supported history entries but cannot write updated history back to that format.

[Watch the 20-second pUC19 tour](./docs/media/puc19-tour.mp4) · [Inside the cloning wizards](./docs/cloning-reference.md)

## File formats

| Format | Open | Save or export |
| --- | --- | --- |
| SlapGene project (`.sdna`) | Yes | Yes |
| SnapGene (`.dna`) | Yes | Limited |
| GenBank, EMBL | Yes | Yes |
| FASTA, FASTQ | Yes | Yes |
| Plain sequence (`.txt`, `.seq`) | Yes | No |
| AB1, SCF | View traces | No |

[Compare what each format keeps](docs/formats/compatibility.md) or
[follow the user guide](docs/README.md).

## Quality & Validation

- **Data integrity.** Tests check what survives editing, saving, reopening
  and recovery. See [what each file format preserves](docs/formats/compatibility.md).
- **Sequence operations.** Tests compare results with reference fixtures.
  They verify software behavior, not experimental outcomes.
- **Desktop and packaging.** Playwright exercises the real Electron app.
  Smoke tests check that packaged builds start with the expected security
  settings. See [platform support](docs/platform-support.md) for manual checks.
- **Code and dependencies.** Checks include linting, type checking, CodeQL,
  dependency audits, and verification of software bills of materials and licenses.

[Explore CI and release checks](docs/development/checks-and-releases.md) or
[run the tests locally](DEVELOPMENT.md).

## Get involved

[Report a bug](https://github.com/Lambda-Biolab/slapgene/issues/new/choose),
[contribute a change](CONTRIBUTING.md) or [see what's new](CHANGELOG.md).
Please [report security issues privately](SECURITY.md).

## Acknowledgements

SlapGene thanks TeselaGen for open-sourcing
[Open Vector Editor](https://github.com/TeselaGen/tg-oss). SlapGene uses a
modified MIT-licensed version of it for sequence and plasmid visualization.
SlapGene is independent and is not affiliated with, endorsed or sponsored by
SnapGene, Dotmatics or TeselaGen. See
[third-party attribution](docs/attribution.md) and [NOTICE](NOTICE) for details.

## License

SlapGene's own code uses the [Apache License 2.0](LICENSE).
[Third-party components](docs/attribution.md) retain their licenses.
The source license excludes [SlapGene artwork](assets/slapgene/ASSET-PROVENANCE.md).
