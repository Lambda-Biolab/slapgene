# Architecture

SlapGene is an Electron desktop application with a sandboxed React renderer, a
privileged Node.js main process, framework-independent TypeScript workspaces and
a vendored Open Vector Editor (OVE) renderer. The retired Qt/Python desktop
application is not part of the SlapGene product runtime.

The reviewed desktop transition decision is recorded in
[ADR 0001](docs/adr/0001-ove-first-desktop.md). This page describes the current
SlapGene architecture, not earlier product investigations or experiments.

## Process and trust boundaries

| Process  | Location                                                 | Responsibility                                                                                                                   |
| -------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Main     | `apps/desktop/src/main/`                                 | Window lifecycle, native menu, file access, guarded writes, recovery, OS-open queue, remote opt-in client and named IPC handlers |
| Preload  | `apps/desktop/src/preload/preload.ts`                    | Context-isolated, frozen `window.slapgene` bridge over named channels only                                                       |
| Renderer | `apps/desktop/src/renderer/`, `apps/desktop/src/shared/` | React workspace, dialogs, menus, format catalogue, theme and document store                                                      |

The window enables sandboxing and context isolation, disables Node integration,
blocks navigation and loads only the packaged `app://bundle` scheme with a
restrictive Content Security Policy. Privileged operations stay in main behind
trusted-sender checks and payload validation. No generic IPC or filesystem
access is exposed to the renderer. The current window policy is implemented in
[`apps/desktop/src/main/window-policy.ts`](apps/desktop/src/main/window-policy.ts).

## Workspace boundaries

The repository is an npm workspace monorepo. Import rules are enforced in
[`eslint.config.mjs`](eslint.config.mjs).

| Workspace               | Path                    | Responsibility                                                                                                                                                                               |
| ----------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@slapgene/core`        | `packages/core/`        | Canonical document model, spans, commands, transactions, `DocumentAuthority`, History v2, validation, repository port and science exchange contract. It imports no other SlapGene workspace. |
| `@slapgene/formats`     | `packages/formats/`     | Framework-independent codecs, capability declarations, `.sdna` v2 project container, repository implementation, durable-write plan and recovery journal.                                     |
| `@slapgene/science`     | `packages/science/`     | Typed, value-only analysis operations (sequence, primer, cloning, alignment, trace decoding and related science) with a golden conformance harness.                                          |
| `@slapgene/ove-adapter` | `packages/ove-adapter/` | The only production bridge to OVE: editable and read-only mounts, coordinate conversion, projections and workspace/session routing.                                                          |
| `@slapgene/ui`          | `packages/ui/`          | Typed design tokens and small React primitives for desktop chrome.                                                                                                                           |
| `@slapgene/desktop`     | `apps/desktop/`         | Electron main, preload, renderer, packaging scripts and Electron acceptance suite.                                                                                                           |
| Vendored OVE            | `web/ove/`              | Pinned public TeselaGen `tg-oss` source. Production code accesses it only through the adapter or documented vendor shims.                                                                    |

`@slapgene/core` is the single document authority. A tab, split pane or preview
is never a second editor, revision counter or undo stack. `packages/formats`
consumes and returns bytes or validated JSON without Electron, React, DOM or
filesystem access; the desktop main process owns file access.

## Data flow

1. The renderer selects a file or command. The preload forwards the named
   operation to main; paths never cross the bridge as renderer-controlled
   authority.
2. Main reads and validates the file, selects a codec by extension and returns
   validated document bytes or records. The renderer registers a document with
   the core `DocumentAuthority`.
3. Editing commands update the core authority atomically with History v2. The
   OVE adapter renders snapshots and sends editing actions back as typed
   commands; it does not mutate the document directly.
4. Save, Save As, export, batch output and History output pass through the
   shared guarded-write boundary in main. It checks the observed path, file
   identity and content binding, writes a temporary sibling, fsyncs and
   renames atomically, and maintains the `.sdna-journal` recovery contract.
5. Recovery journals are validated and promoted or discarded against the exact
   saved target binding; stale or changed targets are refused rather than
   overwritten.

The ownership and persistence boundaries are enforced by workspace interfaces
and package tests. Public file-format contracts are described in the
[`.sdna` v2 specification](docs/formats/sdna-v2.md) and the
[format compatibility guide](docs/formats/compatibility.md).

## Project and interchange formats

- **`.sdna`** is the only native project extension. It is a ZIP container with a
  strict versioned manifest, canonical documents, History v2 graphs, save
  points, optional preserved legacy payloads and byte-for-byte passthrough of
  unknown entries. The serialized format identifier remains
  `opengene-project` for wire compatibility. Legacy `.opengene` paths are
  refused. See the [`.sdna` specification](docs/formats/sdna-v2.md).
- **`.dna`** is a SnapGene interchange codec with limited preservation. Native
  History is read-only and changed or discarded History writes fail closed. See
  the [format compatibility guide](docs/formats/compatibility.md).
- **GenBank, FASTA, FASTQ and EMBL** are framework-independent flat codecs with
  explicit preservation and omission declarations. Plain text is import-only.
  Multi-record GenBank, FASTA and EMBL files use the record chooser and do not
  overwrite their source.
- **AB1 and SCF** trace decoding lives in `@slapgene/science`; trace viewing is
  exposed through the desktop shell.

Every codec declares its preserved and omitted categories in
`packages/formats/src/capabilities.ts`; the desktop format catalogue mirrors
those declarations and tests fail on drift.

## Security and data handling

- The packaged application is offline by default: the CSP disallows network
  connections, remote origins and inline scripts, and main blocks non-`app:`
  requests. The remote channel is an explicit opt-in client.
- Project files, dragged paths, OS-open arguments and IPC payloads are treated
  as untrusted input with bounded sizes and typed diagnostics.
- File writes never open the saved target for writing and refuse changed,
  aliased or unexpected targets. Autosave journals are separate files and are
  not a second source of truth.
- Credentials and signing material are not stored in this repository. See
  [`SECURITY.md`](SECURITY.md) for private vulnerability reporting.

## Build, test and release

The pinned toolchain is Node.js `24.13.1` and npm `11.8.0`. The root commands
map to workspace checks and packaging; see [`DEVELOPMENT.md`](DEVELOPMENT.md)
and [`CONTRIBUTING.md`](CONTRIBUTING.md). CI has one always-running `validate`
job with change-aware tiers for docs-only, affected workspaces, broad pull
requests and full `main` validation. Packaging targets, qualification evidence
and platform limits are documented in
[`docs/platform-support.md`](docs/platform-support.md). The manual release
workflow is nonpublishing by default and draft creation requires an existing tag
at the validated commit and owner-side approval. A successful build is not, by
itself, native platform qualification.
