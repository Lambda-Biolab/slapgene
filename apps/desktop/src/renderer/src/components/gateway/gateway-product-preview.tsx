/**
 * Gateway product previews and exact science facts.
 *
 * The map/sequence/enzymes/primers inspector receives the exact create payload
 * built by `gateway-creation.ts`; the product residue, result-site, att-site
 * junction and composition lists read `gatewayProductView`. Nothing here
 * recomputes chemistry or labels an att-site join as homology or a physical end.
 */
import type { JSX } from "react";

import type { GatewayCreationPlanSuccess } from "../../gateway-creation";
import "./gateway-dialog.css";
import type { ProductSelection } from "../assembly/product-inspection-model";
import { ProductInspector } from "../assembly/product-inspector";
import { ReactionSchematic } from "../wizard/ReactionSchematic";
import {
  gatewayCompositionDisplays,
  gatewayCreationOrderLines,
  gatewayJunctionDisplays,
  gatewaySchematicView,
  type GatewayBlocker,
  type GatewayPreviewItem,
} from "./gateway-dialog-model";

interface GatewayProductPreviewProps {
  readonly item: GatewayPreviewItem | null;
  readonly blocker: GatewayBlocker | null;
  readonly selection: ProductSelection | null;
  readonly onSelectionChange: (next: ProductSelection | null) => void;
}

export function GatewayProductPreview({
  item,
  blocker,
  selection,
  onSelectionChange,
}: GatewayProductPreviewProps): JSX.Element {
  if (item === null) {
    return (
      <div className="assembly-product-placeholder" data-testid="gateway-product-placeholder">
        <h3 data-testid="gateway-product-pending-heading">Product not yet available</h3>
        <p className="modal__hint" data-testid="gateway-product-pending-note">
          {blocker?.message ??
            "Choose every Gateway source and declare its two ordered sites; the science product preview appears here once the operation answers."}
        </p>
      </div>
    );
  }
  return (
    <section data-testid="gateway-product-preview">
      <ProductInspector
        payload={item.payload}
        junctions={[]}
        selection={selection}
        onSelectionChange={onSelectionChange}
      />
    </section>
  );
}

interface GatewayProductFactsProps {
  readonly item: GatewayPreviewItem;
}

function productFactLine(item: GatewayPreviewItem): string {
  const view = item.view;
  const siteUnit = view.sites.length === 1 ? "result site" : "result sites";
  const joinUnit = view.junctions.length === 1 ? "att-site join" : "att-site joins";
  return `${String(view.length)} bp · ${view.topology} · ${String(view.sites.length)} ${siteUnit} · ${String(view.junctions.length)} ${joinUnit} · History ${item.historyLabel}`;
}

function annotationFactLine(item: GatewayPreviewItem): string {
  const projection = item.projection;
  const featureCount = projection.features.length;
  const siteCount = projection.resultSiteFeatures.length;
  const primerCount = projection.primers.length;
  return [
    `${String(featureCount)} feature${featureCount === 1 ? "" : "s"} planned`,
    `${String(projection.remappedFeatures.length)} remapped from sources`,
    `${String(siteCount)} result site${siteCount === 1 ? "" : "s"}`,
    `${String(projection.partial.length)} partial`,
    `${String(projection.excluded.length)} excluded`,
    `${String(primerCount)} source primer${primerCount === 1 ? "" : "s"} kept`,
    `${String(projection.excludedPrimers.length)} excluded`,
    "No primer is designed or fabricated.",
  ].join("; ");
}

/** Searchable exact product facts: residues, sites, att-site joins, composition. */
function GatewayProductFacts({ item }: GatewayProductFactsProps): JSX.Element {
  const view = item.view;
  const junctions = gatewayJunctionDisplays(view, item.sourceNames);
  const composition = gatewayCompositionDisplays(view, item.sourceNames);
  const projection = item.projection;
  return (
    <section className="cloning-section" data-testid="gateway-product-facts-section">
      <h3 className="cloning-cell__title">{item.label} facts</h3>
      <p className="modal__hint" data-testid="gateway-preview-product-name">
        {item.productName}
      </p>
      <p className="modal__hint" data-testid="gateway-product-facts">
        {productFactLine(item)}
      </p>
      <p className="modal__hint">
        Product residues:
        <code data-testid="gateway-product-residues">{view.residues}</code>
      </p>
      <section className="cloning-section" aria-label="Result sites">
        <h4 className="cloning-cell__title">Result sites</h4>
        <ul className="cloning-overview__parts" data-testid="gateway-product-sites">
          {view.sites.map((site, index) => (
            <li key={site.name} data-testid={`gateway-product-site-${String(index)}`}>
              {`${site.name} · ${site.strandLabel} strand · [${String(site.start)}, ${String(site.end)}) · core [${String(site.coreStart)}, ${String(site.coreEnd)}) · ${String(site.length)} bp`}
            </li>
          ))}
        </ul>
      </section>
      <section className="cloning-section" aria-label="Att-site joins">
        <h4 className="cloning-cell__title">att-site recombination joins</h4>
        <ul className="cloning-overview__parts" data-testid="gateway-product-junctions">
          {junctions.map((junction, index) => (
            <li key={junction.id} data-testid={`gateway-product-junction-${String(index)}`}>
              {`J${String(index + 1)} ${junction.name} · ${junction.strandLabel} strand · position ${String(junction.position)} · ${junction.leftLabel} → ${junction.rightLabel}`}
            </li>
          ))}
        </ul>
      </section>
      <section className="cloning-section" aria-label="Product composition">
        <h4 className="cloning-cell__title">Composition</h4>
        <ul className="cloning-overview__parts" data-testid="gateway-product-composition">
          {composition.map((entry) => (
            <li key={entry.key} data-testid={`gateway-product-composition-${String(entry.index)}`}>
              {`${entry.roleLabel}${entry.sourceName === null ? "" : ` (${entry.sourceName})`} · ${entry.strandLabel} strand · product [${String(entry.start)}, ${String(entry.end)}) · ${String(entry.length)} bp · source start ${String(entry.sourceStart)}`}
            </li>
          ))}
        </ul>
      </section>
      <section className="cloning-section" aria-label="Product annotations">
        <h4 className="cloning-cell__title">Annotations</h4>
        <p className="modal__hint" data-testid="gateway-product-annotations">
          {annotationFactLine(item)}
        </p>
        {projection.excluded.length === 0 ? null : (
          <ul className="cloning-overview__parts" data-testid="gateway-product-excluded">
            {projection.excluded.map((entry) => (
              <li key={`${entry.role}:${String(entry.index)}:${entry.featureId}`}>
                {`${entry.name} · ${entry.role} ${String(entry.index + 1)} · ${entry.reason}`}
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}

export function GatewayCreationOrder({
  plan,
}: {
  readonly plan: GatewayCreationPlanSuccess;
}): JSX.Element {
  const lines = gatewayCreationOrderLines(plan);
  return (
    <section className="cloning-section" data-testid="gateway-creation-order-section">
      <h3 className="cloning-cell__title">Creation order</h3>
      <p className="modal__hint">
        Creates intermediates first in declared order, then the final product as the active
        document.
      </p>
      <ol className="cloning-overview__parts" data-testid="gateway-creation-order">
        {lines.map((line, index) => (
          <li key={line} data-testid={`gateway-creation-order-step-${String(index)}`}>
            {line}
          </li>
        ))}
      </ol>
    </section>
  );
}

interface GatewayOverviewProps {
  readonly items: readonly GatewayPreviewItem[];
  readonly selectedKey: string;
  readonly blocker: GatewayBlocker | null;
  readonly onSelect: (key: string) => void;
}

function overviewItem(
  items: readonly GatewayPreviewItem[],
  selectedKey: string,
): GatewayPreviewItem | null {
  return items.find((entry) => entry.key === selectedKey) ?? items[items.length - 1] ?? null;
}

function overviewState(
  item: GatewayPreviewItem | null,
  blocker: GatewayBlocker | null,
): "ready" | "pending" | "refused" {
  if (item !== null) return "ready";
  return blocker?.origin === "refused" ? "refused" : "pending";
}

function OverviewProductChoice({
  items,
  selectedKey,
  onSelect,
}: {
  readonly items: readonly GatewayPreviewItem[];
  readonly selectedKey: string | null;
  readonly onSelect: (key: string) => void;
}): JSX.Element {
  if (items.length <= 1) {
    const only = items[0];
    return (
      <p className="modal__hint" data-testid="gateway-preview-label">
        {only === undefined ? "Product pending" : only.label}
      </p>
    );
  }
  return (
    <div
      className="cloning-vector-sites"
      role="group"
      aria-label="Gateway products"
      data-testid="gateway-preview-selector"
    >
      {items.map((entry) => (
        <button
          key={entry.key}
          type="button"
          className="secondary-button"
          aria-pressed={entry.key === selectedKey}
          data-testid={`gateway-preview-${entry.key}`}
          onClick={() => {
            onSelect(entry.key);
          }}
        >
          {entry.label}
        </button>
      ))}
    </div>
  );
}

function OverviewProductBody({
  item,
  blocker,
}: {
  readonly item: GatewayPreviewItem | null;
  readonly blocker: GatewayBlocker | null;
}): JSX.Element {
  if (item === null) {
    return (
      <p className="modal__hint" data-testid="gateway-product-pending">
        {blocker?.message ?? "No science product is published yet."}
      </p>
    );
  }
  return <GatewayProductFacts item={item} />;
}

export function GatewayOverview({
  items,
  selectedKey,
  blocker,
  onSelect,
}: GatewayOverviewProps): JSX.Element {
  const item = overviewItem(items, selectedKey);
  const schematic = gatewaySchematicView({
    view: item?.view ?? null,
    sourceNames: item?.sourceNames ?? {},
    blocker,
  });
  return (
    <section
      className="cloning-overview"
      aria-labelledby="gateway-overview-title"
      data-testid="gateway-overview"
      data-state={overviewState(item, blocker)}
    >
      <h3 className="cloning-cell__title" id="gateway-overview-title">
        Gateway product overview
      </h3>
      <OverviewProductChoice items={items} selectedKey={item?.key ?? null} onSelect={onSelect} />
      <ReactionSchematic view={schematic} testIdPrefix="gateway" />
      <OverviewProductBody item={item} blocker={blocker} />
    </section>
  );
}
