# SlapGene architecture

One document can appear in a map, a sequence view and a preview. All three
read from the same document. Core owns edits, undo and history. Electron
main owns access to files on disk.

## How an edit reaches the screen

```mermaid
flowchart LR
    View["Map or sequence"] -->|Interaction| Adapter["OVE adapter"]
    Adapter -->|Command| Core["Core document"]
    Core -->|Snapshot| Adapter
    Adapter -->|Render| View
```

The adapter translates between Open Vector Editor (OVE) coordinates and
Core spans. Core applies a command as a transaction and updates history.
Opening a split pane must never create an independent undo stack.
[ADR 0001](adr/0001-ove-first-desktop.md) explains this choice.

## Where to make a change

| Location | Responsibility |
| --- | --- |
| `packages/core` | Document model, spans, commands, transactions, validation, history and `DocumentAuthority`. No other workspace dependencies. |
| `packages/formats` | Codecs, format capabilities, project serialization, write plans and recovery journals. Works on bytes and records without filesystem access. |
| `packages/science` | Analysis and trace decoding. Returns values without editing a document. |
| `packages/ove-adapter` | Editable and read-only views, coordinate conversion and session routing. |
| `web/ove` | [Vendored editor](attribution.md). Access it through the adapter or documented vendor shims. |
| `packages/ui` | Design tokens and shared React components. |
| `apps/desktop` | Electron processes, application menus, dialogs, packaging and end-to-end tests. |

[ESLint rules](../eslint.config.mjs) enforce the workspace boundaries.
Keep [format capabilities](../packages/formats/src/capabilities.ts) and the
[desktop catalogue](../apps/desktop/src/shared/format-catalogue.ts) in sync.

## How a document reaches disk

1. The React renderer requests an operation through the frozen
   `window.slapgene` bridge in `apps/desktop/src/preload/preload.ts`.
   Preload exposes named channels, never general filesystem access.
2. Main checks the sender and validates the request. For an open operation,
   it reads the file and uses Formats to decode it. The renderer registers
   the document with Core.
3. Save, Save As, export, batch and history output share a guarded write
   path. Main verifies the destination, file identity and expected contents.
   It writes a temporary sibling, flushes it to disk and renames it atomically.
4. A separate `.sdna-journal` records recovery data. Recovery checks that
   the saved target still matches before applying the journal. A stale
   journal cannot overwrite a changed file.

See the [project specification](formats/sdna-v2.md) for the archive
layout and [file compatibility](formats/compatibility.md) for export limits.

## Security boundaries

The [window policy](../apps/desktop/src/main/window-policy.ts) isolates the
renderer, enables sandboxing and disables Node integration. Packaged UI
assets load from `app://bundle`. Navigation and network access are restricted.
Remote requests use an explicit opt-in client in main.

Treat project bytes, paths from the OS and renderer messages as untrusted.
Validate types and sizes before use. A path supplied by a renderer does
not authorize a file operation.

[Developer setup](development/setup.md) · [Security reports](../SECURITY.md)
