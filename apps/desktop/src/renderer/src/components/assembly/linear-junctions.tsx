/**
 * Linear-product junction facts.
 *
 * A linear product has one junction fewer than it has parts and two free ends;
 * a circular product adds the closing junction. The wizard's junction model
 * already derives boundaries from the selected product's own `circular` flag,
 * so a linear selection normally has no closure. The filter here is the
 * final guard: a closing junction left in the list by a topology change is
 * never drawn as a linear junction, and no closing homology is fabricated.
 */
import { type JSX } from "react";

import type { GibsonProductJunction } from "../../assembly-workspace-model";

/** True for the circular product's origin-closure junction. */
export function isClosingJunction(junction: GibsonProductJunction): boolean {
  return junction.positionLabel.startsWith("+") || junction.windows.length > 1;
}

/** The internal boundaries of a linear product, in product order. */
export function internalJunctions(
  junctions: readonly GibsonProductJunction[],
): readonly GibsonProductJunction[] {
  return junctions.filter((junction) => !isClosingJunction(junction));
}

/** The junctions a summary lists for the declared topology. */
export function panelJunctions(
  junctions: readonly GibsonProductJunction[],
  topology: "circular" | "linear",
): readonly GibsonProductJunction[] {
  return topology === "linear" ? internalJunctions(junctions) : junctions;
}

interface FreeEndLabel {
  readonly side: "5prime" | "3prime";
  readonly label: string;
}

/** The two free ends of a linear product, with product coordinates when known. */
function freeEndLabels(productLength: number | null): readonly FreeEndLabel[] {
  const known = productLength !== null && Number.isSafeInteger(productLength) && productLength > 0;
  return [
    {
      side: "5prime",
      label: known ? "5′ free end · base 1" : "5′ free end",
    },
    {
      side: "3prime",
      label: known ? `3′ free end · base ${productLength.toLocaleString("en-US")}` : "3′ free end",
    },
  ];
}

/** One sentence naming the linear junction count and the absence of a closure. */
function linearJunctionSummary(count: number): string {
  const internal = `${String(count)} internal junction${count === 1 ? "" : "s"}`;
  return `${internal} and two free ends. No closing junction or closing homology tail is part of a linear product.`;
}

/** The linear schematic's heading, count sentence, free ends and empty note. */
export function LinearJunctionHeader({
  count,
  productLength,
  testIdPrefix = "assembly",
}: {
  readonly count: number;
  readonly productLength: number | null;
  readonly testIdPrefix?: string;
}): JSX.Element {
  return (
    <>
      <p
        className="assembly-wizard__facts"
        data-testid={`${testIdPrefix}-junction-summary`}
        role="status"
      >
        {linearJunctionSummary(count)}
      </p>
      <LinearJunctionEnds productLength={productLength} testIdPrefix={testIdPrefix} />
      {count === 0 && (
        <p className="modal__hint" data-testid={`${testIdPrefix}-junctions-empty`}>
          No internal junction: a single-part linear product has only its two free ends.
        </p>
      )}
    </>
  );
}

function LinearJunctionEnds({
  productLength,
  testIdPrefix = "assembly",
}: {
  readonly productLength: number | null;
  readonly testIdPrefix?: string;
}): JSX.Element {
  return (
    <div className="assembly-junction-ends" data-testid={`${testIdPrefix}-free-ends`}>
      {freeEndLabels(productLength).map((end) => (
        <span
          className="assembly-junction-end"
          data-testid={`${testIdPrefix}-free-end-${end.side}`}
          key={end.side}
        >
          {end.label}
        </span>
      ))}
    </div>
  );
}
