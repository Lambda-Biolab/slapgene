# Cloning in SlapGene

This walkthrough follows a Gibson Assembly project from two open source
records to a saved result. You'll check which records the wizard is using,
trace a warning about a feature called `INS_EDGE`, and verify the result
after reopening it.

The screenshots show SlapGene's **linear test project**. You can follow
them without the test files. To work alongside the example, use an existing
assembly design with its source records. The pUC19 tour file alone won't
produce the result shown here.

Already have a completed project? [Start with the saved result](#6-verify-the-saved-project).
For other Actions workflows, [see what each dialog creates](#other-cloning-workflows).

## 1. Open the source records

Use **File → Open Files…** to open the records for your design. Check the
names in the document tabs. In this example they are `GLIN_VEC_ann` and
`GLIN_INS_ann`. Save any outstanding edits so you can return to the same
versions later.

Activate the vector document and choose **Actions → Gibson Assembly® →
Insert Fragment…**. The wizard opens over the workspace. The two source
documents remain available when you return to it.

## 2. Check which records the wizard is using

1. In **Vector**, check the document name beside the viewer tabs. In this
   example it should read `GLIN_VEC_ann`.
2. Open **Fragment** and check the source against the second document,
   `GLIN_INS_ann`. If the viewer still names the vector, check the source
   assigned to the fragment. Changing **Map** to **Sequence** only changes
   how the current source is drawn.
3. For a project with several fragments, compare the numbered list with
   the project record. Select each row to inspect its source. The order of
   the open file tabs doesn't tell you the order in the list.

## 3. Read the product preview

Open **Product**. If the viewer says **Product not yet available**, the
diagram in **Assembly overview** represents the plan. Read the status
message and expand **Details** if available. Until a preview exists,
there is no result to save. [Compare the two states](user-guide.md#preview-or-created-document).

When the wizard lists products, select the row you want to review. Compare
**Composition**, **Length** and **Topology** with the record you expect.
In this example, both source names appear in the title, the length is
**3,400 bp** and the topology is **linear**.

![Gibson Assembly preview of the 3,400 bp linear example. The yellow notice names INS_EDGE and the Product viewer includes Provenance.](media/gibson-linear-preview.png)

Read the summary above the drawing for the recorded topology. Changing
the map display style leaves that value unchanged.

## 4. Account for the annotation warning

The yellow notice says SlapGene kept only part of `INS_EDGE`. The label
is still visible on the map, so a quick visual comparison could miss the
change.

1. In the product viewer, open **Provenance**. This report connects
   annotations in the preview to their source records.
2. Find `INS_EDGE` among the clipped features. Compare the retained span
   with the original feature in its source. A clipped feature has only
   part of its original extent in the result.
3. Make a note to check that entry in the saved document. If you only
   wanted to inspect the preview, choose **Cancel** to leave the wizard
   without creating a document.

## 5. Create and save a separate document

Expand **New document** to see what SlapGene will create. Check
**Product name** and choose a name you can distinguish from both sources.
For a ready, reviewed result, choose **Assemble** once. If the action is
disabled, read the status panel for the reason.

![The same linear example in the workspace. The third document tab is active, both source tabs remain open and the toolbar shows 3400 bp.](media/gibson-linear-document.png)

The new tab above **Save** is the result. Here, the two original tabs are
still on the left and the result is active on the right. The length matches
the preview. If the dialog stays open after creation, check for the new
tab before repeating the action.

With the result active, choose **File → Save As…**, select the SlapGene
project format and give the file its own name, such as
`linear-assembly-review.sdna`. Creating a tab and writing a file are
separate steps.

## 6. Verify the saved project

Close the result tab, then reopen the saved `.sdna` file from disk.
Check three things before sharing it.

| View | What to verify in this example |
| --- | --- |
| **Map** | The result is linear and 3,400 bp long. If a source name appears alone, check which file you reopened. |
| **Features** | Filter for `INS_EDGE`. Compare its location with the retained span you saw in Provenance. Clear the filter afterwards. |
| **History** | Find the Gibson Assembly event. Follow its incoming branches to the two sources and check the output name. If names repeat, compare revisions. |

If you received an exported record with no assembly event, ask for the
original project. Saving the export as `.sdna` can't recreate missing
events. [Read History and recover a version](files.md#read-history).

## Other cloning workflows

These Actions dialogs produce different kinds of records. Use the section
that matches your project to check which document to keep.

### Restriction cloning and linear ligation

- **Digest into Fragments…** shows a list of fragments. Select a row and
  compare its details with the proposed document. **Create fragment document**
  opens the selected fragment separately. Save that tab if the fragment is
  the record you need.
- **Insert Fragment…**, **Delete Restriction Fragment…** and **Linear
  Ligation…** show a proposed product. Review the new document name and
  preview. **Create product** opens the result separately. Check the
  active tab before saving, particularly if you also have an individual
  fragment open.

### In-Fusion, NEBuilder HiFi and Golden Gate

These workflows share the assembly workspace. Use the numbered source
list to check the project, then follow [the product review](#3-read-the-product-preview).
If the project starts with **Fragments** and has no separate vector,
compare the list directly with **Composition**.

For Golden Gate, expand **New document** before saving. This build doesn't
carry source features onto the Golden Gate product. Keep the annotated
source files alongside the result.

### Gateway

A combined project can create several documents. Check the list of
created records and the active tab. The final expression clone opens last.
In **History**, look for `GATEWAY BP CLONING` on entry clones and
`GATEWAY LR CLONING` on the expression clone. Save each record you need.

If creation stops partway through, read the list below the error. It
identifies documents already created. Compare those names with your open
tabs before retrying.

### TA, GC and TOPO

The viewer can show a source map while **Product** is still unavailable.
Read the status for the selected project. Once a preview is available,
check the output name against the source before using **Clone**. Look for
the new document in the workspace and save it under its own filename.

### PCR and mutagenesis

Check the proposed document name in the result area. **Create document**
opens a new record. Compare its name and length with the preview, then
save the result separately from the source. To share a copy, check
[what the export will preserve](files.md#export-and-verify-a-copy).

[Manual](README.md) · [Next — Files and recovery](files.md)
