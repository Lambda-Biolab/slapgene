# The SlapGene workspace

[Manual](README.md) · [First project](user-guide.md) · [Tables and annotations](tables.md) · [Files and recovery](files.md)

A **document** is the record you have open. A **view** shows one aspect
of that record. A **pane** is a part of the window that can display a view.
Opening a second pane doesn't make a second copy of the file.

For a quick orientation, [open the tour record](user-guide.md#example-inspect-an-annotated-plasmid).
Look above the toolbar for the document name and below it for the underlined view.
When you switch from Map to Features, the underline moves while the name stays put.

## Open and revisit documents

![Project sidebar showing Open File above Collection, Recent Files and Other Open Files](media/guide-project.png)

Use **Project** at the right end of the toolbar to show the left sidebar.
**Open File…** works with **No folder opened** on screen. Folder scanning is
unavailable in this preview.

| In Project | What to do |
| --- | --- |
| Collection | With a saved document active, choose **Add current document**. Select its name to reopen it. **Remove** takes the entry out of the collection. |
| Recent Files | Select a previously opened file here. The File menu's recent-file entry is unavailable. |
| Other Open Files | Check which documents are already open before opening another copy. |

A collection is a list of files. Save each document separately. If a file has
moved, open it from its new location and check the name and length before editing.

## Read the toolbar

![Active tab and editing controls, document length and sidebar buttons, then the three pane controls](media/guide-toolbar.png)

| Control | When to use it |
| --- | --- |
| Save | Write changes to the active document. Use **File → Save As…** to give a copy a new name or format. Save can be dimmed when nothing has changed. |
| Undo and Redo | Step back through edits or reapply an edit you undid. For a version from an earlier session, look in [History](files.md#read-history). |
| Cut and Copy | Select letters in Sequence first. Cut removes the selected text. Copy leaves it in place. |
| Paste | Check the active tab and insertion point or selection in the DNA document first. |
| Print | The general Print command is unavailable in this preview. History has its own controls. |
| Project and Info | Show or hide the file list on the left and the details panel on the right. |

At the bottom, use the status bar to check length, topology (linear or
circular) and document state. Expand the status details if the window is
narrow. The build information helps identify the version in a bug report.

## Choose a view

A menu and a tab can have the same name. **Features** below the toolbar
opens the table. **Features** in the menu bar contains commands such as
**Edit Feature…**. The **View** menu also opens each of these six views.

| View | Use it to | View menu shortcut |
| --- | --- | --- |
| [Map](user-guide.md#read-the-map) | See the whole molecule and follow labels to their locations | Ctrl+1 |
| [Sequence](user-guide.md#follow-the-same-record-in-sequence) | Read letters, inspect tracks and select a range | Ctrl+2 |
| [Enzymes](tables.md#enzymes) | Compare the overview with the individual site list | Ctrl+3 |
| [Features](tables.md#features) | Look up annotations and inspect their locations | Ctrl+4 |
| [Primers](tables.md#primers) | Review primer records stored in the document | Ctrl+5 |
| [History](files.md#read-history) | Inspect recorded changes and available versions | Ctrl+6 |

Shortcuts here use the Ctrl labels in the desktop menus. If a shortcut
differs on your platform, use the menu entry.

The supported menu shortcut set follows the SnapGene reference: Save All is
**Ctrl+Alt+S**, Close All Windows is **Ctrl+Shift+W**, Go To is **Ctrl+G**, Select
Range is **Ctrl+>**, Invert Selection is **Ctrl+Shift+I**, Duplicate Feature is
**Ctrl+Shift+T**, and Paste Reverse Complement is **Ctrl+Shift+V**. Duplicate
Feature replaces the old Trace shortcut; **Tools → Open Sanger Trace…** remains
available from the menu. Reverse-complement paste does not transfer copied
forward-orientation annotations. Commands whose operation is not implemented
stay unavailable in their menus with their reference shortcut hint.

## Control what appears on the map

![Vertical display strip with scissors, feature, primer, translation, numbering and unavailable alignment controls](media/guide-layers.png)

The narrow strip to the left of the viewer controls visibility. From the top,
the scissors toggle enzyme sites, the page toggles features and the arrows
toggle primers. The next two buttons toggle translations and open reading
frames (ORFs), then location numbers. **Show alignments** is unavailable.

Try hiding features, then opening **Features**. The same rows are still
there. Return to **Map** and switch the layer back on. Use **Display** for
the viewer's additional options. If a single label is missing, compare the
full name in the table before changing the record.

The rotation arrows turn the drawing. **View → Flip / Reverse Complement**
is an editing command. Keep a saved copy before using it. **Edit → Set
Topology…** changes how the document records its ends.

## Compare panes and documents

1. Open a record and choose **View → Split Window** for side-by-side panes
   or **Split Window Top and Bottom** for stacked panes. The first two layout
   icons to the right of the view tabs do the same thing.
2. Select **Map** in one pane and **Sequence** in the other. Compare the
   active document names before editing. Two views of the same record share edits.
3. With different documents displayed, use **Move document to other pane**
   when available. The control is dimmed if both panes show the same document.
4. Use **View → Close Pane** to return to one pane. **File → Close Tab**
   closes a document and can prompt you about unsaved work.

To compare two records, choose the same view in both panes. Here the left
document has two primer entries and the right has none. Both **Primers**
tabs are active, so you can compare the row counts directly.

![Split view with two primer rows on the left and an empty Primers table on the right](media/guide-split.png)

For an overview of open files, choose **View → Multifile Map** or the third
layout icon. Clicking a map makes that document the active edit target.
Use **Close multifile map** to leave the overview. Confirm the active tab
again before pasting or saving.

## Find text and navigate matches

Choose **Edit → Find…** (Ctrl+F). In **Name or sequence** mode, try
`pBR322` in the tour file. Check the match count and the **Both strands** option in the Find bar. A text-only
hint means SlapGene is searching feature and primer text.

![Find bar above Sequence with pBR322, the counter at 1 of 3 and the previous and next arrows](media/guide-find.png)

- Press **Enter** for the next match and **Shift+Enter** for the previous one.
  The arrow buttons beside the count do the same thing. **Escape** closes Find.
- Check **Find mode** if a search gives surprising results. **Protein sequence**
  and **Similar DNA** are separate modes. Review the visible search options
  before comparing two counts.
- To narrow only the rows of a table, use its **Filter** box instead.
  Clearing a table filter and closing Find are separate actions.

## Select and edit a range

Open **Sequence** and drag across the letters you want. Use the ruler and
highlight to check both ends. If **New File from Selection…** is dimmed,
make sure you selected letters in the active pane.

| Goal | Command | Where to look afterwards |
| --- | --- | --- |
| Keep the range in a new document | **File → New File from Selection…** | New document tab and its length |
| Send just the range | **File → Export → Selected DNA…** or **Selected Protein…** | Range summary in the export dialog |
| Describe the range | **Features → Add Feature…** | [Feature table](tables.md#features) |
| Replace selected text | **Edit → Paste** with a DNA document active | Changed letters and document state. Use Undo if needed. |

## Read and change Info

![Document properties warning above the Name, Natural DNA, Laboratory Host and Strain fields](media/guide-info.png)

Open **Info** and look for **Document properties**. A format warning at
the top explains why fields are disabled. Save a project copy as `.sdna`
and reopen it. Edit a field such as **Description**, choose **Apply**, then
save the project. Reopen it once to verify that the value was retained.

Selecting an item can also show inspector details. If a name or location
looks unfamiliar, check which row is selected and which tab is active.

## Appearance and preferences

Use **View → Appearance** to choose **System**, **Light** or **Dark**.
System follows your operating system. **Edit → Preferences…** includes
defaults for the Info panel, feature and restriction-site labels, and the
complement strand. Open **Display** in Preferences, make a change and choose **Save**. Use the viewer controls to adjust the record you're
looking at. Check preferences when the same surprise recurs on opening files.

**Help → About SlapGene** identifies your build, links to the project and
publisher pages, and lists credits and licence notices. **Help → Third-Party
Licences…** opens the licence list. Some Help and Window entries are
unavailable in the developer preview. Use [this index](README.md) for
documentation and the pane controls above for comparisons.

![Display preferences showing a setting and the Save control](media/guide-preferences.png)

[Next — Tables and annotations](tables.md)
