/**
 * The Gibson presentation facts the Vector, Fragment and Product tabs show.
 *
 * Pure data with no React, so the hierarchy can be tested without a mounted
 * dialog. Every value comes from the frozen readiness contract, the resolved
 * `VectorPreparationFacts` or a planned part; nothing here reads a radio value
 * or re-derives a coordinate.
 *
 * `preparationRequiresPcr` is the one place the UI answers "does this
 * preparation use PCR?". It prefers the orchestrator's `AssemblyReadiness`
 * (whose `PreparationReadiness.requiresPcr` comes from the authoritative
 * facts), falls back to the plan's own facts, and never consults
 * `gibsonVectorMode`.
 */
import type { Span } from "@slapgene/core";

import type {
  AssemblyReadiness,
  PreparationReadiness,
  ReadinessPhase,
  ReadinessReason,
} from "../../assembly-readiness";
import type { AssemblySuccess, VectorPrimerDesign } from "../../assembly-model";
import type { PartPlanOutcome, PlannedAmplicon, PlannedPart } from "../../assembly-wizard-model";
import type { WizardTab } from "../../wizard-steps";
import type { VectorPreparationFacts } from "../../vector-preparation";
import { describeVectorPreparation } from "../../vector-preparation";
import { grouped } from "./grouped-number";

/** One labelled fact row in a preparation summary. */
interface PreparationFact {
  readonly key: string;
  readonly label: string;
  readonly value: string;
}

const READINESS_TITLES: Readonly<Record<ReadinessPhase, string>> = {
  blocked: "Blocked",
  calculating: "Calculating",
  ready: "Ready",
  error: "Error",
};

const TAB_TITLES: Readonly<Record<WizardTab, string>> = {
  vector: "Vector",
  fragments: "Fragment",
  product: "Product",
};

/** `Blocked`, `Calculating`, `Ready`, `Error`; the panel's own headline. */
export function readinessTitle(phase: ReadinessPhase): string {
  return READINESS_TITLES[phase];
}

/** The step's visible name, for the next-action sentence. */
function readinessTabTitle(tab: WizardTab): string {
  return TAB_TITLES[tab];
}

/**
 * The reason's imperative sentence plus the step that clears it.
 *
 * `currentTab` is the step whose pinned cell renders the sentence. A reason
 * shown on the step that owns it needs no second instruction to open that tab;
 * a reason shown elsewhere still names the step that clears it. A sentence that
 * already says "on the Vector tab" also skips the duplicate instruction.
 */
export function readinessNextAction(reason: ReadinessReason, currentTab?: WizardTab): string {
  if (currentTab === reason.tab) return reason.nextAction;
  const tab = readinessTabTitle(reason.tab);
  const namesTab = new RegExp(`on the ${tab} tab\\b`, "iu").test(reason.nextAction);
  return namesTab ? reason.nextAction : `${reason.nextAction} Open the ${tab} step.`;
}

/**
 * True when the resolved preparation is a PCR preparation.
 *
 * The readiness value wins because the orchestrator derives it from
 * `VectorPreparationFacts`; the plan's facts are the fallback used before the
 * readiness panel is wired. A radio value is never consulted.
 */
export function preparationRequiresPcr(
  plan: PartPlanOutcome | null,
  readiness?: AssemblyReadiness,
): boolean {
  if (readiness !== undefined) return readiness.preparation.requiresPcr;
  if (plan === null || !plan.ok) return false;
  return plan.facts?.requiresPcr === true;
}

/** `89–796 (708 bp)`, or the sentence that nothing leaves the molecule. */
function removedSpanText(span: Span | null): string {
  if (span === null || span.start === span.end) return "Nothing removed";
  if (span.start < span.end) {
    return `${grouped(span.start + 1)}–${grouped(span.end)} (${grouped(span.end - span.start)} bp)`;
  }
  return `${grouped(span.start + 1)}–${grouped(span.end)} across the origin`;
}

type AmpliconIdentity = PreparationReadiness["ampliconIdentity"];

export function ampliconIdentityText(identity: AmpliconIdentity): string {
  switch (identity) {
    case "not-required":
      return "No vector amplicon is required";
    case "missing":
      return "Not designed yet";
    case "matches":
      return "Matches the retained backbone";
    case "differs":
      return "Differs from the retained backbone";
  }
}

/** `Fwd + Rev · amplicon 1,738 bp`, or the sentence that none exists. */
export function primerPairText(design: VectorPrimerDesign | null): string {
  if (design === null) return "No vector primer pair yet";
  return `${design.forward.name} + ${design.reverse.name} · amplicon ${grouped(
    design.amplicon.length,
  )} bp`;
}

interface PreparationFactsInput {
  readonly plan: PartPlanOutcome;
  readonly readiness?: AssemblyReadiness | undefined;
  readonly sourceName: string | null;
  readonly sourceLength: number | null;
  readonly sourceTopology: "linear" | "circular" | null;
}

/**
 * The Vector tab's preparation summary: source, preparation sentence, removed
 * span, retained backbone, PCR requirement and amplicon status.
 */
export function preparationFacts(input: PreparationFactsInput): readonly PreparationFact[] {
  const preparation = input.readiness?.preparation ?? null;
  const facts = input.plan.ok ? input.plan.facts : undefined;
  return [
    { key: "source", label: "Source", value: sourceFactText(input) },
    { key: "preparation", label: "Preparation", value: preparationText(input.plan) },
    { key: "removed", label: "Removed region", value: removedFactText(preparation, facts) },
    { key: "retained", label: "Retained backbone", value: retainedFactText(preparation, facts) },
    {
      key: "pcr",
      label: "Inverse PCR",
      value: requiresPcrFactText(preparationRequiresPcr(input.plan, input.readiness)),
    },
    { key: "amplicon", label: "Amplicon", value: ampliconFactText(preparation, input.plan) },
  ];
}

function sourceFactText(input: PreparationFactsInput): string {
  if (input.sourceName === null) return "No vector source chosen";
  const topology = input.sourceTopology === null ? "" : ` · ${input.sourceTopology}`;
  const length = input.sourceLength === null ? "" : ` · ${grouped(input.sourceLength)} bp`;
  return `${input.sourceName}${topology}${length}`;
}

function preparationText(plan: PartPlanOutcome): string {
  if (plan.ok) {
    return plan.facts === undefined
      ? `Planned vector: ${grouped(plan.part.length)} bp`
      : describeVectorPreparation(plan.facts);
  }
  return plan.message;
}

function removedFactText(
  preparation: PreparationReadiness | null,
  facts: VectorPreparationFacts | undefined,
): string {
  if (preparation !== null) return removedSpanText(preparation.removed);
  if (facts !== undefined) return removedSpanText(facts.removed);
  return "Not resolved";
}

function retainedFactText(
  preparation: PreparationReadiness | null,
  facts: VectorPreparationFacts | undefined,
): string {
  const length = preparation?.retainedLength ?? facts?.retainedLength ?? null;
  return length === null ? "Not resolved" : `${grouped(length)} bp`;
}

function requiresPcrFactText(requiresPcr: boolean): string {
  return requiresPcr
    ? "Required: the pair amplifies the retained backbone from the original template"
    : "Not required for this preparation";
}

function ampliconFactText(preparation: PreparationReadiness | null, plan: PartPlanOutcome): string {
  if (preparation === null) {
    return preparationRequiresPcr(plan) ? "Not designed yet" : "Not required";
  }
  if (!preparation.requiresPcr) return "Not required";
  const amplicon = preparation.amplicon;
  if (amplicon === null) return ampliconIdentityText(preparation.ampliconIdentity);
  const span =
    amplicon.start === amplicon.end
      ? `from the whole molecule at position ${grouped(amplicon.start + 1)}`
      : amplicon.start < amplicon.end
        ? `from ${grouped(amplicon.start + 1)}–${grouped(amplicon.end)}`
        : `across the origin (${grouped(amplicon.start + 1)}–${grouped(amplicon.end)})`;
  return `${grouped(amplicon.length)} bp ${span} · ${ampliconIdentityText(
    preparation.ampliconIdentity,
  )}`;
}

/** A primer's visible 5' tail and 3' annealing bases, split by length only. */
interface PrimerSequenceSplit {
  readonly tail: string;
  readonly annealing: string;
}

/**
 * Split a designed primer at its published tail length. The tail is synthetic
 * (homology or a restored site), so it is never given a template coordinate.
 */
export function primerSequenceSplit(sequence: string, tailLength: number): PrimerSequenceSplit {
  const bounded = Number.isSafeInteger(tailLength)
    ? Math.max(0, Math.min(tailLength, sequence.length))
    : 0;
  return { tail: sequence.slice(0, bounded), annealing: sequence.slice(bounded) };
}

/** The row's expected product length: the amplicon when it has one, else the part. */
export function expectedFragmentLength(
  part: PlannedPart | null,
  amplicon: PlannedAmplicon | null,
): number | null {
  return amplicon?.length ?? part?.length ?? null;
}

/** `Template PCR (designed amplicon with homology tails)` or the direct sentence. */
export function fragmentSourceModeText(mode: "template" | "direct"): string {
  return mode === "template"
    ? "Template PCR: the designed amplicon with both homology tails is the insert"
    : "Used directly: the selected region is the insert, with no primer pair";
}

/** The published product facts a ready Product readiness cell shows first. */
export interface ProductReadinessSummary {
  readonly length: number;
  readonly topology: "circular" | "linear";
  readonly joins: number;
  /** `Circular · 2 compatible junctions` from the published join count. */
  readonly compatibility: string;
}

export function productReadinessSummary(
  product: AssemblySuccess["products"][number] | null,
): ProductReadinessSummary | null {
  if (product === null) return null;
  const joins = product.terminalJunctions?.length ?? product.junctions.length;
  const topologyLabel = product.topology === "circular" ? "Circular" : "Linear";
  return {
    length: product.length,
    topology: product.topology,
    joins,
    compatibility: `${topologyLabel} · ${String(joins)} compatible junction${
      joins === 1 ? "" : "s"
    }`,
  };
}
