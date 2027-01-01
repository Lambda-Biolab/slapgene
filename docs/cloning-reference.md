# Cloning and assembly workspaces

Open a DNA document and choose **Actions** in the menu bar. If someone
mentions **Insert Fragment…**, ask which menu they used. The command at
the top of **Actions** and the one under **Gibson Assembly®** open
different windows.

![Top of Actions with a direct Insert Fragment command, then the Gibson Assembly submenu with its own Insert Fragment entry](media/guide-commands.png)

Read across the row. A shortcut belongs to that command. A triangle opens
a submenu to the right. On a short screen, scroll inside **Actions** to
reach the lower entries.

| What you see | Where to look |
| --- | --- |
| A command near the top | [Restriction cloning](#restriction-cloning), [linear ligation](#linear-ligation) or [PCR and mutagenesis](#pcr-and-mutagenesis) |
| A submenu with BP and LR labels | [Gateway](#gateway-cloning) |
| Several submenus with similar Insert commands | [Gibson](#gibson-assembly), [In-Fusion](#in-fusion-cloning) or [NEBuilder HiFi](#nebuilder-hifi-dna-assembly) |
| Several rows beginning with the same method name | [Golden Gate](#golden-gate-assembly) |
| Two adjacent submenus near the bottom | [TA or GC](#ta-and-gc-cloning) and [TOPO](#topo-cloning) |

## Restriction cloning

The first **Insert Fragment…** row opens a window titled **Insert Fragment**.
**Delete Restriction Fragment…** and **Digest into Fragments…** below it
are separate commands. [View the top of Actions](media/actions-restriction.png).

## Linear ligation

Find **Linear Ligation…** between **Digest into Fragments…** and **PCR…**.
It opens directly. The **Circular** indicator behind the menu describes the
open document. [View the highlighted row](media/actions-ligation.png).

## Gateway cloning

In [Gateway Cloning](media/actions-gateway.png), read the beginning of the
label before the fragment count. **LR Cloning** and **BP + LR Cloning**
both have numbered variants. In the [BP window](media/wizard-gateway-view.png),
look beside **Primers** for **Donor Vector**. That's the source on display.

## Gibson Assembly

The [Gibson Assembly® submenu](media/actions-gibson.png) contains two
**Insert** entries and one **Assemble** entry. The two longer names both
end in **Multiple Fragments…**. Include the first word when sharing the
menu path with someone.

Once the wizard opens, [read the two rows of tabs](user-guide.md#vector-fragment-and-product).
If you see **Product**, [check whether you're looking at a plan, preview
or document](user-guide.md#preview-or-created-document).

## In-Fusion cloning

The [In-Fusion Cloning submenu](media/actions-fusion.png) has two entries,
**Insert Fragment…** and **Insert Multiple Fragments…**. If you see a third
**Assemble** command, check the highlighted parent row.

## NEBuilder HiFi DNA Assembly

The [NEBuilder HiFi DNA Assembly submenu](media/actions-hifi.png) has the
same three command names as Gibson. When the menu closes, the window title
shortens to **HiFi DNA Assembly**. Include the parent row in a screenshot
if you need to show which command you opened.

## Golden Gate Assembly

Look directly below **Gibson Assembly®** in [Actions](media/actions-golden.png).
Each **Golden Gate Assembly** command starts a new row. Long labels can
wrap. Read through to the last word to distinguish a command from
**Settings…** or **Tutorial Video**.

![Golden Gate entries wrapped in the main menu compared with the TA or GC submenu, where individual library rows are marked Unavailable](media/guide-menus.png)

## TA and GC cloning

Open [TA or GC Cloning](media/actions-ta.png). The first two rows open
the **TA Cloning** and **GC Cloning** windows. **Unavailable** beside
**TA Vectors** or **GC Vectors** applies to that library row only.
If you see **TA TOPO Cloning…**, you've opened the next submenu.

## TOPO cloning

The [TOPO Cloning submenu](media/actions-topo.png) groups **TA**, **Blunt**
and **Directional** variants. **TA TOPO Cloning…** opens a window titled
**TOPO TA Cloning**. The word order changes when the window opens.

## PCR and mutagenesis

[PCR…, Overlap Extension PCR… and Mutagenesis…](media/actions-pcr.png)
are individual rows above **Gateway Cloning**. The shortcut beside **PCR…**
belongs to that row alone.

## If your menu looks different

- **Most commands are dimmed.** Check that the active tab contains a DNA
  document. Opening a folder alone doesn't select a document.
- **A map is visible alongside a warning.** The viewer can show a source
  even when the dialog flags it as incompatible. Read the warning before
  interpreting the map.
- **You need to identify a previous operation.** Open the saved project's
  [History](user-guide.md#review-a-one-insert-gibson-assembly-project).
  An exported record may lack the original events.

[Manual](README.md) · [Next — Files and recovery](files.md) · [Report a problem](../CONTRIBUTING.md)
