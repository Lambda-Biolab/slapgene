/**
 * TA / GC / TOPO physical-end cloning wizard.
 *
 * One dialog driven by the mode union. It reuses the shared shell, quadrants,
 * workspace, product inspector, reaction schematic, junction panel, notices,
 * source controls and footer. Science remains the authority: every product,
 * end compatibility refusal, junction offset and closing join comes from the
 * registered operation. Explicit end declarations are session-local, bound to
 * the selected document revision, and never inferred from terminal residues.
 */
import { useEffect, useMemo, useRef, useState, type JSX } from "react";
import { moleculeDocumentFromDraft, type MoleculeDocument, type Span } from "@slapgene/core";

import type {
  CreateDocumentPayload,
  DocumentCreateResponse,
  RecentEntry,
} from "../../../../shared/ipc";
import { useDialogFocus } from "../../dialog-focus";
import {
  endsToDraft,
  EMPTY_END_DRAFT,
  PhysicalCloningSourcePanel,
  type EndDraft,
} from "./physical-cloning-source-panel";
import {
  declareSourceEnds,
  formatDnaEnd,
  modeEndPreset,
  type DeclaredEnds,
  type DeclaredSource,
  type PhysicalCloningMode,
  type PhysicalCloningRole,
} from "../../prepared-end-declaration";
import {
  PHYSICAL_CLONING_MODES,
  buildPhysicalCloningRequest,
  defaultPhysicalCloningProductName,
  physicalCloningInputKey,
  physicalCloningReadiness,
  physicalCloningScienceEngine,
  runPhysicalCloning,
  type PhysicalCloningCandidate,
  type PhysicalCloningOutcome,
  type PhysicalCloningReadiness,
  type PhysicalCloningSourceInput,
} from "../../physical-cloning-model";
import {
  physicalCloningCreateGuard,
  physicalCloningCreateSignature,
  physicalCloningCreation,
  type PhysicalCloningCreationOutcome,
} from "../../physical-cloning-creation";
import {
  physicalCloningJunctionViews,
  physicalCloningSchematicView,
  type PhysicalCloningJunctionView,
} from "../../physical-cloning-projection";
import { panelJunctions } from "../assembly/linear-junctions";
import type { CreatePlan } from "../assembly/assembly-helpers";
import type { ProductSelection } from "../assembly/product-inspection-model";
import { ProductInspector } from "../assembly/product-inspector";
import { JunctionPanel } from "../wizard/JunctionPanel";
import type { SelectedJunctionItem } from "../wizard/JunctionPanelSurface";
import { OrientationButtons } from "../wizard/source-controls";
import { ReactionSchematic } from "../wizard/ReactionSchematic";
import { SelectableWorkspace } from "../wizard/SelectableWorkspace";
import { WizardFooter } from "../wizard/WizardFooter";
import { WizardQuadrant, WizardQuadrants } from "../wizard/WizardQuadrants";
import { WizardShell } from "../wizard/WizardShell";
import { SOURCE_DROP_REFUSALS, type SourceDropRefusalCode } from "../wizard/SourcePorts";

const STEPS = [
  { id: "vector", label: "Vector" },
  { id: "fragment", label: "Fragment" },
  { id: "product", label: "Product" },
] as const;

type PhysicalCloningStep = (typeof STEPS)[number]["id"];
const TEST_PREFIX = "physical-cloning";

interface PhysicalCloningDialogProps {
  readonly mode: PhysicalCloningMode;
  readonly documents: readonly MoleculeDocument[];
  readonly activeDocument: MoleculeDocument | null;
  readonly busy: boolean;
  readonly recent: readonly RecentEntry[];
  readonly onOpenRecent: (recentId: string) => Promise<string | null>;
  readonly onSelectFile: () => Promise<string | null>;
  readonly onDropSource: (file: File) => Promise<string | null>;
  readonly suspended?: boolean;
  readonly onCreate: (payload: CreateDocumentPayload) => Promise<DocumentCreateResponse | null>;
  readonly onClose: () => void;
}

interface StoredJunctionInspection {
  readonly key: string | null;
  readonly selectedId: string | null;
  readonly detailOpen: boolean;
  readonly openerRequest: { readonly testid: string } | null;
  readonly item: SelectedJunctionItem | null;
}

const EMPTY_INSPECTION: StoredJunctionInspection = {
  key: null,
  selectedId: null,
  detailOpen: false,
  openerRequest: null,
  item: null,
};

function sourceHint(mode: PhysicalCloningMode): JSX.Element {
  const spec = PHYSICAL_CLONING_MODES[mode];
  return (
    <>
      Runs the in-process <code>{spec.operation}</code> operation over two prepared linear DNA
      documents. Both sources must already be linear; declare each physical end explicitly as a
      5&apos; or 3&apos; overhang or blunt. Terminal residues are never read as ends and no base is
      added, trimmed or inferred. The science diagnostics and products are authoritative and shown
      verbatim.
    </>
  );
}

function technicalLimits(mode: PhysicalCloningMode): JSX.Element {
  const spec = PHYSICAL_CLONING_MODES[mode];
  return (
    <div className="assembly-limits" data-testid={`${TEST_PREFIX}-limits`}>
      <h3>Model and limits</h3>
      <ul>
        <li>
          The operation is <code>{spec.operation}</code>: prepared residues and declared ends in,
          circular product candidates and validated joins out. No terminal-letter inference, base
          addition or trimming is simulated.
        </li>
        <li>
          Declarations are session-local and bound to the selected document&apos;s id, revision,
          molecule and linear topology. Closing and reopening discards them; a changed source
          revision refuses create until the ends are declared again.
        </li>
        <li>
          Raw circular sources are refused with explicit linearisation routes (Digest into
          Fragments, PCR, Set Topology to linear). The wizard never rotates or sets topology
          silently.
        </li>
        <li>
          No commercial vector library, tutorial media, in-wizard PCR or directional TOPO primer
          design, or fabricated product primer is part of this wizard.
        </li>
      </ul>
    </div>
  );
}

function SourceOverview({
  mode,
  vectorDocument,
  vectorDeclaration,
  insertDocument,
  insertDeclaration,
}: {
  readonly mode: PhysicalCloningMode;
  readonly vectorDocument: MoleculeDocument | null;
  readonly vectorDeclaration: DeclaredSource | null;
  readonly insertDocument: MoleculeDocument | null;
  readonly insertDeclaration: DeclaredSource | null;
}): JSX.Element {
  const spec = PHYSICAL_CLONING_MODES[mode];
  return (
    <section
      className="cloning-overview"
      aria-labelledby={`${TEST_PREFIX}-overview-title`}
      data-testid={`${TEST_PREFIX}-overview`}
      data-state="pending"
    >
      <h3 className="cloning-cell__title" id={`${TEST_PREFIX}-overview-title`}>
        {spec.title} overview
      </h3>
      <ReactionSchematic
        view={{
          state: "pending",
          note: `No product is published until both ${spec.operation} substrates declare their ends and the operation answers.`,
          topology: "circular",
          productLength: null,
          contributions: [],
          joins: [],
        }}
        testIdPrefix={TEST_PREFIX}
      />
      <ul className="cloning-overview__parts" aria-label="Declared sources">
        {(["vector", "insert"] as const).map((role) => {
          const document = role === "vector" ? vectorDocument : insertDocument;
          const declaration = role === "vector" ? vectorDeclaration : insertDeclaration;
          return (
            <li key={role} data-testid={`${TEST_PREFIX}-overview-${role}`}>
              {role === "vector" ? "Vector" : "Insert"}:{" "}
              {document === null
                ? "not selected"
                : `${document.name} · ${document.residues.length} bp`}
              {declaration === null
                ? " · ends pending"
                : ` · ${formatDnaEnd(declaration.leftEnd)} → ${formatDnaEnd(declaration.rightEnd)}`}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function readinessTitle(phase: PhysicalCloningReadiness["phase"]): string {
  if (phase === "ready") return "Ready";
  return phase === "refused" ? "Cannot clone yet" : "Pending";
}

function ReadySummary({
  candidate,
}: {
  readonly candidate: PhysicalCloningCandidate | null;
}): JSX.Element {
  return (
    <p
      className="modal__hint cloning-readiness__summary"
      role="status"
      data-testid={`${TEST_PREFIX}-ready`}
    >
      {candidate === null
        ? "Ready."
        : `${candidate.length.toLocaleString("en-US")} bp circular product (${candidate.orientationLabel}).`}
    </p>
  );
}

function BlockerNotice({
  readiness,
}: {
  readonly readiness: PhysicalCloningReadiness;
}): JSX.Element {
  const blocker = readiness.blocker;
  if (blocker === null) return <ReadySummary candidate={readiness.selectedCandidate} />;
  const science = blocker.origin === "science";
  return (
    <>
      <p
        className={readiness.phase === "refused" ? "modal__error" : "modal__hint"}
        role={science ? "alert" : "status"}
        data-testid={`${TEST_PREFIX}-blocker`}
        data-science-refusal={readiness.scienceRefusal !== null ? "true" : "false"}
      >
        <span data-testid={`${TEST_PREFIX}-blocker-code`}>{blocker.code}</span>: {blocker.message}
      </p>
      <p className="modal__hint" data-testid={`${TEST_PREFIX}-remedy`}>
        {blocker.remedy}
      </p>
    </>
  );
}

function CreationNotices({
  creationOutcome,
  createError,
}: {
  readonly creationOutcome: PhysicalCloningCreationOutcome | null;
  readonly createError: string | null;
}): JSX.Element {
  const creationFailure = creationOutcome !== null && !creationOutcome.ok ? creationOutcome : null;
  const creationSuccess = creationOutcome !== null && creationOutcome.ok ? creationOutcome : null;
  return (
    <>
      {creationSuccess === null ? null : (
        <p className="modal__hint" data-testid={`${TEST_PREFIX}-readiness-annotations`}>
          {String(creationSuccess.features.length)} feature
          {creationSuccess.features.length === 1 ? "" : "s"} mapped,{" "}
          {String(creationSuccess.partial.length)} partial,{" "}
          {String(creationSuccess.excluded.length)} excluded.
        </p>
      )}
      {creationFailure === null ? null : (
        <p className="modal__error" role="alert" data-testid={`${TEST_PREFIX}-creation-refusal`}>
          <span data-testid={`${TEST_PREFIX}-creation-refusal-code`}>{creationFailure.code}</span>:{" "}
          {creationFailure.message}
        </p>
      )}
      {createError === null ? null : (
        <p className="modal__error" role="alert" data-testid={`${TEST_PREFIX}-create-error`}>
          {createError}
        </p>
      )}
    </>
  );
}

function ReadinessPanel({
  readiness,
  creationOutcome,
  createError,
}: {
  readonly readiness: PhysicalCloningReadiness;
  readonly creationOutcome: PhysicalCloningCreationOutcome | null;
  readonly createError: string | null;
}): JSX.Element {
  return (
    <section
      className="cloning-readiness"
      aria-labelledby={`${TEST_PREFIX}-readiness-title`}
      data-testid={`${TEST_PREFIX}-readiness`}
      data-state={readiness.phase}
      data-blocker-origin={readiness.blocker?.origin ?? ""}
    >
      <h3 className="cloning-cell__title" id={`${TEST_PREFIX}-readiness-title`}>
        {readinessTitle(readiness.phase)}
      </h3>
      <BlockerNotice readiness={readiness} />
      <CreationNotices creationOutcome={creationOutcome} createError={createError} />
    </section>
  );
}

function CandidateChoice({
  mode,
  outcome,
  selectedCandidate,
  selectedIndex,
  busy,
  onSelectCandidate,
}: {
  readonly mode: PhysicalCloningMode;
  readonly outcome: PhysicalCloningOutcome | null;
  readonly selectedCandidate: PhysicalCloningCandidate | null;
  readonly selectedIndex: number | null;
  readonly busy: boolean;
  readonly onSelectCandidate: (index: number) => void;
}): JSX.Element | null {
  if (outcome === null || !outcome.ok) return null;
  const spec = PHYSICAL_CLONING_MODES[mode];
  if (spec.candidateMode === "forward-only") {
    const single = selectedCandidate;
    return (
      <section
        className="cloning-section"
        aria-label="Directional TOPO product"
        data-testid={`${TEST_PREFIX}-single-candidate`}
      >
        <h3 className="cloning-cell__title">Product</h3>
        <p className="modal__hint">
          {single === null
            ? "Waiting for the single forward product."
            : `Forward product · ${single.length.toLocaleString("en-US")} bp · circular. Directional TOPO returns one forward-only candidate; no reverse orientation is offered.`}
        </p>
      </section>
    );
  }
  return (
    <section
      className="cloning-section"
      aria-label="Insert orientation candidates"
      data-testid={`${TEST_PREFIX}-candidates`}
    >
      <h3 className="cloning-cell__title">Choose a candidate</h3>
      <p className="modal__hint">
        Both insert orientations are published unranked; choose one explicitly before cloning.
      </p>
      <ul className="cloning-insert-list" aria-label="Product candidates">
        {outcome.candidates.map((candidate) => (
          <li key={candidate.index} className="cloning-insert">
            <label className="cloning-cut__label">
              <input
                type="radio"
                name={`${TEST_PREFIX}-candidate`}
                value={String(candidate.index)}
                checked={selectedIndex === candidate.index}
                disabled={busy}
                onChange={() => {
                  onSelectCandidate(candidate.index);
                }}
                data-testid={`${TEST_PREFIX}-candidate-${String(candidate.index)}`}
              />
              <span>
                Candidate {candidate.index + 1}: {candidate.orientationLabel} orientation ·{" "}
                {candidate.length.toLocaleString("en-US")} bp · circular
              </span>
            </label>
          </li>
        ))}
      </ul>
      {selectedCandidate === null ? null : (
        <OrientationButtons
          label="Insert orientation"
          testId={`${TEST_PREFIX}-orientation`}
          value={selectedCandidate.orientation === 1 ? "+" : "-"}
          onChange={(value) => {
            const targetOrientation = value === "+" ? 1 : -1;
            const target = outcome.candidates.find(
              (candidate) => candidate.orientation === targetOrientation,
            );
            if (target !== undefined) onSelectCandidate(target.index);
          }}
        />
      )}
    </section>
  );
}

function DeclaredSourceLine({
  role,
  document,
  declaration,
}: {
  readonly role: "vector" | "insert";
  readonly document: MoleculeDocument | null;
  readonly declaration: DeclaredSource | null;
}): JSX.Element {
  const name = document?.name ?? "not selected";
  if (declaration === null) {
    return (
      <p className="modal__hint" data-testid={`${TEST_PREFIX}-product-${role}-ends`}>
        {role === "vector" ? "Vector" : "Insert"}: {name} · ends pending
      </p>
    );
  }
  const length = document?.residues.length ?? declaration.length;
  return (
    <p className="modal__hint" data-testid={`${TEST_PREFIX}-product-${role}-ends`}>
      {role === "vector" ? "Vector" : "Insert"}: {name} · {formatDnaEnd(declaration.leftEnd)} →{" "}
      {formatDnaEnd(declaration.rightEnd)} · {String(length)} bp
    </p>
  );
}

function SelectedProductSummary({
  mode,
  candidate,
}: {
  readonly mode: PhysicalCloningMode;
  readonly candidate: PhysicalCloningCandidate;
}): JSX.Element {
  const spec = PHYSICAL_CLONING_MODES[mode];
  return (
    <section className="cloning-section" data-testid={`${TEST_PREFIX}-candidate-summary`}>
      <h3 className="cloning-cell__title">Selected product</h3>
      <dl className="cloning-facts">
        <div className="cloning-fact">
          <dt>Operation</dt>
          <dd>{spec.operation}</dd>
        </div>
        <div className="cloning-fact">
          <dt>Orientation</dt>
          <dd>{candidate.orientationLabel}</dd>
        </div>
        <div className="cloning-fact">
          <dt>Length</dt>
          <dd>{candidate.length.toLocaleString("en-US")} bp</dd>
        </div>
        <div className="cloning-fact">
          <dt>Topology</dt>
          <dd>{candidate.topology}</dd>
        </div>
        <div className="cloning-fact">
          <dt>Junctions</dt>
          <dd>{String(candidate.junctions.length)}</dd>
        </div>
      </dl>
    </section>
  );
}

function AnnotationSummary({
  creationOutcome,
}: {
  readonly creationOutcome: PhysicalCloningCreationOutcome | null;
}): JSX.Element | null {
  if (creationOutcome === null || !creationOutcome.ok) return null;
  return (
    <section className="cloning-section" data-testid={`${TEST_PREFIX}-annotation-summary`}>
      <h3 className="cloning-cell__title">Annotations</h3>
      <p className="modal__hint">
        {String(creationOutcome.features.length)} mapped from source features;{" "}
        {String(creationOutcome.partial.length)} partial; {String(creationOutcome.excluded.length)}{" "}
        excluded. No primer is fabricated.
      </p>
    </section>
  );
}

function ProductConfigPanel({
  mode,
  outcome,
  selectedCandidate,
  selectedIndex,
  busy,
  vectorDocument,
  vectorDeclaration,
  insertDocument,
  insertDeclaration,
  creationOutcome,
  onSelectCandidate,
}: {
  readonly mode: PhysicalCloningMode;
  readonly outcome: PhysicalCloningOutcome | null;
  readonly selectedCandidate: PhysicalCloningCandidate | null;
  readonly selectedIndex: number | null;
  readonly busy: boolean;
  readonly vectorDocument: MoleculeDocument | null;
  readonly vectorDeclaration: DeclaredSource | null;
  readonly insertDocument: MoleculeDocument | null;
  readonly insertDeclaration: DeclaredSource | null;
  readonly creationOutcome: PhysicalCloningCreationOutcome | null;
  readonly onSelectCandidate: (index: number) => void;
}): JSX.Element {
  return (
    <div className="cloning-config" data-testid={`${TEST_PREFIX}-product-config`}>
      <section className="cloning-section">
        <h3 className="cloning-cell__title">Declared sources</h3>
        <DeclaredSourceLine
          role="vector"
          document={vectorDocument}
          declaration={vectorDeclaration}
        />
        <DeclaredSourceLine
          role="insert"
          document={insertDocument}
          declaration={insertDeclaration}
        />
      </section>
      <CandidateChoice
        mode={mode}
        outcome={outcome}
        selectedCandidate={selectedCandidate}
        selectedIndex={selectedIndex}
        busy={busy}
        onSelectCandidate={onSelectCandidate}
      />
      {selectedCandidate === null ? null : (
        <SelectedProductSummary mode={mode} candidate={selectedCandidate} />
      )}
      <AnnotationSummary creationOutcome={creationOutcome} />
    </div>
  );
}

function WorkspaceCell({
  document,
  role,
}: {
  readonly document: MoleculeDocument | null;
  readonly role: "vector" | "insert";
}): JSX.Element {
  const [selection, setSelection] = useState<Span | null>(null);
  const label = role === "vector" ? "Vector" : "Fragment";
  const title =
    document === null
      ? `${label} · no document`
      : `${label} · ${document.name} · ${document.residues.length.toLocaleString("en-US")} bp · ${document.topology}`;
  return (
    <SelectableWorkspace
      testId={`${TEST_PREFIX}-${role}-workspace`}
      document={document}
      selection={selection}
      onSelectionChange={setSelection}
      onSelectionRefused={() => undefined}
      sites={[]}
      sitesReason="This wizard reads the whole opened document and does not run an enzyme site search."
      title={title}
      noDocumentReason={`Choose a ${role} source to see its map.`}
      sitesEmptyMessage="No enzyme sites are loaded for this step."
      primersEmptyMessage="This document has no primers"
      fullOuterAnnotationLabels
    />
  );
}

function ProductDnaCell({
  payload,
  junctions,
  plan,
  selection,
  onSelectionChange,
  currentJunction,
  onOpenJunction,
  reasonWhenEmpty,
}: {
  readonly payload: CreateDocumentPayload | null;
  readonly junctions: readonly PhysicalCloningJunctionView[];
  readonly plan: CreatePlan | null;
  readonly selection: ProductSelection | null;
  readonly onSelectionChange: (next: ProductSelection | null) => void;
  readonly currentJunction: PhysicalCloningJunctionView | null;
  readonly onOpenJunction: (id: string, opener: string) => void;
  readonly reasonWhenEmpty: string;
}): JSX.Element {
  if (payload === null) {
    return (
      <div
        className="assembly-product-placeholder"
        data-testid={`${TEST_PREFIX}-product-placeholder`}
      >
        <h3 data-testid={`${TEST_PREFIX}-product-pending-heading`}>Product not yet available</h3>
        <p className="modal__hint" data-testid={`${TEST_PREFIX}-product-pending-note`}>
          {reasonWhenEmpty}
        </p>
      </div>
    );
  }
  return (
    <ProductInspector
      payload={payload}
      junctions={junctions}
      plan={plan}
      selection={selection}
      onSelectionChange={onSelectionChange}
      currentJunction={currentJunction}
      onOpenJunction={onOpenJunction}
      junctionOpenerTestId={(junction) =>
        `${TEST_PREFIX}-junction-select-${String(junction.index)}`
      }
    />
  );
}

function inspectorPlanOf(creation: PhysicalCloningCreationOutcome | null): CreatePlan | null {
  if (creation === null || !creation.ok) return null;
  return {
    ok: true,
    payload: creation.payload,
    pcrCreations: [],
    features: creation.features,
    primers: undefined,
    excluded: creation.excluded,
    partial: creation.partial,
    clipped: creation.clipped,
    identities: creation.identities,
    pcrDocuments: [],
    pcrDocumentRefusals: [],
  };
}

function productJunctionDocument(
  creation: PhysicalCloningCreationOutcome | null,
): MoleculeDocument | null {
  if (creation === null || !creation.ok) return null;
  return moleculeDocumentFromDraft({
    documentId: "physical-cloning-product-junctions",
    name: "Product",
    molecule: "dna",
    topology: creation.payload.topology,
    residues: creation.payload.residues,
    ...(creation.payload.features === undefined ? {} : { features: creation.payload.features }),
    ...(creation.payload.primers === undefined ? {} : { primers: creation.payload.primers }),
  });
}

// eslint-disable-next-line complexity, sonarjs/cognitive-complexity -- one dialog owns two source declarations, one science call, candidate selection, remap and one create
export function PhysicalCloningDialog({
  mode,
  documents,
  activeDocument,
  busy,
  recent,
  onOpenRecent,
  onSelectFile,
  onDropSource,
  suspended = false,
  onCreate,
  onClose,
}: PhysicalCloningDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const spec = PHYSICAL_CLONING_MODES[mode];
  const [step, setStep] = useState<PhysicalCloningStep>("vector");
  const dnaDocuments = useMemo(() => {
    const unique = new Map<string, MoleculeDocument>();
    if (activeDocument !== null && activeDocument.molecule === "dna") {
      unique.set(activeDocument.documentId, activeDocument);
    }
    for (const document of documents) {
      if (document.molecule === "dna") unique.set(document.documentId, document);
    }
    return [...unique.values()];
  }, [activeDocument, documents]);
  const [vectorId, setVectorId] = useState(() =>
    activeDocument !== null && activeDocument.molecule === "dna" ? activeDocument.documentId : "",
  );
  const [insertId, setInsertId] = useState("");
  const [vectorDeclaration, setVectorDeclaration] = useState<DeclaredSource | null>(null);
  const [insertDeclaration, setInsertDeclaration] = useState<DeclaredSource | null>(null);
  const [vectorDraft, setVectorDraft] = useState<EndDraft>(EMPTY_END_DRAFT);
  const [insertDraft, setInsertDraft] = useState<EndDraft>(EMPTY_END_DRAFT);
  const [sourceListOpen, setSourceListOpen] = useState<PhysicalCloningRole | null>(null);
  const [vectorNotice, setVectorNotice] = useState<string | null>(null);
  const [insertNotice, setInsertNotice] = useState<string | null>(null);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [editedName, setEditedName] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [createdSignature, setCreatedSignature] = useState<string | null>(null);
  const [science, setScience] = useState<{
    readonly key: string;
    readonly outcome: PhysicalCloningOutcome;
  } | null>(null);
  const [runningKey, setRunningKey] = useState<string | null>(null);
  const [productSelection, setProductSelection] = useState<ProductSelection | null>(null);
  const [inspection, setInspection] = useState<StoredJunctionInspection>(EMPTY_INSPECTION);
  const engine = useMemo(() => physicalCloningScienceEngine(), []);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const vectorDocument = dnaDocuments.find((document) => document.documentId === vectorId) ?? null;
  const insertDocument = dnaDocuments.find((document) => document.documentId === insertId) ?? null;
  const requestInput = useMemo<{
    readonly mode: PhysicalCloningMode;
    readonly vector: PhysicalCloningSourceInput;
    readonly insert: PhysicalCloningSourceInput;
  }>(
    () => ({
      mode,
      vector: { document: vectorDocument, declaration: vectorDeclaration },
      insert: { document: insertDocument, declaration: insertDeclaration },
    }),
    [mode, vectorDocument, vectorDeclaration, insertDocument, insertDeclaration],
  );
  const requestKey = useMemo(() => physicalCloningInputKey(requestInput), [requestInput]);

  useEffect(() => {
    setSelectedIndex(null);
    setEditedName(null);
    setCreateError(null);
    setProductSelection(null);
    setInspection(EMPTY_INSPECTION);
    setScience(null);
    const built = buildPhysicalCloningRequest(requestInput);
    if (!built.ok) {
      setRunningKey(null);
      return undefined;
    }
    let cancelled = false;
    setRunningKey(requestKey);
    void runPhysicalCloning(engine, requestInput).then((outcome) => {
      if (cancelled || !mountedRef.current) return;
      setRunningKey(null);
      setScience({ key: requestKey, outcome });
    });
    return () => {
      cancelled = true;
    };
  }, [engine, requestInput, requestKey]);

  const activeScience = science !== null && science.key === requestKey ? science.outcome : null;
  const running = runningKey === requestKey;
  const outcome = activeScience;

  const baseReadiness = physicalCloningReadiness({
    ...requestInput,
    outcome,
    selectedIndex,
    running,
  });
  const selectedCandidate = baseReadiness.selectedCandidate;
  const defaultName =
    selectedCandidate === null || vectorDocument === null || insertDocument === null
      ? ""
      : defaultPhysicalCloningProductName({
          mode,
          vectorName: vectorDocument.name,
          insertName: insertDocument.name,
          orientation: selectedCandidate.orientation,
        });
  const effectiveName = editedName ?? defaultName;

  const creationOutcome = useMemo<PhysicalCloningCreationOutcome | null>(() => {
    if (
      selectedCandidate === null ||
      vectorDocument === null ||
      insertDocument === null ||
      vectorDeclaration === null ||
      insertDeclaration === null
    ) {
      return null;
    }
    return physicalCloningCreation({
      mode,
      vectorDocument,
      insertDocument,
      vectorDeclaration,
      insertDeclaration,
      candidate: selectedCandidate,
      productName: effectiveName,
    });
  }, [
    selectedCandidate,
    vectorDocument,
    insertDocument,
    vectorDeclaration,
    insertDeclaration,
    effectiveName,
    mode,
  ]);

  const creationBlocker =
    creationOutcome !== null && !creationOutcome.ok
      ? {
          code: creationOutcome.code,
          message: creationOutcome.message,
          remedy: "Resolve the named source feature issue before creating the product.",
          origin: "request" as const,
        }
      : null;
  const nameBlocker =
    baseReadiness.phase === "ready" && effectiveName.trim() === ""
      ? {
          code: "physical-cloning.name.empty",
          message: "Type a product name before cloning.",
          remedy: "Enter a product name in the footer.",
          origin: "pending" as const,
        }
      : null;
  const readiness: PhysicalCloningReadiness =
    creationBlocker !== null && baseReadiness.phase === "ready"
      ? { ...baseReadiness, phase: "refused", blocker: creationBlocker, scienceRefusal: null }
      : nameBlocker !== null && baseReadiness.phase === "ready"
        ? { ...baseReadiness, phase: "pending", blocker: nameBlocker, scienceRefusal: null }
        : baseReadiness;

  const creationSignature =
    creationOutcome !== null && creationOutcome.ok
      ? physicalCloningCreateSignature(creationOutcome.payload, creationOutcome.history)
      : null;
  const createdSame =
    creationSignature !== null &&
    createdSignature !== null &&
    createdSignature === creationSignature;
  const createGuard = physicalCloningCreateGuard({
    readiness,
    busy,
    submitting,
    createdSame,
  });
  const createDisabled = !createGuard.allowed;

  const junctionCandidateKey =
    selectedCandidate === null
      ? null
      : `${mode}:${String(selectedCandidate.index)}:${String(selectedCandidate.orientation)}:${String(selectedCandidate.length)}:${String(selectedCandidate.residues.length)}`;
  const effectiveInspection =
    junctionCandidateKey !== null && inspection.key === junctionCandidateKey
      ? inspection
      : EMPTY_INSPECTION;

  const junctionViews = useMemo(
    () =>
      selectedCandidate === null || vectorDocument === null || insertDocument === null
        ? []
        : physicalCloningJunctionViews({
            candidateKey: `physical-cloning:${junctionCandidateKey ?? "none"}`,
            candidate: selectedCandidate,
            vectorName: vectorDocument.name,
            insertName: insertDocument.name,
            vectorDocumentId: vectorDocument.documentId,
            insertDocumentId: insertDocument.documentId,
          }),
    [insertDocument, junctionCandidateKey, selectedCandidate, vectorDocument],
  );
  const schematic =
    selectedCandidate === null || vectorDocument === null || insertDocument === null
      ? null
      : physicalCloningSchematicView({
          candidate: selectedCandidate,
          vectorName: vectorDocument.name,
          insertName: insertDocument.name,
          vectorLength: vectorDocument.residues.length,
          insertLength: insertDocument.residues.length,
        });
  const junctionDocument = useMemo(
    () => productJunctionDocument(creationOutcome),
    [creationOutcome],
  );
  const inspectorPlan = useMemo(() => inspectorPlanOf(creationOutcome), [creationOutcome]);
  const currentJunction =
    effectiveInspection.selectedId === null
      ? null
      : (junctionViews.find((junction) => junction.id === effectiveInspection.selectedId) ?? null);

  const patchInspection = (patch: Partial<Omit<StoredJunctionInspection, "key">>): void => {
    if (junctionCandidateKey === null) return;
    setInspection((current) => ({
      ...(current.key === junctionCandidateKey ? current : EMPTY_INSPECTION),
      key: junctionCandidateKey,
      ...patch,
    }));
  };
  const openJunction = (id: string, openerTestid: string): void => {
    if (junctionCandidateKey === null || !junctionViews.some((junction) => junction.id === id)) {
      return;
    }
    patchInspection({
      selectedId: id,
      detailOpen: true,
      openerRequest: { testid: openerTestid },
    });
  };
  const closeJunctionDetail = (): void => {
    patchInspection({ detailOpen: false });
  };
  const stepJunction = (delta: number): void => {
    const visible = panelJunctions(junctionViews, "circular");
    const position = visible.findIndex(
      (junction) => junction.id === effectiveInspection.selectedId,
    );
    if (position < 0) return;
    const next = visible[position + delta];
    if (next === undefined) return;
    patchInspection({ selectedId: next.id, item: null });
  };

  const setNotice = (role: PhysicalCloningRole, message: string | null): void => {
    if (role === "vector") setVectorNotice(message);
    else setInsertNotice(message);
  };

  const pickDocument = (role: PhysicalCloningRole, documentId: string): void => {
    setCreateError(null);
    if (role === "vector") {
      setVectorId(documentId);
      setVectorDeclaration(null);
      setVectorDraft(EMPTY_END_DRAFT);
    } else {
      setInsertId(documentId);
      setInsertDeclaration(null);
      setInsertDraft(EMPTY_END_DRAFT);
    }
    setNotice(role, null);
  };

  const declareEnds = (role: PhysicalCloningRole, ends: DeclaredEnds): void => {
    const document = role === "vector" ? vectorDocument : insertDocument;
    if (document === null) return;
    const declared = declareSourceEnds({
      role,
      document,
      leftEnd: ends.leftEnd,
      rightEnd: ends.rightEnd,
    });
    if (!declared.ok) {
      setNotice(role, `${declared.code}: ${declared.message}`);
      return;
    }
    setNotice(role, null);
    setCreateError(null);
    if (role === "vector") {
      setVectorDeclaration(declared.declaration);
      setVectorDraft(endsToDraft(ends));
    } else {
      setInsertDeclaration(declared.declaration);
      setInsertDraft(endsToDraft(ends));
    }
  };

  const applyPreset = (role: PhysicalCloningRole): void => {
    const preset = modeEndPreset(mode, role);
    if (role === "vector")
      setVectorDraft(endsToDraft({ leftEnd: preset.leftEnd, rightEnd: preset.rightEnd }));
    else setInsertDraft(endsToDraft({ leftEnd: preset.leftEnd, rightEnd: preset.rightEnd }));
    declareEnds(role, { leftEnd: preset.leftEnd, rightEnd: preset.rightEnd });
  };

  const openSource = async (
    role: PhysicalCloningRole,
    opener: () => Promise<string | null>,
  ): Promise<void> => {
    setSourceListOpen(null);
    const opened = await opener();
    if (opened === null) return;
    pickDocument(role, opened);
  };

  const handleDropFile = (role: PhysicalCloningRole, file: File): void => {
    setSourceListOpen(null);
    void onDropSource(file).then((opened) => {
      if (opened === null) {
        setNotice(role, "The dropped file could not be opened as a single DNA document.");
        return;
      }
      pickDocument(role, opened);
    });
  };

  const handleDropRefusal = (role: PhysicalCloningRole, code: SourceDropRefusalCode): void => {
    setNotice(role, SOURCE_DROP_REFUSALS[code]);
  };

  const selectCandidate = (index: number): void => {
    setSelectedIndex(index);
    setEditedName(null);
    setCreateError(null);
    setProductSelection(null);
    setInspection(EMPTY_INSPECTION);
  };

  // eslint-disable-next-line complexity -- one create handler maps response, refusal and thrown errors into one guarded path
  const submit = async (): Promise<void> => {
    const guard = physicalCloningCreateGuard({ readiness, busy, submitting, createdSame });
    if (!guard.allowed || creationOutcome === null || !creationOutcome.ok) return;
    setCreateError(null);
    setSubmitting(true);
    const signature = creationSignature;
    try {
      const response = await onCreate(creationOutcome.payload);
      if (!mountedRef.current) return;
      if (response === null) {
        setCreateError("The document service did not respond");
        return;
      }
      if (!response.ok) {
        setCreateError(`${response.code}: ${response.message}`);
        return;
      }
      setCreatedSignature(signature);
      onClose();
    } catch (error) {
      if (mountedRef.current) {
        setCreateError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const sourcePanel = (role: PhysicalCloningRole): JSX.Element => (
    <PhysicalCloningSourcePanel
      role={role}
      documents={dnaDocuments}
      documentId={role === "vector" ? vectorId : insertId}
      document={role === "vector" ? vectorDocument : insertDocument}
      declaration={role === "vector" ? vectorDeclaration : insertDeclaration}
      draft={role === "vector" ? vectorDraft : insertDraft}
      preset={modeEndPreset(mode, role)}
      busy={busy}
      recent={recent}
      sourceListOpen={sourceListOpen === role}
      sourceNotice={role === "vector" ? vectorNotice : insertNotice}
      onPickDocument={(documentId) => {
        pickDocument(role, documentId);
      }}
      onDraftChange={(next) => {
        setCreateError(null);
        if (role === "vector") {
          setVectorDraft(next);
          setVectorDeclaration(null);
        } else {
          setInsertDraft(next);
          setInsertDeclaration(null);
        }
      }}
      onDeclareEnds={(ends) => {
        declareEnds(role, ends);
      }}
      onApplyPreset={() => {
        applyPreset(role);
      }}
      onToggleSourceList={() => {
        setSourceListOpen((current) => (current === role ? null : role));
      }}
      onBrowse={() => {
        void openSource(role, onSelectFile);
      }}
      onChooseRecent={(recentId) => {
        void openSource(role, () => onOpenRecent(recentId));
      }}
      onDropFile={(file) => {
        handleDropFile(role, file);
      }}
      onDropRefusal={(code) => {
        handleDropRefusal(role, code);
      }}
    />
  );

  const readinessPanel = (
    <ReadinessPanel
      readiness={readiness}
      creationOutcome={creationOutcome}
      createError={createError}
    />
  );

  const stepPanel = ((): JSX.Element => {
    if (step === "vector") {
      return (
        <WizardQuadrants testId={`${TEST_PREFIX}-quad-vector`} layout="vector">
          <WizardQuadrant quadrant="dna" modifier="dna" testId={`${TEST_PREFIX}-quad-vector-dna`}>
            <WorkspaceCell document={vectorDocument} role="vector" />
          </WizardQuadrant>
          <WizardQuadrant
            quadrant="config"
            modifier="config"
            testId={`${TEST_PREFIX}-quad-vector-config`}
          >
            {sourcePanel("vector")}
          </WizardQuadrant>
          <WizardQuadrant
            quadrant="primers"
            modifier="schematic"
            testId={`${TEST_PREFIX}-quad-vector-schematic`}
          >
            <SourceOverview
              mode={mode}
              vectorDocument={vectorDocument}
              vectorDeclaration={vectorDeclaration}
              insertDocument={insertDocument}
              insertDeclaration={insertDeclaration}
            />
          </WizardQuadrant>
          <WizardQuadrant
            quadrant="validation"
            modifier="readiness"
            testId={`${TEST_PREFIX}-quad-vector-readiness`}
          >
            {readinessPanel}
          </WizardQuadrant>
        </WizardQuadrants>
      );
    }
    if (step === "fragment") {
      return (
        <WizardQuadrants testId={`${TEST_PREFIX}-quad-fragment`} layout="fragments">
          <WizardQuadrant quadrant="dna" modifier="dna" testId={`${TEST_PREFIX}-quad-fragment-dna`}>
            <WorkspaceCell document={insertDocument} role="insert" />
          </WizardQuadrant>
          <WizardQuadrant
            quadrant="config"
            modifier="config"
            testId={`${TEST_PREFIX}-quad-fragment-config`}
          >
            {sourcePanel("insert")}
          </WizardQuadrant>
          <WizardQuadrant
            quadrant="primers"
            modifier="schematic"
            testId={`${TEST_PREFIX}-quad-fragment-schematic`}
          >
            <SourceOverview
              mode={mode}
              vectorDocument={vectorDocument}
              vectorDeclaration={vectorDeclaration}
              insertDocument={insertDocument}
              insertDeclaration={insertDeclaration}
            />
          </WizardQuadrant>
          <WizardQuadrant
            quadrant="validation"
            modifier="readiness"
            testId={`${TEST_PREFIX}-quad-fragment-readiness`}
          >
            {readinessPanel}
          </WizardQuadrant>
        </WizardQuadrants>
      );
    }
    return (
      <WizardQuadrants testId={`${TEST_PREFIX}-quad-product`} layout="product">
        <WizardQuadrant quadrant="dna" modifier="dna" testId={`${TEST_PREFIX}-quad-product-dna`}>
          <ProductDnaCell
            payload={
              creationOutcome !== null && creationOutcome.ok ? creationOutcome.payload : null
            }
            junctions={junctionViews}
            plan={inspectorPlan}
            selection={productSelection}
            onSelectionChange={setProductSelection}
            currentJunction={currentJunction}
            onOpenJunction={openJunction}
            reasonWhenEmpty={
              readiness.blocker?.message ??
              "The chosen product's map appears once both declarations resolve, the operation answers and one candidate is chosen."
            }
          />
        </WizardQuadrant>
        <WizardQuadrant
          quadrant="config"
          modifier="config"
          testId={`${TEST_PREFIX}-quad-product-config`}
        >
          <ProductConfigPanel
            mode={mode}
            outcome={outcome}
            selectedCandidate={selectedCandidate}
            selectedIndex={selectedIndex}
            busy={busy}
            vectorDocument={vectorDocument}
            vectorDeclaration={vectorDeclaration}
            insertDocument={insertDocument}
            insertDeclaration={insertDeclaration}
            creationOutcome={creationOutcome}
            onSelectCandidate={selectCandidate}
          />
        </WizardQuadrant>
        <WizardQuadrant
          quadrant="primers"
          modifier="schematic"
          testId={`${TEST_PREFIX}-quad-product-schematic`}
        >
          <JunctionPanel
            junctions={junctionViews}
            productDocument={junctionDocument}
            emptyReason={
              readiness.blocker === null
                ? "No junction is published for this product."
                : readiness.blocker.message
            }
            testIdPrefix={TEST_PREFIX}
            heading="Physical joins"
            topology="circular"
            productLength={selectedCandidate?.length ?? null}
            schematic={schematic}
            selectedId={effectiveInspection.selectedId}
            detailOpen={effectiveInspection.detailOpen}
            selectedItem={effectiveInspection.item}
            openerRequest={effectiveInspection.openerRequest}
            onOpenJunction={openJunction}
            onBack={closeJunctionDetail}
            onStep={stepJunction}
            onSelectItem={(item) => {
              patchInspection({ item });
            }}
            focusSequenceEnabled={false}
            focusSequenceUnavailableReason="Focus sequence is not wired to the junction detail in this wizard."
          />
        </WizardQuadrant>
        <WizardQuadrant
          quadrant="validation"
          modifier="readiness"
          testId={`${TEST_PREFIX}-quad-product-readiness`}
        >
          {readinessPanel}
        </WizardQuadrant>
      </WizardQuadrants>
    );
  })();

  return (
    <WizardShell
      dialogRef={dialogRef}
      title={spec.title}
      titleId={`${TEST_PREFIX}-dialog-title`}
      dialogTestId={`${TEST_PREFIX}-dialog`}
      hintTestId={`${TEST_PREFIX}-operation`}
      className="assembly-modal"
      suspended={suspended}
      onClose={onClose}
      hint={sourceHint(mode)}
      technical={technicalLimits(mode)}
      steps={STEPS}
      activeStep={step}
      onStepSelect={(next) => {
        setStep(next);
      }}
      stepsLabel="Physical cloning steps"
      testIdPrefix={TEST_PREFIX}
      lowerRightCreation
      footer={
        <WizardFooter
          productName={effectiveName}
          onProductNameChange={(value) => {
            setEditedName(value);
            setCreateError(null);
          }}
          blocked={
            readiness.blocker === null
              ? null
              : { code: readiness.blocker.code, message: readiness.blocker.message }
          }
          diagnosticInReadiness
          createDisabled={createDisabled}
          createLabel="Clone"
          onCancel={onClose}
          onCreate={() => {
            void submit();
          }}
          testIdPrefix={TEST_PREFIX}
        />
      }
    >
      <>
        {stepPanel}
        {createdSame ? (
          <p className="modal__hint" role="status" data-testid={`${TEST_PREFIX}-created-status`}>
            Product created: {effectiveName}
          </p>
        ) : null}
      </>
    </WizardShell>
  );
}
