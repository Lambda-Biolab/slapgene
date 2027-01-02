# Requirements and traceability

The source was the owner's ten-page defect report comparing SlapGene with SnapGene. This transcription covers the text and screenshots. The owner approved A–H in [decisions](07-DECISIONS.md). IDs in this document are stable. Pair each row with the [UI contract](03-UI-SPECIFICATION.md) and [test cases](05-VERIFICATION.md).

| ID | Source | Required observable outcome | Work | Proof |
| --- | --- | --- | --- | --- |
| R01 | p1 item 1 | A feature row opens the full Edit Feature dialog on double-click or Enter. Single click remains selection. A sorted, joined or wrapped feature retains its identity and complete location. | T10 | V01 |
| R02 | p1 item 2 | Both an enzyme name and a site row open the same OVE details dialog as a map label. No pane change or new window. | T10, T20 | V02 |
| R03 | p1 item 3 | A linear overview appears in Enzymes. Name selection highlights every occurrence and site selection highlights just that occurrence in the overview and all live viewers of that document. Pinned highlights remain independent. | T20, T21 | V03 |
| R04 | p1 item 4 | A compact status line reports document length and topology when idle, an insertion point for a caret, or coordinates, length, GC and applicable feature name for a selection. Preserve access to errors and save state. | T30 | V04 |
| R05 | pp1–2 item 5 | All eleven entries in the feature menu matrix appear in both primary editors. The clicked feature is the target. Disabled commands explain their availability. | T40, T41 | V05 |
| R06a | pp3–5 item 6 | Standard Amplify opens with the current selection, shows the existing wizard and viewer controls coherently, and distinguishes editing, pending, unavailable, failed and reviewable states. Preserve the two other modes. | T50 | V06 |
| R06d | Owner follow-up, empty-selection screenshot | Amplify opens without any selected region. Each field independently supports typed input and the current template’s saved annotations, including mixed use. Editing a chosen value detaches its source. | T50 | V06 |
| R06b | pp4–5 | Show the existing result preview and name, create once, open the new document and close the wizard on success by default. Keep failures editable. | T50, T51 | V07 |
| R06c | p5 | Retain supported parent-derived annotations and recorded operation data, including available primer records. A native save and reopen must agree with the preview and leave the source unchanged. | T51 | V07 |
| R07a | pp5–7 item 7 | History opens directly on a compact branching visual map, with current output above its inputs, small circular and linear previews, operations on connectors and accessible links. Preserve text and tabular inspection. | T60, T61 | V08 |
| R07b | p6 | Selecting a recorded primer name opens a focused read-only detail window showing recorded information. | T61 | V09 |
| R07c | pp6–9 | History Actions groups hide, show, trim, erase selected ancestry and erase all. Confirm destructive changes, retain independent undo/redo and protect unsupported formats. | T60 | V10 |
| R08 | All pages | Preserve document integrity, existing shortcuts, keyboard focus, light and dark appearance, split panes, performance and session isolation. | T00, T90 | V11 |

## Reading the visual evidence

- Page 2 shows a **feature** menu, not a global background menu. Groups and labels are transcribed in the UI specification.
- Pages 3–5 contrast the tall form with a preview-led dialog. The reference contains a target-temperature field and automatic choice controls. They identify the desired visual placement and scope boundary. This handoff covers presentation of supported controls and existing results. Do not simulate an unavailable result.
- Pages 5–7 show a product above multiple inputs, compact operation names near connecting lines, blue interactive names and a separate detail window. Avoid repeating raw sequence strings or internal identifiers as node captions.
- Pages 8–9 specify management actions. Their enabled states depend on selection and project support. Page 10 adds no command.
- The inspected source postdates some symptoms or already contains partial support. Prove the current behavior before changing it. A passing case may require only regression coverage with the evidence logged.
