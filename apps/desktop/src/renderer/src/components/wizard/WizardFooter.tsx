/**
 * The wizard's footer: the product name, the optional PCR-document checkbox,
 * the named reason Assemble is blocked, Cancel, and Assemble.
 *
 * The plan computes its own answer (`AUTO_RUN_DELAY_MS` in the actions), so the
 * normal path has no separate Run step. The legacy run props stay on the
 * interface because the container still passes them; nothing is rendered for
 * them, so a retry cannot publish a second answer over the current plan.
 *
 * It renders the answer `assembleRefusal` already gave and starts nothing: the
 * gate (`assembly-workspace-model.ts`) stays with its unit tests, and the
 * create channel stays with the caller. The shell owns the `modal__footer`
 * wrapper and the header Close button, so this component renders only the
 * footer's contents.
 *
 * CU11: the contract's footer Cancel is a visible, keyboard-accessible control
 * that invokes the host's existing close handler (`onCancel`) and nothing else.
 * It is never a second create path — it carries no primary-action marker and
 * stays distinct from the Assemble button — so leaving through it mutates no
 * document and leaves the header dismissal and focus restoration untouched.
 */
import type { JSX } from "react";

import "../assembly/gx-product-ux.css";

/** The optional "save each PCR product" control, when the plan offers one. */
export interface WizardFooterPcrOption {
  /** True when at least one PCR row's amplicon can be written. */
  readonly enabled: boolean;
  /** Why the box is unavailable; null only while the plan has no answer yet. */
  readonly reason: string | null;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}

/** Internal: the component infers its own props; no production caller imports the type. */
interface WizardFooterProps {
  readonly diagnosticInReadiness?: boolean;
  readonly productName: string;
  readonly onProductNameChange: (value: string) => void;
  /** The named refusal; null means Assemble is allowed. */
  readonly blocked: { readonly code: string; readonly message: string } | null;
  readonly createDisabled: boolean;
  readonly onCreate: () => void;
  /** Primary action label; defaults to the assembly wizard's `Assemble`. */
  readonly createLabel?: string;
  /**
   * The footer Cancel action. The host wires this to its existing close
   * handler, the same one the header Close uses; it is never a create path.
   * Omitted only where a flow offers no way to leave, so the control is not a
   * dead button.
   */
  readonly onCancel?: (() => void) | undefined;
  /** The opt-in PCR product documents; omitted when the flow has none. */
  readonly pcrOption?: WizardFooterPcrOption | undefined;
  /** Prefix for the field and button ids; defaults to `assembly`. */
  readonly testIdPrefix?: string;
  /**
   * The exact intermediate documents a create will write. Supplied by the
   * coordinator from its own create projection; an empty list renders nothing.
   */
  readonly outputFiles?: readonly string[] | undefined;
  /** Optional keep-open action for the host, never a second create path. */
  readonly keepOpen?:
    | { readonly checked: boolean; readonly onChange: (checked: boolean) => void }
    | undefined;
}

/**
 * The shared labelled checkbox and, when unavailable, the reason it is
 * disabled. Exported so the Product inspector and footer render the same
 * control once per tab without duplicating its markup or semantics.
 */
export function PcrDocumentsChoice({
  option,
  testIdPrefix,
}: {
  readonly option: WizardFooterPcrOption;
  readonly testIdPrefix: string;
}): JSX.Element {
  const reason = option.enabled ? null : option.reason;
  return (
    <>
      <label className="assembly-toggle">
        <input
          type="checkbox"
          checked={option.enabled && option.checked}
          disabled={!option.enabled}
          onChange={(event) => {
            option.onChange(event.target.checked);
          }}
          aria-describedby={reason === null ? undefined : `${testIdPrefix}-pcr-documents-reason`}
          data-testid={`${testIdPrefix}-save-pcr-documents`}
        />
        <span>Also save each PCR product</span>
      </label>
      {reason !== null && (
        <p
          className="modal__hint"
          id={`${testIdPrefix}-pcr-documents-reason`}
          role="status"
          data-testid={`${testIdPrefix}-pcr-documents-reason`}
        >
          {reason}
        </p>
      )}
    </>
  );
}

function createActionTitle(blocked: WizardFooterProps["blocked"], createLabel: string): string {
  return blocked === null
    ? "Create the product document"
    : `${createLabel} is blocked; see the readiness status`;
}

export function WizardFooter({
  productName,
  onProductNameChange,
  blocked,
  diagnosticInReadiness,
  createDisabled,
  onCreate,
  createLabel = "Assemble",
  onCancel,
  pcrOption,
  testIdPrefix = "assembly",
  outputFiles,
  keepOpen,
}: WizardFooterProps): JSX.Element {
  return (
    <>
      <label className="modal__field assembly-footer__name">
        <span>Product name</span>
        {/* The field grows into the footer's spare width, but a long name can
            still outlive it; the title exposes the whole value on hover so the
            truncated text is never the only way to read it. The value and the
            default name are untouched. */}
        <input
          value={productName}
          spellCheck={false}
          title={productName}
          onChange={(event) => {
            onProductNameChange(event.target.value);
          }}
          data-testid={`${testIdPrefix}-product-name`}
        />
      </label>
      {pcrOption !== undefined && (
        <PcrDocumentsChoice option={pcrOption} testIdPrefix={testIdPrefix} />
      )}
      {outputFiles !== undefined && outputFiles.length > 0 && (
        <ul className="assembly-footer__outputs" data-testid={`${testIdPrefix}-output-files`}>
          {outputFiles.map((file, index) => (
            <li
              key={`${file}-${String(index)}`}
              data-testid={`${testIdPrefix}-output-file-${String(index)}`}
            >
              {file}
            </li>
          ))}
        </ul>
      )}
      {keepOpen !== undefined && (
        <label className="assembly-toggle">
          <input
            type="checkbox"
            checked={keepOpen.checked}
            onChange={(event) => {
              keepOpen.onChange(event.target.checked);
            }}
            data-testid={`${testIdPrefix}-keep-open`}
          />
          <span>Keep the dialog open after creating</span>
        </label>
      )}
      {blocked !== null && !diagnosticInReadiness && (
        <div className="assembly-footer__reason" data-testid={`${testIdPrefix}-assemble-reason`}>
          {/* CU11: the readiness quadrant is the one status authority and
              already names the blocker and its remedy. The footer carries no
              second status node and no permanent "see above" prose; it keeps
              only the developer code, available on demand for copy/paste
              debugging, and lets the action row wrap instead of clipping. */}
          <details className="assembly-footer__diagnostic">
            <summary>Diagnostic detail</summary>
            <code className="assembly-code" data-testid={`${testIdPrefix}-assemble-reason-code`}>
              {blocked.code}
            </code>
          </details>
        </div>
      )}
      {onCancel !== undefined && (
        <button
          type="button"
          className="secondary-button"
          onClick={onCancel}
          data-testid={`${testIdPrefix}-cancel`}
        >
          Cancel
        </button>
      )}
      <button
        type="button"
        className="primary-button"
        disabled={createDisabled}
        title={createActionTitle(blocked, createLabel)}
        onClick={onCreate}
        data-testid={`${testIdPrefix}-product-create`}
        data-gx-primary-action=""
      >
        {createLabel}
      </button>
    </>
  );
}
