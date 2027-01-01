<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/slapgene/slapgene-dark.svg">
    <img alt="SlapGene" width="480" src="./assets/slapgene/slapgene.svg">
  </picture>
</p>

# SlapGene

Open-source sequence editing that slaps. SlapGene is a desktop application for
sequence viewing and editing, with a native `.sdna` project container that keeps
the document and History v2 together.

> **Private development preview.** The cutover is not complete. No release or
> binaries are published, and no platform is currently qualified for users.

<p align="center">
  <img src="./docs/media/puc19-map.png" alt="SlapGene displaying the circular map of the annotated pUC19 GenBank record" width="960">
</p>
<p align="center"><sub>Open a GenBank record to explore its sequence and annotations. Example: <a href="https://www.ncbi.nlm.nih.gov/nuccore/M77789.2">pUC19, NCBI M77789.2</a>.</sub></p>

[Watch the 20-second pUC19 tour](./docs/media/puc19-tour.mp4) · [Inside the cloning wizards](./docs/cloning-reference.md)

## Project files and formats

- `.sdna` is SlapGene's native project extension. It preserves project data and
  History v2 across save, reopen and recovery.
- `.dna` files are supported through the import/export paths documented in the
  [format compatibility guide](./docs/formats/compatibility.md). `.dna` is an
  interchange format with documented data-loss limits, not SlapGene's native
  project format. Native `.dna` History writing is disabled.
- GenBank, FASTA, FASTQ and EMBL are supported for the documented import/export
  workflows. Specialized sequence-trace viewing is available for supported AB1
  and SCF files.
- Legacy `.opengene` files are refused rather than opened or converted.
  Renaming an extension does not convert a file.

The current container and compatibility contract is documented in the
versioned [`.sdna` specification](./docs/formats/sdna-v2.md) and the
[format compatibility guide](./docs/formats/compatibility.md).

## Build and test

The clean-checkout steps and full command reference are in
[`DEVELOPMENT.md`](./DEVELOPMENT.md). In brief, use the pinned Node.js `24.13.1`
and npm `11.8.0`, then install and run the checks:

```sh
npm ci --legacy-peer-deps
npm run check
npm run build
```

The Electron acceptance suite is available with:

```sh
npm run test:e2e --workspace @slapgene/desktop
```

On a headless Linux host, use `make e2e` or wrap the command with `xvfb-run`.

## Platform status

The source includes Windows x64, macOS x64/arm64 and Linux x64/arm64 packaging
targets, but packaging is not the same as platform qualification. The current
evidence and limits are in
[`docs/platform-support.md`](./docs/platform-support.md). No official 0.1.0
release has been published.

## Documentation

- [`DEVELOPMENT.md`](./DEVELOPMENT.md): clean-checkout setup, commands and
  packaging limits.
- [`ARCHITECTURE.md`](./ARCHITECTURE.md): workspace boundaries, process model
  and data flow.
- [`CONTRIBUTING.md`](./CONTRIBUTING.md): change, test and review requirements.
- [`SECURITY.md`](./SECURITY.md): vulnerability reporting instructions.
- [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md): community expectations.
- [`CHANGELOG.md`](./CHANGELOG.md): notable product changes.
- [`docs/README.md`](./docs/README.md): documentation index.
- [`docs/installation.md`](./docs/installation.md): install and launch guidance.
- [`docs/user-guide.md`](./docs/user-guide.md): user documentation.
- [`docs/adr/`](./docs/adr/): architecture decisions.
- [`docs/formats/sdna-v2.md`](./docs/formats/sdna-v2.md): native project format.
- [`web/ove/VENDORED-SOURCE.json`](./web/ove/VENDORED-SOURCE.json): vendored
  editor source revision, patch inventory and file hashes.
- [`docs/ci.md`](./docs/ci.md) and
  [`docs/development/checks-and-releases.md`](./docs/development/checks-and-releases.md):
  CI and release workflow details.

## Data safety

Project files and application state are stored locally. SlapGene uses a separate
application-data directory. Do not move or delete project files while SlapGene
is open. Before sharing a project, remove any data you do not intend to disclose.

## License and notices

SlapGene first-party code is Apache-2.0, and the vendored OVE source retains its
own MIT license. See [`LICENSE`](./LICENSE), [`NOTICE`](./NOTICE),
[`THIRD-PARTY-NOTICES.md`](./THIRD-PARTY-NOTICES.md),
[`THIRD-PARTY-LICENSE-TEXTS.txt`](./THIRD-PARTY-LICENSE-TEXTS.txt),
[`docs/attribution.md`](./docs/attribution.md), and
[`assets/slapgene/USAGE.md`](./assets/slapgene/USAGE.md). SlapGene artwork is
product branding and is not covered by the source-code license.
