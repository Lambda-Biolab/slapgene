/**
 * The primer row's strings, split out of the wizard so they can be tested
 * without a rendered component.
 *
 * The renderer unit tests run in a node environment and cannot mount a
 * component, so every byte of copy the row shows lives here: `PrimerPairEditor`
 * composes the paragraph from these fields (keeping the two `<code>` spans for
 * the sequence and the restriction half-site) and `factsText` is the same line
 * as one string for any consumer that renders it without those spans.
 *
 * Punctuation is deliberate, not tidied: the facts line uses an en dash for the
 * binding span (`21–40`) while the amplicon line uses two dots (`1..60`).
 */
import type { AssemblyPrimerView } from "./assembly-model";

export interface PrimerRowFacts {
  /** Fieldset legend, e.g. `Primer 1`. */
  readonly heading: string;
  /** Everything before the sequence's `<code>` span, e.g. `Primer 1 name: `. */
  readonly prefixText: string;
  /** `Tm 61.2 °C` or `Tm unavailable`. */
  readonly tmText: string;
  /** `61.2 °C` or `unavailable` for the structured metric row. */
  readonly tmValueText: string;
  /** `binding 21–40` or `binding unavailable`. */
  readonly bindingText: string;
  /** `21–40` or `unavailable` for the structured metric row. */
  readonly bindingValueText: string;
  /** `no 5' tail` or `5' tail 40 nt · overlap Tm 52.0 °C`. */
  readonly tailText: string;
  /** `52.0 °C` or `unavailable`; null when the primer carries no tail. */
  readonly overlapTmValueText: string | null;
  /** `40 nt`, including `0 nt` when the primer carries no tail. */
  readonly tailLengthText: string;
  /** `20 nt` or `unavailable`, from the published annealed region. */
  readonly bindingLengthText: string;
  /** `30 nt`, the full editable oligo's own length. */
  readonly lengthText: string;
  /** `+CCCGGG`, or null when the pair restores no restriction site. */
  readonly siteExtensionText: string | null;
  /** `Amplified region 1..60 · 140 bp with tails`, or null before a product. */
  readonly ampliconText: string | null;
  /** The whole facts line as one string, sequence included. */
  readonly factsText: string;
}

/** The amplified-region line, or null before the pair has a product. */
export function ampliconRowText(
  amplicon: { readonly start: number; readonly end: number; readonly length: number } | null,
): string | null {
  if (amplicon === null) return null;
  return `Amplified region ${String(amplicon.start + 1)}..${String(
    amplicon.end,
  )} · ${amplicon.length.toLocaleString("en-US")} bp with tails`;
}

/** `61.2 °C` or `unavailable` from a published finite Tm. */
function finiteCelsiusValue(value: number | null): string {
  return typeof value === "number" && Number.isFinite(value)
    ? `${value.toFixed(1)} °C`
    : "unavailable";
}

/** `21–40` or `unavailable`, from the published top-strand span. */
function bindingValue(primer: AssemblyPrimerView): string {
  if (primer.bindingStart === null) return "unavailable";
  return `${String(primer.bindingStart + 1)}–${String(primer.bindingEnd ?? "?")}`;
}

/** The tail's overlap Tm, or null when the primer publishes no tail. */
function overlapTmValue(primer: AssemblyPrimerView): string | null {
  if (primer.tail.length === 0) return null;
  return finiteCelsiusValue(primer.overlapTmCelsius);
}

/** The published annealed region's own length. */
function bindingLength(primer: AssemblyPrimerView): string {
  return primer.bindingRegion.length === 0
    ? "unavailable"
    : `${String(primer.bindingRegion.length)} nt`;
}

/**
 * One primer's facts. `position` is the side's 0-based index: the row numbers
 * the pair 1 and 2 rather than naming forward and reverse.
 */
export function primerRowFacts(
  primer: AssemblyPrimerView,
  position: 0 | 1,
  amplicon: { readonly start: number; readonly end: number; readonly length: number } | null,
): PrimerRowFacts {
  const heading = `Primer ${String(position + 1)}`;
  const prefixText = `${heading} ${primer.name}: `;
  const tmValueText = finiteCelsiusValue(primer.tmCelsius);
  const tmText = primer.tmCelsius === null ? "Tm unavailable" : `Tm ${tmValueText}`;
  const bindingValueText = bindingValue(primer);
  const bindingText =
    bindingValueText === "unavailable" ? "binding unavailable" : `binding ${bindingValueText}`;
  const overlapTmValueText = overlapTmValue(primer);
  // The 5' tail is a single-stranded primer segment, so its length is in
  // nucleotides like the binding length, the full oligo and the legend.
  const tailLengthText = `${String(primer.tail.length)} nt`;
  const tailText =
    primer.tail.length === 0
      ? "no 5' tail"
      : `5' tail ${tailLengthText} · overlap Tm ${overlapTmValueText ?? "unavailable"}`;
  const bindingLengthText = bindingLength(primer);
  const lengthText = `${String(primer.sequence.length)} nt`;
  const siteExtensionText = primer.siteExtension === "" ? null : `+${primer.siteExtension}`;
  const ampliconText = ampliconRowText(amplicon);

  const factsText = [
    `${prefixText}${primer.sequence}`,
    tmText,
    bindingText,
    tailText,
    ...(siteExtensionText === null ? [] : [`site extension ${siteExtensionText}`]),
  ].join(" · ");

  return {
    heading,
    prefixText,
    tmText,
    tmValueText,
    bindingText,
    bindingValueText,
    tailText,
    overlapTmValueText,
    tailLengthText,
    bindingLengthText,
    lengthText,
    siteExtensionText,
    ampliconText,
    factsText,
  };
}
