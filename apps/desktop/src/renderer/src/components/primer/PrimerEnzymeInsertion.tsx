/**
 * The Enzyme site insertion tool: searchable enzyme list, recognition sequence,
 * optional upstream bases and orientation.
 *
 * The recognition sequence is read from the `@slapgene/science` catalog via the
 * pure helpers in `primer-insertion-catalog`; the tool never invents an `N`
 * placeholder or a second copy of an enzyme. The searchable field is the
 * dialog's existing `SearchSelect`, so the 600-plus enzyme list keeps its
 * keyboard and listbox behaviour.
 *
 * `upstreamSuggestion` is the six bases 5' of the annealing site. The
 * `Add 6 upstream bases` checkbox opts in: unchecked means no upstream bases,
 * checked shows the editable field seeded with the suggestion, and the field is
 * adopted again while the user has not edited it. The field accepts concrete
 * ACGT only; an ambiguity code is refused with a message rather than silently
 * changing the bases the primer carries.
 *
 * The summary below the field separates what the insertion is made of: the
 * catalog motif and the flank the user chose to add, each with its bases and
 * length. A motif carrying an IUPAC ambiguity code gets an explicit synthesis
 * warning instead of being shown as a definite A/C/G/T oligo.
 */
import { useEffect, useId, useState, type JSX } from "react";
import type { EnzymeDefinition } from "@slapgene/science";

import { SearchSelect } from "../SearchSelect";
import type { PrimerInsertion } from "./primer-contracts";
import {
  enzymeInsertion,
  findInsertionEnzyme,
  normaliseUpstreamBases,
  PRIMER_INSERTION_ENZYMES,
  primerEnzymeOptions,
} from "./primer-insertion-catalog";
import {
  EnzymeInsertionSummary,
  InsertionActions,
  InsertionError,
  InsertionToggle,
} from "./PrimerInsertionParts";
import "./primer-insertion.css";

const PREFERRED_DEFAULT_ENZYME = "EcoRI";

/** The requested enzyme when the catalog has it, else the first catalog entry. */
function initialEnzymeName(
  enzymes: readonly EnzymeDefinition[],
  requested: string | undefined,
): string {
  if (requested !== undefined) {
    const match = findInsertionEnzyme(requested, enzymes);
    if (match !== null) return match.name;
  }
  const preferred = findInsertionEnzyme(PREFERRED_DEFAULT_ENZYME, enzymes);
  return preferred?.name ?? enzymes[0]?.name ?? "";
}

/** The catalog recognition sequence, or the empty prompt. */
function EnzymeRecognition({ enzyme }: { readonly enzyme: EnzymeDefinition | null }): JSX.Element {
  return (
    <p className="primer-insertion__value" data-testid="primer-enzyme-recognition">
      {enzyme === null ? "Choose an enzyme" : enzyme.site}
    </p>
  );
}

interface PrimerEnzymeInsertionProps {
  /** Catalog the list offers; the shipped full catalog when omitted. */
  readonly enzymes?: readonly EnzymeDefinition[];
  /** Enzyme the tool opens with; EcoRI when the catalog has it. */
  readonly initialEnzyme?: string;
  /** The six bases 5' of the annealing site, when the dialog knows them. */
  readonly upstreamSuggestion?: string;
  readonly disabled?: boolean;
  /** Receives the composed insertion; the caller applies it to the draft. */
  readonly onInsert: (insertion: PrimerInsertion) => void;
}

/**
 * One restriction site plus optional upstream bases.
 *
 * `onInsert` receives the catalog recognition sequence (any published IUPAC
 * code included) with the upstream bases prepended, flipped as one segment when
 * the user asks for the reverse complement. The draft reducer owns replacement
 * and annotation creation.
 */
export function PrimerEnzymeInsertion({
  enzymes = PRIMER_INSERTION_ENZYMES,
  initialEnzyme,
  upstreamSuggestion,
  disabled = false,
  onInsert,
}: PrimerEnzymeInsertionProps): JSX.Element {
  const [enzymeName, setEnzymeName] = useState(() => initialEnzymeName(enzymes, initialEnzyme));
  const [upstreamEnabled, setUpstreamEnabled] = useState(false);
  const [upstreamBases, setUpstreamBases] = useState("");
  const [upstreamEdited, setUpstreamEdited] = useState(false);
  const [reverseComplemented, setReverseComplemented] = useState(false);
  const errorId = `${useId()}-error`;

  useEffect(() => {
    if (!upstreamEnabled || upstreamEdited || upstreamSuggestion === undefined) return;
    setUpstreamBases(upstreamSuggestion);
  }, [upstreamEnabled, upstreamEdited, upstreamSuggestion]);

  const options = primerEnzymeOptions(enzymes);
  const selected = findInsertionEnzyme(enzymeName, enzymes);
  const upstream = normaliseUpstreamBases(upstreamBases);
  const effectiveUpstream = upstreamEnabled ? upstreamBases : "";
  const resolution = enzymeInsertion({
    enzyme: enzymeName,
    upstreamBases: effectiveUpstream,
    reverseComplemented,
  });
  const describedBy = resolution.ok ? undefined : errorId;

  return (
    <div className="primer-insertion" data-testid="primer-enzyme-insertion">
      <SearchSelect
        label="Restriction enzyme"
        value={enzymeName}
        options={options}
        onChange={setEnzymeName}
        testId="primer-enzyme-search"
        emptyMessage="No enzyme matches that name or recognition sequence"
      />

      <EnzymeRecognition enzyme={selected} />

      <EnzymeInsertionSummary
        enzyme={selected}
        resolution={resolution}
        reverseComplemented={reverseComplemented}
      />

      <label className="primer-insertion__toggle">
        <input
          type="checkbox"
          checked={upstreamEnabled}
          data-testid="primer-enzyme-upstream-toggle"
          onChange={(event) => {
            setUpstreamEnabled(event.target.checked);
          }}
        />
        <span>Add 6 upstream bases</span>
      </label>

      {upstreamEnabled ? (
        <label className="modal__field">
          <span>Upstream bases</span>
          <input
            className="data-table__mono"
            value={upstreamBases}
            spellCheck={false}
            aria-invalid={!upstream.ok}
            aria-describedby={describedBy}
            data-testid="primer-enzyme-upstream"
            onChange={(event) => {
              setUpstreamEdited(true);
              setUpstreamBases(event.target.value.toUpperCase());
            }}
          />
        </label>
      ) : null}

      <InsertionError id={errorId} testId="primer-enzyme-error" resolution={resolution} />

      <div className="primer-insertion__footer">
        <InsertionToggle
          checked={reverseComplemented}
          testId="primer-enzyme-reverse-complement"
          onChange={setReverseComplemented}
        />
        <InsertionActions
          disabled={disabled}
          resolution={resolution}
          testId="primer-enzyme-insert"
          onInsert={onInsert}
        />
      </div>
    </div>
  );
}
