/**
 * The assembly wizard's named refusals.
 *
 * Each constructor returns the code and sentence a block shows when the plan
 * cannot proceed: an incomplete vector, an unnamed row, a stale design, or a
 * missing homology tail. The container decides when to ask; these functions
 * decide what to say.
 */

import { type PartPlanOutcome } from "../../assembly-wizard-model";
import {
  FRAGMENT_PRIMER_DESIGN_TARGET,
  OVERLAP_INPUT_TARGET,
  VECTOR_PRIMER_DESIGN_TARGET,
  type ReadinessError,
} from "../../assembly-readiness";
import { type NamedError, type FragmentRow } from "../assembly/assembly-helpers";

/** How the vector is named when a tail obviously has no partner. */
export function vectorTerminatorName(plan: PartPlanOutcome): string {
  return plan.ok ? plan.part.name : "the vector";
}

/**
 * Why a run cannot start, before any science is asked: the plan is unfinished.
 *
 * `vectorRequiresPcr` is `VectorPreparationFacts.requiresPcr`, never the
 * linearisation radio. A `replace-region` preparation is an inverse-PCR
 * preparation, so it needs the pair exactly like `pcr-whole` does.
 */
export function runPreconditionRefusal(args: {
  readonly isTerminalHomology: boolean;
  readonly vectorRequiresPcr: boolean;
  readonly hasVectorDesign: boolean;
  readonly isGoldenGate: boolean;
  readonly overlapValid: boolean;
  readonly overlapText: string;
}): ReadinessError | null {
  if (args.isTerminalHomology && args.vectorRequiresPcr && !args.hasVectorDesign) {
    return {
      code: "assembly.wizard.vector-primers-required",
      message:
        "This vector preparation opens the backbone by PCR, so it needs the vector primer pair: choose Design PCR primers",
      remedyTarget: VECTOR_PRIMER_DESIGN_TARGET,
    };
  }
  // The overlap minimum is a request parameter, so an unusable one never
  // becomes a science question.
  if (!args.isGoldenGate && !args.overlapValid) {
    return {
      code: "assembly.wizard.overlap-invalid",
      message: `The minimum overlap must be a number of base pairs; ${JSON.stringify(
        args.overlapText,
      )} is not`,
      remedyTarget: OVERLAP_INPUT_TARGET,
    };
  }
  return null;
}

/**
 * A direct circular row cannot be a free end of a linear product: it has no
 * terminal end to join. A PCR template row is amplified into a linear product
 * and is not affected. The science would answer "no product"; naming the cause
 * here tells the user the one preparation that fixes it.
 */
// eslint-disable-next-line complexity -- GX wave: The refusal enumerates terminal topology and source shape; extra branches are named scientific refusals, not hidden state.
export function circularTerminalRefusal(args: {
  readonly rows: readonly FragmentRow[];
  readonly planned: readonly {
    readonly plan: {
      readonly part: {
        readonly topology: string;
        readonly sourceTopology?: "linear" | "circular";
        readonly physicalEnds?: string;
      } | null;
    };
  }[];
  readonly circularOnly: boolean;
}): ReadinessError | null {
  // GX1: physical preparation is a fact about the molecule, not about whether
  // the user also asked for a closing join. A circular source has no free
  // ends under either closing intent, so this check is unconditional.
  for (const [index, row] of args.rows.entries()) {
    if (row.sourceMode === "template") continue;
    const part = args.planned[index]?.plan.part ?? null;
    if (part === null) continue;
    const remedyTarget = {
      kind: "action" as const,
      actionId: "fragment-preparation",
      tab: "fragments" as const,
      rowKey: row.rowKey,
    };
    if (part.topology === "circular") {
      return {
        code: "assembly.wizard.circular-terminal-row",
        message: `"${row.name}" is a circular molecule, so it is not a free end: prepare it as a linear fragment (direct-linear or PCR) or choose a linear source`,
        remedyTarget,
      };
    }
    // A selected interval or a serialized-origin rotation is a design region.
    // Only a declared cut, PCR product or supplied linear molecule gives the
    // row physical ends.
    if (
      part.sourceTopology === "circular" &&
      (part.physicalEnds === undefined ||
        part.physicalEnds === "none" ||
        part.physicalEnds === "design-region")
    ) {
      return {
        code: "assembly.wizard.circular-terminal-row",
        message: `"${row.name}" is taken from an intact circular source, so the interval and the serialized origin carry no free ends: prepare it by PCR or a restriction cut, or declare supplied linear DNA`,
        remedyTarget,
      };
    }
    // GX2: a typed interval is a design region on ANY source topology. It is
    // not physical DNA until PCR, a supported digest or an explicit declaration
    // supplies prepared ends, so a linear-source selection cannot be used
    // directly either.
    if (
      part.sourceTopology !== "circular" &&
      (part.physicalEnds === "design-region" ||
        (part.physicalEnds === undefined && part.topology === "linear"))
    ) {
      return {
        code: "assembly.wizard.preparation-required",
        message: `"${row.name}" is a selected region, not a prepared molecule: amplify it by PCR, use a supported preparation, or declare supplied linear DNA`,
        remedyTarget,
      };
    }
  }
  return null;
}

/**
 * A template row whose edited pair the science refused blocks the run with that
 * pair's own code; the wizard never substitutes the designed pair.
 */
export function refusedRowRefusal(
  rows: readonly FragmentRow[],
  isTerminalHomology: boolean,
): ReadinessError | null {
  const refused = rows.find(
    (row) =>
      isTerminalHomology &&
      row.sourceMode === "template" &&
      row.design !== null &&
      row.design.amplicon === null &&
      row.design.refusal !== null,
  );
  const refusal = refused?.design?.refusal ?? null;
  if (refusal === null) return null;
  return { ...refusal, remedyTarget: FRAGMENT_PRIMER_DESIGN_TARGET };
}

/**
 * Duplicate display names are allowed: junction positions, provenance,
 * features and primers are keyed by each row's occurrence identity, and the
 * display labels disambiguate collisions. This compatibility guard remains so
 * callers asking the old question get an explicit "no refusal" rather than a
 * stale policy.
 */
export function duplicateNameRefusal(
  _rows: readonly FragmentRow[],
  _isTerminalHomology: boolean,
): ReadinessError | null {
  return null;
}

/**
 * A design's tails belong to the topology it was made for: a pair designed for
 * a circle has a closing tail a linear product cannot use, and the reverse.
 */
export function staleFlagRefusal(
  rows: readonly FragmentRow[],
  isTerminalHomology: boolean,
  circularOnly: boolean,
): ReadinessError | null {
  const stale = rows.find(
    (row) =>
      isTerminalHomology &&
      row.sourceMode === "template" &&
      row.design !== null &&
      row.design.circularAssembly !== circularOnly,
  );
  const design = stale?.design ?? null;
  if (design === null) return null;
  return {
    code: "assembly.wizard.circular-flag-mismatch",
    message: design.circularAssembly
      ? "The primers were designed for a circular assembly, where both ends carry a homology tail. The product is now linear, so the closing tail would be unattached. Set Product topology back to Circular, or redesign the PCR primers."
      : "The primers were designed for a linear assembly, so the last fragment's 3' end carries no homology tail. The product is now circular, so one junction would be missing. Set Product topology back to Linear, or redesign the PCR primers.",
    remedyTarget: FRAGMENT_PRIMER_DESIGN_TARGET,
  };
}

/** The parts a row's two tails must reach, in product order. */
export function tailNeighbours(
  rows: readonly FragmentRow[],
  index: number,
  vectorName: string,
): { readonly forward: string; readonly reverse: string } {
  return {
    forward: index === 0 ? vectorName : (rows[index - 1]?.name ?? vectorName),
    reverse: index === rows.length - 1 ? vectorName : (rows[index + 1]?.name ?? vectorName),
  };
}

export function missingTailError(
  row: FragmentRow,
  side: "forward" | "reverse",
  neighbour: string,
): ReadinessError {
  return {
    code: "assembly.wizard.tail-missing",
    message: `${JSON.stringify(row.name)}'s ${side} tail is empty, so it carries no homology to ${JSON.stringify(neighbour)}. Redesign the primers, or set the row to Use directly as the Fragment.`,
    remedyTarget: FRAGMENT_PRIMER_DESIGN_TARGET,
  };
}

/** A reorder cannot leave a stale pair behind; this refuses an empty tail. */
export function rowTailRefusal(
  rows: readonly FragmentRow[],
  row: FragmentRow,
  index: number,
  circularOnly: boolean,
  vectorName: string,
): ReadinessError | null {
  if (row.sourceMode !== "template") return null;
  const design = row.design;
  if (design === null || design.amplicon === null) return null;
  const neighbours = tailNeighbours(rows, index, vectorName);
  if (design.pair.forward.tail.length === 0) {
    return missingTailError(row, "forward", neighbours.forward);
  }
  const needsReverse = circularOnly || index < rows.length - 1;
  if (needsReverse && design.pair.reverse.tail.length === 0) {
    return missingTailError(row, "reverse", neighbours.reverse);
  }
  return null;
}

export function missingTailRefusal(args: {
  readonly rows: readonly FragmentRow[];
  readonly isTerminalHomology: boolean;
  readonly circularOnly: boolean;
  readonly vectorName: string;
}): ReadinessError | null {
  if (!args.isTerminalHomology) return null;
  for (const [index, row] of args.rows.entries()) {
    const refusal = rowTailRefusal(args.rows, row, index, args.circularOnly, args.vectorName);
    if (refusal !== null) return refusal;
  }
  return null;
}

/** Why overlapping primer design cannot run for these rows, or null. */
export function primerChoiceRefusal(
  rows: readonly FragmentRow[],
  isTerminalHomology: boolean,
): NamedError | null {
  if (!isTerminalHomology) {
    return {
      code: "assembly.wizard.terminal-homology-only",
      message: "Overlapping PCR primer design applies to Gibson and HiFi assembly only",
    };
  }
  if (rows.length === 0) {
    return {
      code: "assembly.wizard.no-fragment",
      message: "Add one fragment row on the Fragments tab before choosing overlapping PCR primers",
    };
  }
  if (!rows.some((row) => row.sourceMode === "template")) {
    return {
      code: "assembly.wizard.direct-fragment",
      message:
        rows.length === 1
          ? "Set the fragment row to Use as a template for PCR before designing primers"
          : "Set at least one fragment row to Use as a template for PCR before designing primers",
    };
  }
  return null;
}
