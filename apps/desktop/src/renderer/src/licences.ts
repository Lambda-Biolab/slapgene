/**
 * Data model for the in-app About and third-party licences surface (R8j).
 *
 * The surface renders the committed, generated `THIRD-PARTY-NOTICES.md` and the
 * two committed CycloneDX SBOMs that document is generated from. Main reads
 * those files out of the bundled resources and serves their text; this module
 * parses and joins it.
 * Nothing here reads the filesystem or the network.
 *
 * `buildLicenceData` joins every notices row to its component's committed
 * `slapgene:license-verdict` and throws when the two inventories disagree in
 * either direction. A drifted notices file or SBOM therefore fails the unit
 * test, the build and the packaged E2E instead of shipping a silently
 * truncated licence list.
 */
import { LICENCE_SOURCE_LABELS, type LicenceSourceId } from "../../shared/ipc";

export const LICENCE_GROUPS = ["attribution", "notice", "build-time", "reference"] as const;

export type LicenceGroup = (typeof LICENCE_GROUPS)[number];

export type LicenceVerdict =
  | "allowed"
  | "allowed-with-attribution"
  | "build-time-only"
  | "needs-owner-decision"
  | "blocked";

export const LICENCE_GROUP_LABELS: Readonly<Record<LicenceGroup, string>> = Object.freeze({
  attribution: "Attribution required",
  notice: "Notice required",
  "build-time": "Build-time only",
  reference: "Reference only",
});

export interface LicenceComponent {
  readonly name: string;
  readonly version: string;
  readonly licence: string;
  /** The notices document's `Ships in` column. */
  readonly shipsIn: string;
  /** The lockfile or submodule the package comes from. */
  readonly source: string;
  readonly group: LicenceGroup;
  /** The outstanding duty from the notice group, when the generator records one. */
  readonly duty: string | null;
  readonly verdict: LicenceVerdict;
}

export interface LicenceTotals {
  readonly packages: number;
  readonly allowed: number;
  readonly allowedWithAttribution: number;
  readonly buildTimeOnly: number;
  readonly needsOwnerDecision: number;
  readonly blocked: number;
}

export interface LicenceInput {
  readonly label: string;
  readonly sbom: string;
  readonly components: number;
  readonly thirdParty: number;
  readonly firstParty: number;
  readonly sha256: string;
}

export interface RuntimeLicence {
  readonly component: string;
  readonly version: string;
  readonly licence: string;
  readonly instrument: string;
}

export interface OveForkLicence {
  readonly name: string;
  readonly version: string;
  readonly licence: string;
  readonly upstreamRevision: string;
}

export interface LicenceData {
  readonly components: readonly LicenceComponent[];
  readonly groupCounts: Readonly<Record<LicenceGroup, number>>;
  readonly totals: LicenceTotals;
  readonly inputs: readonly LicenceInput[];
  readonly runtime: readonly RuntimeLicence[];
  readonly ove: OveForkLicence | null;
}

export type SbomId = LicenceSourceId;

export interface SbomInput {
  readonly id: SbomId;
  /** The `Source` column value that identifies this inventory. */
  readonly source: string;
  readonly text: string;
}

export const SBOM_SOURCES: Readonly<Record<SbomId, string>> = LICENCE_SOURCE_LABELS;

const SECTION_GROUPS: Readonly<Record<string, LicenceGroup>> = Object.freeze({
  "## 4.": "attribution",
  "## 5.": "notice",
  "## 6.": "build-time",
  "## 7.": "reference",
});

const FIRST_PARTY_PROPERTY: Readonly<Record<SbomId, string | null>> = Object.freeze({
  npm: "cdx:npm:package:private",
  ove: "slapgene:first-party",
});

const VERDICT_PROPERTY = "slapgene:license-verdict";

interface ParsedRow {
  readonly name: string;
  readonly version: string;
  readonly licence: string;
  readonly shipsIn: string;
  readonly source: string;
  readonly group: LicenceGroup;
  readonly duty: string | null;
}

interface ParsedNotices {
  readonly rows: readonly ParsedRow[];
  readonly inputs: readonly LicenceInput[];
  readonly runtime: readonly RuntimeLicence[];
  readonly totals: LicenceTotals | null;
}

interface CycloneProperty {
  readonly name?: unknown;
  readonly value?: unknown;
}

interface CycloneLicenceEntry {
  readonly expression?: unknown;
  readonly license?: { readonly id?: unknown; readonly name?: unknown };
}

interface CycloneComponent {
  readonly name?: unknown;
  readonly version?: unknown;
  readonly licenses?: unknown;
  readonly properties?: unknown;
}

interface CycloneSbom {
  readonly components?: unknown;
  readonly metadata?: { readonly component?: CycloneComponent };
}

interface SbomComponent {
  readonly name: string;
  readonly version: string;
  readonly firstParty: boolean;
  readonly verdict: LicenceVerdict | null;
  readonly licence: string;
}

export interface LicenceAudit {
  readonly missingFromNotices: readonly string[];
  readonly missingFromSbom: readonly string[];
  readonly duplicateRows: readonly string[];
  readonly missingVerdicts: readonly string[];
  readonly totalMismatch: string | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function rowCells(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return null;
  const cells = trimmed
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim().replace(/\\\|/gu, "|"));
  return cells.length > 0 ? cells : null;
}

function stripCode(cell: string): string {
  const match = /^`(.+)`$/u.exec(cell);
  return match?.[1] ?? cell;
}

function isSeparator(cells: readonly string[]): boolean {
  return cells.every((cell) => /^:?-{3,}:?$/u.test(cell));
}

function parseTotals(line: string): LicenceTotals | null {
  const match =
    /Totals: \*\*(\d+)\*\* third-party packages; (\d+) allowed, (\d+) allowed-with-attribution, (\d+) build-time-only\/not redistributed, (\d+) needs-owner-decision, (\d+) blocked\./u.exec(
      line,
    );
  if (match === null) return null;
  const [, packages, allowed, attribution, buildTimeOnly, owner, blocked] = match;
  if (packages === undefined || allowed === undefined || attribution === undefined) return null;
  if (buildTimeOnly === undefined || owner === undefined || blocked === undefined) return null;
  return {
    packages: Number.parseInt(packages, 10),
    allowed: Number.parseInt(allowed, 10),
    allowedWithAttribution: Number.parseInt(attribution, 10),
    buildTimeOnly: Number.parseInt(buildTimeOnly, 10),
    needsOwnerDecision: Number.parseInt(owner, 10),
    blocked: Number.parseInt(blocked, 10),
  };
}

interface NoticeSection {
  readonly section: "group" | "inputs" | "runtime" | null;
  readonly group: LicenceGroup | null;
}

function parseSectionHeading(heading: string): NoticeSection {
  const group = SECTION_GROUPS[heading.slice(0, 5)] ?? null;
  if (group !== null) return { section: "group", group };
  if (heading.startsWith("## 1.")) return { section: "inputs", group: null };
  if (heading.startsWith("## 3.")) return { section: "runtime", group: null };
  return { section: null, group: null };
}

function parseInputCells(cells: readonly string[]): LicenceInput | null {
  if (cells.length !== 6) return null;
  const [label, sbom, components, thirdParty, firstParty, sha256] = cells;
  if (
    label === undefined ||
    sbom === undefined ||
    components === undefined ||
    thirdParty === undefined ||
    firstParty === undefined ||
    sha256 === undefined ||
    label === "Inventory"
  ) {
    return null;
  }
  return {
    label,
    sbom: stripCode(sbom),
    components: Number.parseInt(components, 10),
    thirdParty: Number.parseInt(thirdParty, 10),
    firstParty: Number.parseInt(firstParty, 10),
    sha256: stripCode(sha256),
  };
}

function parseRuntimeCells(cells: readonly string[]): RuntimeLicence | null {
  if (cells.length !== 4) return null;
  const [component, version, licence, instrument] = cells;
  if (
    component === undefined ||
    version === undefined ||
    licence === undefined ||
    instrument === undefined ||
    component === "Component"
  ) {
    return null;
  }
  return { component, version, licence, instrument };
}

function parseGroupCells(cells: readonly string[], group: LicenceGroup): ParsedRow | null {
  if (cells.length !== 5 && cells.length !== 6) return null;
  const [name, version, licence, shipsIn, source, duty] = cells;
  if (
    name === undefined ||
    version === undefined ||
    licence === undefined ||
    shipsIn === undefined ||
    source === undefined ||
    name === "Package"
  ) {
    return null;
  }
  return {
    name: stripCode(name),
    version,
    licence,
    shipsIn,
    source,
    group,
    duty: duty ?? null,
  };
}

interface NoticeAccumulator {
  readonly rows: ParsedRow[];
  readonly inputs: LicenceInput[];
  readonly runtime: RuntimeLicence[];
}

function appendNoticeRow(
  accumulated: NoticeAccumulator,
  cells: readonly string[],
  section: "group" | "inputs" | "runtime" | null,
  group: LicenceGroup | null,
): void {
  if (section === "inputs") {
    const input = parseInputCells(cells);
    if (input !== null) accumulated.inputs.push(input);
    return;
  }
  if (section === "runtime") {
    const entry = parseRuntimeCells(cells);
    if (entry !== null) accumulated.runtime.push(entry);
    return;
  }
  if (section === "group" && group !== null) {
    const row = parseGroupCells(cells, group);
    if (row !== null) accumulated.rows.push(row);
  }
}

/**
 * Parse the generated notices document. The generator's headings, columns and
 * totals line are the contract; an unrecognised row is skipped, and the audit
 * then reports the component as missing rather than rendering a partial row.
 */
export function parseNoticesMarkdown(markdown: string): ParsedNotices {
  const accumulated: NoticeAccumulator = { rows: [], inputs: [], runtime: [] };
  let totals: LicenceTotals | null = null;
  let section: "group" | "inputs" | "runtime" | null = null;
  let group: LicenceGroup | null = null;

  for (const line of markdown.split("\n")) {
    const totalsMatch = parseTotals(line);
    if (totalsMatch !== null) totals = totalsMatch;

    const heading = line.trimStart();
    if (heading.startsWith("## ")) {
      const parsedSection = parseSectionHeading(heading);
      section = parsedSection.section;
      group = parsedSection.group;
      continue;
    }

    const cells = rowCells(line);
    if (cells === null || isSeparator(cells)) continue;
    appendNoticeRow(accumulated, cells, section, group);
  }

  return {
    rows: accumulated.rows,
    inputs: accumulated.inputs,
    runtime: accumulated.runtime,
    totals,
  };
}

function propertyOf(properties: unknown, name: string): string | null {
  if (!Array.isArray(properties)) return null;
  for (const entry of properties) {
    const property = asRecord(entry) as CycloneProperty | null;
    if (property === null) continue;
    if (property.name === name && typeof property.value === "string") return property.value;
  }
  return null;
}

/** The licence an entry names, preferring an expression over an id or name. */
function licenceExpression(parsed: CycloneLicenceEntry): string | null {
  if (typeof parsed.expression === "string" && parsed.expression !== "") {
    return parsed.expression;
  }
  const id = parsed.license?.id;
  if (typeof id === "string" && id !== "") return id;
  const name = parsed.license?.name;
  if (typeof name === "string" && name !== "") return name;
  return null;
}

function licenceSubject(component: CycloneComponent): string {
  const entries = component.licenses;
  if (!Array.isArray(entries)) return "NOASSERTION";
  for (const entry of entries) {
    const parsed = asRecord(entry) as CycloneLicenceEntry | null;
    if (parsed === null) continue;
    const value = licenceExpression(parsed);
    if (value !== null) return value;
  }
  return "NOASSERTION";
}

function verdictOf(value: string | null): LicenceVerdict | null {
  return value === "allowed" ||
    value === "allowed-with-attribution" ||
    value === "build-time-only" ||
    value === "needs-owner-decision" ||
    value === "blocked"
    ? value
    : null;
}

function sbomComponent(
  component: CycloneComponent,
  input: SbomInput,
  firstPartyProperty: string | null,
): SbomComponent {
  if (typeof component.name !== "string") {
    throw new Error(`licences: ${input.source} inventory has a component without a name`);
  }
  if (typeof component.version !== "string" || component.version === "") {
    throw new Error(`licences: ${input.source} ${component.name} has no version`);
  }
  return {
    name: component.name,
    version: component.version,
    firstParty:
      firstPartyProperty !== null &&
      propertyOf(component.properties, firstPartyProperty) === "true",
    verdict: verdictOf(propertyOf(component.properties, VERDICT_PROPERTY)),
    licence: licenceSubject(component),
  };
}

function sbomRoot(rootComponent: CycloneComponent | null): SbomComponent | null {
  if (
    rootComponent === null ||
    typeof rootComponent.name !== "string" ||
    typeof rootComponent.version !== "string"
  ) {
    return null;
  }
  return {
    name: rootComponent.name,
    version: rootComponent.version,
    firstParty: true,
    verdict: null,
    licence: licenceSubject(rootComponent),
  };
}

function readSbom(input: SbomInput): {
  readonly components: readonly SbomComponent[];
  readonly root: SbomComponent | null;
  readonly upstreamRevision: string | null;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.text);
  } catch {
    throw new Error(`licences: ${input.source} inventory is not valid JSON`);
  }
  const sbom = asRecord(parsed) as CycloneSbom | null;
  if (sbom === null || !Array.isArray(sbom.components)) {
    throw new Error(`licences: ${input.source} inventory has no components array`);
  }
  const firstPartyProperty = FIRST_PARTY_PROPERTY[input.id];
  const components: SbomComponent[] = [];
  for (const raw of sbom.components) {
    const component = asRecord(raw) as CycloneComponent | null;
    if (component === null) {
      throw new Error(`licences: ${input.source} inventory has a component without a name`);
    }
    components.push(sbomComponent(component, input, firstPartyProperty));
  }
  const rootComponent = asRecord(sbom.metadata?.component) as CycloneComponent | null;
  return {
    components,
    root: sbomRoot(rootComponent),
    upstreamRevision: propertyOf(rootComponent?.properties, "slapgene:upstream-revision"),
  };
}

function componentKey(name: string, version: string, source: string): string {
  return `${source}::${name}@${version}`;
}

function sameTotals(left: LicenceTotals, right: LicenceTotals): boolean {
  return (
    left.packages === right.packages &&
    left.allowed === right.allowed &&
    left.allowedWithAttribution === right.allowedWithAttribution &&
    left.buildTimeOnly === right.buildTimeOnly &&
    left.needsOwnerDecision === right.needsOwnerDecision &&
    left.blocked === right.blocked
  );
}

function collectRowKeys(rows: readonly ParsedRow[]): {
  readonly rowKeys: Set<string>;
  readonly duplicates: string[];
} {
  const rowKeys = new Set<string>();
  const duplicates: string[] = [];
  for (const row of rows) {
    const key = componentKey(row.name, row.version, row.source);
    if (rowKeys.has(key)) duplicates.push(key);
    rowKeys.add(key);
  }
  return { rowKeys, duplicates };
}

interface SbomVerdicts {
  readonly sbomKeys: Set<string>;
  readonly missingVerdicts: string[];
  readonly verdicts: Map<string, LicenceVerdict>;
}

function collectSbomVerdicts(sboms: readonly SbomInput[]): SbomVerdicts {
  const sbomKeys = new Set<string>();
  const missingVerdicts: string[] = [];
  const verdicts = new Map<string, LicenceVerdict>();
  for (const input of sboms) {
    const components = readSbom(input).components;
    for (const component of components) {
      if (component.firstParty) continue;
      const key = componentKey(component.name, component.version, input.source);
      sbomKeys.add(key);
      if (component.verdict === null) missingVerdicts.push(key);
      else verdicts.set(key, component.verdict);
    }
  }
  return { sbomKeys, missingVerdicts, verdicts };
}

function countVerdicts(
  rows: readonly ParsedRow[],
  verdicts: ReadonlyMap<string, LicenceVerdict>,
): LicenceTotals {
  const computed = {
    packages: rows.length,
    allowed: 0,
    allowedWithAttribution: 0,
    buildTimeOnly: 0,
    needsOwnerDecision: 0,
    blocked: 0,
  };
  for (const row of rows) {
    const verdict = verdicts.get(componentKey(row.name, row.version, row.source));
    if (verdict === "allowed") computed.allowed += 1;
    else if (verdict === "allowed-with-attribution") computed.allowedWithAttribution += 1;
    else if (verdict === "build-time-only") computed.buildTimeOnly += 1;
    else if (verdict === "needs-owner-decision") computed.needsOwnerDecision += 1;
    else if (verdict === "blocked") computed.blocked += 1;
  }
  return computed;
}

function totalsMismatch(declared: LicenceTotals | null, computed: LicenceTotals): string | null {
  if (declared === null) return "the notices document has no totals line";
  if (sameTotals(computed, declared)) return null;
  return (
    `the totals line counts ${String(declared.packages)}/${String(declared.allowed)}/` +
    `${String(declared.allowedWithAttribution)}/${String(declared.buildTimeOnly)}/` +
    `${String(declared.needsOwnerDecision)}/${String(declared.blocked)} but the joined rows count ` +
    `${String(computed.packages)}/${String(computed.allowed)}/` +
    `${String(computed.allowedWithAttribution)}/${String(computed.buildTimeOnly)}/` +
    `${String(computed.needsOwnerDecision)}/${String(computed.blocked)} ` +
    "(packages/allowed/attribution/build-time-only/owner-decision/blocked)"
  );
}

/**
 * Compare the generated notices document with the two committed inventories.
 * Both directions are checked: a component that exists only in an SBOM is as
 * much a drift as a row that exists only in the notices file.
 */
export function auditLicenceData(markdown: string, sboms: readonly SbomInput[]): LicenceAudit {
  const parsed = parseNoticesMarkdown(markdown);
  const { rowKeys, duplicates } = collectRowKeys(parsed.rows);
  const { sbomKeys, missingVerdicts, verdicts } = collectSbomVerdicts(sboms);
  const missingFromNotices = [...sbomKeys].filter((key) => !rowKeys.has(key)).sort();
  const missingFromSbom = [...rowKeys].filter((key) => !sbomKeys.has(key)).sort();

  return {
    missingFromNotices,
    missingFromSbom,
    duplicateRows: [...new Set(duplicates)].sort(),
    missingVerdicts: missingVerdicts.sort(),
    totalMismatch: totalsMismatch(parsed.totals, countVerdicts(parsed.rows, verdicts)),
  };
}

function auditMessages(audit: LicenceAudit): string[] {
  const messages: string[] = [];
  if (audit.missingFromNotices.length > 0) {
    messages.push(
      `in the SBOMs but not in the notices document: ${audit.missingFromNotices.join(", ")}`,
    );
  }
  if (audit.missingFromSbom.length > 0) {
    messages.push(
      `in the notices document but not in the SBOMs: ${audit.missingFromSbom.join(", ")}`,
    );
  }
  if (audit.duplicateRows.length > 0) {
    messages.push(`duplicated notices rows: ${audit.duplicateRows.join(", ")}`);
  }
  if (audit.missingVerdicts.length > 0) {
    messages.push(
      `SBOM components without a committed verdict: ${audit.missingVerdicts.join(", ")}`,
    );
  }
  if (audit.totalMismatch !== null) messages.push(audit.totalMismatch);
  return messages;
}

function committedVerdicts(sboms: readonly SbomInput[]): Map<string, LicenceVerdict> {
  const verdicts = new Map<string, LicenceVerdict>();
  for (const input of sboms) {
    for (const component of readSbom(input).components) {
      if (component.verdict === null) continue;
      verdicts.set(
        componentKey(component.name, component.version, input.source),
        component.verdict,
      );
    }
  }
  return verdicts;
}

/** The OVE fork's own licence summary, when its inventory was supplied. */
function oveLicence(sboms: readonly SbomInput[]): OveForkLicence | null {
  const oveInput = sboms.find((input) => input.id === "ove");
  if (oveInput === undefined) return null;
  const { components: oveComponents, root, upstreamRevision } = readSbom(oveInput);
  if (root === null || upstreamRevision === null) return null;
  const firstPartyLicences = new Set(
    oveComponents.filter((component) => component.firstParty).map((component) => component.licence),
  );
  return {
    name: root.name,
    version: root.version,
    licence: firstPartyLicences.size === 1 ? ([...firstPartyLicences][0] ?? "MIT") : "Mixed",
    upstreamRevision,
  };
}

/**
 * Build the rendered licence data. Throws when the generated notices document
 * and the committed SBOMs disagree, so the renderer can never present a list
 * that drops or invents a component.
 */
export function buildLicenceData(markdown: string, sboms: readonly SbomInput[]): LicenceData {
  const audit = auditLicenceData(markdown, sboms);
  const messages = auditMessages(audit);
  if (messages.length > 0) {
    throw new Error(`licences: notices data is inconsistent: ${messages.join("; ")}`);
  }

  const parsed = parseNoticesMarkdown(markdown);
  const verdicts = committedVerdicts(sboms);

  const components: LicenceComponent[] = parsed.rows.map((row) => {
    const key = componentKey(row.name, row.version, row.source);
    const verdict = verdicts.get(key);
    if (verdict === undefined) throw new Error(`licences: no committed verdict for ${key}`);
    return {
      name: row.name,
      version: row.version,
      licence: row.licence,
      shipsIn: row.shipsIn,
      source: row.source,
      group: row.group,
      duty: row.duty,
      verdict,
    };
  });

  const groupCounts: Record<LicenceGroup, number> = {
    attribution: 0,
    notice: 0,
    "build-time": 0,
    reference: 0,
  };
  for (const component of components) groupCounts[component.group] += 1;

  const totals = parsed.totals;
  if (totals === null) throw new Error("licences: the notices document has no totals line");

  return {
    components,
    groupCounts,
    totals,
    inputs: parsed.inputs,
    runtime: parsed.runtime,
    ove: oveLicence(sboms),
  };
}

/** Display label for a joined verdict. */
export function verdictLabel(verdict: LicenceVerdict): string {
  if (verdict === "allowed") return "Allowed";
  if (verdict === "allowed-with-attribution") return "Attribution";
  if (verdict === "build-time-only") return "Build-time only / not redistributed";
  if (verdict === "needs-owner-decision") return "Owner decision";
  return "Blocked";
}

/** Component names whose verdict needs a recorded owner decision. */
export function needsOwnerDecision(data: LicenceData): readonly LicenceComponent[] {
  return data.components.filter((component) => component.verdict === "needs-owner-decision");
}

/** The rendered list grouped in obligation order, preserving the generated order. */
export function groupedComponents(
  data: LicenceData,
): readonly { readonly group: LicenceGroup; readonly components: readonly LicenceComponent[] }[] {
  return LICENCE_GROUPS.map((group) => ({
    group,
    components: data.components.filter((component) => component.group === group),
  }));
}
