/**
 * The Vector tab: the source port, the workspace, the linearisation controls for
 * each mode, the PCR primer slot, the schematic and the validation quadrant.
 */

import type { JSX, ReactNode } from "react";
import { type MoleculeDocument, type Span } from "@slapgene/core";
import { type RecentEntry } from "../../../../shared/ipc";
import {
  remedyLabelFor,
  remedyTargetFor,
  type AssemblyReadiness,
  type RemedyTarget,
} from "../../assembly-readiness";
import {
  GOLDEN_GATE_ENZYME_OPTIONS,
  RESTRICTION_ENZYME_NAMES,
  goldenGateDigestOptions,
  goldenGateEnzymeOption,
  type GoldenGateDigestChoice,
  type VectorPrimerDesign,
} from "../../assembly-model";
import { VectorPlanPreview } from "../wizard/VectorPlanPreview";
import { VectorPrimerPanel } from "../wizard/VectorPrimerPanel";
import {
  vectorInsertionSites,
  type Orientation,
  type PartPlanOutcome,
  type VectorInsertionSite,
  type VectorLinearization,
  type VectorRegionChoice,
} from "../../assembly-wizard-model";
import { describeVectorPreparation, type VectorPreparationFacts } from "../../vector-preparation";
import {
  showsClosingIntent,
  type GoldenGateOverlay,
  type GoldenGateVectorPreparation,
} from "./assembly-derivations";
import {
  describeWorkspaceSelection,
  type GibsonProductJunction,
  type WorkspaceRow,
} from "../../assembly-workspace-model";
import { PartPreview } from "../wizard/PartPreview";
import { GoldenGateVectorPreparationFigure } from "./golden-gate-vector-preparation";
import { SelectableWorkspace } from "../wizard/SelectableWorkspace";
import {
  SourcePorts,
  SOURCE_DROP_REFUSALS,
  type SourceDropRefusalCode,
} from "../wizard/SourcePorts";
import {
  DocumentSourceSelect,
  OrientationButtons,
  regionChoiceLabel,
} from "../wizard/source-controls";
import { WizardNotice } from "../wizard/WizardNotice";
import { WizardQuadrant, WizardQuadrants } from "../wizard/WizardQuadrants";
import { type NamedError, enzymeOrNull } from "../assembly/assembly-helpers";
import {
  GibsonPreparationPanel,
  GibsonReadinessPanel,
  type ReadinessAction,
} from "./gibson-readiness";
import { ProductTopologyChoice, type ProductTopology } from "./linear-topology-choice";
import { TypedRangeEditor } from "./fragment-row-editor";
import {
  preparationRequiresPcr,
  type ProductReadinessSummary,
} from "../wizard/gibson-readiness-model";
import { grouped } from "../wizard/grouped-number";

import "./assembly-prep-panel.css";

/** The source's length, or zero when no source is chosen. */
/** The vector input's residues, or the empty string when no source is set. */
export function vectorInputResidues(
  source: { readonly residues: string } | null | undefined,
): string {
  return source?.residues ?? "";
}

export function sourceLengthOf(source: MoleculeDocument | undefined): number {
  return source?.residues.length ?? 0;
}

/** A chosen site's key, for the site select's own value. */
export function siteKeyOf(site: VectorInsertionSite | null): string | null {
  return site?.key ?? null;
}

/** The first site a cut pair can leave, or null when the pair cuts nothing. */
export function firstInsertionKey(residues: string, first: string, second: string): string | null {
  const sites = vectorInsertionSites(residues, enzymeOrNull(first), enzymeOrNull(second));
  return sites[0]?.key ?? null;
}

/** The one compact inspector's inputs, all read from frozen facts or the document. */
export interface SourceInspectorInput {
  readonly scope: "vector" | "fragment";
  readonly sourceName: string | null;
  readonly sourceLength: number | null;
  readonly topology: "linear" | "circular" | null;
  readonly selection: Span | null;
  /** The resolved preparation's frozen label, never a mode radio. */
  readonly preparationLabel: string;
  /** A frozen retained/amplicon length, or null until the design exists. */
  readonly preparedLength: number | null;
  /** True when a circular source is being used without a supported preparation. */
  readonly circularNeedsPreparation: boolean;
}

export interface SourceInspectorRow {
  readonly key: "source" | "selected" | "preparation" | "prepared";
  readonly label: string;
  readonly value: string;
}

/** `151–770 · 620 bp`, a wrapped 1-based arc, or the whole-source resting text. */
export function selectedRegionText(selection: Span | null, sourceLength: number | null): string {
  if (selection === null) return "Whole source";
  if (selection.kind === "caret") return `Insertion point ${grouped(selection.start + 1)}`;
  const start = selection.start + 1;
  const end = selection.end;
  const wraps = selection.end < selection.start;
  const length =
    wraps && sourceLength !== null
      ? sourceLength - selection.start + selection.end
      : selection.end - selection.start;
  const text = `${grouped(start)}–${grouped(end)} · ${grouped(length)} bp`;
  return wraps ? `${text} · crosses origin` : text;
}

/**
 * The source-first rows, in reading order. The three lengths are named apart
 * on purpose: source length is the document, selected length is a design input,
 * prepared length is a frozen physical fact. Nothing is derived from residues.
 */
export function sourceInspectorRows(input: SourceInspectorInput): readonly SourceInspectorRow[] {
  const source =
    input.sourceName === null
      ? "No source chosen"
      : [
          input.sourceName,
          input.topology,
          input.sourceLength === null ? null : `${grouped(input.sourceLength)} bp`,
        ]
          .filter((part): part is string => part !== null)
          .join(" · ");
  return [
    { key: "source", label: "Source", value: source },
    {
      key: "selected",
      label: "Selected region",
      value: selectedRegionText(input.selection, input.sourceLength),
    },
    { key: "preparation", label: "Preparation", value: input.preparationLabel },
    {
      key: "prepared",
      label: "Prepared length",
      value:
        input.preparedLength === null
          ? "Pending primer design"
          : `${grouped(input.preparedLength)} bp`,
    },
  ];
}

/** One compact source / preparation / region inspector for a Vector or Fragment. */
export function SourceInspector({
  input,
  testId,
}: {
  readonly input: SourceInspectorInput;
  readonly testId: string;
}): JSX.Element {
  return (
    <dl className="assembly-source-inspector" data-testid={testId} data-scope={input.scope}>
      {sourceInspectorRows(input).map((row) => (
        <div
          key={row.key}
          className="assembly-source-inspector__row"
          data-testid={`${testId}-${row.key}`}
        >
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
      {input.circularNeedsPreparation && (
        <p
          className="modal__hint assembly-source-inspector__guidance"
          role="status"
          data-testid={`${testId}-circular-guidance`}
        >
          Circular source needs PCR or supported preparation
        </p>
      )}
    </dl>
  );
}

/**
 * Adopt one linearisation mode. The restriction path also adopts the first site
 * its current cut pair leaves; every mode clears the designs, whose tails belong
 * to the old plan.
 */
export function chooseVectorMode(args: {
  readonly mode: VectorLinearization;
  readonly residues: string;
  readonly cutEnzyme: string;
  readonly cutEnzyme2: string;
  readonly setChosen: (chosen: boolean) => void;
  readonly setMode: (mode: VectorLinearization) => void;
  readonly setCutKey: (key: string) => void;
  readonly clearDesigns: () => void;
  readonly invalidate: () => void;
}): void {
  args.setChosen(true);
  args.setMode(args.mode);
  if (args.mode === "restriction") {
    const key = firstInsertionKey(args.residues, args.cutEnzyme, args.cutEnzyme2);
    if (key !== null) args.setCutKey(key);
  }
  args.clearDesigns();
  args.invalidate();
}

/** Re-pick the site after one cut enzyme changes; the pair may now cut nowhere. */
export function applyCutEnzyme(args: {
  readonly next: string;
  readonly residues: string;
  readonly other: string;
  readonly first: boolean;
  readonly setCutEnzyme: (name: string) => void;
  readonly setCutEnzyme2: (name: string) => void;
  readonly setCutKey: (key: string) => void;
  readonly clearDesigns: () => void;
  readonly invalidate: () => void;
}): void {
  const key = args.first
    ? firstInsertionKey(args.residues, args.next, args.other)
    : firstInsertionKey(args.residues, args.other, args.next);
  if (args.first) args.setCutEnzyme(args.next);
  else args.setCutEnzyme2(args.next);
  args.setCutKey(key ?? "");
  args.clearDesigns();
  args.invalidate();
}

export function VectorWorkspaceQuadrant({
  source,
  documentId,
  selection,
  sites,
  sitesReason,
  onSelectionChange,
  onSelectionRefused,
  preparationOverlay = null,
}: {
  readonly source: MoleculeDocument | undefined;
  readonly documentId: string;
  readonly selection: Span | null;
  readonly sites: readonly WorkspaceRow[];
  readonly sitesReason: string | null;
  readonly onSelectionChange: (span: Span | null) => void;
  readonly onSelectionRefused: (code: string, message: string) => void;
  /** Selected Golden Gate preparation layer, separate from the site rows. */
  readonly preparationOverlay?: GoldenGateOverlay | null;
}): JSX.Element {
  return (
    <WizardQuadrant quadrant="dna" modifier="dna" testId="assembly-quad-vector-dna">
      <SelectableWorkspace
        // Reason: React reuses a component at the same tree position, so
        // without a key the Fragment step would inherit the Vector
        // step's view tab. The document id and revision also remount the
        // surface when the source changes, as the packet requires.
        key={`vector-workspace:${documentId}:${String(source?.revision ?? 0)}`}
        document={source ?? null}
        selection={selection}
        onSelectionChange={onSelectionChange}
        onSelectionRefused={onSelectionRefused}
        sites={sites}
        sitesReason={sitesReason}
        title={`Vector · ${source?.name ?? "no document"}`}
        testId="assembly-vector-workspace"
        {...(preparationOverlay === null
          ? {}
          : {
              markers: preparationOverlay.markers,
              highlightGroups: preparationOverlay.highlightGroups,
            })}
      />
    </WizardQuadrant>
  );
}

export function VectorSourceField({
  documentId,
  offerOrder,
  recent,
  busy,
  listOpen,
  onDocument,
  onToggleList,
  onBrowse,
  onChooseRecent,
  onDropFile,
  onDropRefusal,
}: {
  readonly documentId: string;
  readonly offerOrder: readonly MoleculeDocument[];
  readonly recent: readonly RecentEntry[];
  readonly busy: boolean;
  readonly listOpen: boolean;
  readonly onDocument: (documentId: string) => void;
  readonly onToggleList: () => void;
  readonly onBrowse: () => void;
  readonly onChooseRecent: (recentId: string) => void;
  readonly onDropFile: (file: File) => void;
  readonly onDropRefusal: (code: SourceDropRefusalCode) => void;
}): JSX.Element {
  return (
    <>
      <div className="assembly-vector-source-select">
        <DocumentSourceSelect
          label="Source document"
          testId="assembly-vector-source"
          value={documentId}
          documents={offerOrder}
          offerOrder={offerOrder}
          remedyFocus="source-picker:vector"
          onPick={(pickedId) => {
            onDocument(pickedId);
          }}
        />
      </div>
      <SourcePorts
        scope="vector"
        recent={recent}
        busy={busy}
        open={listOpen}
        onToggleOpen={onToggleList}
        onBrowse={onBrowse}
        onChooseRecent={onChooseRecent}
        onDropFile={onDropFile}
        onDropRefusal={onDropRefusal}
      />
    </>
  );
}

export function GoldenGateVectorFieldset({
  enzyme,
  enzymeOptions = GOLDEN_GATE_ENZYME_OPTIONS,
  details,
  digest,
  digestChoices,
  digestProblem,
  regionText,
  onEnzyme,
  onDigest,
  onOpenSettings,
}: {
  readonly enzyme: string;
  readonly enzymeOptions?: typeof GOLDEN_GATE_ENZYME_OPTIONS | undefined;
  readonly details: ReturnType<typeof goldenGateEnzymeOption>;
  readonly digest: GoldenGateDigestChoice;
  readonly digestChoices: readonly {
    readonly id: GoldenGateDigestChoice;
    readonly label: string;
    readonly available: boolean;
  }[];
  readonly digestProblem: NamedError | null;
  readonly regionText: string | null;
  readonly onEnzyme: (name: string) => void;
  readonly onDigest: (choice: GoldenGateDigestChoice) => void;
  readonly onOpenSettings?: (() => void) | undefined;
}): JSX.Element {
  return (
    <fieldset className="assembly-fragment" data-testid="assembly-gg-enzyme">
      <legend>Golden Gate enzyme</legend>
      <label className="modal__field">
        <span>Enzyme</span>
        <select
          value={enzyme}
          onChange={(event) => {
            onEnzyme(event.target.value);
          }}
          data-testid="assembly-gg-enzyme-select"
        >
          {enzymeOptions.map((option) => (
            <option key={option.name} value={option.name}>
              {option.name}
            </option>
          ))}
        </select>
      </label>
      {onOpenSettings === undefined ? null : (
        <button
          type="button"
          className="link-button"
          onClick={onOpenSettings}
          data-testid="assembly-gg-settings"
        >
          Golden Gate Settings…
        </button>
      )}
      {details !== null && (
        <p className="modal__hint" data-testid="assembly-gg-enzyme-site">
          <code>{details.recognition}</code> · {details.overhangLength}-base 5&apos; overhang ·
          recognition sequence {details.site}
        </p>
      )}
      <fieldset className="assembly-wizard__choice" data-testid="assembly-gg-digest">
        <legend>Digestion</legend>
        {digestChoices.map((option) => (
          <label className="assembly-toggle" key={option.id}>
            <input
              type="radio"
              name="assembly-gg-digest"
              checked={digest === option.id}
              onChange={() => {
                onDigest(option.id);
              }}
              data-testid={`assembly-gg-digest-${option.id}`}
              {...(option.available ? { "data-remedy-focus": "action:gg-digest" } : {})}
            />
            <span>
              {option.label}
              {option.available ? "" : " (later slice)"}
            </span>
          </label>
        ))}
      </fieldset>
      {digestProblem !== null && (
        <WizardNotice
          kind="alert"
          testId="assembly-gg-digest-refusal"
          codeTestId="assembly-gg-digest-refusal-code"
          codeClassName="assembly-code"
          code={digestProblem.code}
        >
          {digestProblem.message}
        </WizardNotice>
      )}
      {regionText !== null && (
        <WizardNotice kind="facts" testId="assembly-gg-region">
          {regionText}
        </WizardNotice>
      )}
    </fieldset>
  );
}

export function VectorLinearizationFieldset({
  mode,
  factsText,
  pcrHint = null,
  rangeAvailable,
  onChoose,
  onMarkChosen,
}: {
  readonly mode: VectorLinearization;
  readonly factsText: string | null;
  readonly pcrHint?: string | null;
  readonly rangeAvailable: boolean;
  readonly onChoose: (mode: VectorLinearization) => void;
  readonly onMarkChosen: () => void;
}): JSX.Element {
  const choices = linearizationChoices(rangeAvailable);
  const hasDetails = factsText !== null || pcrHint !== null;
  return (
    <fieldset
      className="assembly-wizard__choice"
      data-testid="assembly-gibson-linearization"
      data-gibson-mode={mode}
      data-remedy-focus="action:vector-mode"
      tabIndex={-1}
    >
      <legend>Linearization</legend>
      <div className="assembly-vector-method__choices" data-choice-count={String(choices.length)}>
        {choices.map((choice) => (
          <label className="assembly-toggle" key={choice.mode}>
            <input
              type="radio"
              name="assembly-gibson-linearization"
              checked={mode === choice.mode}
              onClick={onMarkChosen}
              onChange={() => {
                onChoose(choice.mode);
              }}
              data-testid={choice.testId}
            />
            <span>{choice.label}</span>
          </label>
        ))}
      </div>
      {hasDetails && (
        <details className="assembly-vector-disclosure" data-testid="assembly-vector-plan-details">
          <summary data-testid="assembly-vector-plan-details-summary">Preparation details</summary>
          {factsText !== null && (
            <p className="modal__hint" data-testid="assembly-vector-plan">
              {factsText}
            </p>
          )}
          {pcrHint !== null && <PcrPreparationText hint={pcrHint} />}
        </details>
      )}
    </fieldset>
  );
}

export interface LinearizationChoice {
  readonly mode: VectorLinearization;
  readonly label: string;
  readonly testId: string;
}
/** The modes the Vector tab offers; replace-region needs a captured range. */
export function linearizationChoices(rangeAvailable: boolean): readonly LinearizationChoice[] {
  const choices: LinearizationChoice[] = [
    {
      mode: "restriction",
      label: "Linearize with restriction enzymes",
      testId: "assembly-gibson-linearization-restriction",
    },
    {
      mode: "pcr",
      label: "Linearize by PCR",
      testId: "assembly-gibson-linearization-pcr",
    },
  ];
  if (rangeAvailable) {
    choices.push({
      mode: "replace-region",
      label: "Replace the selected region",
      testId: "assembly-gibson-linearization-replace-region",
    });
  }
  choices.push({
    mode: "direct",
    label: "Use directly as the linearized Vector",
    testId: "assembly-gibson-linearization-direct",
  });
  return choices;
}

export function VectorCutFieldset({
  cutEnzyme,
  cutEnzyme2,
  selectedSiteKey,
  captureSites,
  onCutEnzyme,
  onCutEnzyme2,
  onSite,
}: {
  readonly cutEnzyme: string;
  readonly cutEnzyme2: string;
  readonly selectedSiteKey: string | null;
  readonly captureSites: readonly VectorInsertionSite[];
  readonly onCutEnzyme: (name: string) => void;
  readonly onCutEnzyme2: (name: string) => void;
  readonly onSite: (key: string) => void;
}): JSX.Element {
  return (
    <fieldset className="assembly-fragment" data-testid="assembly-gibson-cuts">
      <legend>Cut</legend>
      <div className="assembly-vector-cuts__grid">
        <label className="modal__field">
          <span>Cut with</span>
          <select
            value={cutEnzyme}
            onChange={(event) => {
              onCutEnzyme(event.target.value);
            }}
            data-testid="assembly-gibson-enzyme"
            data-remedy-focus="action:vector-cuts"
          >
            <option value="">No enzyme</option>
            {RESTRICTION_ENZYME_NAMES.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="modal__field">
          <span>and then</span>
          <select
            value={cutEnzyme2}
            onChange={(event) => {
              onCutEnzyme2(event.target.value);
            }}
            data-testid="assembly-gibson-enzyme-2"
          >
            <option value="">None</option>
            {RESTRICTION_ENZYME_NAMES.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <CutSiteSelect
          selectedSiteKey={selectedSiteKey}
          captureSites={captureSites}
          onSite={onSite}
        />
      </div>
      {captureSites.length === 0 && (
        <p className="modal__hint" data-testid="assembly-gibson-no-sites">
          {cutEnzyme === ""
            ? "Choose the enzyme that linearizes the vector"
            : `${cutEnzyme} has no cut on this vector`}
        </p>
      )}
    </fieldset>
  );
}

export function CutSiteSelect({
  selectedSiteKey,
  captureSites,
  onSite,
}: {
  readonly selectedSiteKey: string | null;
  readonly captureSites: readonly VectorInsertionSite[];
  readonly onSite: (key: string) => void;
}): JSX.Element {
  return (
    <label className="modal__field">
      <span>Site of insertion</span>
      <select
        value={selectedSiteKey ?? ""}
        onChange={(event) => {
          onSite(event.target.value);
        }}
        disabled={captureSites.length === 0}
        data-testid="assembly-gibson-site"
      >
        {captureSites.length === 0 ? <option value="">No site for this enzyme</option> : null}
        {captureSites.map((site) => (
          <option key={site.key} value={site.key}>
            {site.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** What the Vector PCR fieldset says: the tail sentence, the junction, the plan. */
export function pcrPanelHint(args: {
  readonly label: string;
  readonly plan: PartPlanOutcome;
  readonly junction: number | null;
  readonly topology: MoleculeDocument["topology"] | undefined;
}): string {
  const lead = pcrPreparationLead(args.plan, args.label);
  const junction =
    args.plan.ok && args.plan.facts?.preparation.kind === "replace-region"
      ? pcrReplacementJunctionText(args.junction)
      : pcrJunctionText(args.junction, args.topology);
  return `${lead} ${junction} ${pcrPlannedText(args.plan)}`;
}

/**
 * The lead sentence for the primer fieldset, from the resolved preparation.
 *
 * A `replace-region` preparation is inverse PCR: its pair amplifies the
 * retained arc of the original circle, so the copy names that arc rather than
 * the whole vector. The mode radio is never read here.
 */
function pcrPreparationLead(plan: PartPlanOutcome, label: string): string {
  const requiresPcr = plan.ok && plan.facts?.requiresPcr === true;
  const required = requiresPcr ? "Required PCR. " : "";
  if (plan.ok && plan.facts?.preparation.kind === "replace-region") {
    return `${required}Inverse PCR on the original circular template: the pair amplifies the retained backbone without ${label} extensions, and the fragment primers carry both homology tails.`;
  }
  return `${required}Amplify the vector without ${label} extensions. The fragment primers carry both homology tails.`;
}

/** Where inverse PCR opens the circle: the replaced region's edge, not the origin. */
function pcrReplacementJunctionText(junction: number | null): string {
  if (junction === null) {
    return "The replaced region's edge fixes where the retained backbone opens for amplification.";
  }
  return `The retained backbone opens at the replaced region's edge, position ${String(
    junction + 1,
  )} of the original molecule, and the pair amplifies across the kept arc.`;
}

export function pcrJunctionText(
  junction: number | null,
  topology: MoleculeDocument["topology"] | undefined,
): string {
  if (junction !== null) {
    return `The PCR junction is at position ${String(
      junction + 1,
    )} of the original molecule; the vector is rotated there before amplification, so the amplicon begins and ends at that base.`;
  }
  return topology === "circular"
    ? "No PCR position is chosen, so the junction stays at position 1 (the vector's origin); click a base in the map to move it."
    : "A linear vector is amplified as its whole sequence from position 1.";
}

export function pcrPlannedText(plan: PartPlanOutcome): string {
  if (!plan.ok) return plan.message;
  return `Planned vector: ${plan.part.length.toLocaleString("en-US")} bp from original position ${String(
    plan.part.origin + 1,
  )}.`;
}

/** The plan's own facts sentence for the Vector tab, when it resolved one. */
export function vectorPlanFactsText(plan: PartPlanOutcome): string | null {
  if (!plan.ok || plan.facts === undefined) return null;
  return describeVectorPreparation(plan.facts);
}

function shouldRenderVectorPrimerPanel(args: {
  readonly requiresPcr: boolean;
  readonly design: VectorPrimerDesign | null;
  readonly lastValid: VectorPrimerDesign | null;
  readonly error: NamedError | null;
  readonly designing: boolean;
  readonly staleReason: string | null;
  readonly editRefusal: NamedError | null;
}): boolean {
  return (
    args.requiresPcr ||
    args.design !== null ||
    args.lastValid !== null ||
    args.error !== null ||
    args.designing ||
    args.staleReason !== null ||
    args.editRefusal !== null
  );
}

export function VectorPrimerPanelSlot({
  origin,
  sourceLength,
  design,
  lastValid,
  error,
  designing,
  orientation,
  requiresPcr,
  onEdit,
  editRefusal,
  staleReason,
  bestEffort,
  targetTmCelsius,
  edited,
}: {
  readonly origin: number;
  readonly sourceLength: number;
  readonly design: VectorPrimerDesign | null;
  /** The retained last-valid pair, rendered read-only beside a refused or cleared edit. */
  readonly lastValid?: VectorPrimerDesign | null | undefined;
  readonly error: NamedError | null;
  readonly designing: boolean;
  readonly orientation: Orientation;
  /** True when the resolved preparation is a PCR preparation. */
  readonly requiresPcr: boolean;
  readonly onEdit?: VectorStepProps["onEditVectorPrimer"] | undefined;
  readonly editRefusal?: NamedError | null | undefined;
  readonly staleReason?: string | null | undefined;
  readonly bestEffort?: boolean | null | undefined;
  readonly targetTmCelsius?: number | null | undefined;
  readonly edited?: boolean | undefined;
}): JSX.Element | null {
  if (
    !shouldRenderVectorPrimerPanel({
      requiresPcr,
      design,
      lastValid: lastValid ?? null,
      error,
      designing,
      staleReason: staleReason ?? null,
      editRefusal: editRefusal ?? null,
    })
  ) {
    return null;
  }
  return (
    <VectorPrimerPanel
      design={design}
      lastValid={lastValid ?? null}
      origin={origin}
      sourceLength={sourceLength}
      orientation={orientation}
      error={error}
      designing={designing}
      onEdit={onEdit}
      editRefusal={editRefusal}
      staleReason={staleReason}
      bestEffort={bestEffort}
      targetTmCelsius={targetTmCelsius}
      edited={edited}
      emptyReason={null}
    />
  );
}

function PcrPreparationText({ hint }: { readonly hint: string }): JSX.Element {
  return (
    <>
      <p className="modal__hint" data-testid="assembly-gibson-vector-pcr-hint">
        {hint}
      </p>
      <span className="modal__hint">
        The designed pair, its 3′ annealing footprints in original-template coordinates and the
        amplicon length appear in the primer pane below the map.
      </span>
    </>
  );
}

export function VectorPcrFieldset({
  hint,
  designing,
  canDesign,
  onDesign,
  label = "Design vector primers",
  showDetails = true,
}: {
  readonly hint: string;
  readonly designing: boolean;
  readonly canDesign: boolean;
  readonly onDesign: () => void;
  readonly label?: string;
  readonly showDetails?: boolean;
}): JSX.Element {
  return (
    <fieldset className="assembly-fragment" data-testid="assembly-gibson-vector-pcr">
      <legend>Vector PCR primers</legend>
      <div className="modal__row">
        <button
          type="button"
          className="link-button"
          disabled={!canDesign}
          onClick={onDesign}
          data-testid="assembly-gibson-vector-design"
          data-remedy-focus="primer-design:vector"
        >
          {designing ? "Designing…" : label}
        </button>
      </div>
      {showDetails && (
        <details
          className="assembly-vector-disclosure"
          data-testid="assembly-gibson-vector-pcr-details"
        >
          <summary data-testid="assembly-gibson-vector-pcr-details-summary">
            PCR preparation details
          </summary>
          <PcrPreparationText hint={hint} />
        </details>
      )}
    </fieldset>
  );
}

export function VectorRegionRadios({
  region,
  rangeAvailable,
  selectionLabel,
  insertionLabel,
  insertionAvailable,
  onRegion,
}: {
  readonly region: VectorRegionChoice;
  readonly rangeAvailable: boolean;
  readonly selectionLabel: string;
  readonly insertionLabel: string;
  readonly insertionAvailable: boolean;
  readonly onRegion: (region: VectorRegionChoice) => void;
}): JSX.Element {
  return (
    <fieldset
      className="assembly-wizard__choice assembly-vector-region"
      data-testid="assembly-vector-region"
      data-remedy-focus="action:vector-range"
      tabIndex={-1}
    >
      <legend>Vector region</legend>
      <label className="assembly-toggle">
        <input
          type="radio"
          name="assembly-vector-region"
          checked={region === "whole"}
          onChange={() => {
            onRegion("whole");
          }}
          data-testid="assembly-vector-region-whole"
        />
        <span>Whole molecule</span>
      </label>
      <label className="assembly-toggle">
        <input
          type="radio"
          name="assembly-vector-region"
          checked={region === "selection"}
          disabled={!rangeAvailable}
          onChange={() => {
            onRegion("selection");
          }}
          data-testid="assembly-vector-region-selection"
        />
        <span>{selectionLabel}</span>
      </label>
      <label className="assembly-toggle">
        <input
          type="radio"
          name="assembly-vector-region"
          checked={region === "insertion"}
          disabled={!insertionAvailable}
          onChange={() => {
            onRegion("insertion");
          }}
          data-testid="assembly-vector-region-insertion"
        />
        <span>Insertion point at {insertionLabel}</span>
      </label>
    </fieldset>
  );
}

export function VectorRegionExtras({
  showPosition,
  positionText,
  showLinearise,
  linearise,
  onPositionText,
  onLinearise,
}: {
  readonly showPosition: boolean;
  readonly positionText: string;
  readonly showLinearise: boolean;
  readonly linearise: boolean;
  readonly onPositionText: (text: string) => void;
  readonly onLinearise: (checked: boolean) => void;
}): JSX.Element {
  return (
    <>
      {showPosition && (
        <label className="modal__field">
          <span>Insertion point (0-based)</span>
          <input
            type="number"
            min={0}
            step={1}
            value={positionText}
            onChange={(event) => {
              onPositionText(event.target.value);
            }}
            data-testid="assembly-vector-position"
            data-remedy-focus="action:vector-range"
          />
        </label>
      )}
      {showLinearise && (
        <label className="assembly-toggle">
          <input
            type="checkbox"
            checked={linearise}
            onChange={(event) => {
              onLinearise(event.target.checked);
            }}
            data-testid="assembly-vector-linearise"
          />
          <span>Linearise at the insertion point (rotate the origin)</span>
        </label>
      )}
    </>
  );
}

/** Internal to the Vector step; `VectorConfigQuadrant` renders it. */
function VectorOrientationField({
  orientation,
  onOrientation,
}: {
  readonly orientation: Orientation;
  readonly onOrientation: (orientation: Orientation) => void;
}): JSX.Element {
  return (
    <div className="assembly-vector-orientation">
      <OrientationButtons
        label="Orientation"
        testId="assembly-vector-orientation"
        value={orientation}
        onChange={(value) => {
          onOrientation(value === "-" ? "-" : "+");
        }}
      />
    </div>
  );
}

function PreparedPreviewDisclosure({
  preparation,
  preview,
}: {
  readonly preparation: ReactNode;
  readonly preview: ReactNode;
}): JSX.Element {
  return (
    <details
      className="assembly-vector-disclosure assembly-prepared-preview"
      data-testid="assembly-vector-prepared-details"
    >
      <summary data-testid="assembly-vector-prepared-details-summary">Prepared preview</summary>
      {preparation}
      {preview}
    </details>
  );
}

function vectorSchematicPreview(args: {
  readonly isTerminalHomology: boolean;
  readonly plan: PartPlanOutcome;
  readonly facts: VectorPreparationFacts | null;
  readonly source: MoleculeDocument | undefined;
  readonly primer: VectorPrimerDesign | null;
  readonly orientation: Orientation;
}): JSX.Element | null {
  if (!args.isTerminalHomology) return <VectorPlanFallback plan={args.plan} />;
  if (args.facts === null) return null;
  return (
    <VectorPlanPreview
      source={args.source ?? null}
      facts={args.facts}
      primer={args.primer}
      vectorOrientation={args.orientation}
      testId="assembly-vector-preview"
    />
  );
}

function VectorTerminalSchematic({
  primerSlot,
  preparation,
  preview,
}: {
  readonly primerSlot: JSX.Element | null | undefined;
  readonly preparation: ReactNode;
  readonly preview: ReactNode;
}): JSX.Element {
  if (primerSlot !== null && primerSlot !== undefined) {
    return (
      <>
        {primerSlot}
        <PreparedPreviewDisclosure preparation={preparation} preview={preview} />
      </>
    );
  }
  return (
    <>
      {preparation}
      {preview === null ? null : <PreparedPreviewDisclosure preparation={null} preview={preview} />}
    </>
  );
}

function VectorSchematicQuadrant({
  isTerminalHomology,
  plan,
  source,
  primer,
  orientation,
  primerSlot,
  requiresPcr = false,
  goldenGate = null,
}: {
  readonly isTerminalHomology: boolean;
  readonly plan: PartPlanOutcome;
  readonly source: MoleculeDocument | undefined;
  readonly primer: VectorPrimerDesign | null;
  readonly orientation: Orientation;
  /** The primer pairs, shown first in the lower-left primer area. */
  readonly primerSlot?: JSX.Element | null;
  /** The resolved preparation is PCR; only a designed PCR pair earns a map. */
  readonly requiresPcr?: boolean;
  /** Golden Gate's preparation evidence replaces the unannotated fallback. */
  readonly goldenGate?: {
    readonly preparation: GoldenGateVectorPreparation;
    readonly enzyme: string;
    readonly resolvedJunctions: readonly GibsonProductJunction[];
  } | null;
}): JSX.Element {
  if (goldenGate !== null) {
    return (
      <WizardQuadrant
        quadrant="primers"
        modifier="schematic"
        testId="assembly-quad-vector-schematic"
      >
        <GoldenGateVectorPreparationFigure
          preparation={goldenGate.preparation}
          enzyme={goldenGate.enzyme}
          resolvedJunctions={goldenGate.resolvedJunctions}
        />
      </WizardQuadrant>
    );
  }
  const facts = planFactsOf(plan);
  const preparation = (
    <VectorPreparationPanel
      facts={facts}
      requiresPcr={requiresPcr}
      hasDesign={primer !== null}
      sourceLength={source?.residues.length ?? null}
      testId="assembly-vector-prep-panel"
    />
  );
  const preview = vectorSchematicPreview({
    isTerminalHomology,
    plan,
    facts,
    source,
    primer,
    orientation,
  });
  return (
    <WizardQuadrant quadrant="primers" modifier="schematic" testId="assembly-quad-vector-schematic">
      {isTerminalHomology ? (
        <VectorTerminalSchematic
          primerSlot={primerSlot}
          preparation={preparation}
          preview={preview}
        />
      ) : (
        <>
          {preparation}
          {preview}
        </>
      )}
    </WizardQuadrant>
  );
}

/** The plan's facts, or null when the plan refused or carried none. */
function planFactsOf(plan: PartPlanOutcome): VectorPreparationFacts | null {
  return plan.ok ? (plan.facts ?? null) : null;
}

/** The unannotated fallback: the planned residues, or the refusal's sentence. */
function VectorPlanFallback({ plan }: { readonly plan: PartPlanOutcome }): JSX.Element {
  if (!plan.ok) {
    return (
      <PartPreview
        label="Planned vector"
        residues=""
        topology="linear"
        emptyReason={plan.message}
        testId="assembly-vector-preview"
      />
    );
  }
  return (
    <PartPreview
      label="Planned vector"
      residues={plan.part.residues}
      topology={plan.part.topology}
      emptyReason={null}
      testId="assembly-vector-preview"
    />
  );
}

/** How a map gesture reads in the current linearisation mode. */
export function vectorReadoutText(isTerminalHomology: boolean, mode: VectorLinearization): string {
  if (!isTerminalHomology) {
    return "A range becomes the vector region; a click sets the insertion point.";
  }
  if (mode === "restriction") {
    return "A click on a catalogued cut sets the site of insertion; a drag that covers a cut does the same, while a drag with no cut only selects a span.";
  }
  if (mode === "pcr") {
    return "A click sets the PCR junction: the vector is rotated there and amplified from that base. A drag only selects a span.";
  }
  return "This path uses the whole vector; the map is a read-only view and a map gesture does not change the plan.";
}

function VectorPlanNotice({
  plan,
  duplicatePlanError,
}: {
  readonly plan: PartPlanOutcome;
  readonly duplicatePlanError: boolean;
}): JSX.Element | null {
  if (plan.ok) return null;
  if (duplicatePlanError) {
    return (
      <details className="gibson-readiness__diagnostic" data-testid="assembly-vector-error">
        <summary>Preparation diagnostic</summary>
        <code className="assembly-code" data-testid="assembly-vector-error-code">
          {plan.code}
        </code>
      </details>
    );
  }
  return (
    <WizardNotice
      kind="alert"
      testId="assembly-vector-error"
      codeTestId="assembly-vector-error-code"
      codeClassName="assembly-code"
      code={plan.code}
    >
      {plan.message}
    </WizardNotice>
  );
}

function readinessTarget(readiness: AssemblyReadiness | undefined): RemedyTarget | null {
  if (readiness === undefined || readiness.phase === "ready" || readiness.phase === "calculating") {
    return null;
  }
  return readiness.reason.target ?? remedyTargetFor(readiness.reason);
}

function designInReadiness(readiness: AssemblyReadiness | undefined): boolean {
  const target = readinessTarget(readiness);
  return target?.kind === "primer-design" && target.occurrenceId === "vector";
}

function designReasonOf(readiness: AssemblyReadiness | undefined) {
  if (
    readiness === undefined ||
    readiness.phase === "ready" ||
    readiness.phase === "calculating" ||
    !designInReadiness(readiness)
  ) {
    return null;
  }
  return readiness.reason;
}

function designRemedyAction(args: {
  readonly readiness: AssemblyReadiness | undefined;
  readonly target: RemedyTarget | null;
  readonly plan: PartPlanOutcome;
  readonly designingVector: boolean;
  readonly onDesignVector: () => void;
}): ReadinessAction | undefined {
  const designReason = designReasonOf(args.readiness);
  if (designReason === null) return undefined;
  return {
    code: designReason.code,
    focusAnchor: {
      hook: "primer-design:vector",
      controlId: "assembly-gibson-vector-design",
      groupId: "assembly-gibson-vector-pcr",
    },
    label: remedyLabelFor(designReason, args.target),
    busy: args.designingVector,
    disabled: !args.plan.ok,
    onSelect: args.onDesignVector,
  };
}

export function VectorValidationQuadrant({
  navigationAction,
  plan,
  facts,
  notice,
  selection,
  isTerminalHomology,
  mode,
  readiness,
  productSummary = null,
  designingVector,
  onDesignVector,
  onRemedyTarget,
}: {
  readonly plan: PartPlanOutcome;
  readonly facts: string | null;
  readonly notice: NamedError | null;
  readonly selection: Span | null;
  readonly isTerminalHomology: boolean;
  readonly mode: VectorLinearization;
  readonly readiness?: AssemblyReadiness | undefined;
  readonly navigationAction?: ReadinessAction | undefined;
  readonly productSummary?: ProductReadinessSummary | null | undefined;
  readonly designingVector: boolean;
  readonly onDesignVector: () => void;
  readonly onRemedyTarget?: ((target: RemedyTarget) => void) | undefined;
}): JSX.Element {
  const target = readinessTarget(readiness);
  // Keep the same keyboard focus destination when the control is the remedy.
  const designAction = designRemedyAction({
    readiness,
    target,
    plan,
    designingVector,
    onDesignVector,
  });
  // Reason: the readiness panel already states the plan refusal's sentence; the
  // plan notice then becomes a secondary code rather than a second status.
  const duplicatePlanError =
    readiness !== undefined &&
    readiness.phase !== "ready" &&
    !plan.ok &&
    readiness.reason.code === plan.code;
  return (
    <WizardQuadrant
      quadrant="validation"
      modifier="readiness"
      testId="assembly-quad-vector-validation"
    >
      <GibsonReadinessPanel
        readiness={readiness}
        action={designAction ?? navigationAction}
        target={target}
        {...(onRemedyTarget === undefined ? {} : { onTarget: onRemedyTarget })}
        currentTab="vector"
        productSummary={productSummary}
        testId="assembly-readiness-vector"
      >
        {plan.ok && facts !== null && (
          <WizardNotice kind="facts" testId="assembly-vector-facts">
            {facts}
          </WizardNotice>
        )}
        <p className="modal__hint" data-testid="assembly-vector-selection-readout">
          {describeWorkspaceSelection(selection)} selected in the map.{" "}
          {vectorReadoutText(isTerminalHomology, mode)}
        </p>
      </GibsonReadinessPanel>
      {notice !== null && (
        <WizardNotice
          kind="notice"
          testId="assembly-workspace-notice-vector"
          codeTestId="assembly-workspace-notice-vector-code"
          code={notice.code}
        >
          {notice.message}
        </WizardNotice>
      )}
      <VectorPlanNotice plan={plan} duplicatePlanError={duplicatePlanError} />
    </WizardQuadrant>
  );
}

/** The region control's derived labels and visibility, from one gesture state. */
export function vectorRegionView(args: {
  readonly region: VectorRegionChoice;
  readonly range: Span | null;
  readonly source: MoleculeDocument | undefined;
}): {
  readonly rangeAvailable: boolean;
  readonly selectionLabel: string;
  readonly insertionLabel: string;
  readonly insertionAvailable: boolean;
  readonly showPosition: boolean;
  readonly showLinearise: boolean;
} {
  const rangeAvailable = args.range !== null && args.range.kind === "range";
  const circular = args.source?.topology === "circular";
  return {
    rangeAvailable,
    selectionLabel: regionChoiceLabel(args.range),
    insertionLabel: args.range === null ? "the typed position" : String(args.range.start + 1),
    insertionAvailable: circular,
    showPosition:
      args.region !== "selection" &&
      (args.region === "insertion" || (circular && args.region === "whole")),
    showLinearise: args.region === "whole" && circular,
  };
}

/** The terminal-homology vector setup: linearisation, cuts, PCR pair. */
export function GibsonVectorSetup({
  mode,
  requiresPcr,
  factsText,
  pcrHint = null,
  rangeAvailable,
  onChooseMode,
  onMarkModeChosen,
  cutProps,
  pcrProps,
  sourceTopology,
}: {
  readonly mode: VectorLinearization;
  /** The resolved preparation is a PCR preparation (never read from the radio). */
  readonly requiresPcr: boolean;
  readonly factsText: string | null;
  readonly pcrHint?: string | null;
  readonly rangeAvailable: boolean;
  readonly onChooseMode: (mode: VectorLinearization) => void;
  readonly onMarkModeChosen: () => void;
  readonly cutProps: JSX.Element | null;
  readonly pcrProps: JSX.Element | null;
  readonly sourceTopology: MoleculeDocument["topology"] | undefined;
}): JSX.Element {
  return (
    <>
      <VectorLinearizationFieldset
        mode={mode}
        factsText={factsText}
        pcrHint={pcrHint}
        rangeAvailable={rangeAvailable}
        onChoose={onChooseMode}
        onMarkChosen={onMarkModeChosen}
      />
      {mode === "restriction" && cutProps}
      {(mode === "pcr" || requiresPcr) && pcrProps}
      {mode === "direct" && sourceTopology === "circular" && (
        <p className="modal__hint" data-testid="assembly-gibson-direct-refusal">
          A circular vector cannot be used directly as the linearized vector; linearize it with a
          restriction enzyme or by PCR.
        </p>
      )}
    </>
  );
}

/** The non-terminal-homology vector region controls. */
export function VectorRegionSetup({
  region,
  view,
  positionText,
  linearise,
  onRegion,
  onPositionText,
  onLinearise,
}: {
  readonly region: VectorRegionChoice;
  readonly view: ReturnType<typeof vectorRegionView>;
  readonly positionText: string;
  readonly linearise: boolean;
  readonly onRegion: (region: VectorRegionChoice) => void;
  readonly onPositionText: (text: string) => void;
  readonly onLinearise: (checked: boolean) => void;
}): JSX.Element {
  return (
    <>
      <VectorRegionRadios
        region={region}
        rangeAvailable={view.rangeAvailable}
        selectionLabel={view.selectionLabel}
        insertionLabel={view.insertionLabel}
        insertionAvailable={view.insertionAvailable}
        onRegion={onRegion}
      />
      <VectorRegionExtras
        showPosition={view.showPosition}
        positionText={positionText}
        showLinearise={view.showLinearise}
        linearise={linearise}
        onPositionText={onPositionText}
        onLinearise={onLinearise}
      />
    </>
  );
}

export interface VectorStepProps {
  readonly source: MoleculeDocument | undefined;
  readonly documentId: string;
  readonly selection: Span | null;
  readonly range: Span | null;
  readonly sites: readonly WorkspaceRow[];
  readonly sitesReason: string | null;
  readonly plan: PartPlanOutcome;
  readonly facts: string | null;
  readonly planFactsText: string | null;
  /** The orchestrator's readiness; absent until the dialog is wired. */
  readonly readiness?: AssemblyReadiness | undefined;
  readonly navigationAction?: ReadinessAction | undefined;
  readonly onRemedyTarget?: ((target: RemedyTarget) => void) | undefined;
  readonly productSummary?: ProductReadinessSummary | null | undefined;
  readonly offerOrder: readonly MoleculeDocument[];
  readonly recent: readonly RecentEntry[];
  readonly sourceBusy: boolean;
  readonly sourceListOpen: "vector" | "fragment" | null;
  readonly isGoldenGate: boolean;
  readonly enzyme: string;
  readonly enzymeOptions?: typeof GOLDEN_GATE_ENZYME_OPTIONS | undefined;
  readonly onOpenGoldenGateSettings?: (() => void) | undefined;
  readonly enzymeDetails: ReturnType<typeof goldenGateEnzymeOption>;
  readonly digest: GoldenGateDigestChoice;
  readonly digestChoices: ReturnType<typeof goldenGateDigestOptions>;
  readonly digestProblem: NamedError | null;
  readonly regionText: string | null;
  readonly isTerminalHomology: boolean;
  /** The projected Golden Gate vector preparation, when this is a Golden Gate flow. */
  readonly goldenGatePreparation?: GoldenGateVectorPreparation | null;
  /** The separate Golden Gate preparation layer over the source map. */
  readonly goldenGateOverlay?: GoldenGateOverlay | null;
  /** Resolved product junctions, when a Golden Gate product is selected. */
  readonly goldenGateResolvedJunctions?: readonly GibsonProductJunction[];
  readonly mode: VectorLinearization;
  readonly cutEnzyme: string;
  readonly cutEnzyme2: string;
  readonly selectedSite: VectorInsertionSite | null;
  readonly captureSites: readonly VectorInsertionSite[];
  readonly pcrHint: string;
  /** Label of the Vector PCR design control; defaults to the vector-only redesign. */
  readonly vectorDesignLabel?: string | undefined;
  readonly designingVector: boolean;
  readonly primerDesign: VectorPrimerDesign | null;
  /** The last vector pair the science accepted; display-only. */
  readonly vectorPrimerLastValid?: VectorPrimerDesign | null;
  readonly primerError: NamedError | null;
  /** One patch per keystroke for an edited vector pair; the parent owns state. */
  readonly onEditVectorPrimer?:
    | ((
        side: "forward" | "reverse",
        patch: { readonly name?: string; readonly sequence?: string },
      ) => void)
    | undefined;
  /** The revalidation refusal for an edited vector pair, if any. */
  readonly vectorPrimerEditRefusal?: NamedError | null;
  /** Explicit text when the vector template/region moved since the design. */
  readonly vectorPrimerStaleReason?: string | null;
  /** The science's nearest-candidate fallback for the vector pair. */
  readonly vectorPrimerBestEffort?: boolean | null;
  /** The annealing target the vector pair was chosen against. */
  readonly vectorPrimerTargetTmCelsius?: number | null;
  /** True when the vector pair on screen came from a manual edit. */
  readonly vectorPrimerEdited?: boolean;
  readonly orientation: Orientation;
  readonly region: VectorRegionChoice;
  readonly positionText: string;
  readonly linearise: boolean;
  /**
   * The closing-junction intent, moved here from the Product tab. Optional so
   * an unwired coordinator keeps the shipped step unchanged.
   */
  readonly productTopology?: ProductTopology | undefined;
  readonly onProductTopologyChange?: ((topology: ProductTopology) => void) | undefined;
  readonly workspaceNotice: NamedError | null;
  readonly onChangeSelection: (span: Span | null) => void;
  readonly onSelectionRefused: (code: string, message: string) => void;
  readonly onChooseDocument: (documentId: string) => void;
  readonly onToggleSourceList: () => void;
  readonly onBrowse: () => void;
  readonly onChooseRecent: (recentId: string) => void;
  /** Open one OS-dropped file and select the resulting document as the vector. */
  readonly onDropFile: (file: File) => void;
  readonly onEnzyme: (name: string) => void;
  readonly onDigest: (choice: GoldenGateDigestChoice) => void;
  readonly onChooseMode: (mode: VectorLinearization) => void;
  readonly onMarkModeChosen: () => void;
  readonly onCutEnzyme: (name: string) => void;
  readonly onCutEnzyme2: (name: string) => void;
  readonly onSite: (key: string) => void;
  readonly onDesignVector: () => void;
  readonly onRegion: (region: VectorRegionChoice) => void;
  readonly onPositionText: (text: string) => void;
  readonly onLinearise: (checked: boolean) => void;
  readonly onOrientation: (orientation: Orientation) => void;
}

/** One reading-order block of the Vector configuration column. */
function VectorConfigSection({
  hierarchy,
  children,
}: {
  readonly hierarchy: "source" | "method" | "range" | "summary" | "options";
  readonly children: ReactNode;
}): JSX.Element {
  return (
    <div className="assembly-config__section" data-hierarchy={hierarchy}>
      {children}
    </div>
  );
}

/** The Vector inspector's one projection of source, region and frozen prep facts. */
// eslint-disable-next-line complexity -- GX wave: The inspector projects one frozen preparation fact set; its branches are labels, not derived biology.
export function vectorSourceInspectorInput(props: VectorStepProps): SourceInspectorInput {
  const facts = props.plan.ok ? (props.plan.facts ?? null) : null;
  const preparationLabel = facts
    ? describeVectorPreparation(facts)
    : props.plan.ok
      ? `Planned vector · ${grouped(props.plan.part.length)} bp`
      : "Preparation not resolved";
  const preparedLength = facts?.retainedLength ?? (props.plan.ok ? props.plan.part.length : null);
  const circular = props.source?.topology === "circular";
  return {
    scope: "vector",
    sourceName: props.source?.name ?? null,
    sourceLength: props.source?.residues.length ?? null,
    topology: props.source?.topology ?? null,
    selection: props.selection,
    preparationLabel,
    preparedLength,
    // Reason: an intact circular input is never a prepared linear part; only a
    // supported preparation (digest or PCR) may open it for assembly.
    circularNeedsPreparation: circular && props.isTerminalHomology && props.mode === "direct",
  };
}

/** The source port and its one compact inspector: the first decision in the column. */
function VectorSourceControls({ props }: { readonly props: VectorStepProps }): JSX.Element {
  return (
    <VectorConfigSection hierarchy="source">
      <VectorSourceField
        documentId={props.documentId}
        offerOrder={props.offerOrder}
        recent={props.recent}
        busy={props.sourceBusy}
        listOpen={props.sourceListOpen === "vector"}
        onDocument={props.onChooseDocument}
        onToggleList={props.onToggleSourceList}
        onBrowse={props.onBrowse}
        onChooseRecent={props.onChooseRecent}
        onDropFile={props.onDropFile}
        onDropRefusal={(code) => {
          props.onSelectionRefused(code, SOURCE_DROP_REFUSALS[code]);
        }}
      />
      <details className="assembly-vector-disclosure" data-testid="assembly-vector-source-details">
        <summary data-testid="assembly-vector-source-details-summary">Source details</summary>
        <SourceInspector
          input={vectorSourceInspectorInput(props)}
          testId="assembly-vector-source-inspector"
        />
      </details>
    </VectorConfigSection>
  );
}

/**
 * The lower-left panel's preparation facts, read only from the frozen vector
 * preparation. A digest names its physical ends, a PCR names its opening and
 * pair, and a declared linear source reports that PCR is not required. It never
 * draws a second copy of the source workspace.
 */
// eslint-disable-next-line complexity, sonarjs/cognitive-complexity -- GX wave: Each supported preparation owns a distinct control set; the branch count is the contract, not incidental nesting.
export function VectorPreparationPanel({
  facts,
  requiresPcr,
  hasDesign,
  sourceLength,
  testId,
}: {
  readonly facts: VectorPreparationFacts | null;
  readonly requiresPcr: boolean;
  readonly hasDesign: boolean;
  readonly sourceLength: number | null;
  readonly testId: string;
}): JSX.Element {
  const kind = facts?.preparation.kind ?? "none";
  const source =
    sourceLength === null ? "Source length unavailable" : `Source ${grouped(sourceLength)} bp`;
  const prepared =
    facts === null ? "Prepared length unavailable" : `Prepared ${grouped(facts.retainedLength)} bp`;
  const ends =
    facts?.digestEnds.map(
      (end) => `${end.enzyme} ${end.side} ${end.overhang.polarity} ${end.overhang.length} nt`,
    ) ?? [];
  const detail =
    facts === null
      ? "Preparation not resolved."
      : ends.length > 0
        ? `Prepared ends · ${ends.join(" · ")}`
        : requiresPcr
          ? `PCR opens the source at position ${grouped((facts.junction?.position ?? 0) + 1)} · ${
              hasDesign ? "the pair is in the workbench above" : "Design PCR primers"
            }.`
          : kind === "direct-linear"
            ? "PCR not required · the source is an already prepared linear DNA."
            : describeVectorPreparation(facts);
  return (
    <div
      className="assembly-prep-panel"
      data-testid={testId}
      data-preparation={kind}
      data-requires-pcr={requiresPcr}
    >
      <p className="modal__hint" data-testid={`${testId}-lengths`}>
        {source} · {prepared}
      </p>
      <p className="modal__hint" data-testid={`${testId}-detail`}>
        {detail}
      </p>
    </div>
  );
}

/** The typed range block, after the method it refines. */
function VectorRangeSection({ props }: { readonly props: VectorStepProps }): JSX.Element | null {
  if (!props.isTerminalHomology || props.source === undefined) return null;
  return (
    <VectorConfigSection hierarchy="range">
      <VectorRangeFields
        selection={props.selection}
        sourceLength={props.source.residues.length}
        sourceTopology={props.source.topology}
        onSelection={props.onChangeSelection}
      />
    </VectorConfigSection>
  );
}

/** The concise retained/removed/PCR summary, after source, method and range. */
function VectorPreparationSection({
  props,
}: {
  readonly props: VectorStepProps;
}): JSX.Element | null {
  if (!props.isTerminalHomology) return null;
  return (
    <VectorConfigSection hierarchy="summary">
      <GibsonPreparationPanel
        plan={props.plan}
        readiness={props.readiness}
        sourceName={props.source?.name ?? null}
        sourceLength={props.source?.residues.length ?? null}
        sourceTopology={props.source?.topology ?? null}
      />
    </VectorConfigSection>
  );
}

/**
 * The typed vector source range, 1-based inclusive.
 *
 * The map is the primary gesture, but a large replacement interval cannot
 * always be dragged on a circular map in one go; typing the exact range keeps
 * the plan and the visible selection in agreement. The editor applies a draft
 * atomically, so invalid text never silently keeps the old plan.
 */
function VectorRangeFields({
  selection,
  sourceLength,
  sourceTopology,
  onSelection,
}: {
  readonly selection: Span | null;
  readonly sourceLength: number;
  readonly sourceTopology: "linear" | "circular";
  readonly onSelection: (span: Span | null) => void;
}): JSX.Element {
  return (
    <TypedRangeEditor
      testIdPrefix="assembly-vector-range"
      applied={selection}
      sourceLength={sourceLength}
      topology={sourceTopology}
      fromLabel="Vector range from (1-based)"
      toLabel="Vector range to (inclusive)"
      remedyFocus="range-editor:vector"
      onApply={onSelection}
    />
  );
}

/** The mode's linearisation controls: Golden Gate, Gibson, or the In-Fusion region. */
function VectorSetupSection({
  props,
  regionView,
  requiresPcr,
}: {
  readonly props: VectorStepProps;
  readonly regionView: ReturnType<typeof vectorRegionView>;
  readonly requiresPcr: boolean;
}): JSX.Element {
  return (
    <>
      {props.isGoldenGate && (
        <GoldenGateVectorFieldset
          enzyme={props.enzyme}
          enzymeOptions={props.enzymeOptions}
          onOpenSettings={props.onOpenGoldenGateSettings}
          details={props.enzymeDetails}
          digest={props.digest}
          digestChoices={props.digestChoices}
          digestProblem={props.digestProblem}
          regionText={props.regionText}
          onEnzyme={props.onEnzyme}
          onDigest={props.onDigest}
        />
      )}
      {props.isTerminalHomology && (
        <GibsonVectorSetup
          mode={props.mode}
          requiresPcr={requiresPcr}
          factsText={props.planFactsText}
          pcrHint={props.mode === "pcr" || requiresPcr ? props.pcrHint : null}
          rangeAvailable={regionView.rangeAvailable}
          onChooseMode={props.onChooseMode}
          onMarkModeChosen={props.onMarkModeChosen}
          sourceTopology={props.source?.topology}
          cutProps={
            <VectorCutFieldset
              cutEnzyme={props.cutEnzyme}
              cutEnzyme2={props.cutEnzyme2}
              selectedSiteKey={siteKeyOf(props.selectedSite)}
              captureSites={props.captureSites}
              onCutEnzyme={props.onCutEnzyme}
              onCutEnzyme2={props.onCutEnzyme2}
              onSite={props.onSite}
            />
          }
          pcrProps={
            designInReadiness(props.readiness) ? null : (
              <VectorPcrFieldset
                hint={props.pcrHint}
                designing={props.designingVector}
                canDesign={!props.designingVector && props.plan.ok}
                onDesign={props.onDesignVector}
                {...(props.vectorDesignLabel === undefined
                  ? {}
                  : { label: props.vectorDesignLabel })}
                showDetails={false}
              />
            )
          }
        />
      )}
      {!props.isTerminalHomology && (
        <VectorRegionSetup
          region={props.region}
          view={regionView}
          positionText={props.positionText}
          linearise={props.linearise}
          onRegion={props.onRegion}
          onPositionText={props.onPositionText}
          onLinearise={props.onLinearise}
        />
      )}
    </>
  );
}

/** The Vector tab's configuration column: source, method, range, summary, options. */
export function VectorConfigQuadrant({
  props,
  regionView,
  requiresPcr,
}: {
  readonly props: VectorStepProps;
  readonly regionView: ReturnType<typeof vectorRegionView>;
  readonly requiresPcr: boolean;
}): JSX.Element {
  return (
    <WizardQuadrant quadrant="config" modifier="config" testId="assembly-quad-vector-config">
      <fieldset
        className="assembly-wizard__group assembly-vector-config"
        data-testid="assembly-vector"
      >
        <legend>Vector</legend>
        <VectorSourceControls props={props} />
        <VectorConfigSection hierarchy="method">
          <VectorSetupSection props={props} regionView={regionView} requiresPcr={requiresPcr} />
        </VectorConfigSection>
        {props.isTerminalHomology ? (
          <details
            className="assembly-vector-disclosure"
            data-testid="assembly-vector-secondary-details"
          >
            <summary
              data-testid="assembly-vector-secondary-details-summary"
              data-remedy-focus="action:vector-range"
            >
              {props.mode === "replace-region"
                ? `Replace ${selectedRegionText(props.selection, props.source?.residues.length ?? null)} · edit range`
                : "Range and preparation details"}
            </summary>
            <VectorRangeSection props={props} />
            <VectorPreparationSection props={props} />
          </details>
        ) : null}
        <VectorConfigSection hierarchy="options">
          {showsClosingIntent(props) &&
            props.productTopology !== undefined &&
            props.onProductTopologyChange !== undefined && (
              <ProductTopologyChoice
                compact
                productTopology={props.productTopology}
                onProductTopologyChange={props.onProductTopologyChange}
                testIdPrefix="assembly-intent"
                remedyFocus="action:product-topology"
              />
            )}
          <VectorOrientationField
            orientation={props.orientation}
            onOrientation={props.onOrientation}
          />
        </VectorConfigSection>
      </fieldset>
    </WizardQuadrant>
  );
}

/** The first supplied value; the vector flags may come from props or the design. */
function firstDefined<T>(...values: readonly (T | null | undefined)[]): T | null {
  for (const value of values) {
    if (value !== null && value !== undefined) return value;
  }
  return null;
}

/** The lower-left primer slot: only a terminal-homology preparation has one. */
function vectorPrimerSlot(props: VectorStepProps, requiresPcr: boolean): JSX.Element | null {
  if (!props.isTerminalHomology) return null;
  if (
    !shouldRenderVectorPrimerPanel({
      requiresPcr,
      design: props.primerDesign,
      lastValid: props.vectorPrimerLastValid ?? null,
      error: props.primerError,
      designing: props.designingVector,
      staleReason: props.vectorPrimerStaleReason ?? null,
      editRefusal: props.vectorPrimerEditRefusal ?? null,
    })
  ) {
    return null;
  }
  return (
    <VectorPrimerPanelSlot
      // `planVectorPcr` measures the pair on the original molecule, so the
      // bindings are already source coordinates and must not be rotated again.
      origin={0}
      sourceLength={sourceLengthOf(props.source)}
      design={props.primerDesign}
      lastValid={props.vectorPrimerLastValid ?? null}
      error={props.primerError}
      designing={props.designingVector}
      orientation={props.orientation}
      requiresPcr={requiresPcr}
      onEdit={props.onEditVectorPrimer}
      editRefusal={props.vectorPrimerEditRefusal}
      staleReason={props.vectorPrimerStaleReason}
      bestEffort={firstDefined(props.vectorPrimerBestEffort, props.primerDesign?.bestEffort)}
      targetTmCelsius={firstDefined(
        props.vectorPrimerTargetTmCelsius,
        props.primerDesign?.targetTmCelsius,
      )}
      edited={props.vectorPrimerEdited}
    />
  );
}

export function VectorStepPanel(props: VectorStepProps): JSX.Element {
  const regionView = vectorRegionView({
    region: props.region,
    range: props.range,
    source: props.source,
  });
  const requiresPcr = preparationRequiresPcr(props.plan, props.readiness);
  return (
    <>
      <WizardQuadrants testId="assembly-quad-vector" layout="vector">
        <VectorWorkspaceQuadrant
          source={props.source}
          documentId={props.documentId}
          selection={props.selection}
          sites={props.sites}
          sitesReason={props.sitesReason}
          onSelectionChange={props.onChangeSelection}
          onSelectionRefused={props.onSelectionRefused}
          preparationOverlay={props.goldenGateOverlay ?? null}
        />
        <VectorConfigQuadrant props={props} regionView={regionView} requiresPcr={requiresPcr} />
        <VectorSchematicQuadrant
          isTerminalHomology={props.isTerminalHomology}
          plan={props.plan}
          source={props.source}
          primer={props.primerDesign}
          orientation={props.orientation}
          primerSlot={vectorPrimerSlot(props, requiresPcr)}
          requiresPcr={requiresPcr}
          goldenGate={
            props.isGoldenGate &&
            props.goldenGatePreparation !== undefined &&
            props.goldenGatePreparation !== null
              ? {
                  preparation: props.goldenGatePreparation,
                  enzyme: props.enzyme,
                  resolvedJunctions: props.goldenGateResolvedJunctions ?? [],
                }
              : null
          }
        />
        <VectorValidationQuadrant
          navigationAction={props.navigationAction}
          plan={props.plan}
          facts={props.facts}
          notice={props.workspaceNotice}
          selection={props.selection}
          isTerminalHomology={props.isTerminalHomology}
          mode={props.mode}
          readiness={props.readiness}
          onRemedyTarget={props.onRemedyTarget}
          productSummary={props.productSummary}
          designingVector={props.designingVector}
          onDesignVector={props.onDesignVector}
        />
      </WizardQuadrants>
    </>
  );
}
