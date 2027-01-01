<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/slapgene/slapgene-dark.svg">
    <img alt="SlapGene" width="480" src="./assets/slapgene/slapgene.svg">
  </picture>
</p>

# SlapGene

**Open source sequence editing that slaps.**

SlapGene is a desktop editor for DNA and RNA sequences. Explore a plasmid
map, edit annotations, view sequencing traces and revisit earlier versions
of your work. Your projects stay on your computer.

**In development.** The first release is in testing. You can
[run SlapGene from source](DEVELOPMENT.md) now or watch
[Releases](https://github.com/Lambda-Biolab/slapgene/releases) for installers.

## Gallery

<p align="center">
  <img alt="SlapGene map view showing a plasmid with annotated features and enzyme sites" src="./assets/slapgene/screenshots/map-view.png" width="900">
</p>

| Sequence view | Primer editor |
| :---: | :---: |
| ![Sequence view with annotated features and restriction sites](./assets/slapgene/screenshots/sequence-view.png) | ![Primer editor with sequence, enzyme site and reading frame controls](./assets/slapgene/screenshots/primer-editor.png) |

| Gibson Assembly: vector | Gibson Assembly: replacement range |
| :---: | :---: |
| ![Gibson Assembly vector step with a plasmid map and linearization options](./assets/slapgene/screenshots/gibson-assembly-vector.png) | ![Gibson Assembly vector step with a replacement range selected](./assets/slapgene/screenshots/gibson-assembly-vector-range.png) |

| Gibson Assembly: fragment | Gibson Assembly: plan |
| :---: | :---: |
| ![Gibson Assembly fragment step with an insert range and PCR template options](./assets/slapgene/screenshots/gibson-assembly-fragment.png) | ![Gibson Assembly assembly plan with vector and insert summaries](./assets/slapgene/screenshots/gibson-assembly-plan.png) |

| Design overlapping PCR primers | Gibson Assembly: assembled product |
| :---: | :---: |
| ![Choose overlapping PCR primers dialog over a sequence view](./assets/slapgene/screenshots/gibson-assembly-primers.png) | ![Gibson Assembly product view with an assembled plasmid map and junction details](./assets/slapgene/screenshots/gibson-assembly-product.png) |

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
