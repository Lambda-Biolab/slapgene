/**
 * The wizard's declared product topology.
 *
 * The old control was a "Circular products only" checkbox, and unchecked meant
 * *both* topologies: a circular candidate could still be chosen, so the label
 * lied about what the run would offer. This is a two-option choice instead.
 * The value comes from the orchestrator as a prop; nothing here infers it from
 * a checkbox or from the science answer. The orchestrator also owns candidate
 * filtering and stale-design invalidation, so the descriptions and the
 * redesign hint name the contract without pretending to enforce it.
 */
import { type JSX } from "react";

import { WizardNotice } from "../wizard/WizardNotice";

export type ProductTopology = "circular" | "linear";

interface ProductTopologyOption {
  readonly value: ProductTopology;
  readonly label: string;
  readonly description: string;
}

const PRODUCT_TOPOLOGY_OPTIONS: readonly ProductTopologyOption[] = [
  {
    value: "circular",
    label: "Circular",
    description:
      "Every part joins into one circle. The last reverse primer carries the closing homology tail.",
  },
  {
    value: "linear",
    label: "Linear",
    description:
      "The parts stay in one line with two free ends. Only linear candidates are offered, and the terminal reverse primer carries no closing tail.",
  },
];

/** One sentence naming what the chosen topology promises. */
function productTopologySentence(topology: ProductTopology): string {
  return topology === "circular"
    ? "Circular product: one closing junction and a closing homology tail on the last reverse primer."
    : "Linear product: the parts are ordered end to end, with two free ends and no closing homology tail.";
}

interface ProductTopologyChoiceProps {
  /** The orchestrator's declared topology; never inferred here. */
  readonly productTopology: ProductTopology;
  readonly onProductTopologyChange: (topology: ProductTopology) => void;
  /**
   * The orchestrator's explanation after a topology change cleared designs.
   * Null before any change, so the usual case stays quiet.
   */
  readonly redesignNotice?: string | null;
  /** Prefix for the fieldset, radios and notices; default `assembly`. */
  readonly testIdPrefix?: string;
  /**
   * Render as one compact closing-junction intent control for a design step.
   * The full cards remain the default for the shipped standalone component.
   */
  readonly compact?: boolean;
  /** The remedy focus hook for the selectable alternative topology. */
  readonly remedyFocus?: string | undefined;
}

/** The short labels the compact design-step control uses. */
const COMPACT_INTENT_LABELS: Readonly<Record<ProductTopology, string>> = {
  circular: "Close the last junction",
  linear: "Keep two free ends",
};

export function ProductTopologyChoice({
  productTopology,
  onProductTopologyChange,
  redesignNotice = null,
  testIdPrefix = "assembly",
  compact = false,
  remedyFocus,
}: ProductTopologyChoiceProps): JSX.Element {
  if (compact) {
    return (
      <fieldset
        className="assembly-topology assembly-topology--compact"
        data-testid={`${testIdPrefix}-topology`}
        data-topology={productTopology}
      >
        <legend>Closing-junction intent</legend>
        <div className="assembly-topology__options">
          {(["circular", "linear"] as const).map((value) => {
            const checked = productTopology === value;
            return (
              <label
                className="assembly-topology__option"
                key={value}
                title={productTopologySentence(value)}
                data-testid={`${testIdPrefix}-topology-${value}`}
                data-checked={checked}
              >
                <input
                  type="radio"
                  name={`${testIdPrefix}-product-topology`}
                  value={value}
                  checked={checked}
                  onChange={() => {
                    onProductTopologyChange(value);
                  }}
                  {...(remedyFocus === undefined || checked
                    ? {}
                    : { "data-remedy-focus": remedyFocus })}
                />
                <span className="assembly-topology__label">{COMPACT_INTENT_LABELS[value]}</span>
              </label>
            );
          })}
        </div>
        <p
          className="visually-hidden"
          data-testid={`${testIdPrefix}-topology-summary`}
          role="status"
        >
          {productTopologySentence(productTopology)}
        </p>
        {redesignNotice === null ? null : (
          <WizardNotice kind="notice" testId={`${testIdPrefix}-topology-change-notice`}>
            {redesignNotice}
          </WizardNotice>
        )}
      </fieldset>
    );
  }
  return (
    <fieldset
      className="assembly-topology"
      data-testid={`${testIdPrefix}-topology`}
      data-topology={productTopology}
    >
      <legend>Product topology</legend>
      <div className="assembly-topology__options">
        {PRODUCT_TOPOLOGY_OPTIONS.map((option) => {
          const id = `${testIdPrefix}-topology-${option.value}`;
          const descriptionId = `${id}-description`;
          const checked = productTopology === option.value;
          return (
            <label
              className="assembly-topology__option"
              data-testid={id}
              data-checked={checked}
              key={option.value}
            >
              <input
                type="radio"
                name={`${testIdPrefix}-product-topology`}
                value={option.value}
                checked={checked}
                aria-describedby={descriptionId}
                onChange={() => {
                  onProductTopologyChange(option.value);
                }}
                {...(remedyFocus === undefined || checked
                  ? {}
                  : { "data-remedy-focus": remedyFocus })}
              />
              <span className="assembly-topology__label">{option.label}</span>
              <span className="assembly-topology__description" id={descriptionId}>
                {option.description}
              </span>
            </label>
          );
        })}
      </div>
      <p
        className="modal__hint assembly-topology__summary"
        data-testid={`${testIdPrefix}-topology-summary`}
        role="status"
      >
        {productTopologySentence(productTopology)}
      </p>
      <p
        className="modal__hint assembly-topology__change-hint"
        data-testid={`${testIdPrefix}-topology-change-hint`}
      >
        Changing the topology invalidates the topology-dependent primer pairs and clears the
        published answer; redesign the pairs before assembling. The wizard offers only candidates of
        the chosen topology, so a Circular candidate is never presented as a Linear product.
      </p>
      {redesignNotice === null ? null : (
        <WizardNotice kind="notice" testId={`${testIdPrefix}-topology-change-notice`}>
          {redesignNotice}
        </WizardNotice>
      )}
    </fieldset>
  );
}
