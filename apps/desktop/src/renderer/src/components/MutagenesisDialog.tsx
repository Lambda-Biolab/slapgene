import { useEffect, useMemo, useRef, useState, type JSX } from "react";
import type { MoleculeDocument } from "@slapgene/core";
import type { MutagenesisApplyOutput } from "@slapgene/science";

import type { CreateDocumentPayload, DocumentCreateResponse } from "../../../shared/ipc";
import { useDialogFocus } from "../dialog-focus";
import { WizardNotice } from "./wizard/WizardNotice";
import { WizardShell } from "./wizard/WizardShell";
import "./sequence-tool-dialog.css";
import {
  MUTAGENESIS_AMINO_ACIDS,
  MUTAGENESIS_BASE_PRESETS,
  defaultMutagenesisName,
  evaluateMutagenesis,
  initialMutagenesisRow,
  kitLabel,
  mutagenesisPayload,
  mutagenesisScienceEngine,
  mutagenesisTemplate,
  normalizeBases,
  preferredCodon,
  previewResidues,
  sourceCodon,
  type MutagenesisEvaluation,
  type MutagenesisKit,
  type MutagenesisRow,
  type MutagenesisRowEvaluation,
} from "../mutagenesis-model";

interface MutagenesisDialogProps {
  /** The active document; the dialog never re-scopes to the product it creates. */
  readonly document: MoleculeDocument | null;
  readonly busy: boolean;
  readonly onCreate: (payload: CreateDocumentPayload) => Promise<DocumentCreateResponse | null>;
  readonly onClose: () => void;
}

const KIT_LABELS: Readonly<Record<MutagenesisKit, string>> = {
  site_directed: "Site-directed (QuikChange)",
  q5: "Q5 site-directed",
};

function RowEditor({
  index,
  row,
  template,
  errorId,
  errorField,
  onChange,
  onRemove,
  canRemove,
}: {
  readonly index: number;
  readonly row: MutagenesisRow;
  readonly template: string;
  /** The row's alert id when this row was refused, otherwise null. */
  readonly errorId: string | null;
  /** The input the refusal names, or null for a row-level refusal. */
  readonly errorField: "position" | "bases" | null;
  readonly onChange: (patch: Partial<Pick<MutagenesisRow, "position" | "bases">>) => void;
  readonly onRemove: () => void;
  readonly canRemove: boolean;
}): JSX.Element {
  const fieldDescribedBy = errorId !== null && errorField === "position" ? errorId : undefined;
  const basesDescribedBy = errorId !== null && errorField === "bases" ? errorId : undefined;
  // A diagnostic that names no single input still describes the row as a
  // whole, so the row carries the association and neither input is marked.
  const rowDescribedBy = errorId !== null && errorField === null ? errorId : undefined;
  return (
    <li
      className="mutagenesis-row"
      data-testid={`mutagenesis-row-${String(index)}`}
      aria-invalid={rowDescribedBy === undefined ? undefined : true}
      aria-describedby={rowDescribedBy}
    >
      <label className="modal__field modal__field--compact">
        <span>Position (0-based)</span>
        <input
          type="number"
          min={0}
          max={Math.max(template.length - 1, 0)}
          value={row.position}
          aria-invalid={errorField === "position" ? true : false}
          aria-describedby={fieldDescribedBy}
          onChange={(event) => {
            const next = Number(event.target.value);
            onChange({ position: Number.isFinite(next) ? Math.trunc(next) : 0 });
          }}
          data-testid={`mutagenesis-row-${String(index)}-position`}
        />
      </label>
      <span
        className="mutagenesis-row__current"
        data-testid={`mutagenesis-row-${String(index)}-current`}
      >
        {sourceCodon(template, row.position)}
      </span>
      <label className="modal__field">
        <span>New bases (three)</span>
        <input
          list="mutagenesis-base-presets"
          value={row.bases}
          spellCheck={false}
          aria-invalid={errorField === "bases" ? true : false}
          aria-describedby={basesDescribedBy}
          onChange={(event) => {
            onChange({ bases: normalizeBases(event.target.value) });
          }}
          data-testid={`mutagenesis-row-${String(index)}-bases`}
        />
      </label>
      <button
        type="button"
        className="link-button"
        disabled={!canRemove}
        onClick={onRemove}
        data-testid={`mutagenesis-row-${String(index)}-remove`}
      >
        Remove
      </button>
    </li>
  );
}

/**
 * Mutagenesis dialog: codon substitutions on the active DNA document.
 *
 * Every pair, refusal and product comes from the in-process
 * `@slapgene/science` operations: each row is designed by
 * `mutagenesis-primer-design` against the original template, and the product is
 * `mutagenesis-apply` over all valid rows. The renderer performs no splice, no
 * Tm and no GC arithmetic. A successful product becomes one new DNA document
 * through the shared product helper and the existing create channel, with the
 * source topology. Its provenance records one History event naming the source
 * and applied rows while leaving contribution null (the operation publishes no
 * spans), and the source keeps its revision, residues, annotations and History.
 */
function MutationPreview({
  evaluation,
  rows,
  template,
  mutationCount,
}: {
  readonly evaluation: MutagenesisEvaluation | null;
  readonly rows: readonly MutagenesisRow[];
  readonly template: string;
  readonly mutationCount: number;
}): JSX.Element {
  if (mutationCount === 0) {
    return (
      <p className="modal__hint" data-testid="mutagenesis-no-mutations">
        Add at least one mutation. A row with empty new bases is not a mutation row, as in the
        legacy dialog.
      </p>
    );
  }
  return (
    <ul>
      {evaluation?.rows.map((entry, index) => {
        const rowIndex = rows.findIndex((row) => row.id === entry.row.id);
        return (
          <li key={entry.row.id} data-testid={`mutagenesis-preview-row-${String(index)}`}>
            {entry.ok ? (
              <>
                <p>
                  Mut {index + 1}: {sourceCodon(template, entry.row.position)} → {entry.row.bases} @
                  {entry.row.position}
                </p>
                <p>
                  Fwd ({entry.pair.forward.length} bp, Tm=
                  {entry.pair.tmCelsius.toFixed(1)}°C, GC=
                  {entry.pair.gcPercent.toFixed(0)}%):{" "}
                  <code data-testid={`mutagenesis-preview-forward-${String(index)}`}>
                    {entry.pair.forward}
                  </code>
                </p>
                <p>
                  Rev ({entry.pair.reverse.length} bp):{" "}
                  <code data-testid={`mutagenesis-preview-reverse-${String(index)}`}>
                    {entry.pair.reverse}
                  </code>
                </p>
                {entry.pair.degenerate && (
                  <p
                    className="mutagenesis-warning"
                    data-testid={`mutagenesis-degenerate-${String(index)}`}
                  >
                    Degenerate codon: the primer contains ambiguity codes, so the Tm is the
                    template-annealed duplex value, not the primer&apos;s own.
                  </p>
                )}
              </>
            ) : (
              <p
                className="modal__error"
                role="alert"
                id={`mutagenesis-row-${String(rowIndex)}-error`}
              >
                Mut {index + 1} @{entry.row.position}: {entry.code}: {entry.message}
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function validationText(mutationCount: number, validCount: number, kit: MutagenesisKit): string {
  if (mutationCount === 0) return "Add at least one mutation.";
  return `${String(validCount)} of ${String(mutationCount)} row(s) valid (${kitLabel(kit)}).`;
}

function validationClass(mutationCount: number, validCount: number): string {
  return mutationCount > 0 && validCount === mutationCount
    ? "mutagenesis-validation mutagenesis-validation--ok"
    : "mutagenesis-validation";
}

function ValidationSummary({
  mutationCount,
  validCount,
  kit,
  invalid,
  rows,
}: {
  readonly mutationCount: number;
  readonly validCount: number;
  readonly kit: MutagenesisKit;
  readonly invalid: readonly MutagenesisRowEvaluation[];
  readonly rows: readonly MutagenesisRow[];
}): JSX.Element {
  return (
    <>
      <p
        className={validationClass(mutationCount, validCount)}
        data-testid="mutagenesis-validation"
        data-valid={String(validCount)}
        data-total={String(mutationCount)}
        role="status"
      >
        {validationText(mutationCount, validCount, kit)}
      </p>
      {invalid.length > 0 && (
        <ul className="mutagenesis-invalid" data-testid="mutagenesis-invalid">
          {invalid.map((entry) => {
            const index = rows.findIndex((row) => row.id === entry.row.id);
            return (
              <li key={entry.row.id} data-testid={`mutagenesis-invalid-${String(index)}`}>
                Row {index + 1} (position {entry.row.position}, bases{" "}
                {JSON.stringify(entry.row.bases)}): {entry.code}: {entry.message}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

function MutagenesisProduct({
  product,
  sourceTopology,
  productName,
  onProductNameChange,
  busy,
  onCreate,
  createError,
  createStatus,
}: {
  readonly product: MutagenesisApplyOutput;
  readonly sourceTopology: MoleculeDocument["topology"];
  readonly productName: string;
  readonly onProductNameChange: (value: string) => void;
  readonly busy: boolean;
  readonly onCreate: () => void;
  readonly createError: string | null;
  readonly createStatus: string | null;
}): JSX.Element {
  return (
    <div className="mutagenesis-product" data-testid="mutagenesis-result">
      <h3>New document</h3>
      <p className="modal__hint" data-testid="mutagenesis-product-summary">
        {product.length.toLocaleString("en-US")} bp · {String(product.inserted)} inserted /{" "}
        {String(product.deleted)} deleted · topology {sourceTopology}, copied from the source. The
        product is created through the same create channel as File ▸ New DNA or RNA File…: one new
        document whose History records the mutagenesis event, and the source keeps its revision,
        residues, annotations and History.
      </p>
      <p className="mutagenesis-product__length" data-testid="mutagenesis-product-length">
        {product.length.toLocaleString("en-US")} bp
      </p>
      <code className="mutagenesis-product__sequence" data-testid="mutagenesis-product-sequence">
        {previewResidues(product.residues).text}
      </code>
      <label className="modal__field">
        <span>Name</span>
        <input
          value={productName}
          spellCheck={false}
          onChange={(event) => {
            onProductNameChange(event.target.value);
          }}
          data-testid="mutagenesis-product-name"
        />
      </label>
      <div className="modal__row">
        <button
          type="button"
          className="primary-button"
          disabled={busy}
          onClick={onCreate}
          data-testid="mutagenesis-product-create"
        >
          Create document
        </button>
      </div>
      {createError !== null && (
        <WizardNotice kind="alert" testId="mutagenesis-create-error">
          {createError}
        </WizardNotice>
      )}
      {createStatus !== null && (
        <p className="mutagenesis-product__created" role="status" data-testid="mutagenesis-created">
          {createStatus}
        </p>
      )}
    </div>
  );
}

interface MutagenesisCounts {
  readonly mutationCount: number;
  readonly validCount: number;
  readonly invalid: readonly MutagenesisRowEvaluation[];
  readonly product: MutagenesisApplyOutput | null;
}

function evaluationCounts(evaluation: MutagenesisEvaluation | null): MutagenesisCounts {
  return {
    mutationCount: evaluation?.mutationCount ?? 0,
    validCount: evaluation?.validCount ?? 0,
    invalid: (evaluation?.rows ?? []).filter((entry) => !entry.ok),
    product: evaluation?.product ?? null,
  };
}

/** The row's refusal entry, when the evaluation refused this row. */
function refusedRow(
  evaluation: MutagenesisEvaluation | null,
  row: MutagenesisRow,
): MutagenesisRowEvaluation | null {
  const entry = evaluation?.rows.find((candidate) => candidate.row.id === row.id);
  if (entry === undefined) return null;
  return entry.ok ? null : entry;
}

/** The codon the quick insert writes into row 1, or null when unavailable. */
function rowOneCodon(
  rows: readonly MutagenesisRow[],
  aminoAcid: string,
): { readonly id: string; readonly codon: string } | null {
  const codon = preferredCodon(aminoAcid);
  const first = rows[0];
  if (codon.length === 0 || first === undefined) return null;
  return { id: first.id, codon };
}

function filledProductName(
  source: MoleculeDocument,
  product: MutagenesisApplyOutput,
  productName: string,
  kit: MutagenesisKit,
): string {
  const trimmed = productName.trim();
  if (trimmed.length > 0) return trimmed;
  return defaultMutagenesisName(source.name, product.length, product.inserted, kit);
}

interface CreateOutcome {
  readonly status: string | null;
  readonly error: string | null;
}

/** Create the product document; null when there is nothing to create. */
async function createMutagenesisProduct(
  source: MoleculeDocument | null,
  evaluation: MutagenesisEvaluation | null,
  productName: string,
  kit: MutagenesisKit,
  onCreate: MutagenesisDialogProps["onCreate"],
): Promise<CreateOutcome | null> {
  if (evaluation?.product == null || source === null) return null;
  const mutations = evaluation.rows.map((entry) => ({
    position: entry.row.position,
    bases: entry.row.bases,
  }));
  const payload = mutagenesisPayload(
    source,
    filledProductName(source, evaluation.product, productName, kit),
    mutations,
    kit,
    evaluation.product,
  );
  const response = await onCreate(payload);
  if (response === null || !response.ok) {
    return {
      status: null,
      error:
        response === null
          ? "The document service did not respond"
          : `${response.code}: ${response.message}`,
    };
  }
  return {
    status: `Created ${payload.name} as a new ${payload.topology} DNA document with ${evaluation.product.length.toLocaleString("en-US")} bp. History records one site-directed mutagenesis event naming the source, mutation rows and kit. The source document is unchanged.`,
    error: null,
  };
}

export function MutagenesisDialog({
  document,
  busy,
  onCreate,
  onClose,
}: MutagenesisDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  // Creating a product activates the new document behind the dialog, so the
  // template is captured here and cannot silently re-scope to the product.
  const [source] = useState<MoleculeDocument | null>(document);
  const template = source?.residues ?? "";
  const [rows, setRows] = useState<readonly MutagenesisRow[]>(() => [
    initialMutagenesisRow(template),
  ]);
  const [kit, setKit] = useState<MutagenesisKit>("site_directed");
  const [aminoAcid, setAminoAcid] = useState("A");
  const [evaluation, setEvaluation] = useState<MutagenesisEvaluation | null>(null);
  const [productName, setProductName] = useState("");
  const [createStatus, setCreateStatus] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const runSeq = useRef(0);
  const rowSeq = useRef(1);

  const sequenceInput = useMemo(
    () => (source === null ? null : mutagenesisTemplate(source)),
    [source],
  );

  useEffect(() => {
    if (sequenceInput === null) return;
    const sequence = runSeq.current + 1;
    runSeq.current = sequence;
    void evaluateMutagenesis(mutagenesisScienceEngine(), sequenceInput, rows, kit).then((next) => {
      if (runSeq.current !== sequence) return;
      setEvaluation(next);
      if (next.product !== null) {
        setProductName(
          defaultMutagenesisName(source?.name ?? "", next.product.length, next.mutationCount, kit),
        );
      }
    });
  }, [sequenceInput, rows, kit, source]);

  const updateRow = (
    id: string,
    patch: Partial<Pick<MutagenesisRow, "position" | "bases">>,
  ): void => {
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...patch } : row)));
    setCreateStatus(null);
    setCreateError(null);
  };

  const addRow = (): void => {
    rowSeq.current += 1;
    setRows((current) => [
      ...current,
      initialMutagenesisRow(template, `row-${String(rowSeq.current)}`),
    ]);
  };

  const removeRow = (id: string): void => {
    setRows((current) => (current.length <= 1 ? current : current.filter((row) => row.id !== id)));
  };

  const insertCodon = (): void => {
    const target = rowOneCodon(rows, aminoAcid);
    if (target === null) return;
    updateRow(target.id, { bases: target.codon });
  };

  const create = async (): Promise<void> => {
    const outcome = await createMutagenesisProduct(source, evaluation, productName, kit, onCreate);
    if (outcome === null) return;
    setCreateError(outcome.error);
    setCreateStatus(outcome.status);
  };

  const { mutationCount, validCount, invalid, product } = evaluationCounts(evaluation);
  const limits = (
    <div className="mutagenesis-limits" data-testid="mutagenesis-limits">
      <h3>Model and limits</h3>
      <ul>
        <li>
          The preview and the product come from the <code>mutagenesis-primer-design</code> and{" "}
          <code>mutagenesis-apply</code> operations. This dialog performs no splice, no Tm and no GC
          arithmetic.
        </li>
        <li>
          Each row must replace exactly <strong>three</strong> template bases. The legacy document
          splice deletes three bases per row at each row&apos;s original position on the
          already-mutated string, so an insertion, deletion or short row is order-dependent and is
          refused by name rather than reproduced.
        </li>
        <li>
          The kit selector only changes the primer-length default (25 bp for Q5, 35 bp for
          site-directed, clamped to 25-45 bp). The polymerase, the Advanced (Q5 Settings) Extension
          Tm and Primer conc., the bacterial transformation strain and &quot;use a PCR product as
          the mutagenic primer&quot; are inert in the legacy dialog, so they are not offered rather
          than given a fake effect.
        </li>
        <li>
          A degenerate codon&apos;s Tm is the template-annealed duplex value. When the annealed span
          itself contains an ambiguity code the legacy <code>tm()</code> returns its 0.0 sentinel,
          so the operation refuses that row as{" "}
          <code>science.mutagenesis-primer-design.ambiguous-tm</code> instead of showing 0 °C.
        </li>
        <li>
          No off-target search, hairpin or dimer filter, polymerase programme, colony or
          multi-document workflow is modelled; the R5g oligo operations own hairpin and dimer
          values. A circular template is mutated as its linear residue string, exactly as the legacy
          service does.
        </li>
      </ul>
    </div>
  );

  return (
    <WizardShell
      dialogRef={dialogRef}
      title="Mutagenesis"
      titleId="mutagenesis-dialog-title"
      dialogTestId="mutagenesis-dialog"
      hintTestId="mutagenesis-hint"
      className="mutagenesis-dialog"
      onClose={onClose}
      hint={
        <>
          The preview and product come from the in-process @slapgene/science
          mutagenesis-primer-design and mutagenesis-apply operations. Each row replaces three
          template bases with three new ones on the original template; the source document is
          unchanged.
        </>
      }
      {...(source === null ? {} : { technical: limits })}
      testIdPrefix="mutagenesis"
      footer={
        <button type="button" className="link-button" onClick={onClose}>
          Close
        </button>
      }
    >
      {source === null ? (
        <p className="modal__hint" data-testid="mutagenesis-empty-state">
          Open a DNA document first. The dialog reads the active document from the core authority
          and never substitutes a sample sequence.
        </p>
      ) : (
        <>
          <p className="modal__hint" data-testid="mutagenesis-template">
            Template: {source.name}, {source.residues.length.toLocaleString("en-US")} bp,{" "}
            {source.molecule.toUpperCase()}, {source.topology}. Every row replaces three template
            bases with three new ones; the pair is designed against this original template for every
            row.
          </p>

          <div className="modal__row">
            <label className="modal__field">
              <span>Kit</span>
              <select
                value={kit}
                onChange={(event) => {
                  setKit(event.target.value === "q5" ? "q5" : "site_directed");
                  setCreateStatus(null);
                  setCreateError(null);
                }}
                data-testid="mutagenesis-kit"
              >
                <option value="site_directed">{KIT_LABELS.site_directed}</option>
                <option value="q5">{KIT_LABELS.q5}</option>
              </select>
            </label>
            <label className="modal__field">
              <span>Amino acid</span>
              <select
                value={aminoAcid}
                onChange={(event) => {
                  setAminoAcid(event.target.value);
                }}
                data-testid="mutagenesis-amino-acid"
              >
                {MUTAGENESIS_AMINO_ACIDS.map((entry) => (
                  <option key={entry.residue} value={entry.residue}>
                    {entry.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="link-button"
              disabled={rows.length === 0}
              onClick={insertCodon}
              data-testid="mutagenesis-insert-codon"
            >
              Insert codon into row 1
            </button>
          </div>
          <p className="modal__hint" data-testid="mutagenesis-quick-insert-rule">
            The quick insert writes the residue&apos;s preferred codon from the shipped standard
            genetic code and uniform codon-usage fractions into row 1, as the legacy dialog did; it
            is a shortcut, not a second codon table.
          </p>

          <datalist id="mutagenesis-base-presets">
            {MUTAGENESIS_BASE_PRESETS.map((preset) => (
              <option key={preset} value={preset} />
            ))}
          </datalist>

          <fieldset className="mutagenesis-rows" data-testid="mutagenesis-rows">
            <legend>Mutations</legend>
            <ul className="mutagenesis-row-list" data-testid="mutagenesis-row-list">
              {rows.map((row, index) => {
                const refused = refusedRow(evaluation, row);
                return (
                  <RowEditor
                    key={row.id}
                    index={index}
                    row={row}
                    template={template}
                    errorId={refused === null ? null : `mutagenesis-row-${String(index)}-error`}
                    errorField={refused?.field ?? null}
                    canRemove={rows.length > 1}
                    onChange={(patch) => {
                      updateRow(row.id, patch);
                    }}
                    onRemove={() => {
                      removeRow(row.id);
                    }}
                  />
                );
              })}
            </ul>
            <button
              type="button"
              className="link-button"
              onClick={addRow}
              data-testid="mutagenesis-add-row"
            >
              Add row
            </button>
          </fieldset>

          <div className="mutagenesis-preview" data-testid="mutagenesis-preview">
            <h3>Primer preview</h3>
            <MutationPreview
              evaluation={evaluation}
              rows={rows}
              template={template}
              mutationCount={mutationCount}
            />
          </div>

          <ValidationSummary
            mutationCount={mutationCount}
            validCount={validCount}
            kit={kit}
            invalid={invalid}
            rows={rows}
          />
          {evaluation?.applyCode != null && (
            <WizardNotice kind="alert" testId="mutagenesis-apply-error">
              {evaluation.applyCode}: {evaluation.applyMessage}
            </WizardNotice>
          )}

          {product !== null && (
            <MutagenesisProduct
              product={product}
              sourceTopology={source.topology}
              productName={productName}
              onProductNameChange={setProductName}
              busy={busy}
              onCreate={() => {
                void create();
              }}
              createError={createError}
              createStatus={createStatus}
            />
          )}
        </>
      )}
    </WizardShell>
  );
}
