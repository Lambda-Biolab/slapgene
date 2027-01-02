# UI specification

Use SnapGene's information hierarchy and the existing SlapGene tokens, controls and icon set. Measure against the approved behavior below. The sizes are implementation targets in CSS pixels at 100% app zoom. Reflow to preserve controls at small widths and larger text sizes. Keep visible focus, labels for icon buttons, accessible disabled reasons and both themes. Avoid implementation notes on user-facing surfaces.

## Rows and Enzymes overview

Single-click selects. Double-click or unmodified Enter activates. Do not switch tabs. Escape closes the topmost popup or dialog first and restores the original row or table focus. Clicking an expander, eye, tooltip, checkbox, sort header or embedded link never activates its row.

- **Features** opens the same full Edit Feature form as the existing row action. Populate the exact row regardless of previous selection, filter or sorting. Keep joined and wrapped segments visible.
- **Enzymes** uses the OVE cut-site details dialog on both the overview name and the Sites row. The name is a keyboard-focusable control. A site opens its enzyme's dialog while its single occurrence remains highlighted. Keep the existing overview tooltip, visibility and fragment controls.
- **Overview strip** sits below the scrollable Enzymes tables, full pane width and aligned with the existing Sequence strip. Reuse its linear topology presentation for both circular and linear documents, height budget, map scale, feature lanes and theme. No invented viewport rectangle. Keep tables usable at 960 × 640. Allow the strip to collapse using an accessible disclosure. Show focused enzyme name and site count above it. With multiple enzymes use the total selected sites. With zero sites show “No sites” and remove transient marks.
- Focused occurrences use the selection accent. Manual highlights remain gold with a separate indicator for overlap. Retain table selection and count as non-color cues. At low zoom draw at least a one-pixel marker at each location. Provide the exact positions via the accessible list. A marker selects that occurrence and reveals its row. If the active filter hides it, clear just that filter and announce the change. Coincident markers open a small list sorted by enzyme name then stable ID. Clicking empty strip space clears transient focus.

## Status line

Use one bottom row. Give primary space to the current context. Use one-based inclusive display coordinates and existing locale formatting. A caret is a gap before the displayed position. A single selected base is a range.

| State | Example | Rule |
| --- | --- | --- |
| No molecule | Empty | No placeholder build, network, enzyme or developer text. Keep genuine alerts reachable. |
| Idle | 1,000 bp · Circular | Length and topology only. Keep saved/dirty indication on the document tab. |
| Caret | Insertion point 101 | Core gap 100. First gap shows 1, trailing linear gap shows length + 1. Honor Core's normalized circular caret. |
| Region | 101..125 · 25 bp · 48.0% GC | Use the selected residues only. |
| Explicit feature | Reporter · 101..125 · 25 bp · 48.0% GC | Name appears once and only for one confirmed feature identity. |
| Origin crossing | 991..10 ↻ · 20 bp · 50.0% GC | Display a crossing range only when the ordered segments meet across the circular origin. |
| Disjoint selection | 11..15, 31..35 · 10 bp · 40.0% GC | List segments in selection order. Count overlapping positions once. Do not show intervening bases as selected. |

Compute lengths and percentages from the readout's numeric fields after span normalization. Avoid the full readout label when it includes unrelated data. A missing percentage omits that field. At narrow widths truncate the name first, then abbreviate a long segment list to its count. Keep the full text available to assistive technology and on hover. Preserve `status-message`, live announcements and the details disclosure for actual busy/error/result messages. Move diagnostic-only fields to existing app information surfaces if needed by support. Do not hide a failed save in a tooltip or reintroduce the placeholder “Not feature complete”.

## Feature context menu

Apply this to features in the main Map and Sequence views. Right-click targets the hit feature even when a different one was selected. Shift+F10 or the context-menu key on a focused feature opens the equivalent menu at its focus rectangle. Preserve background, primer, translation and cut-site menus. Follow the order below, with one divider between groups. Use destructive styling only for removal. Disabled rows remain legible and explain why. Keep keyboard traversal, submenu navigation, Escape, outside dismissal and focus restoration.

| Group | Action ID | Label | Behavior |
| --- | --- | --- | --- |
| 1 | edit | Edit Feature… | Full existing editor for this ID. |
| 1 | duplicate | Duplicate Feature… | Editable add draft, proposed name “{name} copy”, or “Feature copy” when unnamed. Preserve source until confirmed. |
| 1 | remove | Remove Feature… | Red trash icon and existing confirmation naming the exact target. Cancel is default. |
| 2 | color | Feature Color… | Existing color dialog. Cancel changes nothing. |
| 2 | translation-options | Feature Translation Options… | Open the translated metadata section in FeatureEditDialog and focus its first control. Disable unless isTranslatedFeature and editable. |
| 3 | frequencies | Show Codon Frequencies… | Reuse existing read-only CodonUsageDialog only for an exactly supported feature scope. Disable if the available view would substitute another range or whole document. |
| 3 | alternatives | Choose Alternative Codons… | Visible disabled entry, “Alternative codon editing is unavailable for this feature.” No substitution of a different tool. |
| 4 | hide | Hide Feature | Hide in live projections only. Keep the row available to restore it. |
| 4 | copy-label | Copy Feature Label | Copy exact stored display name as plain text. Disable for an empty label. |
| 4 | copy-translation | Copy Feature Translation ▸ | Open a Plain Text submenu for the existing unambiguous recorded translation. Disable if missing or conflicting. No computed fallback. |
| 5 | common | Add to Common Features… | Visible disabled entry while the application lacks a writable common-feature library. Explain “Common feature library is unavailable.” |

Use the existing capability predicates for read-only, unavailable or busy targets. Copy remains available on readable records. Do not silently enable missing actions or leave clickable placeholders. The Features table also needs Show Feature for a hidden row and Show All Features while anything is hidden. These restore controls do not change the eleven-item editor menu.

## Amplify

Keep the three mode controls. Apply the layout below to standard Amplify. Keep the existing other two modes functional and visually stable.

| Area | Required presentation |
| --- | --- |
| Header | PCR title, mode selection and Close. Keep technical explanations collapsed under existing help. |
| Upper left | Largest area, roughly two thirds of available width. Show the captured source with the selected region visible, using existing viewer controls. Make the returned product preview reachable without leaving the wizard. Label source and result unambiguously. |
| Upper right | Source name, selected range and summary, supported existing controls and result list. Highlight the active returned result. Avoid long prose. |
| Lower left | Retain existing editable inputs, labels, accessible errors and current values. Eliminate large blank gaps. |
| Lower right | State summary, result length when available, editable document name, checked “Close after creation” option and primary Create action. Keep actions reachable without scrolling the entire window. |

Use WizardShell's creation layout. At content widths below 760 px stack summary after the preview, then fields, with a sticky action footer. Keep a single vertical scroll owner. No automatic action on ordinary selection in the main editor. Opening Amplify with a caret or empty selection shows the unselected state and keeps existing manual controls available. A disjoint selection must never be displayed as a contiguous bounding range.

**No region selected.** Follow the additional empty-state screenshot. Keep the template visible, the result list empty, and both stacked primer rows on screen. Each row has its own editable input and source dropdown. Offer “Typed sequence” plus the captured document’s annotations. When there are none, show “No primers in this document” while leaving the input enabled. A choice fills its own field. Changes in either row leave the other intact. Never require a region to type, paste or choose from the document. Keep the same controls when a region is selected. With both fields blank, show “Please specify two primers.” in the status area and disable Create. Do not show an empty selection as the whole document or import primers from unrelated open tabs.

The reference's target-temperature and automatic choice controls express a separate design capability. Show only parameters already supported by the existing interface. Where automatic choice is unavailable, present a disabled “Choose Primers…” with a short reason. Never invent defaults, candidate data or a success state. Show “Ready” only for a current, successful, reviewable result. Busy states announce progress. Failures keep inputs in place, focus the error summary, and keep the dialog open. Do not show a second success dialog after creation.

## History

**First view.** Show a single compact toolbar above the canvas. Place History Actions, Print and explicit Graph, Text and Table controls together. Keep Fit Entire History and zoom available. Move counts, source metadata, long operation descriptions, raw parameters and advanced legends into Details or the existing inspector. Keep material data-loss or unavailable-history warnings visible and concise. Retain Copy History and Export History in secondary controls. Do not move them into the five reference action groups.

**Canvas.** Use a neutral background and no permanent card borders. Center the current product above its inputs. Draw small topology-appropriate OVE maps with their existing feature colors. Use thin, high-contrast connector lines, orthogonal branches and upward arrows. Put a compact bold operation name on one side of each trunk and short recorded facts or links opposite. Allow at least 8 px clearance around text, arrows and interactive targets at the initial scale. Keep a shared ancestor visible only once. Reserve space before routing edges. Use a focus or selection outline with at least 3:1 contrast. Do not lose labels by shrinking text to fit. Keep long names accessible via full-text disclosure and keyboard focus. Large histories can pan and zoom.

**Links.** Render recorded names as theme-aware links with a non-color affordance. Use the existing ancestor-open path for recoverable historical names. Do not make missing snapshots look clickable. Clicking a primer name opens one compact read-only dialog titled “Primers for {recorded output}”. Show available construct, precursor, operation, recorded names, lengths and selectable recorded text. Emphasize the requested record. Show siblings from that same output only. Keep long text wrapped or horizontally scrollable within the dialog. Keep existing History print and export available in the toolbar. A separate file writer for primer details is outside this scope. Close or Escape returns to the originating link. On incomplete data show a concise explanation. Never display invented records.

**History Actions.** Retain model IDs and use this visible order.

| Group | Label | Meaning |
| --- | --- | --- |
| 1 | Hide Selected Operation Plus Ancestors | Session display only. Preserve ancestry still required by another visible branch. |
| 1 | Show Entire History | Clear reversible hiding for this scope. Cannot restore erased data. |
| 2 | Trim History Tree… | Existing nonnegative ancestor-depth dialog. Explain retained depth and require explicit Trim confirmation. |
| 3 | Erase Selected Operation Plus Ancestors… | Identify selection and affected ancestry before confirming. Respect shared branches. |
| 3 | Erase Entire History… | Explicit confirmation naming the document, with Cancel initially focused. |
| 4 | Undo History Management / Redo History Management | Two separate existing commands. Keep accessible after complete erasure. |

Use the existing model to disable invalid selections, unsupported formats and unavailable undo states. For non-project documents explain that management requires a SlapGene project. Do not auto-save or rewrite an imported file. With no graph show a short empty state and leave History Actions reachable.
