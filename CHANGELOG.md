# Changelog

All notable SlapGene changes will be recorded here. This file tracks product
changes, not the private OpenGene implementation history. No release or binary
has been published.

## Unreleased

- Start the SlapGene cutover from the verified OpenGene baseline recorded in
  [`docs/migration-provenance.md`](docs/migration-provenance.md).
- Use `.sdna` for the existing native project container while retaining History
  v2, project integrity and recovery behavior. Legacy `.opengene` paths are
  refused instead of opened or converted. Native `.dna` History writing remains
  disabled where it cannot preserve data safely.
- Add SlapGene application identity, isolated user-data paths, and the
  owner-supplied brand assets. Platform artifacts and native runtime behavior
  remain unqualified until their installation and launch checks pass.
- Add native `.sdna` document associations and OS open handling for Linux, the
  macOS bundle and the Windows portable helper scripts.
- Add the native desktop shell menu, viewport preservation, accessibility target
  corrections and the light/dark theme contract.
- Pin the vendored OVE source to its exact public upstream revision and check
  its source manifest and file hashes.
- Add change-aware CI validation tiers, packaged Linux artifact verification and
  the Linux Debian package build. The manually dispatched release workflow is
  nonpublishing by default; draft creation is a separate opt-in.
- Add dependency monitoring configuration, issue and pull request templates,
  security reporting policy, contributor setup guidance and architecture
  documentation for the public cutover.
- Keep licensed third-party notices, license texts and SBOM generation checked
  by CI. Packaging and distribution limits remain documented rather than implied
  by a successful build.
