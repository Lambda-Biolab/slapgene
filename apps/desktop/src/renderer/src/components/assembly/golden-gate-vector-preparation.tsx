/**
 * The Golden Gate vector preparation graphic: selected cut sites, replacement
 * interval, retained backbone/excluded region arcs and, once the assembly
 * resolves, the vector's actual prepared cohesive ends.
 */

import { type JSX } from "react";
import { type GoldenGateVectorPreparation } from "./assembly-derivations";
import { type GibsonProductJunction } from "../../assembly-workspace-model";
import { ProductCompositionFigure } from "../wizard/ReactionSchematic";

/** One source arc in 1-based display coordinates, wrap-safe. */
function goldenGateArcLabel(
  arc: { readonly start: number; readonly end: number; readonly length: number },
  size: number,
): string {
  if (arc.end <= size) return `${String(arc.start + 1)}–${String(arc.end)}`;
  return `${String(arc.start + 1)}–${String(size)} + 1–${String(arc.end - size)}`;
}

function goldenGatePreparationContributions(
  retained: NonNullable<GoldenGateVectorPreparation["retained"]>,
  excluded: NonNullable<GoldenGateVectorPreparation["excluded"]>,
): readonly {
  readonly key: string;
  readonly name: string;
  readonly length: number;
  readonly orientation: "+" | null;
  readonly role: "retained" | "excluded";
}[] {
  // The two cut-delimited source arcs are a proportional composition, not
  // product coordinates; the legend states their retained/excluded role and
  // matches the source map's accent/danger tokens.
  return [
    {
      key: "retained",
      name: "Retained backbone",
      length: retained.length,
      orientation: "+",
      role: "retained",
    },
    {
      key: "excluded",
      name: "Excluded region",
      length: excluded.length,
      orientation: null,
      role: "excluded",
    },
  ];
}

function GoldenGateVectorUnresolved({
  preparation,
  enzyme,
}: {
  readonly preparation: GoldenGateVectorPreparation;
  readonly enzyme: string;
}): JSX.Element {
  const refused = preparation.state === "refused";
  const message =
    refused && preparation.refusal !== null
      ? `${preparation.refusal.code}: ${preparation.refusal.message}`
      : (preparation.pendingReason ?? `Choose the ${enzyme} sites on this vector`);
  return (
    <section
      className="golden-gate-prep"
      data-testid="assembly-gg-vector-preparation"
      data-state={preparation.state}
    >
      <h4 className="golden-gate-prep__title">Golden Gate vector preparation</h4>
      <p
        className={refused ? "modal__error" : "modal__hint"}
        role={refused ? "alert" : "status"}
        data-testid="assembly-gg-vector-state"
        data-state={preparation.state}
      >
        {message}
      </p>
    </section>
  );
}

type GoldenGateTerminalSide = NonNullable<
  NonNullable<GibsonProductJunction["evidence"]>["terminalSides"]
>[number];

function goldenGateEndText(side: GoldenGateTerminalSide): string {
  const end =
    side.physicalEnd === null
      ? "end unavailable"
      : `${side.physicalEnd.kind} ${side.physicalEnd.sequence}`;
  return `${side.partName} ${side.partEnd === "left" ? "left" : "right"} end: ${end}`;
}

function GoldenGateVectorEnds({
  resolvedJunctions,
}: {
  readonly resolvedJunctions: readonly GibsonProductJunction[];
}): JSX.Element {
  const ends = resolvedJunctions
    .flatMap((junction) => junction.evidence?.terminalSides ?? [])
    .filter((side) => side.occurrenceId === "part-0");
  return (
    <div
      className="golden-gate-prep__ends"
      data-testid="assembly-gg-vector-ends"
      data-state={ends.length > 0 ? "resolved" : "pending"}
    >
      <span className="golden-gate-prep__ends-title">Resolved prepared ends</span>
      {ends.length === 0 ? (
        <p className="modal__hint" data-testid="assembly-gg-vector-ends-pending">
          Pending until the assembly resolves the cohesive ends.
        </p>
      ) : (
        <ul>
          {ends.map((side, index) => (
            <li
              key={`${side.junctionSide}:${side.partEnd ?? ""}:${String(index)}`}
              data-testid={`assembly-gg-vector-end-${String(index)}`}
            >
              {goldenGateEndText(side)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function GoldenGateVectorResolved({
  preparation,
  enzyme,
  retained,
  excluded,
  resolvedJunctions,
}: {
  readonly preparation: GoldenGateVectorPreparation;
  readonly enzyme: string;
  readonly retained: NonNullable<GoldenGateVectorPreparation["retained"]>;
  readonly excluded: NonNullable<GoldenGateVectorPreparation["excluded"]>;
  readonly resolvedJunctions: readonly GibsonProductJunction[];
}): JSX.Element {
  const total = retained.length + excluded.length;
  const region = preparation.region;
  return (
    <section
      className="golden-gate-prep"
      data-testid="assembly-gg-vector-preparation"
      data-state="resolved"
      data-replacement-start={region?.start ?? ""}
      data-replacement-end={region?.end ?? ""}
      data-replacement-length={region?.length ?? ""}
      data-retained-length={retained.length}
      data-excluded-length={excluded.length}
    >
      <h4 className="golden-gate-prep__title">Golden Gate vector preparation</h4>
      <p
        className="modal__hint"
        role="status"
        data-testid="assembly-gg-vector-state"
        data-state="resolved"
      >
        Resolved {enzyme} preparation on the source vector.
      </p>
      <div className="golden-gate-prep__figure">
        <ProductCompositionFigure
          topology="circular"
          productLength={total}
          contributions={goldenGatePreparationContributions(retained, excluded)}
          markers={[]}
          contributionsTestId="assembly-gg-vector-composition"
        />
      </div>
      <ul className="golden-gate-prep__facts" data-testid="assembly-gg-vector-facts">
        <li data-testid="assembly-gg-vector-sites">
          Selected cuts: {preparation.sites.map((site) => site.label).join(" · ")}
        </li>
        {region === null ? null : (
          <li data-testid="assembly-gg-vector-region">
            Replacement interval {String(region.start + 1)}–{String(region.end + 1)} ·{" "}
            {region.length.toLocaleString("en-US")} bp
          </li>
        )}
        <li data-testid="assembly-gg-vector-retained">
          Retained backbone {retained.length.toLocaleString("en-US")} bp · source{" "}
          {goldenGateArcLabel(retained, total)}
        </li>
        <li data-testid="assembly-gg-vector-excluded">
          Excluded region {excluded.length.toLocaleString("en-US")} bp · source{" "}
          {goldenGateArcLabel(excluded, total)}
        </li>
      </ul>
      <GoldenGateVectorEnds resolvedJunctions={resolvedJunctions} />
    </section>
  );
}

/**
 * The Golden Gate Vector tab's preparation evidence: selected cut sites, the
 * replacement interval, retained backbone/excluded region lengths and, once
 * the assembly resolves, the vector's actual prepared cohesive ends. The
 * schematic uses the shared composition figure; it is relationship evidence,
 * not a second source map, and it never invents a cut, overhang or length.
 */
export function GoldenGateVectorPreparationFigure({
  preparation,
  enzyme,
  resolvedJunctions = [],
}: {
  readonly preparation: GoldenGateVectorPreparation;
  readonly enzyme: string;
  readonly resolvedJunctions?: readonly GibsonProductJunction[];
}): JSX.Element {
  if (
    preparation.state !== "resolved" ||
    preparation.retained === null ||
    preparation.excluded === null
  ) {
    return <GoldenGateVectorUnresolved preparation={preparation} enzyme={enzyme} />;
  }
  return (
    <GoldenGateVectorResolved
      preparation={preparation}
      enzyme={enzyme}
      retained={preparation.retained}
      excluded={preparation.excluded}
      resolvedJunctions={resolvedJunctions}
    />
  );
}
