/**
 * The four-quadrant grid shared by the cloning wizards.
 *
 * Structure only: each step decides what goes in the DNA, config, schematic and
 * validation cells. The grid knows no step, mode or test-id suffix beyond what
 * it is given. `tabIndex={0}` is load-bearing on every cell: a scrollable
 * quadrant must be a tab stop so its content is keyboard-reachable (axe
 * `scrollable-region-focusable`).
 */
import { createContext, useContext, type JSX, type ReactNode } from "react";

export type QuadrantSlot = "dna" | "config" | "primers" | "validation";

/**
 * The reference three-step shells move their single footer into the
 * lower-right validation cell; every other shell keeps the external footer.
 */
export const WizardShellFooterContext = createContext<JSX.Element | null>(null);

/**
 * CSS modifier used by the grid; the primers slot renders `--schematic`,
 * the lower-right status renders `--readiness` (compact, content-height).
 */
type QuadrantModifier = "dna" | "config" | "schematic" | "validation" | "readiness";

/** Per-tab proportions; the default is the Product tab's own. */
type QuadrantLayout = "vector" | "fragments" | "product";

export interface WizardQuadrantProps {
  /** Cell identity, copied verbatim to `data-quadrant`. */
  readonly quadrant: QuadrantSlot;
  readonly testId: string;
  /** CSS modifier; only `--dna` is styled today (styles.css). */
  readonly modifier?: QuadrantModifier;
  readonly children: ReactNode;
}

export function WizardQuadrant({
  quadrant,
  testId,
  modifier,
  children,
}: WizardQuadrantProps): JSX.Element {
  const footer = useContext(WizardShellFooterContext);
  const lowerRightCreation = footer !== null && quadrant === "validation";
  return (
    <section
      className={`assembly-quad__cell${
        modifier === undefined ? "" : ` assembly-quad__cell--${modifier}`
      }`}
      tabIndex={0}
      data-quadrant={quadrant}
      data-testid={testId}
    >
      {lowerRightCreation ? (
        <>
          <div className="assembly-quad__cell-content" tabIndex={0}>
            {children}
          </div>
          <div className="modal__footer">{footer}</div>
        </>
      ) : (
        children
      )}
    </section>
  );
}

export interface WizardQuadrantsProps {
  /** The grid's own test id, e.g. `assembly-quad-vector`. */
  readonly testId: string;
  /** Tab-specific column and row proportions; default is the Product layout. */
  readonly layout?: QuadrantLayout;
  /** Exactly the four cells, in source order. */
  readonly children: ReactNode;
}

export function WizardQuadrants({
  testId,
  layout = "product",
  children,
}: WizardQuadrantsProps): JSX.Element {
  return (
    <div className={`assembly-quad assembly-quad--${layout}`} data-testid={testId}>
      {children}
    </div>
  );
}
