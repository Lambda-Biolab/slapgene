/**
 * The compact scientific readout under the primer options.
 *
 * Every science value is a prop: the caller passes the current
 * `PrimerHybridizationOutput` and the chosen site, and this component formats
 * them into one row. It computes no Tm, no GC percent and no binding site. When
 * the result is null the previous analysis is not shown: the summary states that
 * a check is running, so a stale readout can never be mistaken for the current
 * sequence. A site with an unpaired base is named `not exact` with its mismatch
 * list, and a site the Tm model could not evaluate reads `Tm unknown`; neither
 * ever borrows an exact site's number.
 */
import type { JSX } from "react";
import type { PrimerHybridizationOutput, PrimerHybridizationSite } from "@slapgene/science";

import {
  formatPrimerExactness,
  formatPrimerLength,
  formatPrimerSiteSpan,
  siteIsExact,
  type PrimerMismatchPolicy,
} from "../../primer-edit-model";

/** `53.3%` for a GC fraction already computed by the science operation. */
function formatGcPercent(value: number): string {
  return `${value.toFixed(1)}%`;
}

/** A Tm cell that keeps the operation's null sentinel visible as `unknown`. */
function formatTmCell(site: PrimerHybridizationSite): string {
  return site.tmStatus === "unknown" ? "unknown" : `${(site.tmCelsius ?? 0).toFixed(1)} °C`;
}

/** `1652..1670 · top strand (+)`, 1-based inclusive like the SnapGene readout. */
function siteLabel(site: PrimerHybridizationSite, documentLength: number): string {
  const strand = site.strand === 1 ? "top strand (+)" : "bottom strand (−)";
  return `${formatPrimerSiteSpan(site.start, site.end, documentLength)} · ${strand}`;
}

/** `1 exact site`, or `2 sites · 1 not exact` when a policy admitted a mismatch. */
function formatSiteCount(siteCount: number, mismatchCount: number): string {
  const sites = siteCount === 1 ? "site" : "sites";
  if (mismatchCount === 0) return `${String(siteCount)} exact ${sites}`;
  return `${String(siteCount)} ${sites} · ${String(mismatchCount)} not exact`;
}

/** Why no site survived, in the policy's own terms. */
function nonbindingText(mismatchPolicy: PrimerMismatchPolicy): string {
  return mismatchPolicy === "exact"
    ? "No exact binding site was found in this document."
    : "No exact or single-mismatch binding site was found in this document.";
}

interface PrimerScientificSummaryProps {
  /** The full primer length from the draft; known even while the check runs. */
  readonly fullLength: number;
  /** The active document length, used to name a wrapped site's two spans. */
  readonly documentLength: number;
  /** The current hybridization result, or null while no current result exists. */
  readonly hybridization: PrimerHybridizationOutput | null;
  /** The site the user chose, already resolved from the published candidate list. */
  readonly chosenSite: PrimerHybridizationSite | null;
  /** The mismatch policy the current result was produced under. */
  readonly mismatchPolicy: PrimerMismatchPolicy;
  /** True when the policy controls hold an invalid value, so no check is running. */
  readonly blocked: boolean;
}

/** The loading state: length is known, the analysis is not. */
function PendingSummary({ fullLength }: { readonly fullLength: number }): JSX.Element {
  return (
    <p className="modal__hint" role="status" data-testid="primer-science-summary-pending">
      {`${formatPrimerLength(fullLength)} entered. Checking the primer against the document…`}
    </p>
  );
}

/** The left half: the full primer's own length, GC and site count. */
function PrimerTotals({
  fullLength,
  gcPercent,
  siteCount,
  mismatchCount,
}: {
  readonly fullLength: number;
  readonly gcPercent: number;
  readonly siteCount: number;
  readonly mismatchCount: number;
}): JSX.Element {
  return (
    <span className="primer-science-summary__totals">
      Primer: <span data-testid="primer-science-length">{formatPrimerLength(fullLength)}</span>
      {" · "}
      <span data-testid="primer-science-gc">{formatGcPercent(gcPercent)}</span> GC
      {siteCount === 0 ? null : (
        <>
          {" · "}
          <span data-testid="primer-science-site-count">
            {formatSiteCount(siteCount, mismatchCount)}
          </span>
        </>
      )}
    </span>
  );
}

/** The binding half: the chosen span, the annealed and extension split and the Tm. */
function BindingSummary({
  site,
  documentLength,
}: {
  readonly site: PrimerHybridizationSite;
  readonly documentLength: number;
}): JSX.Element {
  return (
    <span className="primer-science-summary__binding">
      Binding site: <span data-testid="primer-science-site">{siteLabel(site, documentLength)}</span>
      {" · "}
      <span data-testid="primer-science-annealed">
        {formatPrimerLength(site.annealedLength)}
      </span>{" "}
      annealed
      {" · "}
      <span data-testid="primer-science-extension">
        {formatPrimerLength(site.extensionLength)}
      </span>{" "}
      extension
      {" · Tm "}
      <span data-testid="primer-science-tm">{formatTmCell(site)}</span>
      {siteIsExact(site) ? null : (
        <>
          {" · "}
          <span className="primer-science-summary__mismatch" data-testid="primer-science-mismatch">
            {formatPrimerExactness(site)}
          </span>
        </>
      )}
    </span>
  );
}

/** The chosen state: totals plus either the binding, a choice prompt or the reason. */
function SummaryValues({
  fullLength,
  documentLength,
  hybridization,
  chosenSite,
  mismatchPolicy,
}: {
  readonly fullLength: number;
  readonly documentLength: number;
  readonly hybridization: PrimerHybridizationOutput;
  readonly chosenSite: PrimerHybridizationSite | null;
  readonly mismatchPolicy: PrimerMismatchPolicy;
}): JSX.Element {
  const mismatchCount = hybridization.sites.filter((site) => !siteIsExact(site)).length;
  if (hybridization.sites.length === 0) {
    return (
      <div className="primer-science-summary" data-testid="primer-science-summary-values">
        <PrimerTotals
          fullLength={fullLength}
          gcPercent={hybridization.gcPercent}
          siteCount={0}
          mismatchCount={0}
        />
        <span className="modal__hint" data-testid="primer-science-summary-nonbinding">
          {nonbindingText(mismatchPolicy)}
        </span>
      </div>
    );
  }
  if (chosenSite === null) {
    return (
      <div className="primer-science-summary" data-testid="primer-science-summary-values">
        <PrimerTotals
          fullLength={fullLength}
          gcPercent={hybridization.gcPercent}
          siteCount={hybridization.sites.length}
          mismatchCount={mismatchCount}
        />
        <span className="modal__hint" data-testid="primer-science-summary-choose-site">
          {`${formatSiteCount(hybridization.sites.length, mismatchCount)} · Choose a site`}
        </span>
      </div>
    );
  }
  return (
    <div className="primer-science-summary" data-testid="primer-science-summary-values">
      <PrimerTotals
        fullLength={fullLength}
        gcPercent={hybridization.gcPercent}
        siteCount={hybridization.sites.length}
        mismatchCount={mismatchCount}
      />
      <BindingSummary site={chosenSite} documentLength={documentLength} />
    </div>
  );
}

/** The compact full-primer and binding-site summary. */
export function PrimerScientificSummary({
  fullLength,
  documentLength,
  hybridization,
  chosenSite,
  mismatchPolicy,
  blocked,
}: PrimerScientificSummaryProps): JSX.Element {
  return (
    <section
      className="primer-science"
      aria-label="Primer summary"
      data-testid="primer-science-summary"
    >
      {blocked ? (
        <p className="modal__hint" role="status" data-testid="primer-science-summary-blocked">
          Fix the hybridization settings to check this primer.
        </p>
      ) : hybridization === null ? (
        <PendingSummary fullLength={fullLength} />
      ) : (
        <SummaryValues
          fullLength={fullLength}
          documentLength={documentLength}
          hybridization={hybridization}
          chosenSite={chosenSite}
          mismatchPolicy={mismatchPolicy}
        />
      )}
    </section>
  );
}
