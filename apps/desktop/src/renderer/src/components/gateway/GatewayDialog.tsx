/**
 * Gateway cloning wizard.
 *
 * One dialog driven by the typed `GatewayCommand` (mode + arity) for all nine
 * authorized Gateway actions. It reuses the shared shell, quadrants, source
 * controls, workspace, product inspector, reaction schematic and footer. The
 * frozen Gateway models own source capture, site extraction/declaration,
 * science planning, annotation projection, History labels and create steps;
 * this dialog only collects sources/sites, runs the plan and presents the
 * science answer verbatim.
 */
import { useEffect, useMemo, useRef, useState, type JSX } from "react";
import type { MoleculeDocument, Span } from "@slapgene/core";

import type {
  CreateDocumentPayload,
  DocumentCreateResponse,
  RecentEntry,
} from "../../../../shared/ipc";
import { useDialogFocus } from "../../dialog-focus";
import {
  buildGatewayCreationPlan,
  createdGatewayStepsForPlan,
  type GatewayCreateProgress,
  type GatewayCreateRunFailure,
  type GatewayCreationPlanOutcome,
  type GatewayCreationPlanSuccess,
} from "../../gateway-creation";
import {
  gatewayInputsSignature,
  gatewayPlanGateway,
  gatewayScienceEngine,
  type GatewayCommand,
  type GatewayPlanOutcome,
} from "../../gateway-model";
import {
  EMPTY_GATEWAY_ROLE_SOURCE,
  buildGatewayPlanInputs,
  declareGatewayDraft,
  emptyGatewayExplicitDraft,
  emptyGatewayRoleSources,
  gatewayDialogHint,
  gatewayDialogTitle,
  gatewayOperationFor,
  gatewayReadiness,
  gatewayRolesForCommand,
  gatewayPreviewItems,
  resolveGatewayRole,
  resolveGatewayRoles,
  runGatewayDialogCreation,
  type GatewayBlocker,
  type GatewayExplicitDraft,
  type GatewayRoleSpec,
  type GatewayRoleSourceState,
} from "./gateway-dialog-model";
import { GatewaySourcePanel } from "./gateway-source-panel";
import "./gateway-dialog.css";
import {
  GatewayCreationOrder,
  GatewayOverview,
  GatewayProductPreview,
} from "./gateway-product-preview";
import type { ProductSelection } from "../assembly/product-inspection-model";
import { SelectableWorkspace } from "../wizard/SelectableWorkspace";
import { SOURCE_DROP_REFUSALS, type SourceDropRefusalCode } from "../wizard/SourcePorts";
import { WizardFooter } from "../wizard/WizardFooter";
import { WizardNotice } from "../wizard/WizardNotice";
import { WizardQuadrant, WizardQuadrants } from "../wizard/WizardQuadrants";
import { WizardShell } from "../wizard/WizardShell";

const TEST_PREFIX = "gateway";

interface GatewayDialogProps {
  readonly command: GatewayCommand;
  readonly documents: readonly MoleculeDocument[];
  readonly activeDocument: MoleculeDocument | null;
  readonly selection: readonly Span[];
  readonly caret: number | null;
  readonly busy: boolean;
  readonly recent: readonly RecentEntry[];
  readonly onOpenRecent: (recentId: string) => Promise<string | null>;
  readonly onSelectFile: () => Promise<string | null>;
  readonly onDropSource: (file: File) => Promise<string | null>;
  readonly suspended?: boolean;
  readonly onCreate: (
    payload: CreateDocumentPayload,
    summary?: string,
  ) => Promise<DocumentCreateResponse | null>;
  readonly onClose: () => void;
}

const FALLBACK_ROLE: GatewayRoleSpec = {
  key: "insert",
  label: "attB Fragment",
  kind: "insert",
  requiredTopology: "linear",
};

const EMPTY_DRAFT = emptyGatewayExplicitDraft();

function initialWorkspaceSelection(selection: readonly Span[], caret: number | null): Span | null {
  const first = selection.find((span) => span.kind === "range") ?? selection[0];
  if (first !== undefined) return first;
  if (caret !== null && caret >= 0) return { kind: "caret", start: caret, end: caret };
  return null;
}

function readinessTitle(phase: "ready" | "pending" | "refused"): string {
  if (phase === "ready") return "Ready";
  return phase === "refused" ? "Cannot clone yet" : "Pending";
}

function TechnicalLimits({ command }: { readonly command: GatewayCommand }): JSX.Element {
  const operation = gatewayOperationFor(command);
  return (
    <div className="assembly-limits" data-testid={`${TEST_PREFIX}-limits`}>
      <h3>Model and limits</h3>
      <ul>
        <li>
          The operation is <code>{operation}</code> with one DNA source input; the substrates and
          their declared att sites travel in the exact request parameters. No recombination, site
          chemistry or sequence geometry is recomputed in the dialog.
        </li>
        <li>
          Sites are explicit, revision-bound declarations on captured documents. Extraction
          recognises documented labels (attB1, attP2, attL1r, attR3, …) and verifies the full span
          against the canonical science geometry; otherwise declare kind, variant, strand, start and
          optional end explicitly. No terminal or legacy fallback is applied.
        </li>
        <li>
          attB fragments are linear; donor vectors, entry clones and destination vectors are
          circular. Circular/linear mismatches are refused by the science operation, never rotated
          or topology-changed silently.
        </li>
        <li>
          Source documents stay immutable at their original revision. Declarations are
          session-local; closing and reopening discards them, and a changed revision, topology or
          range refuses by name until the sites are declared again.
        </li>
        <li>
          The preview is the exact create payload. BP+LR creates each intermediate Entry Clone first
          and the final Expression Clone last as the active document; duplicates and retries cannot
          recreate completed steps, and cancellation writes nothing further.
        </li>
        <li>
          History labels come from the creation plan: <code>GATEWAY BP CLONING</code> for Entry
          Clones and <code>GATEWAY LR CLONING</code> for Expression Clones. Product names follow the
          Gateway defaults. No PCR primer design, commercial donor/destination vector library or
          tutorial media is part of this slice.
        </li>
      </ul>
    </div>
  );
}

function BlockerNotice({ blocker }: { readonly blocker: GatewayBlocker }): JSX.Element {
  return (
    <div
      data-testid={`${TEST_PREFIX}-blocker-wrap`}
      data-science-refusal={blocker.scienceRefusal ? "true" : "false"}
    >
      <WizardNotice
        kind={blocker.origin === "refused" ? "alert" : "notice"}
        testId={`${TEST_PREFIX}-blocker`}
        code={blocker.code}
        codeTestId={`${TEST_PREFIX}-blocker-code`}
      >
        {blocker.message}
      </WizardNotice>
      <p className="modal__hint" data-testid={`${TEST_PREFIX}-remedy`}>
        {blocker.remedy}
      </p>
    </div>
  );
}

interface CreationNoticesProps {
  readonly failure: GatewayCreateRunFailure | null;
  readonly createError: string | null;
  readonly cancelRequested: boolean;
  readonly createdSame: boolean;
  readonly productName: string;
}

function CreationNotices({
  failure,
  createError,
  cancelRequested,
  createdSame,
  productName,
}: CreationNoticesProps): JSX.Element {
  return (
    <>
      {cancelRequested ? (
        <WizardNotice kind="notice" testId={`${TEST_PREFIX}-cancel-requested`}>
          Cancellation requested; no further document will be written.
        </WizardNotice>
      ) : null}
      {failure === null ? null : (
        <>
          <WizardNotice
            kind="alert"
            testId={`${TEST_PREFIX}-creation-refusal`}
            code={failure.cancelled ? "gateway.creation.cancelled" : "gateway.creation.failed"}
            codeTestId={`${TEST_PREFIX}-creation-refusal-code`}
          >
            {failure.message}
          </WizardNotice>
          {failure.createdSteps.length === 0 ? null : (
            <ul className="cloning-overview__parts" data-testid={`${TEST_PREFIX}-created-steps`}>
              {failure.createdSteps.map((step) => (
                <li key={step.documentId}>
                  {step.name} · {step.documentId}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {createError === null ? null : (
        <WizardNotice kind="alert" testId={`${TEST_PREFIX}-create-error`}>
          {createError}
        </WizardNotice>
      )}
      {createdSame ? (
        <p className="modal__hint" role="status" data-testid={`${TEST_PREFIX}-created-status`}>
          Product created: {productName}
        </p>
      ) : null}
    </>
  );
}

interface RoleMove {
  readonly swaps: readonly (readonly [string, string])[];
  readonly activeKey: string;
}

function entryRoleMove(role: GatewayRoleSpec, direction: -1 | 1, arity: number): RoleMove | null {
  if (role.entryIndex === undefined) return null;
  const targetIndex = role.entryIndex + direction;
  if (targetIndex < 0 || targetIndex >= arity) return null;
  const targetKey = `entry-${String(targetIndex + 1)}`;
  return { swaps: [[role.key, targetKey]], activeKey: targetKey };
}

function pairRoleMove(role: GatewayRoleSpec, direction: -1 | 1, arity: number): RoleMove | null {
  if (role.pairIndex === undefined) return null;
  const targetIndex = role.pairIndex + direction;
  if (targetIndex < 0 || targetIndex >= arity) return null;
  const currentInsert = `pair-${String(role.pairIndex + 1)}-insert`;
  const currentDonor = `pair-${String(role.pairIndex + 1)}-donor`;
  const targetInsert = `pair-${String(targetIndex + 1)}-insert`;
  const targetDonor = `pair-${String(targetIndex + 1)}-donor`;
  return {
    swaps: [
      [currentInsert, targetInsert],
      [currentDonor, targetDonor],
    ],
    activeKey: role.kind === "insert" ? targetInsert : targetDonor,
  };
}

function roleCanMove(role: GatewayRoleSpec, direction: -1 | 1, arity: number): RoleMove | null {
  if (role.kind === "entry") return entryRoleMove(role, direction, arity);
  if (role.kind === "insert" || role.kind === "donor") {
    return pairRoleMove(role, direction, arity);
  }
  return null;
}

// eslint-disable-next-line complexity, sonarjs/cognitive-complexity -- one dialog owns source collection, site declarations, plan invalidation, creation and preview selection
export function GatewayDialog({
  command,
  documents,
  activeDocument,
  selection,
  caret,
  busy,
  recent,
  onOpenRecent,
  onSelectFile,
  onDropSource,
  suspended = false,
  onCreate,
  onClose,
}: GatewayDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const roles = useMemo(() => gatewayRolesForCommand(command), [command]);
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
  const [roleSources, setRoleSources] = useState<Readonly<Record<string, GatewayRoleSourceState>>>(
    () => emptyGatewayRoleSources(command),
  );
  const [roleDrafts, setRoleDrafts] = useState<Readonly<Record<string, GatewayExplicitDraft>>>(
    () => {
      const drafts: Record<string, GatewayExplicitDraft> = {};
      for (const role of gatewayRolesForCommand(command)) drafts[role.key] = EMPTY_DRAFT;
      return drafts;
    },
  );
  const [roleNotices, setRoleNotices] = useState<Readonly<Record<string, string | null>>>({});
  const [activeRoleKey, setActiveRoleKey] = useState(() => roles[0]?.key ?? FALLBACK_ROLE.key);
  const [sourceListOpen, setSourceListOpen] = useState<string | null>(null);
  const [workspaceSelection, setWorkspaceSelection] = useState<Span | null>(() =>
    initialWorkspaceSelection(selection, caret),
  );
  const [productSelection, setProductSelection] = useState<ProductSelection | null>(null);
  const [selectedPreviewKey, setSelectedPreviewKey] = useState("final");
  const [runState, setRunState] = useState<{
    readonly key: string;
    readonly outcome: GatewayPlanOutcome;
  } | null>(null);
  const [runningKey, setRunningKey] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [cancelRequested, setCancelRequested] = useState(false);
  const [creationFailure, setCreationFailure] = useState<GatewayCreateRunFailure | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createProgress, setCreateProgress] = useState<GatewayCreateProgress | null>(null);
  const [createdSignature, setCreatedSignature] = useState<string | null>(null);
  const engine = useMemo(() => gatewayScienceEngine(), []);
  const mountedRef = useRef(true);
  const cancelRequestedRef = useRef(false);
  const previousRoleRef = useRef(activeRoleKey);
  const previousRequestKeyRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (previousRoleRef.current !== activeRoleKey) {
      previousRoleRef.current = activeRoleKey;
      setWorkspaceSelection(null);
      setSourceListOpen(null);
    }
  }, [activeRoleKey]);

  const resolutions = useMemo(
    () => resolveGatewayRoles(command, dnaDocuments, roleSources),
    [command, dnaDocuments, roleSources],
  );
  const inputs = useMemo(
    () => buildGatewayPlanInputs(command, resolutions),
    [command, resolutions],
  );
  const requestKey = useMemo(
    () => (inputs === null ? null : gatewayInputsSignature(inputs)),
    [inputs],
  );
  const operation = gatewayOperationFor(command);
  const activeRole = roles.find((role) => role.key === activeRoleKey) ?? roles[0] ?? FALLBACK_ROLE;
  const activeSource = roleSources[activeRole.key] ?? EMPTY_GATEWAY_ROLE_SOURCE;
  const activeDraft = roleDrafts[activeRole.key] ?? EMPTY_DRAFT;
  const activeResolution =
    resolutions.find((entry) => entry.role.key === activeRole.key) ??
    resolveGatewayRole(activeRole, dnaDocuments, activeSource);

  useEffect(() => {
    if (previousRequestKeyRef.current !== requestKey) {
      previousRequestKeyRef.current = requestKey;
      setProductSelection(null);
      setSelectedPreviewKey("final");
      setCreationFailure(null);
      setCreateError(null);
      setCreateProgress(null);
      setCreatedSignature(null);
      setCancelRequested(false);
    }
    if (inputs === null || requestKey === null) {
      setRunningKey(null);
      return undefined;
    }
    let cancelled = false;
    setRunningKey(requestKey);
    void gatewayPlanGateway(inputs, { engine }).then((outcome) => {
      if (cancelled || !mountedRef.current) return;
      setRunningKey(null);
      setRunState({ key: requestKey, outcome });
    });
    return () => {
      cancelled = true;
    };
  }, [engine, inputs, requestKey]);

  const activeOutcome = runState !== null && runState.key === requestKey ? runState.outcome : null;
  const running = requestKey !== null && runningKey === requestKey;
  const planOutcome = useMemo<GatewayCreationPlanOutcome | null>(() => {
    if (inputs === null || activeOutcome === null || !activeOutcome.ok) return null;
    return buildGatewayCreationPlan(inputs, activeOutcome);
  }, [inputs, activeOutcome]);
  const planSuccess: GatewayCreationPlanSuccess | null =
    planOutcome !== null && planOutcome.ok ? planOutcome : null;
  const readiness = useMemo(
    () =>
      gatewayReadiness({
        resolutions,
        running,
        outcome: activeOutcome,
        creationOutcome: planOutcome,
        operation,
      }),
    [activeOutcome, operation, planOutcome, resolutions, running],
  );
  const previewItems = useMemo(() => {
    if (inputs === null || activeOutcome === null || !activeOutcome.ok || planSuccess === null) {
      return [];
    }
    return gatewayPreviewItems(inputs, activeOutcome, planSuccess);
  }, [activeOutcome, inputs, planSuccess]);
  const effectiveSelectedKey = previewItems.some((entry) => entry.key === selectedPreviewKey)
    ? selectedPreviewKey
    : (previewItems.find((entry) => entry.key === "final")?.key ?? previewItems[0]?.key ?? "final");
  const selectedPreview = previewItems.find((entry) => entry.key === effectiveSelectedKey) ?? null;
  const productName = planSuccess?.productDocument.productName ?? "";
  const createdSame =
    planSuccess !== null && createdSignature !== null && createdSignature === planSuccess.planKey;
  const createDisabled =
    readiness.phase !== "ready" || planSuccess === null || busy || submitting || createdSame;

  const updateRoleSource = (
    roleKey: string,
    update: (current: GatewayRoleSourceState) => GatewayRoleSourceState,
  ): void => {
    setRoleSources((current) => ({
      ...current,
      [roleKey]: update(current[roleKey] ?? EMPTY_GATEWAY_ROLE_SOURCE),
    }));
  };

  const pickDocument = (roleKey: string, documentId: string): void => {
    updateRoleSource(roleKey, () => ({
      documentId,
      rangeStart: "",
      rangeEnd: "",
      declaration: null,
      declarationError: null,
    }));
    setRoleDrafts((current) => ({ ...current, [roleKey]: emptyGatewayExplicitDraft() }));
    setRoleNotices((current) => ({ ...current, [roleKey]: null }));
    setSourceListOpen(null);
    setWorkspaceSelection(null);
  };

  const changeRange = (
    roleKey: string,
    patch: { readonly rangeStart?: string; readonly rangeEnd?: string },
  ): void => {
    updateRoleSource(roleKey, (current) => ({
      ...current,
      ...patch,
      declarationError: null,
    }));
  };

  const clearRange = (roleKey: string): void => {
    updateRoleSource(roleKey, (current) => ({
      ...current,
      rangeStart: "",
      rangeEnd: "",
      declarationError: null,
    }));
  };

  const declareSites = (): void => {
    const snapshot = activeResolution.snapshot;
    if (snapshot === null) return;
    const outcome = declareGatewayDraft(snapshot, activeDraft);
    if (!outcome.ok) {
      updateRoleSource(activeRole.key, (current) => ({
        ...current,
        declarationError: { ok: false, code: outcome.code, message: outcome.message },
      }));
      return;
    }
    updateRoleSource(activeRole.key, (current) => ({
      ...current,
      declaration: outcome.declaration,
      declarationError: null,
    }));
    setRoleNotices((current) => ({ ...current, [activeRole.key]: null }));
  };

  const clearDeclaration = (): void => {
    updateRoleSource(activeRole.key, (current) => ({
      ...current,
      declaration: null,
      declarationError: null,
    }));
  };

  const toggleSourceList = (roleKey: string): void => {
    setSourceListOpen((current) => (current === roleKey ? null : roleKey));
  };

  const openSource = async (
    roleKey: string,
    opener: () => Promise<string | null>,
  ): Promise<void> => {
    setSourceListOpen(null);
    const opened = await opener();
    if (opened === null || !mountedRef.current) return;
    pickDocument(roleKey, opened);
  };

  const handleDropFile = (roleKey: string, file: File): void => {
    setSourceListOpen(null);
    void onDropSource(file).then((opened) => {
      if (!mountedRef.current) return;
      if (opened === null) {
        setRoleNotices((current) => ({
          ...current,
          [roleKey]: "The dropped file could not be opened as a single DNA document.",
        }));
        return;
      }
      pickDocument(roleKey, opened);
    });
  };

  const handleDropRefusal = (roleKey: string, code: SourceDropRefusalCode): void => {
    setRoleNotices((current) => ({
      ...current,
      [roleKey]: SOURCE_DROP_REFUSALS[code],
    }));
  };

  const moveRole = (direction: -1 | 1): void => {
    const movement = roleCanMove(activeRole, direction, command.arity);
    if (movement === null) return;
    setRoleSources((current) => {
      const next = { ...current };
      for (const [left, right] of movement.swaps) {
        const leftValue = current[left] ?? EMPTY_GATEWAY_ROLE_SOURCE;
        const rightValue = current[right] ?? EMPTY_GATEWAY_ROLE_SOURCE;
        next[left] = rightValue;
        next[right] = leftValue;
      }
      return next;
    });
    setRoleDrafts((current) => {
      const next = { ...current };
      for (const [left, right] of movement.swaps) {
        next[left] = current[right] ?? EMPTY_DRAFT;
        next[right] = current[left] ?? EMPTY_DRAFT;
      }
      return next;
    });
    setRoleNotices((current) => {
      const next = { ...current };
      for (const [left, right] of movement.swaps) {
        next[left] = current[right] ?? null;
        next[right] = current[left] ?? null;
      }
      return next;
    });
    setActiveRoleKey(movement.activeKey);
  };

  const handleCancel = (): void => {
    if (submitting) {
      cancelRequestedRef.current = true;
      setCancelRequested(true);
      return;
    }
    onClose();
  };

  const submit = async (): Promise<void> => {
    if (createDisabled || planSuccess === null) return;
    setCreateError(null);
    setCreationFailure(null);
    setCancelRequested(false);
    cancelRequestedRef.current = false;
    setSubmitting(true);
    const plan = planSuccess;
    try {
      const outcome = await runGatewayDialogCreation({
        plan,
        alreadyCreated: createdGatewayStepsForPlan(createProgress, plan.planKey),
        isCancelled: () => cancelRequestedRef.current,
        onCreate: (payload, summary) => onCreate(payload, summary),
      });
      if (!mountedRef.current) return;
      setCreateProgress(outcome.progress);
      if (outcome.result.ok) {
        setCreationFailure(null);
        setCreateError(null);
        setCreatedSignature(plan.planKey);
        onClose();
        return;
      }
      setCreationFailure(outcome.result);
    } catch (error) {
      if (mountedRef.current) {
        setCreateError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (mountedRef.current) {
        setSubmitting(false);
        setCancelRequested(false);
      }
    }
  };

  const roleMoveUp = roleCanMove(activeRole, -1, command.arity);
  const roleMoveDown = roleCanMove(activeRole, 1, command.arity);
  const activeDocumentForWorkspace = activeResolution.document;
  const workspaceTitle =
    activeDocumentForWorkspace === null
      ? `${activeRole.label} · no document`
      : `${activeRole.label} · ${activeDocumentForWorkspace.name} · ${activeDocumentForWorkspace.residues.length.toLocaleString("en-US")} bp · ${activeDocumentForWorkspace.topology}`;

  const readinessPanel = (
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
      {readiness.blocker === null ? (
        <p className="modal__hint" role="status" data-testid={`${TEST_PREFIX}-ready`}>
          Ready to create {planSuccess?.productDocument.productName ?? "the Gateway product"}.
        </p>
      ) : (
        <BlockerNotice blocker={readiness.blocker} />
      )}
      {running ? (
        <WizardNotice kind="notice" testId={`${TEST_PREFIX}-running`}>
          Running the Gateway {operation} operation…
        </WizardNotice>
      ) : null}
      <CreationNotices
        failure={creationFailure}
        createError={createError}
        cancelRequested={cancelRequested}
        createdSame={createdSame}
        productName={productName}
      />
      {planSuccess === null ? null : <GatewayCreationOrder plan={planSuccess} />}
    </section>
  );

  return (
    <WizardShell
      dialogRef={dialogRef}
      title={gatewayDialogTitle(command)}
      titleId={`${TEST_PREFIX}-dialog-title`}
      dialogTestId={`${TEST_PREFIX}-dialog`}
      hintTestId={`${TEST_PREFIX}-operation`}
      className="assembly-modal"
      suspended={suspended}
      onClose={onClose}
      hint={<>{gatewayDialogHint(command)}</>}
      technical={<TechnicalLimits command={command} />}
      testIdPrefix={TEST_PREFIX}
      footer={
        <WizardFooter
          productName={productName}
          onProductNameChange={() => undefined}
          blocked={
            readiness.blocker === null
              ? null
              : { code: readiness.blocker.code, message: readiness.blocker.message }
          }
          diagnosticInReadiness
          createDisabled={createDisabled}
          createLabel={command.mode === "bp" ? "Clone" : "Recombine"}
          onCancel={handleCancel}
          onCreate={() => {
            void submit();
          }}
          testIdPrefix={TEST_PREFIX}
        />
      }
    >
      <WizardQuadrants testId={`${TEST_PREFIX}-quad`} layout="product">
        <WizardQuadrant quadrant="dna" modifier="dna" testId={`${TEST_PREFIX}-quad-dna`}>
          {selectedPreview === null ? (
            <SelectableWorkspace
              key={activeRole.key}
              testId={`${TEST_PREFIX}-workspace-${activeRole.key}`}
              document={activeDocumentForWorkspace}
              selection={workspaceSelection}
              onSelectionChange={setWorkspaceSelection}
              onSelectionRefused={() => undefined}
              sites={[]}
              sitesReason="This wizard reads the captured source and does not run an enzyme site search."
              title={workspaceTitle}
              noDocumentReason={`Choose a ${activeRole.label} source to see its map.`}
              sitesEmptyMessage="No enzyme sites are loaded for this step."
              primersEmptyMessage="This document has no primers"
              fullOuterAnnotationLabels
            />
          ) : (
            <GatewayProductPreview
              item={selectedPreview}
              blocker={readiness.blocker}
              selection={productSelection}
              onSelectionChange={setProductSelection}
            />
          )}
        </WizardQuadrant>
        <WizardQuadrant quadrant="config" modifier="config" testId={`${TEST_PREFIX}-quad-config`}>
          <div className="cloning-config" data-testid={`${TEST_PREFIX}-role-selector`}>
            <section className="cloning-section">
              <h3 className="cloning-cell__title">Sources</h3>
              <p className="modal__hint">
                Mode {command.mode} · {String(command.arity)} fragment
                {command.arity === 1 ? "" : "s"} · operation {operation}
              </p>
              <div className="cloning-vector-sites" role="group" aria-label="Gateway sources">
                {resolutions.map((entry) => (
                  <button
                    key={entry.role.key}
                    type="button"
                    className="secondary-button"
                    aria-pressed={entry.role.key === activeRole.key}
                    data-testid={`${TEST_PREFIX}-role-${entry.role.key}`}
                    data-status={entry.status}
                    onClick={() => {
                      setActiveRoleKey(entry.role.key);
                    }}
                  >
                    {entry.role.label}
                  </button>
                ))}
              </div>
              {roleMoveUp === null ? null : (
                <button
                  type="button"
                  className="link-button"
                  disabled={busy || submitting}
                  onClick={() => {
                    moveRole(-1);
                  }}
                  data-testid={`${TEST_PREFIX}-role-move-up`}
                >
                  Move {activeRole.label} earlier
                </button>
              )}
              {roleMoveDown === null ? null : (
                <button
                  type="button"
                  className="link-button"
                  disabled={busy || submitting}
                  onClick={() => {
                    moveRole(1);
                  }}
                  data-testid={`${TEST_PREFIX}-role-move-down`}
                >
                  Move {activeRole.label} later
                </button>
              )}
            </section>
            <GatewaySourcePanel
              role={activeRole}
              resolution={activeResolution}
              documents={dnaDocuments}
              sourceState={activeSource}
              draft={activeDraft}
              busy={busy || submitting}
              recent={recent}
              sourceListOpen={sourceListOpen === activeRole.key}
              sourceNotice={roleNotices[activeRole.key] ?? null}
              selection={workspaceSelection}
              onPickDocument={(documentId) => {
                pickDocument(activeRole.key, documentId);
              }}
              onRangeChange={(patch) => {
                changeRange(activeRole.key, patch);
              }}
              onClearRange={() => {
                clearRange(activeRole.key);
              }}
              onDraftChange={(next) => {
                setRoleDrafts((current) => ({ ...current, [activeRole.key]: next }));
              }}
              onDeclare={declareSites}
              onClearDeclaration={clearDeclaration}
              onToggleSourceList={() => {
                toggleSourceList(activeRole.key);
              }}
              onBrowse={() => {
                void openSource(activeRole.key, onSelectFile);
              }}
              onChooseRecent={(recentId) => {
                void openSource(activeRole.key, () => onOpenRecent(recentId));
              }}
              onDropFile={(file) => {
                handleDropFile(activeRole.key, file);
              }}
              onDropRefusal={(code) => {
                handleDropRefusal(activeRole.key, code);
              }}
            />
          </div>
        </WizardQuadrant>
        <WizardQuadrant
          quadrant="primers"
          modifier="schematic"
          testId={`${TEST_PREFIX}-quad-overview`}
        >
          <GatewayOverview
            items={previewItems}
            selectedKey={effectiveSelectedKey}
            blocker={readiness.blocker}
            onSelect={setSelectedPreviewKey}
          />
        </WizardQuadrant>
        <WizardQuadrant
          quadrant="validation"
          modifier="readiness"
          testId={`${TEST_PREFIX}-quad-validation`}
        >
          {readinessPanel}
        </WizardQuadrant>
      </WizardQuadrants>
    </WizardShell>
  );
}
