import { useState, type JSX } from "react";
import { moleculeDocumentFromDraft, validateMoleculeDocument } from "@slapgene/core";

import type { CreateDocumentPayload, DocumentCreateResponse } from "../../../shared/ipc";
import { NEW_DOCUMENT_FORMATS } from "../../../shared/document-creation";
import { useDialogFocus } from "../dialog-focus";

type CreatableMolecule = "dna" | "rna";

interface NewDocumentDialogProps {
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onCreate: (payload: CreateDocumentPayload) => Promise<DocumentCreateResponse | null>;
}

/** Whitespace is formatting, not sequence: drop it and read lower case as upper. */
function normaliseSequence(text: string): string {
  return text.replace(/\s+/gu, "").toUpperCase();
}

function defaultName(molecule: CreatableMolecule): string {
  return molecule === "dna" ? "Untitled DNA" : "Untitled RNA";
}

/**
 * Validate the draft through core, which is the only schema authority. The
 * draft is assembled with the same `moleculeDocumentFromDraft` the main process
 * uses, so the dialog cannot accept something the create channel would refuse,
 * and every message below is a core diagnostic rather than a second rule set.
 */
function draftRefusal(
  name: string,
  molecule: CreatableMolecule,
  topology: "linear" | "circular",
  residues: string,
): string | null {
  const document = moleculeDocumentFromDraft({
    documentId: "draft",
    name,
    molecule,
    topology,
    residues,
  });
  const diagnostics = validateMoleculeDocument(document);
  const error = diagnostics.find((entry) => entry.severity === "error");
  return error === undefined ? null : `${error.code}: ${error.message}`;
}

/**
 * New DNA or RNA file.
 *
 * Protein files are out of scope for this slice and are not offered here: the
 * allow-list is exactly the two molecules the shipped writers can persist.
 */
export function NewDocumentDialog({
  busy,
  onClose,
  onCreate,
}: NewDocumentDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [molecule, setMolecule] = useState<CreatableMolecule>("dna");
  const [name, setName] = useState(defaultName("dna"));
  const [topology, setTopology] = useState<"linear" | "circular">("circular");
  const [sequence, setSequence] = useState("");
  const [refusal, setRefusal] = useState<string | null>(null);

  const residues = normaliseSequence(sequence);
  const invalid = draftRefusal(name, molecule, topology, residues);
  const formatId = NEW_DOCUMENT_FORMATS[molecule];

  const submit = async (): Promise<void> => {
    setRefusal(null);
    const response = await onCreate({
      name,
      molecule,
      topology,
      residues,
    });
    if (response === null || !response.ok) {
      setRefusal(
        response === null
          ? "The document service did not respond"
          : `${response.code}: ${response.message}`,
      );
      return;
    }
    onClose();
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal modal--wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-document-title"
        data-testid="new-document-dialog"
      >
        <header className="modal__header">
          <h2 id="new-document-title">New DNA or RNA File</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          <div className="modal__row">
            <label className="modal__field">
              <span>Name</span>
              <input
                value={name}
                spellCheck={false}
                onChange={(event) => {
                  setName(event.target.value);
                }}
                data-testid="new-document-name"
              />
            </label>
            <label className="modal__field">
              <span>Molecule</span>
              <select
                value={molecule}
                onChange={(event) => {
                  const next = event.target.value === "rna" ? "rna" : "dna";
                  setMolecule(next);
                  if (name === defaultName("dna") || name === defaultName("rna")) {
                    setName(defaultName(next));
                  }
                }}
                data-testid="new-document-molecule"
              >
                <option value="dna">DNA</option>
                <option value="rna">RNA</option>
              </select>
            </label>
            <label className="modal__field">
              <span>Topology</span>
              <select
                value={topology}
                onChange={(event) => {
                  setTopology(event.target.value === "linear" ? "linear" : "circular");
                }}
                data-testid="new-document-topology"
              >
                <option value="linear">Linear</option>
                <option value="circular">Circular</option>
              </select>
            </label>
          </div>

          <label className="modal__field">
            <span>Sequence</span>
            <textarea
              rows={8}
              className="new-document__sequence"
              spellCheck={false}
              value={sequence}
              aria-describedby="new-document-hint"
              aria-invalid={invalid !== null}
              aria-errormessage={invalid !== null ? "new-document-error" : undefined}
              onChange={(event) => {
                setSequence(event.target.value);
              }}
              data-testid="new-document-sequence"
            />
          </label>
          <p className="modal__hint" id="new-document-hint" data-testid="new-document-hint">
            Paste or type the sequence. Whitespace is removed and lower-case letters are read as
            upper case. The residue alphabet is the {molecule.toUpperCase()} IUPAC alphabet, so a
            symbol outside it is named by index. Save uses {formatId} until Save As chooses another
            format. An empty document is allowed only as a linear molecule. Protein files are not
            part of this slice.
          </p>

          <p className="modal__hint" aria-live="polite" data-testid="new-document-summary">
            {residues.length === 0
              ? "No residues entered"
              : `${residues.length.toLocaleString("en-US")} residue${residues.length === 1 ? "" : "s"}, ${molecule.toUpperCase()}, ${topology}`}
          </p>

          {invalid !== null && (
            <p
              className="modal__error"
              role="alert"
              id="new-document-error"
              data-testid="new-document-error"
            >
              {invalid}
            </p>
          )}
          {refusal !== null && (
            <p className="modal__error" role="alert" data-testid="new-document-refusal">
              {refusal}
            </p>
          )}
        </div>
        <div className="modal__footer">
          <button type="button" className="link-button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={busy || invalid !== null}
            onClick={() => {
              void submit();
            }}
            data-testid="new-document-create"
          >
            Create
          </button>
        </div>
      </section>
    </div>
  );
}
