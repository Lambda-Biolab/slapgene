/**
 * Gibson contribution spans and the annotation windows they imply.
 *
 * `gibson-assembly` publishes, for every product, each fragment's kept source
 * window and its window on the product (`contributions`). Those spans are the
 * authority for provenance and feature remapping: this module resolves them by
 * the stable planned-part index rather than by an editable row name, refuses
 * only when a placement is genuinely ambiguous (a duplicate or missing part, a
 * non-positive kept run, or spans that do not tile the product), and turns a
 * resolved span into the 0-based source window a feature can be remapped from.
 *
 * Nothing here searches the product string or subtracts lengths: the numbers
 * come from the science answer.
 */
/** The plan already oriented every part; this is its `+/−` frame. */
type Orientation = "+" | "-";

/** One fragment's kept contribution, as `gibson-assembly` publishes it. */
export interface GibsonPartContribution {
  /** The science's 0-based fragment index, which is the planned-part index. */
  readonly part: number;
  readonly orientation: Orientation;
  /** 0-based half-open kept window in the oriented fragment. */
  readonly sourceStart: number;
  readonly sourceEnd: number;
  /** 0-based half-open window on the product. */
  readonly productStart: number;
  readonly productEnd: number;
}

/** A named refusal, shaped like the wizard model's `NamedRefusal`. */
interface ContributionRefusal {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

type ContributionResolution =
  | {
      readonly ok: true;
      readonly contributions: readonly GibsonPartContribution[];
      readonly byPart: ReadonlyMap<number, GibsonPartContribution>;
    }
  | ContributionRefusal;

/**
 * The successful resolution: one validated span per planned part, keyed by the
 * stable part index. The create path resolves once and hands this to the
 * provenance and contribution-window builders instead of resolving again.
 */
export type ResolvedGibsonContributions = Extract<ContributionResolution, { readonly ok: true }>;

/** One planned part as the window builder reads it. */
export interface ContributionPartInput {
  readonly part: number;
  readonly name: string;
  /** 0-based source coordinate the planned residues start at. */
  readonly origin: number;
  /** Length of the planned residues after orientation. */
  readonly length: number;
  /** Full length of the source molecule. */
  readonly sourceLength: number;
  /**
   * The plan's orientation. The science contribution is expressed on the
   * oriented part, so a reverse row's window is mirrored back to the forward
   * source before features are remapped from it.
   */
  readonly orientation: Orientation;
}

/** The 0-based source window a part's features are remapped from. */
export interface ContributionWindow {
  readonly part: number;
  readonly name: string;
  /** 0-based half-open kept window in the source molecule. */
  readonly sourceStart: number;
  readonly sourceLength: number;
  /** 0-based product offset where the window starts. */
  readonly productStart: number;
}

type ContributionWindowOutcome =
  | { readonly ok: true; readonly windows: readonly ContributionWindow[] }
  | ContributionRefusal;

function refusal(code: string, message: string): ContributionRefusal {
  return { ok: false, code, message };
}

function isWholeSpan(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

/**
 * One contribution's window must be whole, positive and the same length in
 * source and product coordinates. A zero-length run means the fragment was
 * placed but contributes no residues, which cannot be remapped.
 */
function contributionWindowRefusal(
  contribution: GibsonPartContribution,
  part: number,
): ContributionRefusal | null {
  const coordinates = [
    contribution.sourceStart,
    contribution.sourceEnd,
    contribution.productStart,
    contribution.productEnd,
  ];
  if (!coordinates.every(isWholeSpan)) {
    return refusal(
      "assembly.gibson.provenance-unsupported",
      `The contribution for planned part ${String(part)} is not a whole-base source and product window; its placement is ambiguous`,
    );
  }
  const kept = contribution.productEnd - contribution.productStart;
  const sourceKept = contribution.sourceEnd - contribution.sourceStart;
  if (kept <= 0 || kept !== sourceKept) {
    return refusal(
      "assembly.gibson.provenance-unsupported",
      `The contribution for planned part ${String(part)} is not a positive source and product window; its placement is ambiguous`,
    );
  }
  return null;
}

/**
 * The contribution's kept window in the forward source frame.
 *
 * The science publishes it on the oriented planned part. A reverse-oriented
 * part is the reverse complement of its source region, so its window is
 * mirrored; `rowWindowEntry`/`mapSlice` reverse it again for the product.
 */
function contributionSourceStart(
  input: ContributionPartInput,
  contribution: GibsonPartContribution,
): number {
  return input.orientation === "-"
    ? input.origin + input.length - contribution.sourceEnd
    : input.origin + contribution.sourceStart;
}

/** One contribution entry's index and strand, before it is stored by part. */
function contributionEntryRefusal(
  contribution: GibsonPartContribution,
  partCount: number,
): ContributionRefusal | null {
  if (
    !Number.isSafeInteger(contribution.part) ||
    contribution.part < 0 ||
    contribution.part >= partCount
  ) {
    return refusal(
      "assembly.gibson.provenance-unsupported",
      `A contribution names fragment ${String(
        contribution.part,
      )}, which is outside the ${String(partCount)} planned parts`,
    );
  }
  if (contribution.orientation !== "+") {
    return refusal(
      "assembly.gibson.composition-orientation",
      "A contribution is placed on the reverse strand, but every planned part was already oriented; set the row orientation to Forward and run the assembly again",
    );
  }
  return null;
}

/** Every part appears once, in range, on the forward strand. */
function contributionIdentity(
  contributions: readonly GibsonPartContribution[],
  partCount: number,
): { readonly byPart: ReadonlyMap<number, GibsonPartContribution> } | ContributionRefusal {
  if (contributions.length !== partCount) {
    return refusal(
      "assembly.gibson.provenance-unsupported",
      `The science published ${String(contributions.length)} contribution span${
        contributions.length === 1 ? "" : "s"
      } for ${String(partCount)} planned part${partCount === 1 ? "" : "s"}; one span per part is required`,
    );
  }
  const byPart = new Map<number, GibsonPartContribution>();
  for (const contribution of contributions) {
    const entryRefusal = contributionEntryRefusal(contribution, partCount);
    if (entryRefusal !== null) return entryRefusal;
    if (byPart.has(contribution.part)) {
      return refusal(
        "assembly.gibson.provenance-unsupported",
        `Two contribution spans name the same planned part at index ${String(
          contribution.part,
        )}; one source span cannot describe both`,
      );
    }
    byPart.set(contribution.part, contribution);
  }
  const missing = Array.from({ length: partCount }, (_unused, index) => index).find(
    (index) => !byPart.has(index),
  );
  if (missing !== undefined) {
    return refusal(
      "assembly.gibson.provenance-unsupported",
      `The science published no contribution span for planned part ${String(
        missing,
      )}; provenance cannot be recorded without guessing its source window`,
    );
  }
  return { byPart };
}

/** The per-part windows tile the product exactly, in part order. */
function contributionTilingRefusal(
  byPart: ReadonlyMap<number, GibsonPartContribution>,
  partCount: number,
  productLength: number,
): ContributionRefusal | null {
  let productStart = 0;
  for (let part = 0; part < partCount; part += 1) {
    const contribution = byPart.get(part);
    if (contribution === undefined) {
      return refusal(
        "assembly.gibson.provenance-unsupported",
        `The science published no contribution span for planned part ${String(part)}`,
      );
    }
    const windowRefusal = contributionWindowRefusal(contribution, part);
    if (windowRefusal !== null) return windowRefusal;
    if (contribution.productStart !== productStart) {
      return refusal(
        "assembly.gibson.provenance-unsupported",
        `The contribution spans leave product ${
          contribution.productStart > productStart ? "gap" : "overlap"
        } at ${String(
          contribution.productStart,
        )} bp (expected ${String(productStart)}); a source span cannot be stated without guessing`,
      );
    }
    productStart = contribution.productEnd;
  }
  if (productStart !== productLength) {
    return refusal(
      "assembly.gibson.provenance-unsupported",
      `The contribution spans tile ${String(productStart)} bp but the science's product is ${String(
        productLength,
      )} bp, so a source span cannot be stated without guessing`,
    );
  }
  return null;
}

/**
 * Resolve the science's contribution list against the planned parts.
 *
 * A resolution succeeds only when every part appears exactly once, every
 * contribution is forward (the plan already oriented the residues), every kept
 * run is positive, and the product windows tile `0..productLength` without a
 * gap or overlap. Any other shape is refused by name: guessing which part a
 * span belongs to would fabricate provenance.
 */
export function resolveGibsonContributions(args: {
  readonly contributions: readonly GibsonPartContribution[];
  readonly partCount: number;
  readonly productLength: number;
}): ContributionResolution {
  const identity = contributionIdentity(args.contributions, args.partCount);
  if ("ok" in identity) return identity;
  const tiling = contributionTilingRefusal(identity.byPart, args.partCount, args.productLength);
  if (tiling !== null) return tiling;
  return { ok: true, contributions: args.contributions, byPart: identity.byPart };
}

/**
 * The source windows each planned part's features are remapped from.
 *
 * The kept source offset comes from the science contribution, so a direct,
 * pre-overlapped fragment keeps only its untrimmed core. A part whose window
 * leaves its source molecule, or whose plan is not forward, is refused by name
 * instead of being clipped.
 *
 * `resolved` is the create path's single resolution of the science
 * contributions; this builder never resolves on its own.
 */
export function gibsonContributionWindows(args: {
  readonly resolved: ResolvedGibsonContributions;
  readonly parts: readonly ContributionPartInput[];
  readonly productLength: number;
}): ContributionWindowOutcome {
  const windows: ContributionWindow[] = [];
  for (let part = 0; part < args.parts.length; part += 1) {
    const input = args.parts[part];
    const contribution = args.resolved.byPart.get(part);
    if (input === undefined || contribution === undefined) {
      return refusal(
        "assembly.gibson.provenance-unsupported",
        `Planned part ${String(part)} has no contribution window`,
      );
    }
    if (
      input.origin < 0 ||
      input.length <= 0 ||
      input.sourceLength <= 0 ||
      input.origin + input.length > input.sourceLength
    ) {
      return refusal(
        "assembly.gibson.provenance-unsupported",
        `Planned part ${JSON.stringify(
          input.name,
        )} does not fit its ${String(input.sourceLength)} bp source, so its feature window is ambiguous`,
      );
    }
    if (contribution.sourceEnd > input.length) {
      return refusal(
        "assembly.gibson.provenance-unsupported",
        `The science kept ${String(
          contribution.sourceEnd,
        )} bp of planned part ${JSON.stringify(input.name)}, which is only ${String(
          input.length,
        )} bp long`,
      );
    }
    windows.push({
      part,
      name: input.name,
      sourceStart: contributionSourceStart(input, contribution),
      sourceLength: contribution.sourceEnd - contribution.sourceStart,
      productStart: contribution.productStart,
    });
  }
  return { ok: true, windows };
}
