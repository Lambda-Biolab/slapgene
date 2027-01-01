# Cloning and assembly in the Actions menu

Several commands in SlapGene have the same name. If a colleague mentions
**Insert Fragment…**, for example, ask which heading they saw above it.
The command at the top of **Actions** and the one inside **Gibson Assembly®**
refer to different tools.

These screenshots show the desktop app with the [pUC19 example](user-guide.md#example-inspect-an-annotated-plasmid)
open. The green outline is a guide annotation. A triangle opens a submenu;
an **Unavailable** badge applies to that row, not the entire family. On a
short screen, scroll inside the menu to see the lower entries.

| Find a tool | How it appears |
| --- | --- |
| [Restriction cloning](#restriction-cloning) · [Linear ligation](#linear-ligation) | Individual commands near the top |
| [Gateway](#gateway-cloning) | BP, LR and combined entries |
| [Gibson](#gibson-assembly) · [In-Fusion](#in-fusion-cloning) · [NEBuilder HiFi](#nebuilder-hifi-dna-assembly) | Separate submenus with similar labels |
| [Golden Gate](#golden-gate-assembly) | A block of commands in the main menu |
| [TA and GC](#ta-and-gc-cloning) · [TOPO](#topo-cloning) | Two submenus near the bottom |
| [PCR and mutagenesis](#pcr-and-mutagenesis) | Related tools listed separately |

## Restriction cloning

The first **Insert Fragment…** has no method name in front of it. In this
build it has the shortcut **Ctrl+Alt+I**. The two rows below it are separate
commands, not additional pages of the same dialog.

![Restriction commands at the top of Actions, above Linear Ligation](media/actions-restriction.png)

## Linear ligation

**Linear Ligation…** has its own row between **Digest into Fragments…** and
**PCR…**. There is no second menu of variants. The **Circular** indicator
behind the menu describes the open document, not a ligation result.

![Linear Ligation highlighted above PCR on the circular document](media/actions-ligation.png)

## Gateway cloning

The labels distinguish **BP**, **LR** and **BP + LR**. The fragment count
is part of the command name. When documenting a project, keep the full label:
“LR” and “BP + LR” can appear with the same count. The donor and destination
vector libraries and the tutorial are marked unavailable here.

![Gateway submenu showing the three label groups and unavailable library entries](media/actions-gateway.png)

## Gibson Assembly

There are three entries. Two start with **Insert** and the third starts with
**Assemble**. Both of the longer labels end in **Multiple Fragments…**, so
the first word matters. The tutorial entry is unavailable in this build.

![Gibson Assembly submenu with three commands and a disabled tutorial](media/actions-gibson.png)

Already have a project? See [how to review a one-insert Gibson Assembly event](user-guide.md#review-a-one-insert-gibson-assembly-project).
The background map in this picture is the original GenBank record, not an assembly preview.

## Golden Gate Assembly

Unlike Gibson, Golden Gate has no fly-out menu. Its name repeats on each
row, and long labels wrap. The first two rows are the single and multiple
fragment entries. **Settings…** and **Tutorial Video** are separate rows;
only the video is marked unavailable in this group.

![Golden Gate entries stacked in Actions between Gibson and In-Fusion](media/actions-golden.png)

## In-Fusion cloning

This submenu contains just **Insert Fragment…** and **Insert Multiple
Fragments…**. The absence of a third **Assemble** entry is expected, even
though the neighbouring HiFi menu has one.

![In-Fusion submenu showing its two entries](media/actions-fusion.png)

## NEBuilder HiFi DNA Assembly

The three command names match those in the Gibson submenu. Look at the
highlighted parent row to distinguish them. If you capture a screenshot
for a support request, include that row as well as the fly-out.

![NEBuilder HiFi highlighted with its three commands and unavailable video](media/actions-hifi.png)

## TA and GC cloning

**TA Cloning…** and **GC Cloning…** share a heading. Each has a corresponding
library row lower down. The **TA Vectors** and **GC Vectors** badges describe
the libraries only. **TA TOPO Cloning…** belongs to the next menu.

![TA and GC entries above the unavailable vector libraries](media/actions-ta.png)

## TOPO cloning

The TOPO submenu distinguishes **TA**, **Blunt** and **Directional**. The
full names all contain **TOPO**. This is the easiest way to distinguish the
first entry from **TA Cloning…** in the preceding section.

![TOPO submenu showing TA, Blunt and Directional entries](media/actions-topo.png)

## PCR and mutagenesis

These related tools have individual entries rather than a shared cloning
submenu. The shortcut shown beside **PCR…** belongs to that row alone, not
to **Overlap Extension PCR…**. **Mutagenesis…** has its own shortcut.

![PCR, Overlap Extension PCR and Mutagenesis grouped above Gateway](media/actions-pcr.png)

## If your menu looks different

- **Most commands are dimmed:** check that the active tab contains a DNA
  document. An empty window or an open folder is not an active document.
- **A row is missing:** check the scroll bar and whether you are looking at
  the main menu or a submenu. Golden Gate is especially easy to miss.
- **You need to identify a previous operation:** the menu shows available
  commands, not a record of what happened. Check [History](user-guide.md#revisit-an-earlier-version)
  in the saved project. A GenBank export may lack that information.

[All guides](README.md) · [Report a problem](../CONTRIBUTING.md)
