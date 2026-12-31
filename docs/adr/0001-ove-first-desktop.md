# ADR 0001 — Use one document model across editor views

Accepted on 2026-11-12.

## Context

A map and a sequence view can show the same document at the same time.
If each view tracks edits independently, undo, selection and saved history
can disagree.

## Decision

Use Electron and React for the desktop interface. Keep the document,
revision counter, undo stack and history in a framework-independent
TypeScript core. Route editing actions through the OVE adapter. The
editor receives snapshots and renders the result of each command.

Keep the [upstream editor](../attribution.md) pinned. Expose analysis
through typed interfaces so individual implementations can change without
changing the desktop or document model.

## Alternatives considered

- Keeping two desktop UI stacks would require continuous synchronization
  of selection, undo and document state.
- Letting the editor library own the entire app would couple storage and
  analysis to its internal React and Redux state.
- A permanent secondary runtime would complicate packaging and updates.
  Replacing every algorithm at once would make regressions harder to isolate.

## Consequences

The adapter must translate inclusive coordinates and isolate editor state
between sessions. Changes to analysis need comparison with known results.
Test edits across multiple views and verify the saved document after reopen.

[Architecture](../../ARCHITECTURE.md)
