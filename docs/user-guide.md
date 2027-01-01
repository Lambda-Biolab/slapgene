# Working with SlapGene

[Launch SlapGene](installation.md) and try the [sample file](#example-inspect-an-annotated-plasmid).
You can follow the tour without editing anything. Already working in a project?
[Read the wizard](#inside-the-gibson-assembly-wizard), [recover a version](#revisit-an-earlier-version)
or [choose what to share](#share-a-copy).

[Manual chapters](README.md) · [Workspace controls](workspace.md) · [Tables](tables.md) · [Files and recovery](files.md)

## Start a project

Choose **File → Open Files…** for an existing file. If a GenBank, FASTA or
EMBL file contains several records, choose one to open. For a blank document,
choose **File → New DNA or RNA File…**.

Before editing, use **File → Save As…** and choose the SlapGene project
format. Keep the original file and give the project its own name, such as
`plasmid.sdna`. Use **File → Save** for later changes.

## Explore a sequence

The top tab identifies the open document. The row below the toolbar changes
what you see in that document. For example, **Map** shows the whole record
and **Features** lists its annotations.

### Example: inspect an annotated plasmid

[Open the example GenBank file](media/pUC19-M77789.2.gb) and choose
**Download raw file** on GitHub. In SlapGene, choose **Open File…** in the
left **Project** sidebar and select the downloaded file. You can leave
**No folder opened** on screen.

![Project and Open File on the left, the SYNPUC19V tab above Map, and Project and Info at the right end of the toolbar](media/guide-workspace.png)

- **Left** — **Project** on the toolbar hides or restores the file sidebar.
- **Middle** — Look for **SYNPUC19V** above the Save button. This is the name
  inside [record M77789.2](https://www.ncbi.nlm.nih.gov/nuccore/M77789.2).
  The blue underline below **Map** tells you which view is active.
- **Right** — Check the length beside the document name (**2686 bp**).
  Toggle **Info** to inspect document properties or make room for the map.

#### Read the map

Check that **Circular** is selected. Find the labels on the right of the
circle and follow a line back to its coloured arc. Can you spot more than
one `pBR322` label? The [feature table](#find-a-feature-by-name) will tell
you how many entries there are, even if some labels are hidden.

![Map controls for rotation, zoom and Display above a detail of two pBR322 labels pointing to different arcs](media/guide-map.png)

Use the arrows to rotate the drawing and **−** or **+** to change its size.
Open **Display** to hide a crowded layer. These controls change the view.
The annotations remain in the file.

#### Follow the same record in Sequence

Select **Sequence** beside **Map**. The underline moves and **SYNPUC19V**
stays open. Start at the first row of letters. The three blue bars below it
show annotations that overlap there. Read their labels above the bars and
use the ruler below to locate them.

![First row with three stacked tracks and the Overview strip with a small outlined area at the left](media/guide-sequence.png)

Scroll the upper pane and watch the outline move along **Overview** at the
bottom. **Jump to end** takes you to the last displayed row, even on a
circular record. Expand **All annotations** below the strip to see the list.

#### Find a feature by name

Select **Features**. Clear any existing filter and look for **8 of 8 rows**
above the table. That total includes one source entry for the entire record
and seven region annotations.

![The Features table filtered for pBR322, showing three of eight rows and their three distinct locations](media/guide-features-filter.png)

1. Type `pBR322` in **Filter features**. The counter should read **3 of 8 rows**.
2. Compare **Location**. The three entries cover `447–547`, `547–684` and
   `684–2686`. They share a name and strand but occupy different intervals.
3. Clear the box to see all eight rows again. If your count differs, check
   the active tab and the example file version.

The filtered rows remain in the table. The filter does not edit the document.

The table counts from zero and excludes the end position. For example,
`447–547` corresponds to GenBank positions `448..547`, a span of 100 bases.
Read direction separately in **Strand**.

#### Save and check your copy

Choose **File → Save As…**, select the SlapGene project format and save
`pUC19-tour.sdna`. Close the tab and reopen the saved file from disk.
Check for **2686 bp**, **Circular** and **8 of 8 rows** with the filter clear.

### Other ways to inspect a file

- To keep a region separately, select it in **Sequence** and choose
  **File → New File from Selection…**. Save the new document under its own name.
- [Inspect an AB1 or SCF trace](tables.md#inspect-a-trace) in the trace viewer. Keep the original
  trace file for future use.

## Inside the Gibson Assembly wizard

Find **Gibson Assembly®** under **Actions**. If several commands look alike,
[compare their menu locations](cloning-reference.md). The examples below
explain how to read an open wizard. The tour file has no assembly history.

### Vector, Fragment and Product

![Two details of the wizard header with Vector selected in the step row and Map selected beside the source name](media/guide-wizard.png)

Read the upper row first. **Vector** and **Fragment** show source records.
**Product** shows the result area. In the lower row, switch from **Map** to
**Sequence**. The drawing changes to letters. The upper underline stays on
**Vector** and the label beside the views still says **Vector · SYNPUC19V**.
If you expected a different record, check the upper row and the source name.

### Preview or created document?

Selecting **Product** alone doesn't tell you whether a preview exists.
Compare these two states from a different example project.

![Product not yet available in the viewer and a Ready status panel showing a circular 2,316 bp preview](media/guide-status.png)

- **Product not yet available** — The diagram in **Assembly overview** shows
  a plan. Read the status panel on the right for the current message.
- **Ready** — The wizard shows a preview with a length and topology.
  An annotation notice describes the displayed features. It does not confirm a save.

To identify a document outside the wizard, look above the Save toolbar.
In this separate linear example, the two source tabs are still open and
the third tab is active. The toolbar shows **3400 bp**. You can now select
**History** in that document or use **File → Save As…** to keep a copy.

![Document bar with two source tabs followed by the active Gibson Assembly document, above Save and the length](media/guide-document.png)

## Review a one-insert Gibson Assembly project

Open a saved `.sdna` project that contains an assembly event. Saving the
tour file as a project won't add that event.

1. Check the active document's name, length and topology in **Map**.
2. Select **History**, turn on **Graphical history** and find the Gibson Assembly event. Use **Fit Entire History**
   to locate the branches and **Zoom in** to read them. Switch to the table
   if labels overlap.
3. Follow the two incoming branches. Compare the vector and fragment names
   with the output in the event details. If names repeat, use the event and
   branch to distinguish versions.
4. Check the current annotations in **Features** with the filter clear.
   Switch to **Sequence** to see where they overlap.

History records work in SlapGene. It cannot confirm that a physical sample
was made or tested. If you received a GenBank export and need the original
history, ask for a shareable project copy.

## Revisit an earlier version

Open **History**, switch on **Graphical history** and select an event. An event describes a change.
A snapshot holds a version you can reopen.

1. If the event lists several outputs, select the one you want.
2. Choose **Open ancestor** for an earlier event or **Open snapshot** for
   the current event. If the button is disabled, check that an output is
   selected and that its snapshot is available.
3. The version opens in a separate, unsaved tab. Your current document stays
   open. Use **Save As…** with a different name to keep both.

## Share a copy

Decide what the recipient needs before choosing a format.

| Recipient needs | Send | Reopen and check |
| --- | --- | --- |
| An editable project with recorded versions | `.sdna` | Expected events, available snapshots and metadata |
| An annotated record | GenBank or EMBL | Feature names, locations and qualifiers |
| Sequence alone | FASTA | Record name and length |
| A visual summary | A cropped screenshot | Readable labels and no private filenames or sidebar entries |

Use a [format the recipient can open](formats/compatibility.md). Check the
export warning before saving. For example, FASTA carries the sequence but
leaves out annotations. Reopen the copy and check the information you need.

A project can contain earlier versions of your work. Review its history and
metadata before sharing it. Removing text from the current sequence alone
may leave it in an earlier version.

## Common questions

### Why are the map and table different?

Check the active tab, the layers under **Display** and the **Features** filter.
The map can shorten or hide labels that the table shows in full. Compare the
unfiltered table with the source file before editing anything.

### Why does Info say the file cannot store document properties?

The open format cannot keep all the fields shown in **Info**. Save a project
copy first. Reopen that copy before adding metadata you need to keep.

### Why can I see a change but not recover it?

Some imported events have no usable snapshot. Expand any warning to read
the details. Saving a project cannot reconstruct information missing from
the original file.

### Why can't I save my changes as a SnapGene file?

SlapGene blocks writes that would change or discard existing SnapGene
history. Use **Save As…** to create a separate `.sdna` project. Changing
a filename extension does not convert the file.

### What if my project moved or changed outside SlapGene?

Save your open work under a new name before comparing the files. Keep
both copies until you have verified the contents. Close a project before
moving or deleting its file.

[All guides](README.md) · [Report a problem](../CONTRIBUTING.md)
