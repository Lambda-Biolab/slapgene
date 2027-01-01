# Tables and annotations

[Manual](README.md) · [Workspace](workspace.md) · [Files and recovery](files.md)

An **annotation** describes part of a sequence. One annotation can cover
several stretches, and several annotations can cover the same stretch.
A viewer may shorten a name or hide a label to make space. Use a table
when you need to see exactly what is recorded.

## Read a table

1. Choose the view **below** the toolbar. Check the active document above it.
2. Enter part of a name in **Filter**. In a count such as **3 of 8 rows**,
   three entries match and eight exist in the table. Clear the box to restore the list.
3. Select a sortable column heading to order the rows. Select it again to
   reverse the order. Sorting changes the list without moving annotations.
4. Select a row and open **Info** to inspect it. With the grid focused, use
   the up and down arrows to move, **Home** and **End** to reach the first
   and last rows, or **Shift+F10** to open available row actions.

**No rows match** means the filter excluded the entries. **No features in
this document** or **No primers in this document** means the record itself
lacks those entries. The tour file is a useful example of the second case.

![Sequence summary showing eight features and zero primers above the whole-record overview](media/guide-overview.png)

## Enzymes

An enzyme **set** determines which names SlapGene considers. A **site**
is an individual reported location. The same name can therefore occupy
one overview row and several rows in the detailed list.

| Where to look | What the control tells you |
| --- | --- |
| Summary at the top | Which set is in use and how many enzymes it includes |
| **Site overview** | One row per enzyme in the overview. Sort by **Sites** to group similar counts. |
| **Numbers** and **Lines** | Two presentations of the same locations. Numbers give positions. Lines show their distribution across the document. |
| Visibility circle beside a name | A filled circle means shown on the map. Choose it to hide that name. The overview retains its row. |
| **Noncutters** | Selected enzymes with no reported cuts. Expand the list to look up a name with zero sites. |
| Detailed table | Individual entries with **Cut (1-based)**, **Strand** and **Sites for enzyme**. Read any warning attached to an entry. |

![Numbers and Lines views showing the same enzyme locations, with the Sites column and visibility controls](media/guide-enzymes.png)

To check a missing label, clear **Filter site overview** and any filter in
the detailed list. Check the visibility circle and the **Show enzymes**
layer on the map. If the name is absent from the overview, inspect
**Enzymes → Choose Enzymes…** and **Use Enzyme Set**. **Show All Enzymes**
restores hidden names. A highlight is separate from visibility. Use
**Clear Highlighting for All Enzyme Sites** to remove highlights.

## Features

**Features** lists the source record's annotations. The filter matches name,
type, strand and location. The **Qualifiers** count tells you how many
extra key–value entries belong to a row. Open the feature to read them.

### Read locations

Use the column heading to decide how to count. In **Location (0-based,
half-open)** the first number is included and the second is excluded.
The table below uses the first ten positions of an example record.

| Display | First included | Last included | Length |
| --- | ---: | ---: | ---: |
| Features `0–10` | 0 | 9 | 10 |
| GenBank `1..10` | 1 | 10 | 10 |

**Strand** supplies the direction. **join** groups several segments of one
feature. **wrap** crosses the point where a circular record's numbering
starts again. Read segments in the displayed order. The Enzymes column
**Cut (1-based)** already counts from one.

[Try comparing three rows with the same name](user-guide.md#find-a-feature-by-name).

### Add or correct a label

Work in a saved project copy. Select a range in **Sequence** and choose
**Features → Add Feature…**. Review the name, type, strand, colour and
preview. Choose **Add Feature** to keep it or **Cancel** to leave it out.

To correct an existing entry, select its row and choose **Features → Edit
Feature…**. Check its location before changing the name, especially if names
repeat. Review **Qualifiers** and choose **Apply Changes**. Clear the old
filter if the renamed row disappears. Verify the row and save the project.

![Edit Feature dialog showing the name, type, location preview, qualifiers, Apply Changes and Cancel controls](media/guide-feature-editor.png)

Compare the first `pBR322` entry in the [tour table](user-guide.md#find-a-feature-by-name)
with the editor above. The table shows `447–547`. **Edit Feature** counts
from one and includes both ends, so **Start** reads `448` and **End** reads
`547`. Both describe the same 100 bases. Leave the numbers alone if you
only want to change the label.

**Feature Color…** changes the selected annotation's appearance.
**Remove Feature** removes the annotation from the record. For a temporary
change, use the [display strip](workspace.md#control-what-appears-on-the-map).
For a list to share, choose **Features → Export Feature Data…**.

## Primers

A primer row represents an entry stored with this document. **Primers →
Primer Database…** opens the separate library. An empty document table can
coexist with entries in that library.

- Filter by name, sequence, binding text or notes. Select a row and check
  its details in **Info**.
- **Sequence** contains the recorded text. **Binding (0-based, half-open)**
  describes the stored interval, and **Binding strand** gives its direction.
  Read any verification message alongside the interval.
- **Added** can say **not recorded** when a date is missing. **Notes** may
  help distinguish entries with similar names.

The tour file has no primer entries. This example uses a different record.
The selected row is shaded blue and its name appears below the table.
Choose **Info** to see details for that selection.

![Primers table with fwd primer selected above rev primer and a count of 2 of 2 rows](media/guide-primers-table.png)

With a row selected, **Primers → Edit Primer…** opens the editor. Check the
document name in its title. For a description correction, review the field,
choose **Apply Changes**, verify the row and save the document. Use **Close**
to leave the editor. **Primers → Export Primer Data…** exports a list.
Keep the project if you need the full document context.

## Other views under Tools

**Tools** opens separate windows. Available commands depend on the active
document. Switch tabs first if the tool you expect is dimmed.

| What you want to inspect | Where to look |
| --- | --- |
| A trace file | **Open Sanger Trace…** opens a read-only viewer. See [trace navigation](#inspect-a-trace). |
| Two records | **Align Two Sequences…** is available with a DNA or protein document open. Check the names in the dialog. |
| A document summary | **Show DNA Calculations…** or **Show Protein Properties…**. The latter requires a protein document. |
| Additional views | **Contig View…**, **Simulate Agarose Gel…** and **Fold RNA Secondary Structure…** open dedicated windows. |
| Reading frames and usage summaries | **Find ORFs…** and **Codon Usage…** appear with the DNA tools. ORF means open reading frame. |

For method windows opened from **Actions**, see the
[illustrated command reference](cloning-reference.md).

### Inspect a trace

Choose **Tools → Open Sanger Trace…**, then **Import trace (.ab1 or .scf)…**.
A trace plots a recorded signal. Look at the readout while moving the
pointer across the plot. With the plot focused, use the left and right
arrows to step between calls. **Home** and **End** move to the first and
last calls in the visible window.

![Sanger Trace dialog showing imported peaks, base calls and the live base and sample readout](media/guide-trace.png)

Check **Reference document** if a comparison is visible. **No reference**
means the trace has no reference selected. The viewer doesn't add a document
tab or a History entry. Keep the original AB1 or SCF file.

[Next — Files, History and recovery](files.md)
