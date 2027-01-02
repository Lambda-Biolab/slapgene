# Verification protocol

These are checks for **future implementation**. The planning pass used source inspection only. Record the actual command, commit, OS, result, evidence location and any gaps in [progress](06-PROGRESS.md). A build alone proves no UI case.

## V00 · Baseline and command guide

From the repository root use Node 24.13.1 and npm 11.8.0 as pinned at the baseline. Follow current repository instructions if those pins have changed. Use a clean, disposable test profile and the repository's existing fixtures. Never use the owner's working documents.

```sh
node --version
npm --version
make setup
git grep -nE 'history-mode-toggle|history-text-mode-toggle|Trim History to Depth|Erase All History' -- apps/desktop/test
git grep -nE 'status-(network|build|document-save|enzyme|selection)|enzyme-highlight-notice|pcr-created' -- apps/desktop/test
npm run test --workspace @slapgene/desktop -- test/unit/enzyme-site-highlight.test.ts test/unit/history-actions.test.ts test/unit/history-graph-model.test.ts test/unit/history-graph-geometry.test.ts test/unit/sequence-overview.test.ts
npm run test --workspace @slapgene/ove-adapter -- test/readout.test.ts test/enzyme-highlights.test.ts
make build
```

Run the relevant desktop group before each task and after its patch. On headless Linux prefix the Playwright commands with `xvfb-run -a`. The desktop script builds before Playwright. Add new specs to the corresponding command as they land. Run every new unit file by its relative path using the same workspace runner. Confirm Playwright and Vitest discovered the named tests.

```sh
npm run test:e2e --workspace @slapgene/desktop -- test/e2e/tables.spec.ts test/e2e/enzyme-sites.spec.ts test/e2e/sequence-minimap.spec.ts
npm run test:e2e --workspace @slapgene/desktop -- test/e2e/shell.spec.ts test/e2e/documents.spec.ts test/e2e/clipboard.spec.ts
npm run test:e2e --workspace @slapgene/desktop -- test/e2e/pcr.spec.ts test/e2e/viewer-controls.spec.ts test/e2e/accessibility.spec.ts
npm run test:e2e --workspace @slapgene/desktop -- test/e2e/history-graph.spec.ts test/e2e/history-dna-qa.spec.ts test/e2e/history-colors.spec.ts test/e2e/history-ancestor-host.spec.ts
```

Record failures at baseline before assigning regressions. Do not replace failed behavior with a skip. Create a targeted failing regression for each gap, then run the same test against the implementation. Existing correct behavior needs preservation coverage.

## Interaction cases

For each display-only case compare source revision, content, dirty flag, undo depth or availability and History before and after. Check that selection changes are intentional. Use element visibility and actual displayed content, not merely test-ID existence. For rendered overlays, inspect the real visible map and sequence output as well as state.

### V01 · Feature activation

- Sort, filter, select row A then double-click B with a duplicate display name. Exactly one Edit Feature dialog for B opens. Test Enter after keyboard navigation. Cancel retains order, filter, focus and selection.
- Test joined and wrapped records from `tables.spec.ts`. All segments and qualifiers survive. Confirm an edit makes one transaction and one undo restores the original. Stale or deleted targets produce no edit.
- Buttons, sorting, context commands, rapid selection and Shift+F10 do not trigger activation. Primer and History grids retain their own behavior. Repeat in the inactive split pane.

### V02 · Native enzyme details

- Open Enzymes first. Compare the name, content and dialog type for an overview name, a site row, keyboard activation and the equivalent map cut-site dialog. Verify only one visible dialog, same document, focus trapped, Escape restores focus and the original view remains.
- Test delayed registration and document close before registration. No dialog can open against another document. Eye, tooltip and expansion controls act once and never open details.

### V03 · Synchronization

- Fixture needs one enzyme with at least two occurrences, another enzyme, a noncutter and an origin-crossing site. Use existing rows or synthetic view-model objects. Name focus produces every matching occurrence, site focus exactly one, multi-select exactly the union and noncutter zero. Filter/sort must never change stable identity.
- Inspect Enzymes strip, Sequence strip, Map and Sequence in split and single views. Toggle views, resize, zoom, rotate and remount. Focus survives. Verify both halves of the wrapped interval, no false span through the middle and no change to caret, camera or data.
- Pin one site, focus another, add Find and History highlights, then clear each independently. Existing search, history and selection remain intact. Check the overlap cue, marker navigation and coincident-site chooser. A hidden label stays hidden.
- Simulate reversed analysis completion order, revision change, enzyme-set change, closed document and two documents with identical site IDs. No stale overlays or cross-document leakage. Retain the before/after saved-byte comparison in `enzyme-sites.spec.ts`.

### V04 · Status matrix

Exercise all rows of the [status table](03-UI-SPECIFICATION.md) in Map and Sequence and after switching the active split pane. Explicitly test a zero caret, final linear gap, one-base range, true wrap, disjoint and overlapping spans, no selection and no document. Assert 20 selected positions for the wrap example and 10 for the disjoint example. Use controlled readout fixtures for rounding and unavailable values. For identical overlapping features, demonstrate correct explicit attribution and no label after an ordinary drag. Verify the tab's unsaved cue, busy announcement and complete failure details remain accessible at 960 × 640.

### V05 · Feature menu

- In both editors verify eleven labels, order, four separators, removal styling and disabled reasons. Test pointer and keyboard invocation with an unrelated previous selection. No native second menu, stale target or keyboard trap.
- Change and undo Edit, Color and translated metadata independently. Duplicate a joined annotation, compare all fields except the new identity and proposed name, cancel, then confirm once and undo once. Cancel and confirm removal separately.
- Hide, edit another record, restore from the table, switch views and reopen the document. No hidden record is lost. Check saved contents. Copy the exact label and recorded translation, including error handling if the clipboard rejects. Missing data cannot silently copy prior values.
- Check supported frequency display is scoped to the target. Test disabled frequency, translation, alternative-codon and common-feature cases and read-only restrictions. Background, primer and cut-site menus stay unchanged.

### V06 · Amplify fields and presentation

Use the existing annotated and unannotated fixtures from `pcr.spec.ts`. Open through both Actions → PCR and the existing shortcut. Start with no range and repeat with a caret. Assert that opening requires no prior region. Run this matrix on the visible form without submitting a calculation.

| First field | Second field | Expected state |
| --- | --- | --- |
| Blank | Blank | Template visible, empty result list, both fields available, no Create. |
| Typed | Typed | Independent values and no selected annotation IDs. |
| Existing | Existing | Both IDs come from the captured template. Each field displays its associated record. |
| Existing | Typed | Only the first field carries an annotation ID. |
| Typed | Existing | Only the second field carries an annotation ID. |
| Existing then edited | Existing | First becomes typed. Second ID and value remain unchanged. |
| No annotations | No annotations | Both inputs remain enabled. Dropdowns explain that the document has no primers. |

Test duplicate names with different IDs, clearing an option, paste, unrelated open tabs and switching back to a typed source. With a range, the captured selection is displayed without replacing either manual control. Test disjoint and wrapped presentation, narrow layout, async response after edit or close, and mode changes. Confirm Inverse PCR and Overlap Extension still pass their existing suites.

### V07 · Creation and persistence

- Use an existing recorded test result. Verify preview, name, supported annotations and captured provenance agree before submission. Simulate double-click, Enter repeat, failure, null service response and retry. A failed request leaves the same review visible. Only one submission is outstanding.
- Default success closes the dialog and activates exactly one new tab. Unchecked success retains the dialog and original source. Confirm the output has one recorded operation, correct recorded source references, and all supported result-relative annotation IDs or their documented remapped equivalents. Compare typed fields, locations, qualifiers and colors, not merely counts.
- Save as a new native project, close and reopen. Inspect History and compare the same records. Verify unchanged source revision, dirty state, annotation set and original file bytes. Also test a legitimately empty source and a missing-mapping result. Unexpected dropped records fail acceptance.

### V08 · Graph entry and layout

- Enter History on a new document, after Text, after Table and after switching documents. Graph is the first visible view with no table flash. Switching modes stays put while interacting. Keep per-pane zoom and pan across re-entry.
- Use existing History fixtures for circular, linear, fan-in, deep chain, shared ancestry, several outputs and unavailable snapshots. Count unique nodes and edges against the visible model. Inspect topology, input order, arrow direction and one operation caption per incoming group. No line intersects a label, action or unrelated map. Interactive targets work at initial scale.
- Preserve small-tree fit, large-tree virtualization, keyboard reveal, outline contrast, Fit Entire History, wheel/pointer handling, History Colors, output choice and full Details. Update older tests and capture scripts that blindly toggle graph on. Include `history-dna-visual-qa.spec.ts`, `hv03-history-acceptance.spec.ts`, theme suites and `test/perf/history.bench.ts` in the audit.

### V09 · Recorded inspection

Choose a historical primer whose name also occurs in the current document with different recorded text. Verify event, output and primer IDs and the historical value. Open by keyboard and pointer, test multiple outputs, missing data, long content and return focus. No graph drag, popup duplication, new document or mutation. Verify ancestor recovery still uses the separate existing action.

### V10 · History management

Extend HV-R06 and HV10 in `history-dna-qa.spec.ts`. Check all menu labels, states and arrow-key navigation. Hide and restore a branch with a shared ancestor. No dirty or file change. Confirm disabled management on a non-project. Reject blank, negative and fractional trim depth. Exercise zero and positive depth per the existing authority. Cancel each destructive action, then confirm on disposable copies. Verify correct remaining branches, selection cleanup, dirty state, unchanged biological revision and unchanged disk until Save. Undo/redo through the management commands, including after erase-all when no graph is visible. Reopen a saved project and check the intended tree. Do not assume an undo stack persists across restart.

### V11 · Integration gates

Run the full repository checks from root on the final integrated revision.

```sh
git diff --check
make check
make vendor-check
make assets-check
make build
make e2e
git status --short --branch
```

Review the branch diff against the actual base as well as unstaged changes. Preserve CI thresholds and document any platform gaps. Run affected existing performance and visual suites with their repository configuration. Compare baseline and candidate using the same machine, viewport and profile. Record measurements and investigate repeatable latency, memory or mounting regressions. Never cover a regression by relaxing a budget.

Capture before/after evidence at **960 × 640** and **1280 × 800** in both themes. Include the two menus, Enzymes with Map and Sequence, status states, Amplify with and without selection, History branching, inspection and management. Repeat one split-pane case at increased text size. Compare stable fixtures after fonts and maps settle. Require visible hit targets, no clipping, no duplicate overlays, correct focus and the layout relationships specified in the UI contract. Keep captures outside tracked sources unless repository policy explicitly calls for approved test fixtures. Log manual results distinct from automation.
