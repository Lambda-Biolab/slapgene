import { useMemo, useState, type JSX } from "react";
import {
  EMPTY_DOCUMENT_PROPERTIES,
  documentPropertiesFromMetadata,
  parseDocumentProperties,
  type DocumentProperties,
  type DocumentReference,
  type MoleculeDocument,
} from "@slapgene/core";
import type { DocumentSummary, SetDocumentPropertiesResult } from "../document-store";

interface DocumentPropertiesFormProps {
  readonly document: DocumentSummary;
  readonly documentModel: MoleculeDocument;
  readonly onSetProperties: (
    properties: DocumentProperties,
    name?: string,
  ) => SetDocumentPropertiesResult;
}

interface PropertiesDraft {
  readonly name: string;
  readonly properties: DocumentProperties;
}

/**
 * The SnapGene Sequence Class values, with the wording SnapGene shows. Only the
 * code is written to the format, so the datalist keeps the value short and the
 * option text explains it.
 */
const SEQUENCE_CLASSES = [
  { code: "UNA", label: "UNA - unannotated" },
  { code: "PLN", label: "PLN - plant, fungal, and algal" },
  { code: "PHG", label: "PHG - bacteriophage" },
  { code: "VRL", label: "VRL - viral" },
  { code: "BCT", label: "BCT - bacterial" },
  { code: "MAM", label: "MAM - mammalian" },
  { code: "SYN", label: "SYN - synthetic" },
] as const;

/** Formats whose writer keeps `document.metadata.properties`. */
const PROPERTY_FORMATS: ReadonlySet<string> = new Set(["snapgene-dna", "opengene-project"]);

const EMPTY_REFERENCE: DocumentReference = {
  title: "",
  authors: "",
  journal: "",
  pubmedId: "",
};

function seedFor(document: DocumentSummary, documentModel: MoleculeDocument): PropertiesDraft {
  return {
    name: document.name,
    properties: documentPropertiesFromMetadata(documentModel.metadata) ?? EMPTY_DOCUMENT_PROPERTIES,
  };
}

function referencesEqual(
  left: readonly DocumentReference[],
  right: readonly DocumentReference[],
): boolean {
  if (left.length !== right.length) return false;
  return left.every((reference, index) => {
    const other = right[index];
    return (
      other !== undefined &&
      reference.title === other.title &&
      reference.authors === other.authors &&
      reference.journal === other.journal &&
      reference.pubmedId === other.pubmedId
    );
  });
}

/** Scalar fields compared by key, so the list stays one line per field. */
const COMPARED_PROPERTY_KEYS = [
  "description",
  "comments",
  "author",
  "organism",
  "host",
  "strain",
  "sequenceClass",
  "accession",
  "code",
  "natural",
  "created",
  "modified",
] as const satisfies readonly (keyof DocumentProperties)[];

function propertiesEqual(left: DocumentProperties, right: DocumentProperties): boolean {
  return (
    COMPARED_PROPERTY_KEYS.every((key) => left[key] === right[key]) &&
    referencesEqual(left.references, right.references)
  );
}

function draftsEqual(left: PropertiesDraft, right: PropertiesDraft): boolean {
  return left.name === right.name && propertiesEqual(left.properties, right.properties);
}

/** The name is required and must arrive already trimmed. */
function nameIsValid(name: string): boolean {
  const trimmed = name.trim();
  return trimmed.length > 0 && trimmed === name;
}

interface PropertyFieldProps {
  readonly testId: string;
  readonly label: string;
  readonly value: string;
  readonly onChange?: (value: string) => void;
  readonly multiline?: boolean;
  readonly readOnly?: boolean;
  readonly hint?: string;
}

/**
 * One labelled value in the properties grid. The label wraps the control, so a
 * reference card can repeat the same labels without duplicate element ids.
 */
function PropertyField({
  testId,
  label,
  value,
  onChange,
  multiline = false,
  readOnly = false,
  hint,
}: PropertyFieldProps): JSX.Element {
  const change =
    onChange === undefined
      ? {}
      : {
          onChange: (event: { readonly currentTarget: { readonly value: string } }): void => {
            onChange(event.currentTarget.value);
          },
        };
  return (
    <label className="info-properties__field">
      <span className="info-properties__label">{label}</span>
      {multiline ? (
        <textarea data-testid={testId} value={value} readOnly={readOnly} rows={3} {...change} />
      ) : (
        <input type="text" data-testid={testId} value={value} readOnly={readOnly} {...change} />
      )}
      {hint !== undefined && <span className="info-properties__hint">{hint}</span>}
    </label>
  );
}

/**
 * The editable SnapGene-style document properties.
 *
 * The form holds a draft only; every committed value still lives in the
 * authority's `document.metadata.properties`. Apply submits the whole draft as
 * one `set-document-properties` command, so the revision, History node and undo
 * step are the core command's. The draft is re-seeded when the document or its
 * revision changes, never on a selection-only refresh.
 */
export function DocumentPropertiesForm({
  document,
  documentModel,
  onSetProperties,
}: DocumentPropertiesFormProps): JSX.Element {
  const seed = useMemo(() => seedFor(document, documentModel), [document, documentModel]);
  const seedKey = `${documentModel.documentId}@${String(documentModel.revision)}`;
  const [draft, setDraft] = useState<PropertiesDraft>(seed);
  const [seededKey, setSeededKey] = useState(seedKey);
  const [error, setError] = useState<string | null>(null);

  // A new document or a committed revision reseeds the draft. A selection-only
  // snapshot refresh leaves both untouched, so an in-progress edit survives it.
  if (seededKey !== seedKey) {
    setSeededKey(seedKey);
    setDraft(seed);
    setError(null);
  }

  const supported = PROPERTY_FORMATS.has(document.formatId);
  const dirty = !draftsEqual(draft, seed);
  const canApply = supported && dirty && nameIsValid(draft.name);

  const updateProperties = (patch: Partial<DocumentProperties>): void => {
    setDraft((current) => ({
      ...current,
      properties: { ...current.properties, ...patch },
    }));
    setError(null);
  };

  const updateReference = (index: number, patch: Partial<DocumentReference>): void => {
    setDraft((current) => ({
      ...current,
      properties: {
        ...current.properties,
        references: current.properties.references.map((reference, position) =>
          position === index ? { ...reference, ...patch } : reference,
        ),
      },
    }));
    setError(null);
  };

  const addReference = (): void => {
    setDraft((current) => ({
      ...current,
      properties: {
        ...current.properties,
        references: [...current.properties.references, EMPTY_REFERENCE],
      },
    }));
    setError(null);
  };

  const removeReference = (index: number): void => {
    setDraft((current) => ({
      ...current,
      properties: {
        ...current.properties,
        references: current.properties.references.filter((_, position) => position !== index),
      },
    }));
    setError(null);
  };

  const apply = (): void => {
    if (!canApply) return;
    const parsed = parseDocumentProperties(draft.properties);
    if (!parsed.ok) {
      setError(parsed.diagnostics[0]?.message ?? "The document properties are not valid");
      return;
    }
    const result = onSetProperties(parsed.value, draft.name.trim());
    setError(result.ok ? null : result.message);
  };

  const revert = (): void => {
    setDraft(seed);
    setError(null);
  };

  return (
    <form
      className="info-properties"
      aria-label="Document properties"
      onSubmit={(event) => {
        event.preventDefault();
        apply();
      }}
    >
      <h3 className="info-panel__subtitle">Document properties</h3>
      {!supported && (
        <p className="info-properties__note" data-testid="info-properties-format-note">
          This format cannot store document properties. Save as .dna or a project to keep them.
        </p>
      )}
      <fieldset className="info-properties__fields" disabled={!supported}>
        <div className="info-properties__grid">
          <PropertyField
            testId="info-properties-name"
            label="Name"
            value={draft.name}
            onChange={(value) => {
              setDraft((current) => ({ ...current, name: value }));
              setError(null);
            }}
          />
          <div className="info-properties__field info-properties__field--check">
            <label className="info-properties__check">
              <input
                type="checkbox"
                data-testid="info-properties-natural"
                checked={draft.properties.natural === true}
                onChange={(event) => {
                  updateProperties({ natural: event.currentTarget.checked });
                }}
              />
              Natural DNA
            </label>
            {draft.properties.natural === null && (
              <span className="info-properties__hint">Not recorded</span>
            )}
          </div>
          <PropertyField
            testId="info-properties-host"
            label="Laboratory Host"
            value={draft.properties.host}
            onChange={(value) => {
              updateProperties({ host: value });
            }}
          />
          <PropertyField
            testId="info-properties-strain"
            label="Strain"
            value={draft.properties.strain}
            hint="Metadata only; it does not change methylation"
            onChange={(value) => {
              updateProperties({ strain: value });
            }}
          />
          <PropertyField
            testId="info-properties-organism"
            label="Source Organism"
            value={draft.properties.organism}
            onChange={(value) => {
              updateProperties({ organism: value });
            }}
          />
          <label className="info-properties__field">
            <span className="info-properties__label">Sequence Class</span>
            <input
              type="text"
              list="info-properties-class-options"
              data-testid="info-properties-class"
              value={draft.properties.sequenceClass}
              onChange={(event) => {
                updateProperties({ sequenceClass: event.currentTarget.value });
              }}
            />
            <datalist id="info-properties-class-options">
              {SEQUENCE_CLASSES.map((entry) => (
                <option key={entry.code} value={entry.code}>
                  {entry.label}
                </option>
              ))}
            </datalist>
          </label>
          <PropertyField
            testId="info-properties-description"
            label="Description"
            value={draft.properties.description}
            multiline
            onChange={(value) => {
              updateProperties({ description: value });
            }}
          />
          <PropertyField
            testId="info-properties-author"
            label="Sequence Author"
            value={draft.properties.author}
            onChange={(value) => {
              updateProperties({ author: value });
            }}
          />
          <PropertyField
            testId="info-properties-comments"
            label="Comments"
            value={draft.properties.comments}
            multiline
            onChange={(value) => {
              updateProperties({ comments: value });
            }}
          />
          <PropertyField
            testId="info-properties-created"
            label="Created"
            value={draft.properties.created}
            readOnly
          />
          <PropertyField
            testId="info-properties-modified"
            label="Modified"
            value={draft.properties.modified}
            readOnly
          />
          <div className="info-properties__references" data-testid="info-properties-references">
            <span className="info-properties__label">References</span>
            {draft.properties.references.map((reference, index) => (
              <fieldset className="info-properties__reference" key={index}>
                <legend>Reference {index + 1}</legend>
                <PropertyField
                  testId="info-properties-reference-title"
                  label="Title"
                  value={reference.title}
                  onChange={(value) => {
                    updateReference(index, { title: value });
                  }}
                />
                <PropertyField
                  testId="info-properties-reference-authors"
                  label="Authors"
                  value={reference.authors}
                  onChange={(value) => {
                    updateReference(index, { authors: value });
                  }}
                />
                <PropertyField
                  testId="info-properties-reference-journal"
                  label="Journal"
                  value={reference.journal}
                  onChange={(value) => {
                    updateReference(index, { journal: value });
                  }}
                />
                <PropertyField
                  testId="info-properties-reference-pubmed"
                  label="PubMed ID"
                  value={reference.pubmedId}
                  onChange={(value) => {
                    updateReference(index, { pubmedId: value });
                  }}
                />
                <button
                  type="button"
                  className="link-button"
                  data-testid="info-properties-reference-remove"
                  onClick={() => {
                    removeReference(index);
                  }}
                >
                  Remove
                </button>
              </fieldset>
            ))}
            <button
              type="button"
              className="secondary-button"
              data-testid="info-properties-reference-add"
              onClick={addReference}
            >
              Add reference
            </button>
          </div>
          <PropertyField
            testId="info-properties-accession"
            label="Accession"
            value={draft.properties.accession}
            readOnly
            hint="Not stored in .dna files"
          />
          <PropertyField
            testId="info-properties-code"
            label="Code"
            value={draft.properties.code}
            readOnly
            hint="Not stored in .dna files"
          />
        </div>
      </fieldset>
      {error !== null && (
        <p className="info-properties__error" role="alert" data-testid="info-properties-error">
          {error}
        </p>
      )}
      <div className="info-properties__actions">
        <button
          type="submit"
          className="primary-button"
          data-testid="info-properties-apply"
          disabled={!canApply}
        >
          Apply
        </button>
        <button
          type="button"
          className="secondary-button"
          data-testid="info-properties-revert"
          disabled={!supported || !dirty}
          onClick={revert}
        >
          Revert
        </button>
      </div>
    </form>
  );
}
