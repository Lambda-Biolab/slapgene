/**
 * Source selection and explicit prepared-end declaration panel.
 *
 * The panel offers opened DNA documents and a source port, then explicit left
 * and right end pickers per substrate. It never reads terminal residues and
 * applies a mode preset only when the user activates that preset button.
 */
import type { JSX } from "react";
import type { MoleculeDocument } from "@slapgene/core";
import type { DnaEndKind } from "@slapgene/science";

import type { RecentEntry } from "../../../../shared/ipc";
import {
  declarationRefusal,
  formatDnaEnd,
  sourceRefusal,
  validateDnaEnd,
  type DeclarationRefusal,
  type DeclaredEnds,
  type DeclaredSource,
  type EndPreset,
  type PhysicalCloningRole,
} from "../../prepared-end-declaration";
import { DocumentSourceSelect } from "../wizard/source-controls";
import { SourcePorts, type SourceDropRefusalCode } from "../wizard/SourcePorts";
import { WizardNotice } from "../wizard/WizardNotice";

export interface EndDraft {
  readonly leftKind: "" | DnaEndKind;
  readonly leftSequence: string;
  readonly rightKind: "" | DnaEndKind;
  readonly rightSequence: string;
}

export const EMPTY_END_DRAFT: EndDraft = Object.freeze({
  leftKind: "",
  leftSequence: "",
  rightKind: "",
  rightSequence: "",
});

export function endsToDraft(ends: DeclaredEnds): EndDraft {
  return {
    leftKind: ends.leftEnd.kind,
    leftSequence: ends.leftEnd.sequence,
    rightKind: ends.rightEnd.kind,
    rightSequence: ends.rightEnd.sequence,
  };
}

function draftEnd(kind: "" | DnaEndKind, sequence: string): unknown {
  if (kind === "") return null;
  return { kind, sequence: kind === "blunt" ? "" : sequence };
}

function draftValidation(draft: EndDraft):
  | {
      readonly ok: true;
      readonly ends: DeclaredEnds;
    }
  | { readonly ok: false; readonly message: string } {
  const left = validateDnaEnd(draftEnd(draft.leftKind, draft.leftSequence), "left end");
  if (!left.ok) return { ok: false, message: left.message };
  const right = validateDnaEnd(draftEnd(draft.rightKind, draft.rightSequence), "right end");
  if (!right.ok) return { ok: false, message: right.message };
  return { ok: true, ends: { leftEnd: left.end, rightEnd: right.end } };
}

function EndPickerSide({
  role,
  side,
  kind,
  sequence,
  disabled,
  onChange,
}: {
  readonly role: PhysicalCloningRole;
  readonly side: "left" | "right";
  readonly kind: "" | DnaEndKind;
  readonly sequence: string;
  readonly disabled: boolean;
  readonly onChange: (patch: Partial<EndDraft>) => void;
}): JSX.Element {
  const testBase = `physical-cloning-${role}-${side}-end`;
  const changeKind = (nextKind: "" | DnaEndKind): void => {
    const nextSequence = nextKind === "blunt" || nextKind === "" ? "" : sequence;
    if (side === "left") onChange({ leftKind: nextKind, leftSequence: nextSequence });
    else onChange({ rightKind: nextKind, rightSequence: nextSequence });
  };
  const changeSequence = (nextSequence: string): void => {
    if (side === "left") onChange({ leftSequence: nextSequence });
    else onChange({ rightSequence: nextSequence });
  };
  return (
    <div className="cloning-section" data-testid={`${testBase}-fields`}>
      <label className="modal__field">
        <span>{side === "left" ? "Left end" : "Right end"}</span>
        <select
          value={kind}
          disabled={disabled}
          data-testid={`${testBase}-kind`}
          onChange={(event) => {
            changeKind(event.target.value as "" | DnaEndKind);
          }}
        >
          <option value="">Choose end…</option>
          <option value="5'">5&apos; overhang</option>
          <option value="3'">3&apos; overhang</option>
          <option value="blunt">Blunt</option>
        </select>
      </label>
      <label className="modal__field">
        <span>Overhang sequence</span>
        <input
          value={kind === "blunt" ? "" : sequence}
          disabled={disabled || kind === "blunt" || kind === ""}
          spellCheck={false}
          autoComplete="off"
          placeholder={kind === "blunt" ? "blunt" : "ACGT"}
          data-testid={`${testBase}-sequence`}
          onChange={(event) => {
            changeSequence(event.target.value.toUpperCase());
          }}
        />
      </label>
    </div>
  );
}

interface PhysicalCloningSourcePanelProps {
  readonly role: PhysicalCloningRole;
  readonly documents: readonly MoleculeDocument[];
  readonly documentId: string;
  readonly document: MoleculeDocument | null;
  readonly declaration: DeclaredSource | null;
  readonly draft: EndDraft;
  readonly preset: EndPreset;
  readonly busy: boolean;
  readonly recent: readonly RecentEntry[];
  readonly sourceListOpen: boolean;
  readonly sourceNotice: string | null;
  readonly onPickDocument: (documentId: string) => void;
  readonly onDraftChange: (next: EndDraft) => void;
  readonly onDeclareEnds: (ends: DeclaredEnds) => void;
  readonly onApplyPreset: () => void;
  readonly onToggleSourceList: () => void;
  readonly onBrowse: () => void;
  readonly onChooseRecent: (recentId: string) => void;
  readonly onDropFile: (file: File) => void;
  readonly onDropRefusal: (code: SourceDropRefusalCode) => void;
}

function staleIssueFor(
  role: PhysicalCloningRole,
  document: MoleculeDocument | null,
  declaration: DeclaredSource | null,
): DeclarationRefusal | null {
  if (declaration === null) return null;
  if (document === null) {
    return {
      ok: false,
      code: "physical-cloning.source.closed",
      message: `The ${role} source "${declaration.documentName}" is no longer open.`,
    };
  }
  return declarationRefusal(declaration, document);
}

function draftStatusText(
  draft: EndDraft,
  validation: ReturnType<typeof draftValidation>,
): string | null {
  if (validation.ok) return null;
  if (draft.leftKind === "" || draft.rightKind === "") {
    return "Choose both end kinds and each overhang sequence to declare the ends.";
  }
  return validation.message;
}

function declaredStatusText(
  declaration: DeclaredSource | null,
  declaredCurrent: boolean,
  staleIssue: DeclarationRefusal | null,
): string {
  if (declaration === null) {
    return "Ends not declared yet; choose them explicitly or apply the preset.";
  }
  if (declaredCurrent) {
    return `Declared ends: ${formatDnaEnd(declaration.leftEnd)} → ${formatDnaEnd(
      declaration.rightEnd,
    )} (revision ${String(declaration.revision)})`;
  }
  return `Declared ends are not current: ${
    staleIssue === null ? "declare them again" : staleIssue.message
  }`;
}

function SourceNotices({
  role,
  document,
  sourceNotice,
  sourceIssue,
}: {
  readonly role: PhysicalCloningRole;
  readonly document: MoleculeDocument | null;
  readonly sourceNotice: string | null;
  readonly sourceIssue: DeclarationRefusal | null;
}): JSX.Element {
  if (sourceNotice !== null) {
    return (
      <WizardNotice kind="notice" testId={`physical-cloning-${role}-source-notice`}>
        {sourceNotice}
      </WizardNotice>
    );
  }
  if (document === null) {
    return (
      <WizardNotice kind="notice" testId={`physical-cloning-${role}-source-empty`}>
        Choose an opened linear DNA document as the {role}. The wizard never invents a sequence or
        reads a terminal base as an end.
      </WizardNotice>
    );
  }
  if (sourceIssue !== null) {
    return (
      <WizardNotice
        kind="alert"
        testId={`physical-cloning-${role}-source-refusal`}
        code={sourceIssue.code}
        codeTestId={`physical-cloning-${role}-source-refusal-code`}
      >
        {sourceIssue.message}
      </WizardNotice>
    );
  }
  return <></>;
}

function EndDeclarationSection({
  role,
  draft,
  preset,
  busy,
  declaration,
  declaredCurrent,
  staleIssue,
  validation,
  onDraftChange,
  onDeclareEnds,
  onApplyPreset,
}: {
  readonly role: PhysicalCloningRole;
  readonly draft: EndDraft;
  readonly preset: EndPreset;
  readonly busy: boolean;
  readonly declaration: DeclaredSource | null;
  readonly declaredCurrent: boolean;
  readonly staleIssue: DeclarationRefusal | null;
  readonly validation: ReturnType<typeof draftValidation>;
  readonly onDraftChange: (patch: Partial<EndDraft>) => void;
  readonly onDeclareEnds: (ends: DeclaredEnds) => void;
  readonly onApplyPreset: () => void;
}): JSX.Element {
  const draftProblem = draftStatusText(draft, validation);
  return (
    <section className="cloning-section" aria-label={`${role} declared ends`}>
      <h3 className="cloning-cell__title">Declared ends</h3>
      <div className="cloning-vector-sites">
        <EndPickerSide
          role={role}
          side="left"
          kind={draft.leftKind}
          sequence={draft.leftSequence}
          disabled={busy}
          onChange={onDraftChange}
        />
        <EndPickerSide
          role={role}
          side="right"
          kind={draft.rightKind}
          sequence={draft.rightSequence}
          disabled={busy}
          onChange={onDraftChange}
        />
      </div>
      <button
        type="button"
        className="secondary-button"
        disabled={busy || !validation.ok}
        onClick={() => {
          if (validation.ok) onDeclareEnds(validation.ends);
        }}
        data-testid={`physical-cloning-${role}-declare`}
      >
        Declare {role} ends
      </button>
      {draftProblem === null ? null : (
        <p
          className="modal__hint"
          role="status"
          data-testid={`physical-cloning-${role}-draft-status`}
        >
          {draftProblem}
        </p>
      )}
      <button
        type="button"
        className="link-button"
        disabled={busy}
        onClick={onApplyPreset}
        data-testid={`physical-cloning-${role}-preset`}
        title={preset.label}
      >
        {preset.label}
      </button>
      <p
        className="modal__hint"
        data-testid={`physical-cloning-${role}-declared-status`}
        role="status"
      >
        {declaredStatusText(declaration, declaredCurrent, staleIssue)}
      </p>
      {staleIssue === null ? null : (
        <WizardNotice
          kind="alert"
          testId={`physical-cloning-${role}-stale`}
          code={staleIssue.code}
          codeTestId={`physical-cloning-${role}-stale-code`}
        >
          {staleIssue.message}
        </WizardNotice>
      )}
    </section>
  );
}

export function PhysicalCloningSourcePanel({
  role,
  documents,
  documentId,
  document,
  declaration,
  draft,
  preset,
  busy,
  recent,
  sourceListOpen,
  sourceNotice,
  onPickDocument,
  onDraftChange,
  onDeclareEnds,
  onApplyPreset,
  onToggleSourceList,
  onBrowse,
  onChooseRecent,
  onDropFile,
  onDropRefusal,
}: PhysicalCloningSourcePanelProps): JSX.Element {
  const roleLabel = role === "vector" ? "Vector" : "Insert";
  const sourceIssue = document === null ? null : sourceRefusal(document, role);
  const usable = document !== null && sourceIssue === null;
  const validation = draftValidation(draft);
  const staleIssue = staleIssueFor(role, document, declaration);
  const declaredCurrent =
    declaration !== null && staleIssue === null && usable && declaration.documentId === documentId;
  const updateDraft = (patch: Partial<EndDraft>): void => {
    onDraftChange({ ...draft, ...patch });
  };
  return (
    <div className="cloning-config" data-testid={`physical-cloning-${role}-panel`}>
      <DocumentSourceSelect
        label={`${roleLabel} source`}
        testId={`physical-cloning-${role}-source`}
        value={documentId}
        documents={documents}
        offerOrder={documents}
        onPick={onPickDocument}
      />
      <SourcePorts
        scope={`physical-cloning-${role}`}
        recent={recent}
        onBrowse={onBrowse}
        onChooseRecent={onChooseRecent}
        onDropFile={onDropFile}
        onDropRefusal={onDropRefusal}
        busy={busy}
        open={sourceListOpen}
        onToggleOpen={onToggleSourceList}
      />
      <SourceNotices
        role={role}
        document={document}
        sourceNotice={sourceNotice}
        sourceIssue={sourceIssue}
      />
      {document === null || !usable ? null : (
        <>
          <p className="modal__hint" data-testid={`physical-cloning-${role}-document`}>
            {document.name} · {document.residues.length.toLocaleString("en-US")} bp ·{" "}
            {document.topology} {document.molecule.toUpperCase()} · revision{" "}
            {String(document.revision)}
          </p>
          <EndDeclarationSection
            role={role}
            draft={draft}
            preset={preset}
            busy={busy}
            declaration={declaration}
            declaredCurrent={declaredCurrent}
            staleIssue={staleIssue}
            validation={validation}
            onDraftChange={updateDraft}
            onDeclareEnds={onDeclareEnds}
            onApplyPreset={onApplyPreset}
          />
        </>
      )}
    </div>
  );
}
