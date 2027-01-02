# Decision register

The owner approved recommendations A–H before branch creation. The implementation choices below apply those decisions to the inspected source. This file distinguishes approved scope from engineering choices. Record any later change with a reason, scope impact and approval where required.

| ID | Approved product decision | Implementation consequence |
| --- | --- | --- |
| A | Match the reference's layout, interaction and visual hierarchy while retaining SlapGene styling. | Use existing React components, tokens and OVE. Keep the PDF, screenshots and proprietary assets outside the repository. |
| B | Enzyme name focuses every site. A site row focuses that occurrence only. | Use stable site IDs and one overlay source per live document. Manual highlighting remains independent. |
| C | Idle status shows document length and topology. | Keep contextual selection information in the bar, unsaved state on the document and real failure notices accessible. |
| D | Include all eleven feature commands with explicit availability. | Follow the exact [menu matrix](03-UI-SPECIFICATION.md). Never use a no-op or a misleading substitute for an unavailable action. |
| E | Prioritize standard Amplify. Preserve Inverse PCR and Overlap Extension. | Reuse the current wizard shell, manual fields and supported result services. Limit new work to the agreed interface and data-integrity scope. |
| F | Open History graphically by default. Retain secondary views. | Reset on genuine entry. Preserve zoom, pan, text, table and existing inspection actions. |
| G | Confirm destructive history operations and make them reversible. | Keep project-only validation and dedicated management undo/redo. Hide/show remains reversible display state. |
| H | Allow parallel implementation only for independent work. | Respect explicit prerequisites, reserve paths and serialize shared integration and progress writes. |

## Follow-up from the owner

The empty-selection screenshot raised whether manual input and saved primers both work. At the inspected SHA, [Actions](../../../apps/desktop/src/renderer/src/menu/actions.ts) gates PCR on an open DNA document. [PrimerField](../../../apps/desktop/src/renderer/src/components/PcrDialog.tsx) provides a text input and annotation selector per slot. The [source model](../../../apps/desktop/src/renderer/src/pcr-model.ts) lists the captured document’s primers and stores a selected record separately from typed input. [Existing tests](../../../apps/desktop/test/e2e/pcr.spec.ts) exercise both sources. Preserve these paths, including mixed input and detachment on edit. A cross-document primer library was not requested. This is a source finding. V06 requires runtime confirmation.

## Engineering decisions

| ID | Choice and reason |
| --- | --- |
| E01 | Use the editor adapter and session overlays. The pinned build cannot recolor one enzyme label independently. Showing the actual location meets the requirement without altering vendor code. |
| E02 | Reuse the existing Sequence overview rendering and geometry. Keep editor selection independent of enzyme focus to prevent accidental changes to subsequent edits. |
| E03 | Prefer explicit feature identity over range matching. Two records may occupy the same interval. |
| E04 | Keep hidden features recoverable through the Features table for the session. Do not change saved annotations to implement visibility. |
| E05 | Keep a single captured result for preview and creation, with checked close-on-success and a retained review on failure. Do not silently drop supported annotations or duplicate the creation event. |
| E06 | Preserve the History graph, model cache, project safeguards and existing undo pathways. The inspected default is table and the management menu already contains trim and erase. Verify existing behavior before replacing any component. |
| E07 | Use the current native project format for save/reopen evidence. Preserve the documented limitations on imported SnapGene history. No new format, dependency, vendor patch or generic IPC bridge. |

## Boundaries and escalation

The approved handoff covers display, interaction, existing result handling and document integrity. It does not specify new biological design algorithms, automatic primer generation, sequence redesign, experimental procedures, a new common-feature library or write-back of SnapGene history. Distinguish such unavailable capabilities from a failure to implement an in-scope action. The latter remains a failed case.

A missing mandatory data contract, an incompatible current architectural change, or loss of existing behavior requires a documented HOLD for the affected task. Include a minimal reproduction and the exact decision needed. Ordinary implementation details, equivalent path renames, test selectors and styling within the contracts are the implementer's responsibility. The owner need not repeat A–H.

## Change log

Append date, ID, old decision, new decision, rationale, affected tasks, tests to rerun and authorization reference when the product scope changes. Preserve the original decision history.
