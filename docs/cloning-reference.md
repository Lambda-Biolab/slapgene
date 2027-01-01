# Cloning and assembly workspaces

![Inside Gibson Assembly: the Vector step with the circular pUC19 map visible](media/wizard-gibson.png)

The **wizard title** identifies the method. The **step tabs** above the map
identify the current part of the project. The **viewer tabs** beside the
document name control the display. See [Map and Sequence in the guide](user-guide.md#inside-the-gibson-assembly-wizard)
for an example of what changes and what stays selected.

Several commands in SlapGene have the same name. If a colleague mentions
**Insert Fragment…**, for example, ask which heading they saw above it.
The command at the top of **Actions** and the one inside **Gibson Assembly®**
refer to different tools.

These screenshots show the desktop app with the [pUC19 example](user-guide.md#example-inspect-an-annotated-plasmid)
open. The wizard images focus on the source viewer, not the settings or a
finished product. Green outlines are guide annotations. In the menu, a triangle opens a submenu;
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

![Insert Fragment wizard with Vector selected and the pUC19 map visible](media/wizard-restriction.png)

The window title reads **Insert Fragment**, not **Restriction Cloning**.
Look beside **Primers** for the document name, length and topology.
[See the menu entry](media/actions-restriction.png).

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

![Gateway BP Cloning viewer showing the pUC19 map and Donor Vector label](media/wizard-gateway-view.png)

In this **Gateway BP Cloning** view, the source label sits beside **Primers**
rather than in a row of step tabs. The map shows the file being viewed;
it doesn't indicate compatibility. [See the Gateway menu](media/actions-gateway.png).

## Gibson Assembly

[See the three wizard tabs and a completed example](user-guide.md#vector-fragment-and-product).
The result opens as a third document alongside the two sources, as shown
here in a synthetic test project.

![Created linear example in the active document tab beside both source tabs](media/gibson-linear-document.png)

There are three entries. Two start with **Insert** and the third starts with
**Assemble**. Both of the longer labels end in **Multiple Fragments…**, so
the first word matters. The tutorial entry is unavailable in this build.

![Gibson Assembly wizard displaying the Sequence view of the Vector step](media/wizard-gibson-view.png)

Compare this with the map at the top of the page. The step is still **Vector**,
but **Sequence** is underlined. The coloured tracks belong to the displayed
source record. [See the Gibson menu](media/actions-gibson.png).

Already have a project? See [how to review a one-insert Gibson Assembly event](user-guide.md#review-a-one-insert-gibson-assembly-project).
The background map in this picture is the original GenBank record, not an assembly preview.

## Golden Gate Assembly

Unlike Gibson, Golden Gate has no fly-out menu. Its name repeats on each
row, and long labels wrap. The first two rows are the single and multiple
fragment entries. **Settings…** and **Tutorial Video** are separate rows;
only the video is marked unavailable in this group.

![Golden Gate Assembly wizard with the Vector map and Display controls](media/wizard-golden.png)

The wizard uses a single **Golden Gate Assembly** title. The view controls
are at the upper right of the map. [See the Golden Gate menu](media/actions-golden.png).

## In-Fusion cloning

This submenu contains just **Insert Fragment…** and **Insert Multiple
Fragments…**. The absence of a third **Assemble** entry is expected, even
though the neighbouring HiFi menu has one.

![In-Fusion Cloning wizard displaying the pUC19 vector map](media/wizard-fusion.png)

The three tabs inside this window are steps within the wizard, not three
different commands. [See the two In-Fusion menu entries](media/actions-fusion.png).

## NEBuilder HiFi DNA Assembly

The three command names match those in the Gibson submenu. Look at the
highlighted parent row to distinguish them. If you capture a screenshot
for a support request, include that row as well as the fly-out.

![HiFi DNA Assembly wizard showing the source map and step tabs](media/wizard-hifi.png)

The shorter title **HiFi DNA Assembly** identifies this window after the
[NEBuilder menu](media/actions-hifi.png) closes.

## TA and GC cloning

**TA Cloning…** and **GC Cloning…** share a heading. Each has a corresponding
library row lower down. The **TA Vectors** and **GC Vectors** badges describe
the libraries only. **TA TOPO Cloning…** belongs to the next menu.

### TA Cloning

![TA Cloning window with the pUC19 source map](media/wizard-ta.png)

### GC Cloning

![GC Cloning window with the same pUC19 source map](media/wizard-gc.png)

These windows can show the same map. Check the title, not the drawing,
to tell them apart. The circular record shown here is for orientation only;
both dialogs flag it as incompatible. [See the shared menu](media/actions-ta.png).

## TOPO cloning

The TOPO submenu distinguishes **TA**, **Blunt** and **Directional**. The
full names all contain **TOPO**. This is the easiest way to distinguish the
first entry from **TA Cloning…** in the preceding section.

![TOPO TA Cloning wizard with the pUC19 source in the map pane](media/wizard-topo.png)

The [menu](media/actions-topo.png) says **TA TOPO Cloning** while the window
title reads **TOPO TA Cloning**. This is the same variant. As in TA and GC,
the viewer can display a record even when the dialog flags it as incompatible.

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
