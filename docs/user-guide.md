# Working with SlapGene

First time here? [Launch SlapGene](installation.md), then follow the
[pUC19 tour](#example-inspect-an-annotated-plasmid). You can complete the
tour without changing a base. If you already have a project, jump to
[reviewing an assembly](#review-a-one-insert-gibson-assembly-project),
[recovering a version](#revisit-an-earlier-version) or [sharing a copy](#share-a-copy).

## Start a project

Choose **File → New DNA or RNA File…** to start from scratch. If you already
have a file, choose **File → Open Files…**. For a GenBank, FASTA or EMBL file
with several records, select the record you want to work on.

Before you start editing, choose **File → Save As…** and save a working copy
as a SlapGene project. For example, keep `plasmid.dna` and save your copy as
`plasmid.sdna`. Use **File → Save** for subsequent edits.

## Explore a sequence

Use **Map** to see where features sit on a molecule. Switch to **Sequence**
to inspect the bases in a region. To work on just that region, select it in
the sequence and choose **File → New File from Selection…**. Give the new
document its own filename when you save it.

To view a sequencing trace, open a supported AB1 or SCF file. You can inspect
the trace in SlapGene. Keep the original trace file for future use.

### Example: inspect an annotated plasmid

Download the [example GenBank file](media/pUC19-M77789.2.gb). On GitHub,
use **Download raw file** rather than saving the web page. Choose **Open File…**
in the Project sidebar and open the `.gb` file. You don't need to open a folder.

The tab says **SYNPUC19V**. That's the name inside [NCBI record M77789.2](https://www.ncbi.nlm.nih.gov/nuccore/M77789.2),
not the filename. Look for **2,686 bp** and **Circular**. Other records called
pUC19 may have different names and annotations. The numbers in the pictures
below are guide markers, not buttons.

#### Read the map

![Map with numbered callouts for the view controls, Display menu and length](media/guide-map.png)

1. **Map** shows the whole record. Use the arrow controls to rotate the view
   and the minus and plus controls to zoom. Rotation changes the view, not the file.
2. **Display** controls which layers you see. If the labels crowd together,
   hide a layer temporarily or use **Info** to close the right sidebar.
3. **Centre label** shows the length. A shortened name here is normal. Read
   the tab for the full name and **Features** for labels that end in dots.

#### Follow the same record in Sequence

![Sequence with Jump to end, three stacked annotation tracks and the overview marked](media/guide-sequence.png)

1. **Jump to end** takes you to the final displayed row. The display needs
   a first and last row even for a circular document.
2. **Tracks** line up with the letters above them. The three blue bars at
   the start mark overlapping annotations, not three separate documents.
3. **Overview** puts the visible rows in context. Scroll through the upper
   pane and watch the outlined region move. Expand **All annotations** to
   see the list below the overview.

#### Find a feature by name

![Features with the filter, eight-row count and location column marked](media/guide-features.png)

1. In **Filter features**, type `pBR322`. Three rows share that name.
   Compare their locations before assuming they are duplicates.
2. Clear the filter. **8 of 8 rows** includes the source entry for the whole
   record and seven region annotations. The table lists what the file supplies,
   not every gene you might expect on a different pUC19 map.
3. Read **Location** as zero-based with the end excluded. For example, the
   first 10 bases appear as `0..10` in this convention and `1..10` in GenBank.
   Both cover ten bases. **Strand** is a separate column.

#### Save and check your copy

Choose **File → Save As…**, select the SlapGene project format and save as
`pUC19-tour.sdna`. Close that tab, then open the `.sdna` file from disk.
Check the length, circular view and unfiltered feature count again. Keep the
original `.gb` alongside the project so you can compare them later.

## Inside the Gibson Assembly wizard

Looking for the result? [Compare a Product preview with the created document](#preview-or-created-document).

![Gibson Assembly wizard showing pUC19, with the step tabs and viewer tabs outlined separately](media/wizard-gibson.png)

The two blue underlines answer different questions. **Vector** tells you
which part of the project you're looking at. **Map** tells you how SlapGene
is displaying it. The green boxes highlight those two rows of controls.

Switch the lower row to **Sequence**. The circular drawing gives way to
letters and annotation tracks, but **Vector** stays selected and the name
beside the viewer tabs still reads **SYNPUC19V**. You haven't moved to
**Fragment** or **Product**. Select **Map** to return to the drawing.

![The same wizard with Sequence selected and Vector still underlined](media/wizard-gibson-view.png)

These crops show the wizard's viewer, not its settings or a completed product.
The title identifies the method; **How this step works** expands the built-in
help. For other layouts, [compare the cloning workspaces](cloning-reference.md).

### Vector, Fragment and Product

In the next three screenshots, follow the blue underline across the top.
These are three views of **one synthetic software example**, not edits to pUC19.

![Three wizard views: Vector shows Example Vector, Fragment shows Example Insert, and Product shows a circular preview bearing both names](media/gibson-three-tabs.png)

| Selected tab | What the viewer identifies |
| --- | --- |
| **Vector** | The first source, `Example Vector`. |
| **Fragment** | The other source, `Example Insert`. The lower tab still says **Map**. |
| **Product** | A preview named `Gibson Assembly of Example Vector + Example Insert`. The viewer now includes **Provenance**. |

The third tab is called **Product**, not **Assembly**. The wizard title is
still visible, so this picture alone does not show that a new document exists.

### Preview or created document?

Here is a **completed example** from SlapGene's synthetic linear test project.
Both pictures below show the same 3,400 bp record. This is a separate project
from the small circular preview above.

**Before: inside the wizard.** The **Product** tab is underlined. The title
above the map names `GLIN_VEC_ann` and `GLIN_INS_ann`. The yellow annotation
notice flags a partial feature. It is not a save confirmation.

![Product preview of the linear test record, with the wizard step tabs and annotation notice visible](media/gibson-linear-preview.png)

**After: back in the document workspace.** The two source tabs are still open.
The outlined third tab is the newly created document. Its map has the same
name, length and feature labels as the preview. The wizard steps have gone;
the document toolbar now includes **Save** and **History**.

![SlapGene workspace with the two source tabs and the created Gibson Assembly document highlighted as the active third tab](media/gibson-linear-document.png)

**Created** means the result is open in its own tab. **Saved** means it has
a file on disk. To keep a separate project, use **File → Save As…** on the
new tab, choose `.sdna`, then reopen that file and check its **History**.

## Review a one-insert Gibson Assembly project

Looking for a different method? See the [illustrated cloning and assembly reference](cloning-reference.md).

Start with a saved `.sdna` project that already contains a Gibson Assembly
event. The pUC19 file above illustrates the viewer only. It has no record of
an assembly, and saving it as a project does not add one.

| Question | Where to look | What to check |
| --- | --- | --- |
| Which document am I viewing? | Active tab and **Map** | Compare the name, length and topology with the project you were sent. |
| Which files contributed to it? | **History** | Find the Gibson Assembly event. Follow its incoming branches and distinguish the vector and single fragment from the output. Earlier events may also appear on each branch. |
| What was recorded? | Event details | Compare the input and output names. If a name repeats, use the branch and event to distinguish versions. |
| What annotations are present now? | **Features** and **Sequence** | Clear filters and check full labels. Don't infer that a feature was deleted just because its map label is hidden. |
| Can I open a previous state? | Event recovery action | Look for an available snapshot. A named input alone does not guarantee a recoverable copy. |

If the graph is larger than the window, use **Fit Entire History** to find
the branch, then **Zoom in** to read individual events. Switch to the table
if labels are difficult to follow. A recorded event documents work in the
software. It does not establish that a physical sample was made or tested.

If you received only an exported GenBank file, ask for a shareable project
copy if you need the original history. A map alone cannot tell you how the
document was created.

## Revisit an earlier version

Open **History** and select an event in the graph or table. An event
describes a change. A snapshot contains the document at that point.

If a snapshot is available, use the recovery action for that event. If there
are several outputs, choose the one you want. The earlier version opens in
a separate, unsaved tab. Your current document stays open. Save the recovered
version under a different name to keep both.

## Share a copy

Decide what the recipient needs before choosing a format:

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
