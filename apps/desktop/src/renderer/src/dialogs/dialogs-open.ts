/**
 * Whether any modal dialog is currently mounted.
 *
 * The workspace behind a dialog is inert and the shell's shortcut paths consult
 * this, so a document gesture cannot open a second dialog behind an open one.
 * The check is written out once per field on purpose instead of scanning
 * `Object.values(open)`:
 *
 * - `assemblyEntry` records which Actions entry opened the assembly dialog. It
 *   stays set while that dialog is closed, so a scan would report an open dialog
 *   and leave the workspace interactive behind no dialog at all.
 * - The explicit form fails closed. A field added to `OpenDialogs` without a
 *   check here keeps the aggregate false until someone edits this function, and
 *   `dialogs-open.test.ts` walks the fixture's own keys, so that edit is the
 *   only place a new dialog has to be argued for.
 *
 * The two removal confirmations are not `OpenDialogs` fields: the registry
 * receives resolved `Primer` and `Feature` targets, so their ids stay outside
 * the dialog state and arrive here as extras.
 */
import type { OpenDialogs } from "./registry";

/**
 * Whether at least one flag is set.
 *
 * The field list is passed as values rather than folded into one `||` chain so
 * the list stays a list: the chain form is one branch per field, which is the
 * field count rather than logic, and tripping the complexity budget for a data
 * listing is a reason to reshape the code, not to suppress the rule.
 */
function anySet(flags: readonly boolean[]): boolean {
  return flags.some((flag) => flag);
}

export function dialogsOpen(
  open: OpenDialogs,
  extras: { readonly primerRemoval: boolean; readonly featureRemoval: boolean },
): boolean {
  return anySet([
    open.fileDialog !== null,
    open.closeRequest !== null,
    open.recovery !== null,
    open.records !== null,
    open.primerDatabase,
    open.preferences,
    open.goldenGateSettings,
    open.gel,
    open.enzymePicker,
    open.enzymeSets,
    open.digest,
    open.deleteFragment === true,
    (open.insertLigation ?? null) !== null,
    (open.coordinateDialog ?? null) !== null,
    open.methylation,
    open.dnaEnds,
    open.rnaFold,
    open.dnaCalculations,
    open.proteinProperties,
    open.topology,
    open.orf,
    open.codonUsage === true,
    open.codonOptimisation === true,
    open.silentSite === true,
    open.reverseTranslate === true,
    open.crispr,
    open.pcrPrimer,
    open.pcr !== null,
    open.mutagenesis,
    open.assembly !== null,
    open.physicalCloningMode !== null,
    open.gatewayCommand !== null,
    open.primerEditor !== null,
    open.primerSelection,
    open.primerColor,
    open.hybridizationParameters,
    open.featureEditor !== null,
    open.featureColor,
    open.translationEditor !== null,
    open.featureExport,
    open.annotationRefusal !== null,
    open.trace,
    open.contig,
    open.alignTwo,
    open.aboutTab !== null,
    extras.primerRemoval,
    extras.featureRemoval,
  ]);
}

/**
 * A cloning dialog (Delete Restriction Fragment or Insert Fragment) owns the
 * screen. Its Ctrl+E enzyme picker is the one shell binding that stays live.
 */
export function cloningDialogOpen(open: OpenDialogs): boolean {
  return open.deleteFragment === true || (open.insertLigation ?? null) !== null;
}
