/**
 * The primer dialog's one compact refusal: the sentence once, with the raw
 * code behind an optional Details disclosure.
 */
import type { JSX } from "react";

import type { NamedError } from "./assembly-helpers";

export function PrimerRefusal({ error }: { readonly error: NamedError }): JSX.Element {
  return (
    <div className="modal__error" role="alert" data-testid="assembly-primer-error">
      <span>{error.message}</span>
      <details className="assembly-primer__diagnostic" data-testid="assembly-primer-error-detail">
        <summary>Diagnostic detail</summary>
        <code className="assembly-code" data-testid="assembly-primer-error-code">
          {error.code}
        </code>
      </details>
    </div>
  );
}
