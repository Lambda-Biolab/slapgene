# Implementation plan

Use [path abbreviations and contracts](02-ARCHITECTURE.md), [UI states](03-UI-SPECIFICATION.md) and [verification](05-VERIFICATION.md). File names below identify the primary edit sites. Test paths are relative to `apps/desktop/test/` unless specified. New modules are explicitly identified. Keep each change independently testable. A task ends with its passing evidence and ledger update.

## Execution order and ownership

| Task | Requires | Exclusive integration area | Acceptance |
| --- | --- | --- | --- |
| T00 | None | Baseline, shared test helpers, execution branch | V00 |
| T10 | T00 | Shared grid and feature activation | V01 |
| T20 | T10 | Enzyme focus store, table, adapter dialog, surface registry | V02, V03 focus cases |
| T21 | T20 | Overview and live highlight rendering | V03 |
| T30 | T00 | Status presentation, selection attribution | V04 |
| T40 | T10, T20, T30 | Adapter feature menu and dispatch | V05 routing cases |
| T41 | T40, T21 | Command effects and visibility projections | V05 |
| T50 | T00 | Amplify presentation and field state | V06 |
| T51 | T50 | Amplify creation and round trip | V07 |
| T60 | T00 | History entry, toolbar and management | V10, V08 entry cases |
| T61 | T60 | Graph geometry, captions and inspection | V08, V09 |
| T90 | All earlier tasks verified | Cross-workstream integration, documentation and release checks | V11 |

**Default serial order** follows the rows. Parallel work is optional. After T00, presentation-only work in C/StatusBar.tsx, C/PcrDialog.tsx and R/history-graph-geometry.ts can proceed independently when their prerequisites and contracts are ready. The integrator alone merges edits to App, WorkspacePane, ViewPanel, dialog registry, OveSurface, adapter surface, shared styles, shared tests and the ledger. Reserve exact paths first. If two tasks need the same file, queue the second, integrate the first, then rebase and rerun both focused suites. No simultaneous edits to shared files. Do not commit a partial public interface without a consumer.

## T00 · Establish the baseline

1. Carry out the [start procedure](00-START-HERE.md). Record SHA, OS, versions, working tree and open PR overlap. At planning time the overlapping work included menu shortcuts, reference documentation and CI coverage. Check current state.
2. Follow [setup](../../development/setup.md). Run V00 and record actual failures separately from untested cases. Capture light-theme baseline views at 1280 × 800 for the seven findings using repository fixtures. Use a temporary evidence folder outside the commit.
3. Inventory tests asserting old UI defaults via the searches in V00. Add a shared test helper under `e2e/` for explicit History mode choice, checking the current pressed state before clicking. Use it in tests whose goal is independent of the initial mode. Leave a dedicated fresh-entry test without that helper.
4. Confirm the adapter surface and renderer tests can observe stable entity IDs, selection, dirty state and revision. Reuse current harnesses. Do not add privileged test IPC to shipped code.

## T10 · Make feature rows activate their exact target

1. In C/DataTable.tsx add the optional activation callback and guarded mouse and keyboard handling from contract 2. Extend the existing key handler after menu and Escape handling. Match by ID in the visible ordered collection. Keep row multiselect independent.
2. In C/DocumentTables.tsx wire only FeatureTableView for now. Share the edit action between the context menu and activation. Route through C/ViewPanel.tsx and C/WorkspacePane.tsx. Reuse R/use-surface-commands.ts for current-document validation, addressing the correct pane first.
3. Keep C/FeatureEditDialog.tsx as the only full editor. Confirm the existing segment draft and metadata round trip before changing it. Do not open the lighter inspector as a substitute. Add V01 to `e2e/tables.spec.ts` and a focused grid test.

## T20 · Resolve enzyme selection and open native details

1. In R/enzyme-site-highlight.ts replace the single unscoped row cache with the document-scoped records in contract 3. Update the active document hook in C/DocumentTabs.tsx and consumers in R/App.tsx. Keep menu count and enabled-state reads scoped to the addressed document. Update `unit/enzyme-site-highlight.test.ts`.
2. In C/EnzymeTableView.tsx remove unconditional clear-on-outcome. Tag pending analysis, register only current rows, reconcile retained IDs and keep the existing cancellation cleanup. Feed overview name activation and SitesTable selection into the same store. Derive all sites from R/enzyme-model.ts rows, never from filtered DOM or a formatted list of positions.
3. Extract the dialog helper in A/surface.tsx. Extend the handle and update mocks. Add the guarded registered-handle call in R/surface-registry.ts and R/document-store.ts. Thread one request from C/WorkspacePane.tsx via C/ViewPanel.tsx to the Enzymes view. Validate exact enzyme identity against current data. Support activation from the keyboard and both row forms.
4. Test V02 and V03 focus cases in `e2e/enzyme-sites.spec.ts`. Open the dialog before ever visiting Map and from both split panes. Verify the portal is visible, editorName is correct and no tab is changed.

## T21 · Display site overlays and share the overview

1. Add R/enzyme-site-overlays.ts (new) for pure interval validation, wrap splitting, deduplication and focused/pinned style groups. Reuse the adapter's public highlight API. Test first/last positions, invalid lengths, duplicates, grouped sites and wrap boundaries independently of React.
2. In C/OveSurface.tsx subscribe beside search and History subscriptions. Apply composed layers on initial mount and changes using the existing handle. No remount for a focus change. Preserve current cleanup and stale-handle protection.
3. Extract the reusable strip from C/SequenceMiniMap.tsx into C/DocumentOverview.tsx (new). Keep SequenceMiniMap as a wrapper with its existing test IDs and seek behavior. Use C/sequence-overview-model.ts, C/StaticMapPreview.tsx and C/sequence-minimap.css. Pass an explicit sequence or enzymes variant, prepared projection, optional viewport, overlay groups and variant-specific seek callback. Give the Enzymes version distinct IDs. Preserve Sequence viewport/selection layers.
4. Mount the enzymes variant in C/EnzymeTableView.tsx using the pane's projection supplied by C/ViewPanel.tsx. Avoid a second analysis or editable OVE session. Reconcile selected IDs when returning from Map. Retain the explicit adapter limitation test for label recoloring. Replace the desktop assertion that a refusal is the only outcome with a positive location-overlay assertion, keeping the saved-byte equality check.
5. Run all V03 cases plus `e2e/sequence-minimap.spec.ts` and `unit/sequence-overview.test.ts`.

## T30 · Restore the caret and simplify status

1. In R/App.tsx move derivation below `useEntitySelection`. Remove the empty-span early return for a real caret and the literal null caret passed to `selectionReadout`. Use the addressed document and snapshot. Add R/selection-status.ts (new) to format the normalized numeric fields. Reuse A/readout.ts. Preserve its other consumers and avoid unnecessary computation during hover or unrelated state changes.
2. In R/use-entity-selection.ts and C/WorkspacePane.tsx track explicit single-feature attribution. Wire the surface gesture through A/surface.tsx and C/OveSurface.tsx. Keep the adapter callback observational so that ordinary OVE selection still proceeds. Verify a drag over the exact same range removes the stale name. Do not select a feature by geometry alone.
3. Refactor C/StatusBar.tsx, its call site and R/styles.css. Remove permanently displayed diagnostics and their unused props. Preserve real message status and full details. Retain accessible save-state information in the tab or Info surface. Adjust `e2e/shell.spec.ts`, `e2e/documents.spec.ts` and all V00 search hits to assert the moved information at its real destination. No invisible duplicate status fields to keep tests green.
4. Add `unit/selection-status.test.ts` and V04 desktop coverage. Check `packages/ove-adapter/test/readout.test.ts` if the adapter changes.

## T40 · Define and route the feature menu

1. Add R/feature-context-actions.ts (new) with the ordered menu model, pure capability evaluation and exhaustively typed dispatch IDs. Export the adapter contract in A/index.ts and use it inside A/surface.tsx. Use the pinned DynamicMenuItem support in web/ove/packages/ui/src/utils/menuUtils.js. Map group boundaries to divider entries, nested choices to submenu, destructive styling to danger intent, and unavailable actions to disabled with a tooltip and accessible reason. Omit handlers on disabled items. For keyboard access consume the same renderer model via the shell MenuSurface, anchored to the focused feature, and suppress duplicate browser menus. Exercise both Map and Sequence.
2. In R/use-surface-commands.ts and R/App.tsx use the origin's feature and a stable dispatcher. Reject stale requests, prevent propagation and allow keyboard invocation. Reuse the existing edit, remove and color paths. Route all other IDs to the explicit disabled reason until T41 lands. Keep the old fallback only in adapter hosts without a model provider.
3. Add `unit/feature-context-actions.test.ts` for exact order, groups, allowed states and stale-target rejection. Add `e2e/feature-context.spec.ts` for V05. Do not ship with temporary disabled actions.

## T41 · Complete command effects and restore visibility

1. Add an optional initial add-draft source in R/dialog-state.ts, R/use-dialog-state.ts and R/dialogs/registry.tsx. Initialize C/FeatureEditDialog.tsx with the source's full editable draft via R/feature-edit-model.ts. Preserve translated metadata in duplicate mode even though ordinary Add lacks a translated source. Submit through R/use-dialog-entries.ts and `DocumentStore.addFeature`. Never reuse the original ID.
2. Route translation options to the existing translated metadata group. Pass a snapshot of the target's supported spans into C/CodonUsageDialog.tsx without changing the global selection. Use only the stored translation for copy. Wire the two copy commands to the bounded bridge. Keep the two unsupported entries and their named reasons from the matrix.
3. Add R/feature-visibility.ts (new) following the existing external-store subscription pattern. Apply the display mask in A/surface.tsx before publishing sequenceData and in the shared overview's display projection. Keep the original projection available to command validation. Exercise a normal unrelated edit while hidden to prove no deletion. Add row restore commands to C/DocumentTables.tsx. Keep visibility through a tab switch and clear it on close.
4. Complete V05. Run the grid, clipboard, menu and adapter regression suites together.

## T50 · Preserve both manual input paths in Amplify

1. Keep R/menu/actions.ts and R/menu/handlers-tools.ts available for an open DNA document with no range. Preserve existing shortcut routing. In R/dialogs/registry.tsx pass the current selection to C/PcrDialog.tsx. Capture at open, before asynchronous state changes. Borrow the existing read-only preview controls, shell creation layout and scoped styles. Avoid changing shared wizard defaults.
2. Extract Amplify-only presentation into C/AmplifyWorkspace.tsx (new). Keep both `PrimerField` instances controlled and keyed by slot. Preserve `pcr-forward-primer`, `pcr-reverse-primer`, `pcr-forward-annotation` and `pcr-reverse-annotation`. Keep the source menu independent for each field, including an empty document. Apply the no-region contract in [UI](03-UI-SPECIFICATION.md).
3. Add R/amplify-dialog-state.ts (new) for the presentation state and request-token checks. Reuse the current `runSeq` pattern. Invalidate results on changed source inputs, not on name or close-option changes. Guard late responses, mode transitions and unavailable results. Add a separate creating state now, then connect it to submission in T51. Do not modify the calculation engine.
4. Add V06 to `e2e/pcr.spec.ts` and a pure state test with deferred promises. Keep `e2e/viewer-controls.spec.ts` preview assertions passing.

## T51 · Keep the created document faithful to review

1. Trace `ProductMapPreview`, `submitPcrProduct` and `create` in C/PcrDialog.tsx. At the inspected SHA the submit helper forwards product, name, topology and provenance, and the success path only sets status. Capture which records are present at each boundary using existing test fixtures. Inspect D/shared/document-creation.ts, D/shared/ipc.ts and D/main/document-payload.ts before modifying any shared code.
2. Add R/amplify-document.ts (new) for the single immutable review-to-document projection. Use existing validated result mappings and contract 5. Compare what the preview displays, the create bridge receives, the created tab stores and the native project reopens. Test an annotated source, an unannotated source and unsupported records. Reject silent record loss. Record a specific hold if the source contract cannot supply required data.
3. Wire one submission, response handling and the close checkbox only for Amplify. Use the existing registry close action. Update the success assertion in `e2e/pcr.spec.ts` to check the newly active output and closed wizard, retaining a second case for unchecked status. Preserve existing status expectations in the other modes. Run V07.

## T60 · Enter History on the graph and retain management safeguards

1. Change `DEFAULT_HISTORY_DISPLAY_MODE` in R/layout.ts and handle entry transitions in C/ViewPanel.tsx and its pane owner. Keep explicit Graph, Text and Table buttons, current focus and viewport. Replace implicit toggles in tests, benchmarks and evidence scripts. Check `readHistoryTextMode` in C/DocumentTables.tsx cannot redirect fresh entry.
2. Compact `historyToolbarContent`, short empty state, legend disclosure and error placement. Preserve print, copy, export and the no-graph recovery route. Align R/history-actions-model.ts labels and grouping with the UI. Keep action IDs, reasons and menu keyboard navigation in C/HistoryActionsMenu.ts. Update obsolete comments describing only two actions.
3. Reuse `HistoryTrimDepthDialog`, confirmation components, C/WorkspacePane.tsx project checks and existing R/document-store.ts management calls. Name the affected document and scope before confirmation. Preserve independent undo/redo, save semantics and shared ancestors. Run V10 and the entry portion of V08.

## T61 · Make the graph carry the explanation

1. Use `buildHistoryGraphModel` output as the only topology. Add operation-band geometry and collision checks to R/history-graph-geometry.ts, sharing measured sizes with C/HistoryGraphView.tsx. Keep `NodeMap`, map labels, existing OVE previews, directional indicators and lazy preview mounting. Replace verbose per-node text with the short captions and connector actions in the UI contract.
2. Refactor `OperationLine`, `ParamsLine`, `NodeCaption`, `HistoryPrimerLinks` and `HistoryPrimerInspectionPanel`. Keep full information accessible in Details and text/table modes. Place links outside any enclosing interactive node button. Stop link clicks from selecting or dragging the graph. Reuse output-state resolution, including multiple outputs. Keep inspection accessible from the table.
3. Use the existing focus hook and shell modal rules for one inspection dialog per addressed pane. Dismiss on source close and avoid stale content on pane change. Preserve named unavailable reasons. Verify V08 and V09, including large histories and keyboard navigation.

## T90 · Integrate and return evidence

Run V11 and all changed cases after integration. Update `docs/user-guide.md`, affected guides and `CHANGELOG.md` for actual shipped behavior. Review the diff against the approved scope and link test evidence per ID. Check clean tree, no unintended vendor or dependency changes and no private artifacts. Report unsupported capabilities, failed checks and unverified platforms explicitly. Leave PR readiness, required CI and merge decisions subject to [CONTRIBUTING.md](../../../CONTRIBUTING.md).
