/**
 * The assembly wizard's persisted design parameters as values, not controls.
 *
 * A fresh dialog seeds its primer design parameters (binding Tm target, overlap
 * Tm target, overlap rule) from the stored `assembly` settings group; a
 * successful Assemble writes those same parameters back. Both directions are
 * pure so the seeding and the write can be pinned without a DOM.
 *
 * Nothing per-assembly is persisted or seeded: the declared product topology,
 * the optional vector amplification and the PCR-document box describe one
 * product, so a stored value must never change a later dialog or redesign a
 * committed plan.
 */
import { type AssemblyOverlapMode, type AssemblySettings } from "../../../../shared/ipc";
import { DEFAULT_OVERLAP_SETTINGS, overlapSemanticsOf } from "../../../../shared/assembly-settings";
import { resolveOverlapDesign } from "../../assembly-overlap";
import type { AssemblyEntry, AssemblyMode, PrimerOverlapMode } from "../../assembly-model";
import { type PrimerChoice } from "./assembly-helpers";
import { isTerminalHomologyMode, primerChoiceWindow } from "./assembly-derivations";

/**
 * The wizard's overlap mode is the science request's vocabulary, where the
 * fixed-length arm is the documented 40-base option. The settings group stores
 * the same choice as the neutral "length", so the two names meet here only.
 */
function overlapModeOf(mode: PrimerOverlapMode): AssemblyOverlapMode {
  return mode === "tm" ? "tm" : "length";
}

function primerOverlapModeOf(mode: AssemblyOverlapMode): PrimerOverlapMode {
  return mode === "tm" ? "tm" : "fixed40";
}

/**
 * The stored group as the primer design parameters of a fresh dialog.
 *
 * GU1: the editable overlap request travels both ways. The window is seeded
 * from the stored numbers (an older group loads the documented 15/25/20) and
 * the fixed arm from its stored length (default 40). A mode that designs no
 * primers, Golden Gate, keeps its absence of a window.
 */
export function assemblyWizardSeedOf(
  settings: AssemblySettings,
  mode: AssemblyMode,
  entry: AssemblyEntry = "single",
): Pick<
  PrimerChoice,
  | "targetTmCelsius"
  | "overlapTmTarget"
  | "overlapMode"
  | "overlapWindow"
  | "fixedOverlapLength"
  | "phosphorylate5Prime"
> & { readonly overlapSemantics: "v1-arm" | "v2-shared" } {
  const window = primerChoiceWindow(mode);
  const design = resolveOverlapDesign(settings);
  const overlapSemantics = overlapSemanticsOf(settings);
  return {
    targetTmCelsius: settings.targetTmCelsius,
    overlapTmTarget: settings.overlapTmTarget,
    ...window,
    ...("overlapWindow" in window
      ? {
          overlapWindow: {
            min: settings.overlapLengthMin ?? DEFAULT_OVERLAP_SETTINGS.overlapLengthMin,
            max: settings.overlapLengthMax ?? DEFAULT_OVERLAP_SETTINGS.overlapLengthMax,
            target: settings.overlapLengthTarget ?? DEFAULT_OVERLAP_SETTINGS.overlapLengthTarget,
          },
        }
      : {}),
    // VF06E: a terminal-homology v2 dialog supports only the fixed shared
    // length. A stored range/Tm mode (the default before opt-in) seeds the
    // fixed mode instead of offering an unsupported range or falling back to
    // v1/40. Modes that design no primers keep the stored mode so an unrelated
    // Assemble never rewrites the persisted overlap policy.
    overlapMode:
      design.semantics === "v2-shared" && isTerminalHomologyMode(mode, entry)
        ? "fixed40"
        : primerOverlapModeOf(settings.overlapMode),
    fixedOverlapLength:
      design.semantics === "v2-shared"
        ? design.requestedShared
        : (settings.fixedOverlapLength ?? design.perPrimerArm),
    phosphorylate5Prime: settings.phosphorylate5Prime,
    // GX5: always publish the meaning of the number. An old saved 40 is
    // explicitly `v1-arm`, never silently re-labelled as a shared junction.
    overlapSemantics,
  };
}

/**
 * VF06E: the Preferences v2 opt-in writes the existing versioned semantics
 * field. A legacy group the owner never touches stays absent; the first
 * toggle writes `v2-shared` or an explicit `v1-arm` off choice.
 */
export function assemblyWithSharedOverlapPreference(
  assembly: AssemblySettings,
  enabled: boolean,
): AssemblySettings {
  return {
    ...assembly,
    overlapSemantics: enabled ? "v2-shared" : "v1-arm",
  };
}

/** The requested number, then the stored one, then the documented default. */
function overlapNumber(
  requested: number | undefined,
  stored: number | undefined,
  fallback: number,
): number {
  return requested ?? stored ?? fallback;
}

/**
 * The stored group after a successful Assemble.
 *
 * Only the design parameters the dialog actually uses are replaced; the
 * keep-open choice stays the Preferences dialog's and every other member is
 * carried through unchanged. A primer target the design never recorded keeps
 * the stored value rather than erasing it.
 */
export function assemblySettingsAfterAssemble(
  current: AssemblySettings,
  primerChoice: PrimerChoice,
): AssemblySettings {
  const currentSemantics = overlapSemanticsOf(current);
  const chosenSemantics =
    primerChoice.overlapSemantics === undefined ? currentSemantics : primerChoice.overlapSemantics;
  return {
    ...current,
    targetTmCelsius: primerChoice.targetTmCelsius ?? current.targetTmCelsius,
    overlapTmTarget: primerChoice.overlapTmTarget ?? current.overlapTmTarget,
    overlapMode: overlapModeOf(primerChoice.overlapMode),
    phosphorylate5Prime: primerChoice.phosphorylate5Prime,
    // GU1: write the four editable overlap numbers from the accepted request.
    // A caller that never carried the editable numbers keeps the stored or
    // documented value, so an older choice cannot erase a later preference.
    fixedOverlapLength: overlapNumber(
      primerChoice.fixedOverlapLength,
      current.fixedOverlapLength,
      DEFAULT_OVERLAP_SETTINGS.fixedOverlapLength,
    ),
    overlapLengthMin: overlapNumber(
      primerChoice.overlapWindow?.min,
      current.overlapLengthMin,
      DEFAULT_OVERLAP_SETTINGS.overlapLengthMin,
    ),
    overlapLengthMax: overlapNumber(
      primerChoice.overlapWindow?.max,
      current.overlapLengthMax,
      DEFAULT_OVERLAP_SETTINGS.overlapLengthMax,
    ),
    overlapLengthTarget: overlapNumber(
      primerChoice.overlapWindow?.target,
      current.overlapLengthTarget,
      DEFAULT_OVERLAP_SETTINGS.overlapLengthTarget,
    ),
    // R3: publish the meaning from the committed primer choice. A legacy group
    // that stays v1 keeps its missing field so the saved file is byte-identical;
    // a deliberate v2-shared choice writes the field explicitly.
    ...(Object.hasOwn(current, "overlapSemantics") || chosenSemantics === "v2-shared"
      ? { overlapSemantics: chosenSemantics }
      : {}),
  };
}
