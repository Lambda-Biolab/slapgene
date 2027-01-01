# Files, History and recovery

[Manual](README.md) · [Workspace](workspace.md) · [Tables and annotations](tables.md)

A file on disk, an open tab and a recorded version are three different
things. A tab can contain unsaved edits. A project can contain several
recorded versions. To keep the tab's current contents, save the document.

## Create or open a record

| Starting point | What to choose | What to check |
| --- | --- | --- |
| A new document | **File → New DNA or RNA File…** | Enter **Name**, **Molecule**, **Topology** and **Sequence**. Resolve any message above **Create**. Save the new tab under its own name. |
| A saved file | **File → Open Files…** or **Project → Open File…** | Check the name inside the record and the length. A filename may differ from the tab label. |
| Several records in one file | Open a supported GenBank, EMBL or FASTA file | Select the intended record in the chooser and save it separately. Retain the original multi-record file. |
| Plain text | **File → Import** | Check the imported length. Save the result in a supported writable format. |
| A selected range | **File → New File from Selection…** | Check the new tab before saving. The source remains a separate document. |

### Coming from SnapGene

A SnapGene file ends in `.dna`. SlapGene's editable project ends in `.sdna`.
Open the original, read any import warnings and inspect **History**. Some
events may have names but no retrievable version. Keep the original even
after you save a project.

Use **File → Save As…** and choose the SlapGene project format. Reopen the
new file and compare the name, length, features and history. SlapGene cannot
write updated SnapGene history. A refused save protects the original.
[Check what transfers between formats](formats/compatibility.md#snapgene-history).

## Choose how to keep your work

```mermaid
flowchart TD
  A["What do you need?"] --> B["Update my working file"]
  A --> C["Keep a separate project"]
  A --> D["Share part of the record"]
  B --> E["Save"]
  C --> F["Save As… • .sdna"]
  D --> G["Export • check Range"]
```

**Save** (Ctrl+S) writes to the active document's saved location.
**Save As…** (Ctrl+Shift+S) lets you choose a new name and format.
Use **Export** when the recipient needs another representation of the data.

### Export and verify a copy

1. Choose **File → Export**. In **Range**, check whether the whole document
   or a selection is in scope. For a selection, confirm the displayed span.
2. Choose **Target format**. Compare **Preserves** and **Omitted** before
   continuing. FASTA leaves out annotations. GenBank can carry features but
   may omit project history and primer records.
3. Choose a new path with the matching extension. Review the export report,
   including any warnings, and reopen the output.
4. Check the length against the intended range. Compare the annotations or
   quality information the recipient needs. Check project metadata and
   earlier versions for private information before sharing a project.

![Export Document with Whole document selected for Range and GenBank (.gb) as the target format](media/guide-export.png)

For several files, **File → Batch Convert File Format…** offers **Source
format**, **Target format** and a choice for existing outputs. Use **Preview**
and check each source, destination and action before choosing **Convert**.
Review the outcome for each file afterwards.

## Read History

An **event** describes a recorded change. A **snapshot** stores a document
state that may be available to open. An event can be useful even if its
snapshot is missing.

| In History | Use it for |
| --- | --- |
| **Graphical history** on | Follow branches from earlier inputs to later outputs. **Fit Entire History** brings the graph into view. **Zoom in** makes individual labels easier to read. |
| **Graphical history** off | Compare the table's revision, event, author, timestamp and inputs or outputs. |
| **Text** | Read the tree as text when the graphical labels are crowded. |
| **Print** in History or **File → Export History…** | Review or share the history separately. Keep the project for recoverable versions. |

Select an event and check the output name. If the same name occurs more
than once, compare its revision and branch. See the
[worked project review](user-guide.md#review-a-one-insert-gibson-assembly-project).

![History graph with a selected event and the Open snapshot control available](media/guide-history.png)

Read this example from the bottom up. **INITIAL** shows 240 bp. The arrow
leads to **DELETE**, where the length is 239 bp. The blue outline marks
the selected event. **Open snapshot** appears because the current event
is selected. Select **INITIAL** to check whether **Open ancestor** is available.

### Recover an earlier state

```mermaid
flowchart TD
  E["Select an event and output"] --> Q{"Available snapshot?"}
  Q -->|Yes| V{"Which event?"}
  Q -->|No| W["Read the warning or check another output"]
  V -->|Earlier| A["Open ancestor"]
  V -->|Current| B["Open snapshot"]
  A --> C["Separate unsaved tab"]
  B --> C
  C --> D["Save As… with a new name"]
```

Use the graph for these buttons. If the action is disabled, first check
whether the event has several outputs. Select one. A recorded name alone
cannot restore a missing snapshot. Check the original file or a backup
if no available snapshot matches. The current tab stays open for comparison.

## Close a document

Choose **File → Close Tab** (Ctrl+W). If the document has unsaved changes,
check its name before responding.

| Choice | What happens |
| --- | --- |
| **Save** | SlapGene attempts to save before closing. Resolve any warning if the document remains open. |
| **Don't Save** | Discards the unsaved changes. |
| **Close with Recovery** | When available for a document with a saved location, keeps a recovery journal for later. |
| **Cancel** | Keeps the tab open so you can inspect it or save a separate copy. |

## Recover unsaved work

The **Recover unsaved work** dialog deals with a local recovery journal.
Use it for an interrupted editing session. Use **History** for recorded
versions within a project.

1. Compare the document name and creation time for each entry.
2. If **Restore** is offered, inspect the restored work and use **Save As…**
   to keep a separate copy before comparing it with the saved file.
3. **Preserved** means the entry is being retained. Read the explanation.
   **Discard journal** removes recovery information. Choose it only when
   you're sure you no longer need that entry. **Cancel** leaves the dialog.

![Recover unsaved work dialog listing a recoverable journal with Restore and Cancel choices](media/guide-recovery.png)

If a file moved or changed outside SlapGene, keep the open version under a
new name before comparing the two. [More troubleshooting](user-guide.md#common-questions).

[Return to the manual](README.md)
