# SnapGene keyboard shortcut parity

## Goal

Implement the keyboard shortcuts shown in the seven SnapGene menu screenshots
added by PR #50, matching their command assignments in SlapGene across macOS,
Windows, and Linux. Reuse existing commands and menu dispatch wherever possible.
Implement missing functionality before enabling a shortcut. Do not begin
implementation until this plan is accepted.

Modifier mapping: macOS Command (⌘) maps to Ctrl; Option (⌥) maps to Alt;
Shift (⇧) maps to Shift.

## Scope refinement

Implement shortcut parity only when the corresponding SlapGene operation or
safe existing workflow already exists. Do not create a new capability solely to
match a screenshot. New protein-document creation, printing, and Page Setup are
deferred. Any other gap whose command is still unavailable or lacks a supported
document-model operation remains unavailable and is recorded as deferred. Do
not assign its shortcut to a different command.

Source verification identified existing model/workflow support for Save All's
per-document save primitive, safe window-close handling, selection/range updates,
feature creation, and residue paste planning. These are eligible for this
deliverable. Keep new protein creation/conversion, generic printing/Page Setup,
case-preserving edits, residue coloring, origin rotation, and alignment/focus
view APIs deferred because the required behavior or persisted representation is
not present. The remaining capability decisions are recorded below.

## Scope and findings

The screenshots show 45 shortcuts. Source inspection found 28 existing SlapGene
bindings, 17 gaps, and one collision. Existing bindings need runtime verification.

### Gaps and conflicts

| Menu | Shortcut (macOS / Windows-Linux) | Command | Finding |
|---|---|---|---|
| File | ⌥⌘N / Ctrl+Alt+N | New Protein File | Missing functionality |
| File | ⇧⌘W / Ctrl+Shift+W | Close All Windows | Currently collides with Close Tab |
| File | ⌥⌘S / Ctrl+Alt+S | Save All | Reusable internal save operation exists |
| File | ⇧⌘P / Ctrl+Shift+P | Page Setup | Missing functionality |
| File | ⌘P / Ctrl+P | Print | Missing functionality |
| Edit | ⇧⌘V / Ctrl+Shift+V | Paste Reverse Complement | Missing |
| Edit | ⌘> / Ctrl+> | Select Range | Unavailable menu placeholder |
| Edit | ⇧⌘I / Ctrl+Shift+I | Invert Selection | Missing |
| Edit | ⇧⌘U / Ctrl+Shift+U | Make Uppercase | Missing |
| Edit | ⇧⌘L / Ctrl+Shift+L | Make Lowercase | Missing |
| Edit | ⇧⌘K / Ctrl+Shift+K | Set DNA Color | Missing |
| Edit | ⌘G / Ctrl+G | Go To | Unavailable menu placeholder |
| View | ⌘\| / Ctrl+\| | Hide Alignments | Missing |
| View | ⌥⌘Z / Ctrl+Alt+Z | Focus on Region | Unavailable menu placeholder |
| View | ⌥⌘0 / Ctrl+Alt+0 | Set Origin | Missing |
| Features | ⇧⌘T / Ctrl+Shift+T | Duplicate Feature | Conflicts with Open Sanger Trace |
| Actions | ⌘K / Ctrl+K | Make Protein | Unavailable menu placeholder |

### Disposition from source verification

| Gap | Disposition |
|---|---|
| Save All | Implement using the existing per-document save path, without closing tabs |
| Close All Windows | Implement through safe close handling; ensure dirty gel tabs are protected |
| Go To / Select Range | Implement through the existing selection and reveal APIs |
| Duplicate Feature | Implement as one add-feature operation with a fresh feature ID |
| Paste Reverse Complement | Implement through the existing paste planner and reverse-complement operation; define annotation behavior in tests |
| Invert Selection | Implement as a non-document selection update over the supported ranges |
| New Protein File / Make Protein | Deferred: protein document creation/conversion path is unavailable |
| Print / Page Setup | Deferred: only History-specific printing exists |
| Make Uppercase / Make Lowercase | Deferred: core validation and formats do not preserve lowercase |
| Set DNA Color | Deferred: no residue-color document field exists |
| Hide Alignments | Deferred: current adapter exposes destructive removal, not non-destructive hiding |
| Focus on Region | Deferred: no map focus/zoom API exists |
| Set Origin | Deferred: non-zero origin rotation is refused by the document authority |

Already-bound shortcuts to retain and verify:

- File: New DNA/RNA, New File from Selection, Open, Close Tab, Save, Save As.
- Edit: Undo, Redo, Cut, Copy, Paste, Select All.
- View: Split Window, Map, Sequence, Enzymes, Features, Primers, History,
  Info Panel, Flip / Reverse Complement.
- Enzymes: Choose Enzymes, Restriction Enzymes.
- Features: Add Feature.
- Actions: PCR, Mutagenesis.
- Tools: Simulate Agarose Gel, Show DNA Calculations.

## Decisions and constraints

1. Keep the existing renderer keyboard dispatcher as the single owner of
   application shortcuts. Do not add a second listener or competing native
   accelerator registration.
2. Expand shortcut matching to represent exact platform, Shift, and Alt states.
   Unmodified shortcuts must not accidentally consume Shift/Alt variants.
3. Route shortcut actions through the same command/menu handlers used by menu
   activation, rather than duplicating business logic in key callbacks.
4. Resolve Ctrl+Shift+T in favor of SnapGene's Duplicate Feature. Remove the
   Open Sanger Trace shortcut but keep the command available in Tools. Do not
   invent a replacement binding.
5. Save All must save without closing windows. Reuse save logic from the existing
   window-close flow, but preserve its dirty-document and failure guarantees.
6. Close All Windows must use existing safe-close prompts; cancellation or save
   failure must not discard documents.
7. Verify document-model and serialization semantics before implementing case,
   DNA color, or origin changes. Do not ship a lossy approximation.
8. Verify punctuation and Option-modified key events on actual macOS layouts.

## Implementation slices

### Slice 1: Routing and core commands

**Goal:** exact modifier routing, Save All, Close All Windows, Go To, Select
Range, and Duplicate Feature.

Likely files:

- `apps/desktop/src/renderer/src/shortcut-bindings.ts`
- `apps/desktop/src/renderer/src/shortcut-dispatch.ts`
- `apps/desktop/src/renderer/src/use-shell-shortcuts.ts`
- `apps/desktop/src/renderer/src/use-menu-actions.ts`
- `apps/desktop/src/renderer/src/App.tsx`
- `apps/desktop/src/renderer/src/document-store.ts`
- `apps/desktop/src/renderer/src/dialog-state.ts`
- `apps/desktop/src/renderer/src/use-dialog-state.ts`
- `apps/desktop/src/renderer/src/menu/{shared,file,edit,features,tools}.ts`
- `apps/desktop/src/renderer/src/menu/handlers-file-edit.ts`
- `apps/desktop/src/renderer/src/menu/handlers-annotations.ts`
- `apps/desktop/src/renderer/src/menu/action-deps.ts`
- A coordinate dialog component, if shared Go To / Select Range behavior fits.

Acceptance:

- Ctrl+W closes only the active tab; Ctrl+Shift+W uses the safe close-all path.
- Ctrl+Alt+S saves dirty molecule and gel documents and does not close them.
- Save failure or cancellation preserves unsaved data.
- Go To validates a coordinate, moves the caret, and reveals it.
- Select Range applies the requested selection using the workspace model.
- Duplicate Feature creates a distinct feature and leaves the original intact.
- Ctrl+Shift+T no longer opens Sanger Trace; Trace remains reachable from Tools.
- Each binding runs once and respects dialogs, editors, active panes, and gel tabs.

### Slice 2: Editing and view commands

**Goal:** reverse-complement paste, selection inversion, case changes, DNA
color, alignment visibility, focus on region, and origin setting.

Likely files include the shortcut/menu files above, plus:

- `packages/ove-adapter/src/shortcuts.ts`
- `apps/desktop/src/renderer/src/menu/view.ts`
- `apps/desktop/src/renderer/src/shell-state.ts`
- `apps/desktop/src/renderer/src/selection-fanout.ts`
- Existing clipboard, editing, alignment visibility, viewport, document-model,
  and format modules discovered while implementing.

Acceptance:

- Reverse-complement paste is validated and is one undoable transaction.
- Invert Selection selects the complement of the current supported ranges.
- Case and color changes persist through supported save/reopen paths.
- Hiding alignments preserves alignment data; Focus on Region does not dirty a
  document.
- Set Origin preserves sequence/annotation consistency and supports undo/redo.
- Unsupported document types refuse incompatible operations.
- No shortcut edits a background molecule when a gel tab owns interaction.

### Slice 3: Existing operations and final parity audit

**Goal:** Bind any remaining screenshot shortcuts whose operations already
exist, and audit all 45 reference shortcuts. New capabilities are excluded by
the scope refinement above.

Likely files:

- `apps/desktop/src/renderer/src/menu/file.ts`
- `apps/desktop/src/renderer/src/menu/actions.ts`
- `apps/desktop/src/renderer/src/document-store.ts`
- Existing document creation, translation, and Electron print/IPC modules.
- `apps/desktop/src/main/native-menu.ts`
- `apps/desktop/src/renderer/src/native-menus.ts`
- `apps/desktop/src/renderer/src/menu/menus.ts`
- `docs/workspace.md` and `CHANGELOG.md`

Acceptance:

- Existing menu commands are bound only when they can run through the existing
  command path with their documented behavior.
- New Protein File, Print, and Page Setup remain unavailable and are recorded as
  deferred rather than approximated.
- All 45 screenshot-derived commands have a tested disposition: implemented
  through an existing operation, or explicitly deferred because the operation
  does not exist. No shortcut is reassigned to an unrelated command.

## Testing and validation

Extend these existing suites as applicable:

- `apps/desktop/test/unit/shortcut-dispatch.test.ts`
- `apps/desktop/test/unit/menu-matrix.test.ts`
- `apps/desktop/test/unit/menu-model.test.ts`
- `apps/desktop/test/unit/menu-dispatch.test.ts`
- `apps/desktop/test/unit/native-menu.test.ts`
- `apps/desktop/test/unit/native-menus.test.ts`
- `apps/desktop/test/unit/native-menu-ipc.test.ts`
- `apps/desktop/test/e2e/native-menu.spec.ts`
- `apps/desktop/test/e2e/trace.spec.ts`

Add an independent screenshot-derived 45-binding parity matrix and focused
end-to-end keyboard tests, for example:

- `apps/desktop/test/unit/shortcut-parity.test.ts`
- `apps/desktop/test/e2e/keyboard-shortcuts.spec.ts`

Cover no document, DNA/RNA/protein documents, gel tabs, selection/no selection,
selected feature, editable fields, open dialog/menu, split view, and held-key
repeat. The expected parity matrix must not be generated from the production
binding table.

Focused validation:

```sh
npm run typecheck --workspace apps/desktop
npm test --workspace apps/desktop -- \
  test/unit/shortcut-dispatch.test.ts \
  test/unit/shortcut-parity.test.ts \
  test/unit/menu-matrix.test.ts \
  test/unit/menu-dispatch.test.ts \
  test/unit/menu-model.test.ts
npm run test:e2e --workspace apps/desktop -- \
  test/e2e/keyboard-shortcuts.spec.ts \
  test/e2e/native-menu.spec.ts \
  test/e2e/trace.spec.ts
```

Before feature completion, run `make check` and `make build`. Manually verify
macOS Option and punctuation behavior, native menu presentation, and printing;
also verify the Windows/Linux Ctrl mappings.

## Implementation status

Implemented in the shortcut parity lane on 2027-01-02:

- Exact platform, Shift and Alt matching with one keydown owner; unmodified
  bindings no longer consume Shift or Alt variants, held-key repeats consume
  without rerunning a binding, and every modifier action routes through the
  renderer's menu command path. Native command menu items remain
  accelerator-free; macOS menu labels show the shortcut glyphs so display does
  not compete with the renderer's dispatcher.
- Save All saves dirty molecule and gel documents without closing tabs; Close
  All Windows (the screenshot's Ctrl+Shift+W item) refuses before closing
  anything when a dirty gel exists, resolves every dirty molecule through the
  existing safe close prompts, and closes tabs only after every prompt succeeds.
  Cancellation or save failure leaves every tab open.
- Go To and Select Range share a 1-based coordinate dialog, validate bounds and
  circular wraps, and apply selection-only caret/range updates with reveal.
- Duplicate Feature submits one `add-feature` copy with a fresh id and drops
  copied SnapGene `recentId`; Ctrl+Shift+T now belongs to it while Open Sanger
  Trace stays available in Tools without a shortcut.
- Paste Reverse Complement reuses the paste planner with reverse-complemented
  residues as one transaction; it explicitly never transfers captured
  forward-orientation annotations and the dialog says so.
- Invert Selection selects the complement of the current supported range spans
  without changing document revision, History or dirty state.
- The deferred screenshot commands (New Protein, Page Setup, Print, Make
  Uppercase/Lowercase, Set DNA Color, Hide Alignments, Focus on Region, Set
  Origin, Make Protein) stay unavailable with their reference accelerator hints
  and no reassigned command.

Platform-only verification gaps:

- macOS Option-modified keys (`Ctrl+Alt+...` mappings), quotation and
  greater-than punctuation events, macOS native menu presentation and real
  macOS key repeat have not been exercised on a macOS host.
- Windows/Linux native Ctrl mappings and native shell menu presentation have
  not been exercised on Windows or a packaged Linux build in this lane; the
  unit and Electron checks run only in this Linux development environment.

## Risks

- Save All and Close All must preserve dirty-document close semantics.
- Native accelerators must not double-fire renderer-owned actions.
- Document serialization may not represent case, color, or origin semantics.
- Keyboard layout differences may alter punctuation/Option key events.
- Printing may require isolated Electron main/preload/IPC work.
- The trace shortcut removal is a deliberate compatibility trade-off for parity.

## Definition of done

- All 45 reference shortcuts are accounted for; supported gaps are implemented
  and unsupported capabilities are explicitly deferred.
- Menu and keyboard actions have equivalent behavior, with no collisions.
- Editing safeguards, undo/redo, serialization, and dirty-document protection
  remain intact.
- Focused unit and end-to-end tests, `make check`, and `make build` pass.
- macOS and Windows/Linux behavior is verified and user documentation/changelog
  are updated.
