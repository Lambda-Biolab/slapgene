/**
 * Gateway source selection and explicit att-site declaration panel.
 *
 * One panel per role. Reuses the shared document select, source ports and
 * notices; captures the source read-only, shows its identity, length, topology
 * and revision, reports extracted or explicit site declarations, and offers
 * explicit kind/variant/strand/start/end fields bound to the current snapshot.
 */
import type { JSX } from "react";
import type { MoleculeDocument, Span } from "@slapgene/core";
import type { GatewayAttKind, GatewayAttVariant } from "@slapgene/science";

import type { RecentEntry } from "../../../../shared/ipc";
import {
  gatewayAttSiteLabel,
  type GatewaySourceSiteDeclaration,
  type GatewaySourceSnapshot,
} from "../../gateway-sites";
import type {
  GatewayExplicitDraft,
  GatewayRoleResolution,
  GatewayRoleSpec,
  GatewayRoleSourceState,
  GatewaySiteDraftFields,
} from "./gateway-dialog-model";
import { DocumentSourceSelect } from "../wizard/source-controls";
import { SourcePorts, type SourceDropRefusalCode } from "../wizard/SourcePorts";
import { WizardNotice } from "../wizard/WizardNotice";

const ATT_KINDS: readonly GatewayAttKind[] = ["attB", "attP", "attL", "attR"];

function selectionRange(
  selection: Span | null,
): { readonly start: number; readonly end: number } | null {
  if (selection === null || selection.kind !== "range") return null;
  return { start: selection.start, end: selection.end };
}

function roleTopologyHint(role: GatewayRoleSpec): string {
  if (role.kind === "insert") {
    return "Requires a linear attB fragment; a circular molecule is refused rather than linearised silently.";
  }
  if (role.kind === "donor") {
    return "Requires a circular attP donor vector; topology is never changed silently.";
  }
  if (role.kind === "entry") {
    return "Requires a circular entry clone carrying two ordered att sites; topology is never changed silently.";
  }
  return "Requires a circular attR destination vector; topology is never changed silently.";
}

function sourceSummary(
  role: GatewayRoleSpec,
  document: MoleculeDocument,
  snapshot: GatewaySourceSnapshot | null,
): string {
  const length = snapshot === null ? document.residues.length : snapshot.length;
  const topology = snapshot === null ? document.topology : snapshot.topology;
  const range =
    snapshot === null || snapshot.range === null
      ? ""
      : ` · captured range [${String(snapshot.range.start)}, ${String(snapshot.range.end)})`;
  return `${role.label}: ${document.name} · ${String(length)} bp · ${topology} DNA · revision ${String(document.revision)}${range}`;
}

function declarationText(
  declaration: GatewaySourceSiteDeclaration,
  source: "extracted" | "explicit",
  rangeStart = 0,
): string {
  const first = declaration.sites[0];
  const second = declaration.sites[1];
  const coordinates = [first, second]
    .map(
      (site, index) =>
        `${declaration.labels[index] ?? gatewayAttSiteLabel(site.kind, site.variant, site.strand)} [${String(site.start + rangeStart)}, ${String(site.end + rangeStart)}) core [${String(site.coreStart + rangeStart)}, ${String(site.coreEnd + rangeStart)})`,
    )
    .join(" · ");
  const prefix = source === "extracted" ? "Extracted sites" : "Declared sites";
  return `${prefix}: ${declaration.labels.join(", ")} · ${coordinates} (revision ${String(declaration.revision)})`;
}

interface DraftSiteRowProps {
  readonly roleKey: string;
  readonly siteNumber: 1 | 2;
  readonly site: GatewaySiteDraftFields;
  readonly busy: boolean;
  readonly selection: { readonly start: number; readonly end: number } | null;
  readonly onChange: (patch: Partial<GatewaySiteDraftFields>) => void;
}

function DraftSiteRow({
  roleKey,
  siteNumber,
  site,
  busy,
  selection,
  onChange,
}: DraftSiteRowProps): JSX.Element {
  const testBase = `gateway-${roleKey}-site-${String(siteNumber)}`;
  return (
    <div className="cloning-section" data-testid={`${testBase}-fields`}>
      <h4 className="cloning-cell__title">Site {String(siteNumber)}</h4>
      <label className="modal__field">
        <span>Kind</span>
        <select
          value={site.kind}
          disabled={busy}
          data-testid={`${testBase}-kind`}
          onChange={(event) => {
            onChange({ kind: event.target.value as "" | GatewayAttKind });
          }}
        >
          <option value="">Choose kind…</option>
          {ATT_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {kind}
            </option>
          ))}
        </select>
      </label>
      <label className="modal__field">
        <span>Variant</span>
        <select
          value={String(site.variant)}
          disabled={busy}
          data-testid={`${testBase}-variant`}
          onChange={(event) => {
            onChange({ variant: Number(event.target.value) as GatewayAttVariant });
          }}
        >
          {[1, 2, 3, 4, 5].map((variant) => (
            <option key={String(variant)} value={String(variant)}>
              {String(variant)}
            </option>
          ))}
        </select>
      </label>
      <label className="modal__field">
        <span>Strand</span>
        <select
          value={String(site.strand)}
          disabled={busy}
          data-testid={`${testBase}-strand`}
          onChange={(event) => {
            onChange({ strand: event.target.value === "-1" ? -1 : 1 });
          }}
        >
          <option value="1">+1 (forward)</option>
          <option value="-1">-1 (reverse)</option>
        </select>
      </label>
      <label className="modal__field">
        <span>Start (0-based)</span>
        <input
          value={site.start}
          disabled={busy}
          spellCheck={false}
          autoComplete="off"
          placeholder="0"
          data-testid={`${testBase}-start`}
          onChange={(event) => {
            onChange({ start: event.target.value });
          }}
        />
      </label>
      <label className="modal__field">
        <span>End (optional)</span>
        <input
          value={site.end}
          disabled={busy}
          spellCheck={false}
          autoComplete="off"
          placeholder="canonical span"
          data-testid={`${testBase}-end`}
          onChange={(event) => {
            onChange({ end: event.target.value });
          }}
        />
      </label>
      <button
        type="button"
        className="link-button"
        disabled={busy || selection === null}
        title={
          selection === null
            ? "Select a range on the source workspace first."
            : `Use 0-based selection start ${String(selection.start)} (selection [${String(selection.start)}, ${String(selection.end)}))`
        }
        onClick={() => {
          if (selection !== null) onChange({ start: String(selection.start) });
        }}
        data-testid={`${testBase}-use-selection`}
      >
        Use selection start
      </button>
    </div>
  );
}

interface GatewaySourcePanelProps {
  readonly role: GatewayRoleSpec;
  readonly resolution: GatewayRoleResolution;
  readonly documents: readonly MoleculeDocument[];
  readonly sourceState: GatewayRoleSourceState;
  readonly draft: GatewayExplicitDraft;
  readonly busy: boolean;
  readonly recent: readonly RecentEntry[];
  readonly sourceListOpen: boolean;
  readonly sourceNotice: string | null;
  readonly selection: Span | null;
  readonly onPickDocument: (documentId: string) => void;
  readonly onRangeChange: (patch: {
    readonly rangeStart?: string;
    readonly rangeEnd?: string;
  }) => void;
  readonly onClearRange: () => void;
  readonly onDraftChange: (next: GatewayExplicitDraft) => void;
  readonly onDeclare: () => void;
  readonly onClearDeclaration: () => void;
  readonly onToggleSourceList: () => void;
  readonly onBrowse: () => void;
  readonly onChooseRecent: (recentId: string) => void;
  readonly onDropFile: (file: File) => void;
  readonly onDropRefusal: (code: SourceDropRefusalCode) => void;
}

function sourceFailureNotice(
  resolution: GatewayRoleResolution,
  testBase: string,
): JSX.Element | null {
  if (resolution.refusal === null || resolution.snapshot !== null) return null;
  return (
    <WizardNotice
      kind="alert"
      testId={`${testBase}-source-refusal`}
      code={resolution.refusal.code}
      codeTestId={`${testBase}-source-refusal-code`}
    >
      {resolution.refusal.message}
    </WizardNotice>
  );
}

function sitesStatusNotice(
  resolution: GatewayRoleResolution,
  testBase: string,
): JSX.Element | null {
  if (resolution.status === "ready" && resolution.declaration !== null) {
    return (
      <p className="modal__hint" role="status" data-testid={`${testBase}-sites-status`}>
        {declarationText(
          resolution.declaration,
          resolution.declarationSource === "explicit" ? "explicit" : "extracted",
          resolution.snapshot?.range?.start ?? 0,
        )}
      </p>
    );
  }
  if (
    resolution.status === "refused" &&
    resolution.snapshot !== null &&
    resolution.refusal !== null
  ) {
    return (
      <WizardNotice
        kind="alert"
        testId={`${testBase}-sites-refusal`}
        code={resolution.refusal.code}
        codeTestId={`${testBase}-sites-refusal-code`}
      >
        {resolution.refusal.message}
      </WizardNotice>
    );
  }
  return null;
}

export function GatewaySourcePanel({
  role,
  resolution,
  documents,
  sourceState,
  draft,
  busy,
  recent,
  sourceListOpen,
  sourceNotice,
  selection,
  onPickDocument,
  onRangeChange,
  onClearRange,
  onDraftChange,
  onDeclare,
  onClearDeclaration,
  onToggleSourceList,
  onBrowse,
  onChooseRecent,
  onDropFile,
  onDropRefusal,
}: GatewaySourcePanelProps): JSX.Element {
  const testBase = `gateway-${role.key}`;
  const selectionBounds = selectionRange(selection);
  const document = resolution.document;
  const snapshot = resolution.snapshot;
  const explicitActive =
    sourceState.declaration !== null && resolution.declarationSource === "explicit";
  const updateSite = (site: "site1" | "site2", patch: Partial<GatewaySiteDraftFields>): void => {
    onDraftChange({ ...draft, [site]: { ...draft[site], ...patch } });
  };
  return (
    <div className="cloning-config" data-testid={`${testBase}-panel`}>
      <section className="cloning-section" data-testid={`${testBase}-topology`}>
        <p className="modal__hint">{roleTopologyHint(role)}</p>
      </section>
      <DocumentSourceSelect
        label={`${role.label} source`}
        testId={`${testBase}-source`}
        value={sourceState.documentId}
        documents={documents}
        offerOrder={documents}
        onPick={(documentId) => {
          onPickDocument(documentId);
        }}
      />
      <SourcePorts
        scope={`gateway-${role.key}`}
        recent={recent}
        onBrowse={onBrowse}
        onChooseRecent={onChooseRecent}
        onDropFile={onDropFile}
        onDropRefusal={onDropRefusal}
        busy={busy}
        open={sourceListOpen}
        onToggleOpen={onToggleSourceList}
      />
      {sourceNotice !== null ? (
        <WizardNotice kind="notice" testId={`${testBase}-source-notice`}>
          {sourceNotice}
        </WizardNotice>
      ) : null}
      {document === null ? (
        <WizardNotice kind="notice" testId={`${testBase}-source-empty`}>
          Choose an opened DNA document as the {role.label}. Gateway reads the source snapshot
          without modifying it.
        </WizardNotice>
      ) : (
        <>
          <p className="modal__hint" data-testid={`${testBase}-document`}>
            {sourceSummary(role, document, snapshot)}
          </p>
          <section className="cloning-section" aria-label={`${role.label} captured range`}>
            <h3 className="cloning-cell__title">Captured source range</h3>
            <label className="modal__field">
              <span>Range start (0-based, blank for whole source)</span>
              <input
                value={sourceState.rangeStart}
                disabled={busy}
                spellCheck={false}
                autoComplete="off"
                placeholder="whole source"
                data-testid={`${testBase}-range-start`}
                onChange={(event) => {
                  onRangeChange({ rangeStart: event.target.value });
                }}
              />
            </label>
            <label className="modal__field">
              <span>Range end (exclusive, blank for whole source)</span>
              <input
                value={sourceState.rangeEnd}
                disabled={busy}
                spellCheck={false}
                autoComplete="off"
                placeholder="whole source"
                data-testid={`${testBase}-range-end`}
                onChange={(event) => {
                  onRangeChange({ rangeEnd: event.target.value });
                }}
              />
            </label>
            <button
              type="button"
              className="link-button"
              disabled={busy || selectionBounds === null}
              onClick={() => {
                if (selectionBounds !== null) {
                  onRangeChange({
                    rangeStart: String(selectionBounds.start),
                    rangeEnd: String(selectionBounds.end),
                  });
                }
              }}
              data-testid={`${testBase}-range-use-selection`}
            >
              Use workspace selection as range
            </button>
            <button
              type="button"
              className="link-button"
              disabled={busy}
              onClick={onClearRange}
              data-testid={`${testBase}-range-clear`}
            >
              Capture whole source
            </button>
            <p className="modal__hint" data-testid={`${testBase}-selection-hint`} role="status">
              {selectionBounds === null
                ? "No workspace range is selected; select a range on the source workspace to use its coordinates."
                : `Workspace selection [${String(selectionBounds.start)}, ${String(selectionBounds.end)}) (0-based half-open).`}
            </p>
          </section>
          {sourceFailureNotice(resolution, testBase)}
          {sitesStatusNotice(resolution, testBase)}
          {snapshot !== null ? (
            <section className="cloning-section" aria-label={`${role.label} explicit sites`}>
              <h3 className="cloning-cell__title">Explicit site declaration</h3>
              <p className="modal__hint">
                Declarations are session-local and bound to this document revision, topology and
                range. The canonical site sequence, span and core come from the science geometry for
                the chosen kind, variant, strand and start; entering residues is not required.
              </p>
              {snapshot.range === null ? null : (
                <p className="modal__hint" data-testid={`${testBase}-coordinate-frame`}>
                  Enter 0-based site coordinates on the full source document; declarations are
                  rebased onto the captured range [{String(snapshot.range.start)},{" "}
                  {String(snapshot.range.end)}).
                </p>
              )}
              <DraftSiteRow
                roleKey={role.key}
                siteNumber={1}
                site={draft.site1}
                busy={busy}
                selection={selectionBounds}
                onChange={(patch) => {
                  updateSite("site1", patch);
                }}
              />
              <DraftSiteRow
                roleKey={role.key}
                siteNumber={2}
                site={draft.site2}
                busy={busy}
                selection={selectionBounds}
                onChange={(patch) => {
                  updateSite("site2", patch);
                }}
              />
              <button
                type="button"
                className="secondary-button"
                disabled={busy}
                onClick={onDeclare}
                data-testid={`${testBase}-sites-declare`}
              >
                Declare two sites
              </button>
              {explicitActive ? (
                <button
                  type="button"
                  className="link-button"
                  disabled={busy}
                  onClick={onClearDeclaration}
                  data-testid={`${testBase}-sites-clear-explicit`}
                >
                  Use annotations instead
                </button>
              ) : null}
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}
