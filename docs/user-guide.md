# Working with SlapGene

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

Open a GenBank file such as [pUC19 (NCBI M77789.2)](media/pUC19-M77789.2.gb).
The record is a 2,686 bp circular cloning vector. **Map** gives a circular
overview of its annotations, including the M13mp19 polylinker and pBR322
regions. **Sequence** shows the bases alongside their annotation tracks, and
**Features** lists the names, strands and coordinates imported from GenBank.
The source record uses broad region annotations; the map and table show those
annotations as supplied, not a more detailed gene annotation.

![SlapGene showing the circular map from pUC19 GenBank record M77789.2](media/puc19-map.png)

![SlapGene showing pUC19 bases and annotation tracks in Sequence view](media/puc19-sequence.png)

![SlapGene listing the eight pUC19 GenBank features and their coordinates](media/puc19-features.png)

The screenshots use the public [NCBI GenBank record M77789.2](https://www.ncbi.nlm.nih.gov/nuccore/M77789.2).

## Revisit an earlier version

Open **History** and select an event in the graph or table. An event
describes a change. A snapshot contains the document at that point.

If a snapshot is available, use the recovery action for that event. If there
are several outputs, choose the one you want. The earlier version opens in
a separate, unsaved tab. Your current document stays open. Save the recovered
version under a different name to keep both.

## Share a copy

Use a [format the recipient can open](formats/compatibility.md). Check the
export warning before saving. For example, FASTA carries the sequence but
leaves out annotations. Reopen the copy and check the information you need.

A project can contain earlier versions of your work. Review its history and
metadata before sharing it. Removing text from the current sequence alone
may leave it in an earlier version.

## Common questions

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
