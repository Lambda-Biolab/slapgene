<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/slapgene/slapgene-dark.svg">
    <img alt="SlapGene" width="480" src="./assets/slapgene/slapgene.svg">
  </picture>
</p>

# SlapGene

**Open source DNA sequence editing that slaps.**

SlapGene is a free, Electron-based desktop editor for DNA and RNA sequences, and is provided as an open source reimplementation of SnapGene. Use this software to open plasmid maps, edit sequences and annotations, and plan cloning experiments _in silico_.

**Developer Preview** 

The first release is currently in alpha. Consequently, not all features are validated or implemented completely. While some functionality like primer design and Gibson Assembly are validated, others like complete interoperability between SnapGene's proprietary .dna files are still in progress.

## How to Install

[Run SlapGene from source](DEVELOPMENT.md) or downloaded packaged [releases](https://github.com/Lambda-Biolab/slapgene/releases) for your operating system. I am working to support as many operating systems as possible.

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
supported history entries but cannot write updated history back to that format.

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

## Get involved

[Report a bug](https://github.com/Lambda-Biolab/slapgene/issues/new/choose),
[contribute a change](CONTRIBUTING.md) or [see what's new](CHANGELOG.md).
Please [report security issues privately](SECURITY.md).

## License

SlapGene's own code uses the [Apache License 2.0](LICENSE).
[Third-party components](docs/attribution.md) retain their licenses.
The source license excludes [SlapGene artwork](assets/slapgene/ASSET-PROVENANCE.md).
