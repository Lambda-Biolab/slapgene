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

**Open source DNA sequence editing that slaps.**

SlapGene is a free, Electron-based desktop editor for DNA and RNA sequences, and is provided as an open source reimplementation of SnapGene. Use this software to open plasmid maps, edit sequences and annotations, and plan cloning experiments _in silico_.

**Developer Preview**

The first release is in alpha. Some features are incomplete, including support
for importing history from SnapGene `.dna` files.

## How to Install

[Run SlapGene from source](docs/development/setup.md) or watch
[Releases](https://github.com/Lambda-Biolab/slapgene/releases) for installers.

## Inside SlapGene

<p align="center">
  <img alt="SlapGene map view showing a plasmid with annotated features and enzyme sites" src="./assets/slapgene/screenshots/map-view.png" width="900">
</p>

| Primer editor | Design overlapping PCR primers | Gibson Assembly: assembled product |
| :---: | :---: | :---: |
| ![Primer editor with sequence, enzyme site and reading frame controls](./assets/slapgene/screenshots/primer-editor.png) | ![Choose overlapping PCR primers dialog over a sequence view](./assets/slapgene/screenshots/gibson-assembly-primers.png) | ![Gibson Assembly product view with an assembled plasmid map and junction details](./assets/slapgene/screenshots/gibson-assembly-product.png) |

## Your first project

1. Choose **File → Open Files…** and select a sequence file.
2. Explore the map and sequence. Open **History** to see recorded changes.
3. Choose **File → Save As…** and save a SlapGene project (`.sdna`) to keep
   your edits and project history together.

**Opening a SnapGene file?** Keep the original `.dna`. SlapGene can read
supported history entries but cannot write updated history back to that format yet.

[Inside the cloning wizards](./docs/cloning-reference.md)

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

## Quality, Validation, and Workflow

SlapGene is developed primarily through human-in-the-loop, specification-driven agentic coding. 90% of this entire codebase is built using low-cost, open-weight LLMs like Deepseek-V4.1-Flash, GLM 5.3, or Qwen4-35B-A3B through an OpenCode Go subscription, or using a local RTX 4090 GPU. To aid in architectural planning or complex implementation, GPT-6.3 Astra is occassionally used as an agent orchestrator through a ChatGPT Plus Subscription.

- **Data integrity.** Tests check what survives editing, saving, reopening
  and recovery. See [what each file format preserves](docs/formats/compatibility.md).
- **Sequence operations.** Tests compare results with reference fixtures.
- **Desktop and packaging.** Playwright exercises the real Electron app.
  Smoke tests check that packaged builds start with the expected security
  settings. See [platform support](docs/platform-support.md) for manual checks.
- **Code and dependencies.** Checks include linting, type checking, CodeQL,
  dependency audits, and verification of software bills of materials and licenses.
= **Human review.** Where practically possible, a human reviews the code's behavior
  and UI to identify bugs and revisions, propose new features, and to evaluate whether the agent's
  implementation matches the architecture planning.

[Explore CI and release checks](docs/development/checks-and-releases.md) or
[run the tests locally](docs/development/setup.md).

## Get involved

[Report a bug](https://github.com/Lambda-Biolab/slapgene/issues/new/choose),
[contribute a change](CONTRIBUTING.md) or [see what's new](CHANGELOG.md).
Please [report security issues privately](SECURITY.md).

## How to cite

If you use SlapGene in academic work, please cite the software:

> Lambda Biolab. (2026). *SlapGene* (Version 0.1.0) [Computer software].
> https://github.com/Lambda-Biolab/slapgene

For reproducibility, include the release tag or commit hash. GitHub also reads
[CITATION.cff](CITATION.cff) for the repository's "Cite this repository"
option. If a DOI is minted for a release, cite that DOI.

```bibtex
@software{slapgene2026,
  author  = {{Lambda Biolab}},
  title   = {SlapGene},
  year    = {2026},
  version = {0.1.0},
  url     = {https://github.com/Lambda-Biolab/slapgene},
  note    = {Open source DNA sequence editing}
}
```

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
