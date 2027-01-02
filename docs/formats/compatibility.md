# Choosing a file format

**Use a SlapGene project (`.sdna`) for work you plan to edit again.**
It keeps the sequence, annotations, project metadata and recorded history
together. Keep original imports, especially when SlapGene reports a warning.

| Format | Best for | What to watch for |
| --- | --- | --- |
| SlapGene (`.sdna`) | Saving and reopening a project | Only information available to SlapGene can be saved. |
| SnapGene (`.dna`) | Exchanging supported documents | Export is limited. See [SnapGene history](#snapgene-history). |
| GenBank, EMBL | Sharing annotated sequences | Features and qualifiers transfer. Some project details do not. |
| FASTA | Sharing sequence records | Excludes features, primer records, history and other annotations. |
| FASTQ | Sharing sequences with quality scores | Keeps quality text but omits features, primer records, history and other annotations. |
| Plain text (`.txt`, `.seq`) | Importing a sequence | Import only. Save your work in another format. |
| AB1, SCF | Viewing supported traces | View only. Keep the original trace file. |

For files with multiple records, SlapGene lets you choose a record from
GenBank, FASTA and EMBL inputs. Save it separately to keep the original set.

## SnapGene history

SlapGene can display supported events and recover available snapshots.
A sequence can open even if its history is incomplete or unreadable.
SlapGene cannot write new SnapGene history. It refuses a save that would
change or discard existing history.

A supported export can preserve the sequence, features, primers and some
unrecognized metadata. Primer preparation details, translation IDs,
provenance and edit markers do not transfer.

**Check primers after a round trip.** In one compatibility test, the original
`.dna` file contained one primer. The copy saved by SnapGene contained none,
and reopening it did not restore the primer. The cause is unknown. A file
that opens successfully may still have lost annotations. Keep the original
and compare the primer list before replacing it with a resaved copy.

## GenBank and EMBL

Use these formats when a collaborator needs features and qualifiers. SlapGene primer
records, history, methylation, provenance and edit markers may be missing
or incomplete after export.

[Working with projects](../user-guide.md) · [Technical specification](sdna-v2.md)
