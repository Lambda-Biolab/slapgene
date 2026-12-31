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
