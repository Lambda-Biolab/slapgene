/**
 * The selected junction's oriented Join evidence view (VF06D).
 *
 * It renders only the frozen `JunctionEvidenceProjection` the science
 * producers already attached to the selected junction: the exact shared
 * homology and its tagged overlap Tm, or the two prepared physical ends the
 * ligation check joined. Nothing here recomputes a sequence, Tm, end
 * compatibility, enzyme attribution, closure or product coordinate. A pending,
 * unavailable or absent projection renders its explicit explanation instead of
 * inventing a badge, sequence or position.
 *
 * Every visual value is carried from the projection by identity. The view is
 * read-only; the Product sequence / Join evidence toggle and its local state
 * belong to the junction detail surface that mounts this component.
 */
import type { DnaEnd } from "@slapgene/science";
import type { JSX } from "react";

import type {
  AssemblyOrientation,
  JunctionEvidenceProjection,
  JunctionOverlapTm,
  JunctionTerminalSide,
} from "../../assembly-contracts";
import "./junction-evidence.css";

/** The kinds the evidence root exposes for captures and tests. */
type JunctionEvidenceViewKind = "homology" | "physical-ends" | "unavailable" | "pending";

/** The compatibility state derived only from the projection's own field. */
type JunctionEvidenceCompatibility = "true" | "unknown" | "false";

type HomologyEvidenceData = Extract<
  JunctionEvidenceProjection["evidence"],
  { readonly kind: "homology" }
>;
type PhysicalEndsEvidenceData = Extract<
  JunctionEvidenceProjection["evidence"],
  { readonly kind: "physical-ends" }
>;

interface JunctionEvidenceViewProps {
  readonly evidence?: JunctionEvidenceProjection | undefined;
  readonly testIdPrefix: string;
}

function evidenceKind(evidence: JunctionEvidenceProjection | undefined): JunctionEvidenceViewKind {
  if (evidence === undefined) return "unavailable";
  if (evidence.status === "pending") return "pending";
  if (evidence.status === "unavailable") return "unavailable";
  if (evidence.evidence.kind === "unavailable") return "unavailable";
  return evidence.evidence.kind;
}

function compatibilityAttribute(
  evidence: JunctionEvidenceProjection | undefined,
): JunctionEvidenceCompatibility {
  if (evidence?.compatible === true) return "true";
  if (evidence?.compatible === false) return "false";
  return "unknown";
}

function compatibilitySymbol(
  attribute: JunctionEvidenceCompatibility,
  kind: JunctionEvidenceViewKind,
): string {
  if (attribute === "true") return "✓";
  if (attribute === "false") return "×";
  return kind === "pending" ? "…" : "–";
}

function compatibilityLabel(
  attribute: JunctionEvidenceCompatibility,
  kind: JunctionEvidenceViewKind,
): string {
  if (attribute === "true") return "Compatible";
  if (attribute === "false") return "Incompatible";
  return kind === "pending" ? "Compatibility pending" : "Compatibility unavailable";
}

function CompatibilityBadge({
  attribute,
  kind,
  testIdPrefix,
}: {
  readonly attribute: JunctionEvidenceCompatibility;
  readonly kind: JunctionEvidenceViewKind;
  readonly testIdPrefix: string;
}): JSX.Element {
  return (
    <span
      className="assembly-junction__evidence-compatible"
      data-testid={`${testIdPrefix}-junction-join-evidence-compatible`}
      data-compatible={attribute}
    >
      <span aria-hidden="true">{compatibilitySymbol(attribute, kind)}</span>{" "}
      {compatibilityLabel(attribute, kind)}
    </span>
  );
}

function overlapTmSummary(overlapTm: JunctionOverlapTm): string {
  if (overlapTm.kind === "unavailable") return "Tm unavailable";
  return `Tm ${String(Math.round(overlapTm.celsius))} °C`;
}

function orientationText(orientation: AssemblyOrientation | null): string {
  if (orientation === "+") return "forward (+)";
  if (orientation === "-") return "reverse (−)";
  return "orientation unavailable";
}

function partEndLabel(partEnd: "left" | "right" | null): string {
  if (partEnd === "left") return "left end";
  if (partEnd === "right") return "right end";
  return "part end unavailable";
}

function preparedIntervalText(side: JunctionTerminalSide): string {
  if (side.preparedStart === null || side.preparedEnd === null) {
    return "prepared interval unavailable";
  }
  const interval = `${String(side.preparedStart)}–${String(side.preparedEnd)}`;
  if (side.wraps === true) return `prepared interval ${interval} · wraps part origin`;
  if (side.wraps === false) return `prepared interval ${interval} · no wrap`;
  return `prepared interval ${interval} · wrap unavailable`;
}

function findSide(
  sides: readonly JunctionTerminalSide[],
  junctionSide: "left" | "right",
): JunctionTerminalSide | null {
  return sides.find((side) => side.junctionSide === junctionSide) ?? null;
}

function HomologySide({
  side,
  sideName,
  testIdPrefix,
}: {
  readonly side: JunctionTerminalSide | null;
  readonly sideName: "left" | "right";
  readonly testIdPrefix: string;
}): JSX.Element {
  const base = `${testIdPrefix}-junction-join-evidence-side-${sideName}`;
  if (side === null) {
    return (
      <div
        className="assembly-junction__evidence-side"
        data-testid={base}
        data-junction-side={sideName}
        data-unavailable="true"
      >
        <div className="assembly-junction__evidence-side-head" data-testid={`${base}-end`}>
          <strong className="assembly-junction__evidence-part">
            {sideName === "left" ? "Left part" : "Right part"} unavailable
          </strong>
        </div>
        <span className="assembly-junction__evidence-meta">
          orientation unavailable · prepared interval unavailable
        </span>
        <div className="assembly-junction__evidence-sequence">
          <span className="assembly-junction__evidence-label">
            Oriented 5′→3′ terminal sequence
          </span>
          <span
            className="assembly-junction__evidence-sequence-text"
            data-testid={`${base}-sequence`}
            data-unavailable="true"
          >
            Terminal sequence unavailable
          </span>
        </div>
      </div>
    );
  }
  const sequence = side.sequence;
  const hasSequence = sequence !== null && sequence !== "";
  return (
    <div
      className="assembly-junction__evidence-side"
      data-testid={base}
      data-junction-side={side.junctionSide}
      data-part-end={side.partEnd ?? "unavailable"}
      data-orientation={side.orientation ?? "unavailable"}
      data-wraps={side.wraps === true ? "true" : side.wraps === false ? "false" : "unknown"}
      data-occurrence-id={side.occurrenceId ?? ""}
    >
      <div className="assembly-junction__evidence-side-head" data-testid={`${base}-end`}>
        <strong className="assembly-junction__evidence-part">{side.partName}</strong>
        <span className="assembly-junction__evidence-end">
          {" · "}join {side.junctionSide} side · part {partEndLabel(side.partEnd)}
        </span>
      </div>
      <span className="assembly-junction__evidence-meta">
        {orientationText(side.orientation)} · {preparedIntervalText(side)}
      </span>
      <div className="assembly-junction__evidence-sequence">
        <span className="assembly-junction__evidence-label">Oriented 5′→3′ terminal sequence</span>
        {hasSequence ? (
          <code
            className="assembly-junction__evidence-sequence-text"
            data-testid={`${base}-sequence`}
            data-sequence={sequence}
          >
            {sequence}
          </code>
        ) : (
          <span
            className="assembly-junction__evidence-sequence-text"
            data-testid={`${base}-sequence`}
            data-unavailable="true"
          >
            Terminal sequence unavailable
          </span>
        )}
      </div>
    </div>
  );
}

function ClosureLine({
  projection,
  leftName,
  rightName,
  testIdPrefix,
}: {
  readonly projection: JunctionEvidenceProjection;
  readonly leftName: string | null;
  readonly rightName: string | null;
  readonly testIdPrefix: string;
}): JSX.Element | null {
  if (projection.closure !== true && projection.closure !== false) return null;
  const left = leftName ?? "left part";
  const right = rightName ?? "right part";
  const text = projection.closure
    ? `Circular closing join: ${left} (right end) → ${right} (left end)`
    : `Internal join: ${left} (right end) → ${right} (left end)`;
  return (
    <p
      className="assembly-junction__evidence-closure"
      data-testid={`${testIdPrefix}-junction-join-evidence-closure`}
      data-closure={projection.closure ? "true" : "false"}
    >
      {text}
    </p>
  );
}

function HomologyEvidence({
  projection,
  homology,
  compatible,
  testIdPrefix,
}: {
  readonly projection: JunctionEvidenceProjection;
  readonly homology: HomologyEvidenceData;
  readonly compatible: JunctionEvidenceCompatibility;
  readonly testIdPrefix: string;
}): JSX.Element {
  const leftSide = findSide(projection.terminalSides, "left");
  const rightSide = findSide(projection.terminalSides, "right");
  const sequence = homology.sequence;
  const tmReason = projection.overlapTm.kind === "unavailable" ? projection.overlapTm.reason : null;
  const kind = evidenceKind(projection);
  return (
    <>
      <div className="assembly-junction__evidence-summary-row">
        <p
          className="assembly-junction__evidence-summary"
          data-testid={`${testIdPrefix}-junction-join-evidence-summary`}
        >
          {`${String(homology.length)} bp shared · ${overlapTmSummary(projection.overlapTm)}`}
        </p>
        <CompatibilityBadge attribute={compatible} kind={kind} testIdPrefix={testIdPrefix} />
      </div>
      {tmReason === null ? null : (
        <p
          className="assembly-junction__evidence-reason"
          data-testid={`${testIdPrefix}-junction-join-evidence-tm-reason`}
        >
          Tm unavailable: {tmReason}
        </p>
      )}
      <p className="assembly-junction__evidence-caption">Prepared parts · terminal match</p>
      <div className="assembly-junction__evidence-sides">
        <HomologySide side={leftSide} sideName="left" testIdPrefix={testIdPrefix} />
        <HomologySide side={rightSide} sideName="right" testIdPrefix={testIdPrefix} />
      </div>
      <div className="assembly-junction__evidence-shared">
        <span className="assembly-junction__evidence-label">
          Actual shared sequence · {String(homology.length)} bp
        </span>
        {sequence === "" ? (
          <span
            className="assembly-junction__evidence-sequence-text"
            data-testid={`${testIdPrefix}-junction-join-evidence-shared-sequence`}
            data-unavailable="true"
          >
            Shared sequence unavailable
          </span>
        ) : (
          <code
            className="assembly-junction__evidence-sequence-text"
            data-testid={`${testIdPrefix}-junction-join-evidence-shared-sequence`}
            data-sequence={sequence}
          >
            {sequence}
          </code>
        )}
      </div>
      <ClosureLine
        projection={projection}
        leftName={leftSide?.partName ?? null}
        rightName={rightSide?.partName ?? null}
        testIdPrefix={testIdPrefix}
      />
      {projection.overlapTm.kind === "model" ? (
        <details className="assembly-junction__evidence-details">
          <summary>Model and conditions</summary>
          <p data-testid={`${testIdPrefix}-junction-join-evidence-model`}>
            {projection.overlapTm.model}
          </p>
        </details>
      ) : null}
    </>
  );
}

function endPrime(kind: DnaEnd["kind"]): string {
  if (kind === "5'") return "5′";
  if (kind === "3'") return "3′";
  return "blunt";
}

function endChemistryLabel(kind: DnaEnd["kind"]): string {
  if (kind === "5'") return "5′ cohesive ends";
  if (kind === "3'") return "3′ cohesive ends";
  return "Blunt ends";
}

function joinChemistryLabel(left: DnaEnd, right: DnaEnd): string {
  const leftLabel = endChemistryLabel(left.kind);
  const rightLabel = endChemistryLabel(right.kind);
  return leftLabel === rightLabel ? leftLabel : `${leftLabel} ↔ ${rightLabel}`;
}

function overhangLengthText(left: DnaEnd, right: DnaEnd): string {
  if (left.kind === "blunt" && right.kind === "blunt") return "none (blunt ends)";
  const leftLength = left.kind === "blunt" ? 0 : left.sequence.length;
  const rightLength = right.kind === "blunt" ? 0 : right.sequence.length;
  if (leftLength === rightLength) return `${String(leftLength)} nt`;
  return `left ${String(leftLength)} nt · right ${String(rightLength)} nt`;
}

function physicalEndSequenceText(end: DnaEnd): string {
  if (end.kind === "blunt") return "Blunt end · no overhang";
  if (end.sequence === "") return `${endPrime(end.kind)} overhang sequence unavailable`;
  return `${endPrime(end.kind)} overhang ${end.sequence}`;
}

function endPairFact(
  left: DnaEnd,
  right: DnaEnd,
  compatible: JunctionEvidenceCompatibility,
): string {
  if (left.kind === "blunt" && right.kind === "blunt") {
    return "Both prepared ends are blunt · 0 nt overhang";
  }
  if (left.kind !== right.kind) {
    return `Prepared ends have different polarity: ${endPrime(left.kind)} ↔ ${endPrime(right.kind)}`;
  }
  if (left.sequence === "" || right.sequence === "") {
    return `Prepared ${endPrime(left.kind)} overhang sequence unavailable`;
  }
  if (compatible === "true") {
    const length =
      left.sequence.length === right.sequence.length
        ? `${String(left.sequence.length)} nt`
        : `left ${String(left.sequence.length)} nt · right ${String(right.sequence.length)} nt`;
    return `Complementary ${endPrime(left.kind)} overhangs · ${length}`;
  }
  // Without a validated compatible verdict, state the two prepared end
  // sequences without re-deriving complementarity here.
  return `Prepared ${endPrime(left.kind)} overhangs · left ${left.sequence} ↔ right ${right.sequence}`;
}

interface PhysicalSideFacts {
  readonly end: DnaEnd;
  readonly partName: string;
  readonly junctionSide: "left" | "right";
  readonly partEnd: "left" | "right" | null;
  readonly orientation: AssemblyOrientation | null;
  readonly occurrenceId: string;
}

function physicalSideFacts(
  side: JunctionTerminalSide | null,
  sideName: "left" | "right",
  fallbackEnd: DnaEnd,
): PhysicalSideFacts {
  if (side === null) {
    return {
      end: fallbackEnd,
      partName: "Part name unavailable",
      junctionSide: sideName,
      partEnd: null,
      orientation: null,
      occurrenceId: "",
    };
  }
  return {
    end: side.physicalEnd ?? fallbackEnd,
    partName: side.partName,
    junctionSide: side.junctionSide,
    partEnd: side.partEnd,
    orientation: side.orientation,
    occurrenceId: side.occurrenceId ?? "",
  };
}

function PhysicalSide({
  side,
  sideName,
  fallbackEnd,
  testIdPrefix,
}: {
  readonly side: JunctionTerminalSide | null;
  readonly sideName: "left" | "right";
  readonly fallbackEnd: DnaEnd;
  readonly testIdPrefix: string;
}): JSX.Element {
  const base = `${testIdPrefix}-junction-join-evidence-side-${sideName}`;
  const facts = physicalSideFacts(side, sideName, fallbackEnd);
  return (
    <div
      className="assembly-junction__evidence-side"
      data-testid={base}
      data-junction-side={facts.junctionSide}
      data-part-end={facts.partEnd ?? "unavailable"}
      data-orientation={facts.orientation ?? "unavailable"}
      data-end-kind={facts.end.kind}
      data-occurrence-id={facts.occurrenceId}
    >
      <div className="assembly-junction__evidence-side-head" data-testid={`${base}-end`}>
        <strong className="assembly-junction__evidence-part">{facts.partName}</strong>
        <span className="assembly-junction__evidence-end">
          {" · "}join {facts.junctionSide} side · part {partEndLabel(facts.partEnd)}
        </span>
      </div>
      <span className="assembly-junction__evidence-meta">{orientationText(facts.orientation)}</span>
      <div className="assembly-junction__evidence-sequence">
        <span className="assembly-junction__evidence-label">
          {endChemistryLabel(facts.end.kind)}
        </span>
        <code
          className="assembly-junction__evidence-sequence-text"
          data-testid={`${base}-sequence`}
          data-sequence={facts.end.sequence}
          data-end-kind={facts.end.kind}
        >
          {physicalEndSequenceText(facts.end)}
        </code>
      </div>
    </div>
  );
}

function PhysicalEndsEvidence({
  projection,
  ends,
  compatible,
  testIdPrefix,
}: {
  readonly projection: JunctionEvidenceProjection;
  readonly ends: PhysicalEndsEvidenceData;
  readonly compatible: JunctionEvidenceCompatibility;
  readonly testIdPrefix: string;
}): JSX.Element {
  const leftSide = findSide(projection.terminalSides, "left");
  const rightSide = findSide(projection.terminalSides, "right");
  const kind = evidenceKind(projection);
  return (
    <>
      <div className="assembly-junction__evidence-summary-row">
        <p
          className="assembly-junction__evidence-summary"
          data-testid={`${testIdPrefix}-junction-join-evidence-summary`}
        >
          <span data-testid={`${testIdPrefix}-junction-join-evidence-chemistry`}>
            {joinChemistryLabel(ends.left, ends.right)}
          </span>
        </p>
        <CompatibilityBadge attribute={compatible} kind={kind} testIdPrefix={testIdPrefix} />
      </div>
      <p
        className="assembly-junction__evidence-fact"
        data-testid={`${testIdPrefix}-junction-join-evidence-overhang`}
      >
        Overhang length: {overhangLengthText(ends.left, ends.right)}
      </p>
      <div className="assembly-junction__evidence-sides">
        <PhysicalSide
          side={leftSide}
          sideName="left"
          fallbackEnd={ends.left}
          testIdPrefix={testIdPrefix}
        />
        <PhysicalSide
          side={rightSide}
          sideName="right"
          fallbackEnd={ends.right}
          testIdPrefix={testIdPrefix}
        />
      </div>
      <p
        className="assembly-junction__evidence-pair-fact"
        data-testid={`${testIdPrefix}-junction-join-evidence-pair`}
      >
        {endPairFact(ends.left, ends.right, compatible)}
      </p>
      <ClosureLine
        projection={projection}
        leftName={leftSide?.partName ?? null}
        rightName={rightSide?.partName ?? null}
        testIdPrefix={testIdPrefix}
      />
      <p
        className="assembly-junction__evidence-caption"
        data-testid={`${testIdPrefix}-junction-join-evidence-origin`}
      >
        Physical ends from prepared fragments
      </p>
    </>
  );
}

function unavailableReason(
  evidence: JunctionEvidenceProjection | undefined,
  kind: "unavailable" | "pending",
): string {
  if (evidence === undefined) return "No junction evidence was published for this join.";
  if (evidence.evidence.kind === "unavailable" && evidence.evidence.reason.trim() !== "") {
    return evidence.evidence.reason;
  }
  if (kind === "pending") return "This join has no published science result yet.";
  return "No authoritative evidence was published for this join.";
}

function UnavailableEvidence({
  evidence,
  kind,
  compatible,
  testIdPrefix,
}: {
  readonly evidence: JunctionEvidenceProjection | undefined;
  readonly kind: "unavailable" | "pending";
  readonly compatible: JunctionEvidenceCompatibility;
  readonly testIdPrefix: string;
}): JSX.Element {
  const pending = kind === "pending";
  return (
    <>
      <div className="assembly-junction__evidence-summary-row">
        <p
          className="assembly-junction__evidence-summary"
          data-testid={`${testIdPrefix}-junction-join-evidence-status`}
        >
          {pending ? "Join evidence pending" : "Join evidence unavailable"}
        </p>
        <CompatibilityBadge attribute={compatible} kind={kind} testIdPrefix={testIdPrefix} />
      </div>
      <p
        className="assembly-junction__evidence-reason"
        data-testid={`${testIdPrefix}-junction-join-evidence-reason`}
      >
        {unavailableReason(evidence, kind)}
      </p>
      <p className="assembly-junction__evidence-caption">
        No sequence or product coordinates are inferred for this join.
      </p>
    </>
  );
}

export function JunctionEvidenceView({
  evidence,
  testIdPrefix,
}: JunctionEvidenceViewProps): JSX.Element {
  const kind = evidenceKind(evidence);
  const compatible = compatibilityAttribute(evidence);
  let body: JSX.Element;
  if (
    evidence !== undefined &&
    evidence.status === "resolved" &&
    evidence.evidence.kind === "homology"
  ) {
    body = (
      <HomologyEvidence
        projection={evidence}
        homology={evidence.evidence}
        compatible={compatible}
        testIdPrefix={testIdPrefix}
      />
    );
  } else if (
    evidence !== undefined &&
    evidence.status === "resolved" &&
    evidence.evidence.kind === "physical-ends"
  ) {
    body = (
      <PhysicalEndsEvidence
        projection={evidence}
        ends={evidence.evidence}
        compatible={compatible}
        testIdPrefix={testIdPrefix}
      />
    );
  } else {
    body = (
      <UnavailableEvidence
        evidence={evidence}
        kind={kind === "pending" ? "pending" : "unavailable"}
        compatible={compatible}
        testIdPrefix={testIdPrefix}
      />
    );
  }
  return (
    <div
      className="assembly-junction__evidence"
      data-testid={`${testIdPrefix}-junction-join-evidence`}
      data-evidence-kind={kind}
      data-compatible={compatible}
    >
      {body}
    </div>
  );
}
