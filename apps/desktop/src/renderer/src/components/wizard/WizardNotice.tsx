/**
 * The three render shapes a cloning wizard uses for its own messages: a facts
 * line, an alert with a named code, and a status notice with a named code.
 *
 * The content is always the caller's: which message, in which shape, and under
 * which test id is a mode decision. The component contributes the class, the
 * role and the code span, nothing else.
 *
 * `codeTestId` and `codeClassName` are explicit rather than derived because the
 * current markup is not uniform and both are asserted or visible: `-code` sits
 * after the suffix on `assembly-row-error-code-<i>` but before it on
 * `assembly-primer-edit-error-code-<id>`, and some code spans carry
 * `assembly-code` while others carry no class at all.
 */
import type { JSX, ReactNode } from "react";

export interface WizardNoticeProps {
  readonly kind: "facts" | "alert" | "notice";
  readonly testId: string;
  /** Test id of the code span; required with `code`. */
  readonly codeTestId?: string;
  readonly code?: string;
  /** Class for the code span; omitted where today's span has none. */
  readonly codeClassName?: string;
  readonly children: ReactNode;
  /** Overrides the shape's default role. */
  readonly role?: "status" | "alert";
}

const SHAPES = {
  facts: { className: "assembly-wizard__facts", role: undefined },
  alert: { className: "modal__error", role: "alert" },
  notice: { className: "modal__hint", role: "status" },
} as const;

export function WizardNotice({
  kind,
  testId,
  codeTestId,
  code,
  codeClassName,
  children,
  role,
}: WizardNoticeProps): JSX.Element {
  const shape = SHAPES[kind];
  const resolvedRole = role ?? shape.role;
  return (
    <p
      className={shape.className}
      data-testid={testId}
      {...(resolvedRole === undefined ? {} : { role: resolvedRole })}
    >
      {code === undefined || codeTestId === undefined ? (
        children
      ) : (
        <>
          <span className={codeClassName} data-testid={codeTestId}>
            {code}
          </span>
          : {children}
        </>
      )}
    </p>
  );
}
