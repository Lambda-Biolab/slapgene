/**
 * The cloning wizard's step table.
 *
 * Pure data with no React: the shell renders it and the dialog owns the active
 * step. The one-insert flow inserts a single fragment, so its step is
 * `Fragment` (the guide's singular); the multi-fragment entry keeps `Fragments`
 * because it declares an ordered list, and shows the row count as
 * `Fragments (N)` when the caller passes it. The vector-free entry has no vector
 * to choose, so its table omits the Vector step entirely.
 */
import { assemblyStartTab, isVectorFreeEntry, type AssemblyEntry } from "./assembly-model";

export type WizardTab = "vector" | "fragments" | "product";

export interface WizardStepDefinition {
  readonly id: WizardTab;
  readonly label: string;
}

export function wizardTabs(
  entry: AssemblyEntry,
  fragmentCount?: number,
): readonly WizardStepDefinition[] {
  const fragments: WizardStepDefinition = {
    id: "fragments",
    label: fragmentsLabel(entry, fragmentCount),
  };
  const product: WizardStepDefinition = { id: "product", label: "Product" };
  if (isVectorFreeEntry(entry)) return [fragments, product];
  return [{ id: "vector", label: "Vector" }, fragments, product];
}

function fragmentsLabel(entry: AssemblyEntry, fragmentCount?: number): string {
  if (entry === "single") return "Fragment";
  return fragmentCount === undefined ? "Fragments" : `Fragments (${String(fragmentCount)})`;
}

/**
 * `assemblyStartTab` still lives in `assembly-model.ts` because its unit test
 * imports it there; this module is the wizard-facing entry point for both.
 */
export { assemblyStartTab };
