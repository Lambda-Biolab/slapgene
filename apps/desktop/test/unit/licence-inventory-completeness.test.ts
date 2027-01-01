import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Independent completeness checks for the committed licence inventories.
 *
 * The root npm SBOM is compared with the complete resolved lockfile graph
 * (`package-lock.json`), not with the host's installed tree or the generated
 * notices. The OVE SBOM is compared with the production closure resolved
 * directly from `package-lock.json` and the vendored workspace manifests plus
 * `web/ove/VENDORED-SOURCE.json`. Neither check copies expected totals from the
 * generated files.
 */

const REPO_ROOT = path.resolve(__dirname, "../../../..");
const EVIDENCE_TEXT_DIRECTORY = "scripts/rewrite/license-evidence/";
const VENDOR_MANIFEST_PATH = "web/ove/VENDORED-SOURCE.json";
const VENDOR_WORKSPACES = [
  "@teselagen/bio-parsers",
  "@teselagen/file-utils",
  "@teselagen/ove",
  "@teselagen/range-utils",
  "@teselagen/sequence-utils",
  "@teselagen/ui",
] as const;
const MAIN_WORKSPACES = [
  "@teselagen/bio-parsers",
  "@teselagen/range-utils",
  "@teselagen/sequence-utils",
] as const;
const RENDERER_WORKSPACES = ["@teselagen/ove", "@teselagen/ui"] as const;
const VERDICTS = new Set([
  "allowed",
  "allowed-with-attribution",
  "build-time-only",
  "needs-owner-decision",
  "blocked",
]);

interface LockEntry {
  readonly name?: string;
  readonly version?: string;
  readonly link?: boolean;
  readonly resolved?: string;
  readonly integrity?: string;
  readonly dev?: boolean;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  readonly license?: string;
  readonly os?: readonly string[];
  readonly cpu?: readonly string[];
}

interface LockFile {
  readonly packages: Readonly<Record<string, LockEntry>>;
}

interface CycloneComponent {
  readonly "bom-ref"?: string;
  readonly name?: string;
  readonly version?: string;
  readonly licenses?: readonly {
    readonly expression?: string;
    readonly license?: { readonly id?: string; readonly name?: string };
  }[];
  readonly properties?: readonly { readonly name?: string; readonly value?: string }[];
}

interface CycloneDependency {
  readonly ref: string;
  readonly dependsOn?: readonly string[];
}

interface CycloneSbom {
  readonly metadata: {
    readonly component: CycloneComponent & {
      readonly externalReferences?: readonly { readonly type?: string; readonly url?: string }[];
    };
  };
  readonly components: readonly CycloneComponent[];
  readonly dependencies: readonly CycloneDependency[];
}

interface VendorManifest {
  readonly upstreamRevision: string;
  readonly sourcePackageName: string;
  readonly sourcePackageVersion: string;
  readonly license: string;
  readonly upstreamRepository: string;
  readonly patchInventory: readonly unknown[];
}

interface EvidenceSource {
  readonly path: string;
  readonly role: string;
  readonly url: string;
  readonly sha256: string;
}

interface EvidenceTarball {
  readonly url: string;
  readonly integrity: string;
}

interface EvidenceUpstream {
  readonly repository: string;
  readonly revision: string;
  readonly revisionKind: string;
  readonly sources: readonly EvidenceSource[];
}

interface FallbackEvidenceEntry {
  readonly ref: string;
  readonly license: string;
  readonly textFile: string;
  readonly textSha256: string;
  readonly publishedTarball: EvidenceTarball;
  readonly upstream: EvidenceUpstream;
  readonly basis: string;
  readonly noticeLocation: string;
}

interface ElectionEvidenceEntry {
  readonly ref: string;
  readonly declaredExpression: string;
  readonly electedLicense: string;
  readonly publishedTarball: EvidenceTarball;
  readonly upstream: EvidenceUpstream;
  readonly basis: string;
  readonly noticeLocation: string;
}

interface BuildTimeOnlyEvidenceEntry {
  readonly ref: string;
  readonly license: string;
  readonly status: string;
  readonly redistributed: boolean;
  readonly declaredIn: readonly string[];
  readonly evidence: readonly string[];
  readonly publishedTarball?: EvidenceTarball;
  readonly licenseFiles: readonly {
    readonly path: string;
    readonly role: string;
    readonly sha256: string;
  }[];
  readonly noticeLocation: string;
}

interface LicenseEvidenceManifest {
  readonly schemaVersion: number;
  readonly noticeLocation: {
    readonly source: string;
    readonly packaged: string;
  };
  readonly fallbackPackages: readonly FallbackEvidenceEntry[];
  readonly licenseElections: readonly ElectionEvidenceEntry[];
  readonly buildTimeOnlyPackages: readonly BuildTimeOnlyEvidenceEntry[];
}

function readJson<T>(relativePath: string): T {
  return JSON.parse(readFileSync(path.join(REPO_ROOT, relativePath), "utf8")) as T;
}

function sha256(value: Buffer | string): string {
  return createHash("sha256").update(value).digest("hex");
}

function normalizeText(value: string): string {
  return value
    .replace(/\r\n?/gu, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/u, ""))
    .join("\n")
    .trimEnd();
}

function propertyValue(component: CycloneComponent, name: string): string | undefined {
  return component.properties?.find((property) => property.name === name)?.value;
}

function licenseEntrySubject(
  entry: NonNullable<CycloneComponent["licenses"]>[number],
): string | null {
  if (typeof entry.expression === "string" && entry.expression !== "") return entry.expression;
  if (typeof entry.license?.id === "string" && entry.license.id !== "") return entry.license.id;
  if (typeof entry.license?.name === "string" && entry.license.name !== "") {
    return entry.license.name;
  }
  return null;
}

function licenseSubject(component: CycloneComponent): string {
  for (const entry of component.licenses ?? []) {
    const subject = licenseEntrySubject(entry);
    if (subject !== null) return subject;
  }
  return "";
}

function sorted(values: Iterable<string>): string[] {
  return [...values].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

function lockEntryRef(key: string, entry: LockEntry): string {
  if (typeof entry.version !== "string") {
    throw new Error(`package-lock.json entry ${key} lacks a version`);
  }
  if (key.includes("node_modules/")) {
    const name =
      typeof entry.name === "string"
        ? entry.name
        : key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
    return `${name}@${entry.version}`;
  }
  if (typeof entry.name !== "string") {
    throw new Error(`package-lock.json workspace entry ${key} lacks a name`);
  }
  return `${entry.name}@${entry.version}`;
}

function lockGraphRefs(lock: LockFile): Set<string> {
  const refs = new Set<string>();
  for (const [key, entry] of Object.entries(lock.packages)) {
    if (key === "" || entry.link === true) continue;
    refs.add(lockEntryRef(key, entry));
  }
  return refs;
}

function workspaceKeyMap(lock: LockFile): ReadonlyMap<string, string> {
  const result = new Map<string, string>();
  for (const [key, entry] of Object.entries(lock.packages)) {
    if (key === "" || key.includes("node_modules/")) continue;
    if (typeof entry.name === "string") result.set(entry.name, key);
  }
  return result;
}

function canonicalKey(lock: LockFile, key: string): string {
  const entry = lock.packages[key];
  if (entry === undefined) throw new Error(`package-lock.json has no entry for ${key}`);
  if (entry.link === true) {
    if (typeof entry.resolved !== "string" || lock.packages[entry.resolved] === undefined) {
      throw new Error(`package-lock.json link ${key} has no resolved workspace entry`);
    }
    return entry.resolved;
  }
  return key;
}

function refForKey(lock: LockFile, key: string): string {
  const canonical = canonicalKey(lock, key);
  const entry = lock.packages[canonical];
  if (entry === undefined) throw new Error(`package-lock.json has no entry for ${canonical}`);
  const name = typeof entry.name === "string" ? entry.name : canonical.split("node_modules/").pop();
  if (typeof name !== "string" || typeof entry.version !== "string") {
    throw new Error(`package-lock.json entry ${canonical} lacks a name or version`);
  }
  return `${name}@${entry.version}`;
}

function resolveDependency(lock: LockFile, fromKey: string, dependency: string): string {
  const from = canonicalKey(lock, fromKey);
  if (!from.startsWith("node_modules/")) {
    for (const candidate of [`${from}/node_modules/${dependency}`, `node_modules/${dependency}`]) {
      if (lock.packages[candidate] !== undefined) return canonicalKey(lock, candidate);
    }
    throw new Error(`cannot resolve ${dependency} from workspace ${from}`);
  }
  let base = from;
  for (;;) {
    const candidate =
      base === "" ? `node_modules/${dependency}` : `${base}/node_modules/${dependency}`;
    if (lock.packages[candidate] !== undefined) return canonicalKey(lock, candidate);
    if (base === "") throw new Error(`cannot resolve ${dependency} from ${from}`);
    const index = base.lastIndexOf("/node_modules/");
    base = index === -1 ? "" : base.slice(0, index);
  }
}

interface LockClosure {
  readonly keys: ReadonlySet<string>;
  readonly edges: ReadonlyMap<string, ReadonlySet<string>>;
}

function productionClosure(lock: LockFile, rootKeys: readonly string[]): LockClosure {
  const keys = new Set<string>();
  const edges = new Map<string, ReadonlySet<string>>();
  const stack = rootKeys.map((key) => canonicalKey(lock, key));
  while (stack.length > 0) {
    const key = stack.pop();
    if (key === undefined || keys.has(key)) continue;
    keys.add(key);
    const entry = lock.packages[key];
    if (entry === undefined) throw new Error(`package-lock.json has no entry for ${key}`);
    const dependencies = {
      ...(entry.dependencies ?? {}),
      ...(entry.optionalDependencies ?? {}),
    };
    const targets = new Set<string>();
    for (const dependency of Object.keys(dependencies)) {
      const target = resolveDependency(lock, key, dependency);
      targets.add(target);
      stack.push(target);
    }
    edges.set(key, targets);
  }
  return { keys, edges };
}

function closureRefs(lock: LockFile, closure: LockClosure): Set<string> {
  return new Set([...closure.keys].map((key) => refForKey(lock, key)));
}

function closureEdgesByRef(
  lock: LockFile,
  closure: LockClosure,
): ReadonlyMap<string, ReadonlySet<string>> {
  const result = new Map<string, Set<string>>();
  for (const [key, targets] of closure.edges) {
    const ref = refForKey(lock, key);
    const refTargets = result.get(ref) ?? new Set<string>();
    for (const target of targets) refTargets.add(refForKey(lock, target));
    result.set(ref, refTargets);
  }
  return result;
}

function expectedBundle(
  ref: string,
  mainRefs: ReadonlySet<string>,
  rendererRefs: ReadonlySet<string>,
): string {
  if (mainRefs.has(ref) && rendererRefs.has(ref)) return "both";
  if (mainRefs.has(ref)) return "main";
  if (rendererRefs.has(ref)) return "renderer";
  return "not-bundled";
}

function assertFirstPartyComponent(
  component: CycloneComponent,
  ref: string,
  vendor: VendorManifest,
): void {
  expect(propertyValue(component, "slapgene:first-party"), ref).toBe("true");
  expect(propertyValue(component, "slapgene:source"), ref).toBe(VENDOR_MANIFEST_PATH);
  expect(propertyValue(component, "slapgene:license-verdict"), ref).toBe("allowed");
  expect(propertyValue(component, "slapgene:license-evidence"), ref).toContain(vendor.license);
  expect(licenseSubject(component), ref).toBe(vendor.license);
}

function assertThirdPartyComponent(
  component: CycloneComponent,
  ref: string,
  npmByRef: ReadonlyMap<string, CycloneComponent>,
): void {
  expect(propertyValue(component, "slapgene:source"), ref).toBe(
    "package-lock.json (OVE workspace dependency graph)",
  );
  expect(licenseSubject(component), `${ref} has no licence`).not.toBe("");
  const verdict = propertyValue(component, "slapgene:license-verdict");
  expect(VERDICTS.has(verdict ?? ""), `${ref} has invalid verdict`).toBe(true);
  const npmComponent = npmByRef.get(ref);
  expect(npmComponent, `${ref} is missing from the root npm SBOM`).toBeDefined();
  if (npmComponent !== undefined) {
    expect(licenseSubject(component), `licence for ${ref}`).toBe(licenseSubject(npmComponent));
  }
}

function requireWorkspaceKey(lock: LockFile, name: string): string {
  const key = workspaceKeyMap(lock).get(name);
  if (key === undefined) throw new Error(`missing workspace ${name} in package-lock.json`);
  return key;
}

function assertVendorManifests(lock: LockFile, vendor: VendorManifest): void {
  for (const name of VENDOR_WORKSPACES) {
    const key = requireWorkspaceKey(lock, name);
    const manifest = readJson<{ name?: string; version?: string; license?: string }>(
      `${key}/package.json`,
    );
    expect(manifest.name).toBe(name);
    expect(manifest.version).toBe(lock.packages[key]?.version);
    expect(manifest.license).toBe(vendor.license);
  }
}

interface OveGraphExpectation {
  readonly workspaceRefs: ReadonlyMap<string, string>;
  readonly expectedRefs: ReadonlySet<string>;
  readonly expectedEdges: ReadonlyMap<string, ReadonlySet<string>>;
  readonly mainRefs: ReadonlySet<string>;
  readonly rendererRefs: ReadonlySet<string>;
}

function oveGraphExpectation(lock: LockFile): OveGraphExpectation {
  const workspaceKeys = (names: readonly string[]): string[] =>
    names.map((name) => requireWorkspaceKey(lock, name));
  const allClosure = productionClosure(lock, workspaceKeys(VENDOR_WORKSPACES));
  const mainClosure = productionClosure(lock, workspaceKeys(MAIN_WORKSPACES));
  const rendererClosure = productionClosure(lock, workspaceKeys(RENDERER_WORKSPACES));
  return {
    workspaceRefs: new Map(
      VENDOR_WORKSPACES.map((name) => [name, refForKey(lock, requireWorkspaceKey(lock, name))]),
    ),
    expectedRefs: closureRefs(lock, allClosure),
    expectedEdges: closureEdgesByRef(lock, allClosure),
    mainRefs: closureRefs(lock, mainClosure),
    rendererRefs: closureRefs(lock, rendererClosure),
  };
}

function assertOveRootMetadata(oveSbom: CycloneSbom, vendor: VendorManifest): string {
  const rootRef = oveSbom.metadata.component["bom-ref"] ?? "";
  expect(rootRef).toBe(`${vendor.sourcePackageName}@${vendor.sourcePackageVersion}`);
  expect(oveSbom.metadata.component.name).toBe(vendor.sourcePackageName);
  expect(oveSbom.metadata.component.version).toBe(vendor.sourcePackageVersion);
  expect(licenseSubject(oveSbom.metadata.component)).toBe(vendor.license);
  expect(propertyValue(oveSbom.metadata.component, "slapgene:upstream-revision")).toBe(
    vendor.upstreamRevision,
  );
  expect(propertyValue(oveSbom.metadata.component, "slapgene:source-manifest")).toBe(
    VENDOR_MANIFEST_PATH,
  );
  expect(propertyValue(oveSbom.metadata.component, "slapgene:patch-inventory")).toBe(
    String(vendor.patchInventory.length),
  );
  expect(
    oveSbom.metadata.component.externalReferences?.find((entry) => entry.type === "vcs")?.url,
  ).toBe(vendor.upstreamRepository);
  return rootRef;
}

function assertOveDependencies(
  oveSbom: CycloneSbom,
  rootRef: string,
  expected: OveGraphExpectation,
): void {
  const dependencyMap = new Map(
    oveSbom.dependencies.map((dependency) => [dependency.ref, dependency.dependsOn ?? []]),
  );
  const dependencyRefs = oveSbom.dependencies.map((dependency) => dependency.ref);
  expect(new Set(dependencyRefs).size).toBe(dependencyRefs.length);
  expect(sorted(dependencyRefs)).toEqual(sorted([rootRef, ...expected.expectedRefs]));
  expect(sorted(dependencyMap.get(rootRef) ?? [])).toEqual(sorted(expected.workspaceRefs.values()));
  for (const ref of expected.expectedRefs) {
    const targets = [...(expected.expectedEdges.get(ref) ?? [])].filter((target) =>
      expected.expectedRefs.has(target),
    );
    expect(sorted(dependencyMap.get(ref) ?? []), `edges for ${ref}`).toEqual(sorted(targets));
  }
}

function assertOveComponents(
  oveSbom: CycloneSbom,
  npmSbom: CycloneSbom,
  vendor: VendorManifest,
  expected: OveGraphExpectation,
): void {
  const npmByRef = new Map(
    npmSbom.components.map((component) => [component["bom-ref"] ?? "", component]),
  );
  const vendorRefs = new Set(expected.workspaceRefs.values());
  for (const component of oveSbom.components) {
    const ref = component["bom-ref"] ?? "";
    expect(propertyValue(component, "slapgene:bundles"), `bundle for ${ref}`).toBe(
      expectedBundle(ref, expected.mainRefs, expected.rendererRefs),
    );
    if (vendorRefs.has(ref)) assertFirstPartyComponent(component, ref, vendor);
    else assertThirdPartyComponent(component, ref, npmByRef);
  }
}

function assertJszipElection(sbom: CycloneSbom, label: string): void {
  const jszip = sbom.components.find((component) => component.name === "jszip");
  expect(jszip, `${label} SBOM must contain jszip`).toBeDefined();
  expect(licenseSubject(jszip ?? {}), label).toBe("MIT");
  expect(propertyValue(jszip ?? {}, "slapgene:license-verdict"), label).toBe(
    "allowed-with-attribution",
  );
  const evidence = propertyValue(jszip ?? {}, "slapgene:license-evidence") ?? "";
  expect(evidence, label).toContain(
    "https://raw.githubusercontent.com/Stuk/jszip/020fa3384c994f923123141bbeebae0c3a44dd0d/LICENSE.markdown",
  );
  expect(evidence, label).toContain("scripts/rewrite/license-evidence.json#jszip@3.10.2");
  expect(evidence, label).toContain("MIT OR GPL-3.0-or-later");
  expect(evidence, label).toContain("resources/licences/third-party-license-texts.txt");
}

function noticeRowRef(line: string): string | null {
  if (!line.startsWith("|")) return null;
  const cells = line
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());
  const name = cells[0] ?? "";
  if (cells.length < 5 || name === "Package" || /^:?-{3,}/u.test(name)) return null;
  return `${name.replace(/^`|`$/gu, "")}@${cells[1] ?? ""}`;
}

function shippedNoticeRefs(markdown: string): Set<string> {
  const refs = new Set<string>();
  let inShippedSection = false;
  for (const line of markdown.split("\n")) {
    if (line.startsWith("## ")) {
      inShippedSection = line.startsWith("## 4.") || line.startsWith("## 5.");
      continue;
    }
    if (!inShippedSection) continue;
    const ref = noticeRowRef(line);
    if (ref !== null) refs.add(ref);
  }
  return refs;
}

function licenseTextPackageRefs(text: string): string[] {
  const refs: string[] = [];
  let inList = false;
  for (const line of text.split("\n")) {
    if (line === "Applies to:") {
      inList = true;
      continue;
    }
    if (inList && line.startsWith("====")) {
      inList = false;
      continue;
    }
    if (!inList || !line.startsWith("  - ")) continue;
    const ref = line.slice(4).split(" ")[0] ?? "";
    if (ref !== "") refs.push(ref);
  }
  return refs;
}

const LICENSE_FILE_PATTERN =
  /^(?:licen[cs]e|copying|notice|copyright|authors|patents|third[_-]?party)/u;
const NON_LICENSE_EXTENSION = /\.(?:js|mjs|cjs|jsx|ts|tsx|json|map|png|svg|gif|jpg|jpeg|webp)$/u;

function lockEntriesForRef(lock: LockFile, ref: string): { key: string; entry: LockEntry }[] {
  const matches: { key: string; entry: LockEntry }[] = [];
  for (const [key, entry] of Object.entries(lock.packages)) {
    if (
      !key.includes("node_modules/") ||
      entry.link === true ||
      typeof entry.version !== "string"
    ) {
      continue;
    }
    const name = entry.name ?? key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
    if (`${name}@${entry.version}` === ref) matches.push({ key, entry });
  }
  return matches;
}

function componentBomRefForDisplayRef(sbom: CycloneSbom, ref: string): string {
  const component = sbom.components.find(
    (candidate) => `${candidate.name ?? ""}@${candidate.version ?? ""}` === ref,
  );
  if (component?.["bom-ref"] === undefined) {
    throw new Error(`no SBOM component for shipped ${ref}`);
  }
  return component["bom-ref"];
}

function hasInstalledLicenseFile(key: string): boolean {
  const directory = path.join(REPO_ROOT, key);
  if (!existsSync(directory)) return false;
  return readdirSync(directory, { withFileTypes: true }).some((entry) => {
    if (!entry.isFile()) return false;
    const lower = entry.name.toLowerCase();
    return !NON_LICENSE_EXTENSION.test(lower) && LICENSE_FILE_PATTERN.test(lower);
  });
}

interface EvidenceContext {
  readonly lock: LockFile;
  readonly licenseTexts: string;
  readonly sbomBySource: readonly { readonly label: string; readonly sbom: CycloneSbom }[];
}

function assertFallbackIdentitySet(
  manifest: LicenseEvidenceManifest,
  lock: LockFile,
  notices: string,
  npmSbom: CycloneSbom,
): void {
  const fallbackRefs = manifest.fallbackPackages.map((entry) => entry.ref);
  expect(new Set(fallbackRefs).size, "fallback evidence refs must be unique").toBe(
    fallbackRefs.length,
  );
  const electionRefs = manifest.licenseElections.map((entry) => entry.ref);
  expect(new Set(electionRefs).size, "election refs must be unique").toBe(electionRefs.length);
  expect(fallbackRefs.some((ref) => electionRefs.includes(ref))).toBe(false);

  // Derive the missing-license identity set independently: every shipped
  // third-party package whose installed lock directory has no license file.
  const shipped = shippedNoticeRefs(notices);
  const expectedFallbackRefs = [...shipped].filter((ref) => {
    const bomRef = componentBomRefForDisplayRef(npmSbom, ref);
    const entries = lockEntriesForRef(lock, bomRef);
    expect(entries.length, `shipped ${ref} (${bomRef}) has no lock entry`).toBeGreaterThan(0);
    return !entries.some(({ key }) => hasInstalledLicenseFile(key));
  });
  expect(sorted(fallbackRefs)).toEqual(sorted(expectedFallbackRefs));
}

function assertEvidenceSource(source: EvidenceSource, text: string, ref: string): void {
  expect(source.path.trim(), ref).not.toBe("");
  expect(source.role.trim(), ref).not.toBe("");
  expect(source.url, ref).toMatch(/^https:\/\//u);
  expect(source.sha256, ref).toMatch(/^[0-9a-f]{64}$/u);
  expect(text, `${ref} text names source URL`).toContain(source.url);
  expect(text, `${ref} text names source hash`).toContain(source.sha256);
}

function assertFallbackSbomEvidence(
  entry: FallbackEvidenceEntry,
  sbomBySource: EvidenceContext["sbomBySource"],
): void {
  for (const { label, sbom } of sbomBySource) {
    const component = sbom.components.find((candidate) => candidate["bom-ref"] === entry.ref) ?? {};
    expect(component, `${label} SBOM contains ${entry.ref}`).toBeDefined();
    expect(licenseSubject(component), `${label} ${entry.ref} license`).toBe(entry.license);
    const verdict = propertyValue(component, "slapgene:license-verdict");
    expect(["allowed", "allowed-with-attribution"], `${label} ${entry.ref} verdict`).toContain(
      verdict,
    );
    const evidence = propertyValue(component, "slapgene:license-evidence") ?? "";
    expect(evidence, `${label} ${entry.ref} evidence`).toContain(entry.textFile);
    expect(evidence, `${label} ${entry.ref} evidence`).toContain(
      `scripts/rewrite/license-evidence.json#${entry.ref}`,
    );
    expect(evidence, `${label} ${entry.ref} evidence`).toContain(
      "resources/licences/third-party-license-texts.txt",
    );
  }
}

function assertFallbackEvidence(entry: FallbackEvidenceEntry, context: EvidenceContext): void {
  expect(entry.basis.trim(), `${entry.ref} basis`).not.toBe("");
  expect(entry.noticeLocation, entry.ref).toContain("THIRD-PARTY-LICENSE-TEXTS.txt");
  expect(entry.noticeLocation, entry.ref).toContain(
    "resources/licences/third-party-license-texts.txt",
  );
  const textBytes = readFileSync(path.join(REPO_ROOT, entry.textFile));
  expect(sha256(textBytes), `${entry.ref} text hash`).toBe(entry.textSha256);
  const text = normalizeText(textBytes.toString("utf8"));
  expect(context.licenseTexts, `${entry.ref} notice text`).toContain(text);
  expect(entry.publishedTarball.url, entry.ref).toMatch(/^https:\/\//u);
  expect(entry.publishedTarball.integrity, entry.ref).toMatch(/^sha512-/u);
  const lockMatches = lockEntriesForRef(context.lock, entry.ref).filter(
    ({ entry: lockEntry }) =>
      lockEntry.resolved === entry.publishedTarball.url &&
      lockEntry.integrity === entry.publishedTarball.integrity,
  );
  expect(lockMatches.length, `${entry.ref} tarball evidence matches lock`).toBeGreaterThan(0);
  expect(entry.upstream.repository, entry.ref).toMatch(/^https:\/\//u);
  expect(entry.upstream.revision.trim(), entry.ref).not.toBe("");
  expect(entry.upstream.revisionKind.trim(), entry.ref).not.toBe("");
  expect(entry.upstream.sources.length, `${entry.ref} upstream sources`).toBeGreaterThan(0);
  for (const source of entry.upstream.sources) assertEvidenceSource(source, text, entry.ref);
  assertFallbackSbomEvidence(entry, context.sbomBySource);
}

function assertElectionEvidence(election: ElectionEvidenceEntry): void {
  expect(election.basis.trim(), election.ref).not.toBe("");
  expect(election.declaredExpression.trim(), election.ref).not.toBe("");
  expect(election.electedLicense.trim(), election.ref).not.toBe("");
  expect(election.publishedTarball.url, election.ref).toMatch(/^https:\/\//u);
  expect(election.publishedTarball.integrity, election.ref).toMatch(/^sha512-/u);
  expect(election.upstream.sources.length, election.ref).toBeGreaterThan(0);
  for (const source of election.upstream.sources) {
    expect(source.url, election.ref).toMatch(/^https:\/\//u);
    expect(source.sha256, election.ref).toMatch(/^[0-9a-f]{64}$/u);
  }
}

function assertJszipInstalledEvidence(jszipElection: ElectionEvidenceEntry | undefined): void {
  expect(jszipElection).toBeDefined();
  expect(jszipElection?.electedLicense).toBe("MIT");
  expect(jszipElection?.declaredExpression).toBe("(MIT OR GPL-3.0-or-later)");
  if (jszipElection === undefined) return;
  const installedFiles = [
    ["LICENSE.markdown", "node_modules/jszip/LICENSE.markdown"],
    ["package.json", "node_modules/jszip/package.json"],
  ] as const;
  for (const [suffix, relativePath] of installedFiles) {
    const source = jszipElection.upstream.sources.find((candidate) =>
      candidate.url.endsWith(`/${suffix}`),
    );
    expect(source, `jszip upstream ${suffix} evidence`).toBeDefined();
    const actual = readFileSync(path.join(REPO_ROOT, relativePath));
    expect(sha256(actual), `installed jszip ${suffix} matches exact-version evidence`).toBe(
      source?.sha256,
    );
  }
}

interface BuildTimeOnlyContext {
  readonly lock: LockFile;
  readonly npmSbom: CycloneSbom;
  readonly oveSbom: CycloneSbom;
  readonly shippedRefs: ReadonlySet<string>;
  readonly licenseTextRefs: ReadonlySet<string>;
}

function assertBuildTimeOnlyLicenseFiles(entry: BuildTimeOnlyEvidenceEntry): void {
  expect(entry.licenseFiles.length).toBeGreaterThan(0);
  for (const file of entry.licenseFiles) {
    const installed = file.path.startsWith("node_modules/");
    const checkedIn = file.path.startsWith(EVIDENCE_TEXT_DIRECTORY);
    expect(
      installed || checkedIn,
      `${entry.ref} ${file.path} must be installed or checked-in evidence`,
    ).toBe(true);
    expect(
      file.path.split(/[\\/]/u).includes(".."),
      `${entry.ref} ${file.path} must stay inside the repository`,
    ).toBe(false);
    expect(file.sha256, `${entry.ref} license file hash`).toMatch(/^[0-9a-f]{64}$/u);
    const actual = readFileSync(path.join(REPO_ROOT, file.path));
    expect(sha256(actual), `${entry.ref} ${file.path}`).toBe(file.sha256);
  }
}

function assertBuildTimeOnlyEntry(
  entry: BuildTimeOnlyEvidenceEntry,
  context: BuildTimeOnlyContext,
): void {
  expect(entry.status).toBe("build-time-only");
  expect(entry.redistributed).toBe(false);
  expect(entry.license.trim()).not.toBe("");
  expect(entry.declaredIn.length).toBeGreaterThan(0);
  expect(entry.evidence.length).toBeGreaterThan(0);
  assertBuildTimeOnlyLicenseFiles(entry);

  const npmComponent =
    context.npmSbom.components.find((component) => component["bom-ref"] === entry.ref) ?? {};
  expect(licenseSubject(npmComponent), `${entry.ref} exact license`).toBe(entry.license);
  expect(propertyValue(npmComponent, "cdx:npm:package:development")).toBe("true");
  const evidence = propertyValue(npmComponent, "slapgene:license-evidence") ?? "";
  expect(evidence).toContain("build-time-only/not redistributed");
  expect(evidence).toContain(`scripts/rewrite/license-evidence.json#${entry.ref}`);
  const displayRef = `${npmComponent.name ?? ""}@${npmComponent.version ?? ""}`;
  expect(context.shippedRefs.has(displayRef), `${displayRef} must not be in shipped notices`).toBe(
    false,
  );
  expect(
    context.licenseTextRefs.has(displayRef),
    `${displayRef} must not be in shipped license texts`,
  ).toBe(false);

  const lockEntries = lockEntriesForRef(context.lock, entry.ref);
  expect(lockEntries.length, `${entry.ref} lock entry`).toBeGreaterThan(0);
  expect(
    lockEntries.every(({ entry: lockEntry }) => lockEntry.dev === true),
    `${entry.ref} must remain a development dependency in package-lock.json`,
  ).toBe(true);
  expect(
    lockEntries.every(({ entry: lockEntry }) => lockEntry.license === entry.license),
    `${entry.ref} exact license must match package-lock.json`,
  ).toBe(true);
  if (entry.publishedTarball !== undefined) {
    expect(entry.publishedTarball.url, entry.ref).toMatch(/^https:\/\//u);
    expect(entry.publishedTarball.integrity, entry.ref).toMatch(/^sha512-/u);
    const pinnedEntries = lockEntries.filter(
      ({ entry: lockEntry }) => lockEntry.resolved !== undefined,
    );
    if (pinnedEntries.length > 0) {
      expect(
        pinnedEntries.some(
          ({ entry: lockEntry }) =>
            lockEntry.resolved === entry.publishedTarball?.url &&
            lockEntry.integrity === entry.publishedTarball?.integrity,
        ),
        `${entry.ref} published tarball evidence must match package-lock.json`,
      ).toBe(true);
    }
  }
  const oveComponent = context.oveSbom.components.find(
    (component) => component["bom-ref"] === entry.ref,
  );
  if (oveComponent !== undefined) {
    expect(propertyValue(oveComponent, "slapgene:bundles")).toBe("not-bundled");
  }
}

function assertBuildTimeOnlyEntries(
  entries: readonly BuildTimeOnlyEvidenceEntry[],
  context: BuildTimeOnlyContext,
): void {
  for (const entry of entries) assertBuildTimeOnlyEntry(entry, context);
}

function collectPlatformLockEntries(lock: LockFile): ReadonlyMap<string, LockEntry> {
  const result = new Map<string, LockEntry>();
  for (const [key, entry] of Object.entries(lock.packages)) {
    if (!key.includes("node_modules/") || entry.link === true) continue;
    if (entry.os === undefined && entry.cpu === undefined) continue;
    const ref = lockEntryRef(key, entry);
    const existing = result.get(ref);
    if (existing !== undefined && existing.license !== entry.license) {
      throw new Error(`conflicting lock licenses for platform package ${ref}`);
    }
    result.set(ref, entry);
  }
  return result;
}

function assertPlatformLockPackage(
  ref: string,
  lockEntry: LockEntry,
  components: ReadonlyMap<string, CycloneComponent>,
  buildTimeEvidence: ReadonlyMap<string, BuildTimeOnlyEvidenceEntry>,
): void {
  const component = components.get(ref);
  expect(component, `${ref} missing from npm SBOM`).toBeDefined();
  expect(lockEntry.license, `${ref} lockfile license`).toBeTruthy();
  expect(licenseSubject(component ?? {}), `${ref} license subject`).toBe(lockEntry.license);
  const verdict = propertyValue(component ?? {}, "slapgene:license-verdict");
  expect(VERDICTS.has(verdict ?? ""), `${ref} verdict`).toBe(true);
  expect(verdict, `${ref} must not remain an open owner decision`).not.toBe("needs-owner-decision");
  if (verdict === "build-time-only") {
    const evidence = buildTimeEvidence.get(ref);
    expect(evidence, `${ref} build-time-only evidence entry`).toBeDefined();
    expect(evidence?.license, `${ref} evidence license`).toBe(lockEntry.license);
  }
}

describe("licence inventory completeness", () => {
  it("covers every package in the resolved lockfile graph and resolves every dependency ref", () => {
    const lock = readJson<LockFile>("package-lock.json");
    const sbom = readJson<CycloneSbom>("docs/sbom-npm.cdx.json");
    const componentRefs = sbom.components.map((component) => component["bom-ref"] ?? "");
    expect(componentRefs.every((ref) => ref !== "")).toBe(true);
    expect(new Set(componentRefs).size).toBe(componentRefs.length);

    const resolved = lockGraphRefs(lock);
    expect(sorted(componentRefs)).toEqual(sorted(resolved));

    const rootRef = sbom.metadata.component["bom-ref"] ?? "";
    expect(rootRef).not.toBe("");
    const dependencyRefs = sbom.dependencies.map((dependency) => dependency.ref);
    expect(new Set(dependencyRefs).size).toBe(dependencyRefs.length);
    expect(sorted(dependencyRefs)).toEqual(sorted([rootRef, ...componentRefs]));
    const allowedRefs = new Set([rootRef, ...componentRefs]);
    for (const dependency of sbom.dependencies) {
      for (const target of dependency.dependsOn ?? []) {
        expect(allowedRefs.has(target), `${dependency.ref} points at unknown ${target}`).toBe(true);
      }
    }

    for (const component of sbom.components) {
      const ref = component["bom-ref"] ?? "";
      expect(licenseSubject(component), `${ref} has no licence subject`).not.toBe("");
      const verdict = propertyValue(component, "slapgene:license-verdict");
      expect(VERDICTS.has(verdict ?? ""), `${ref} has invalid verdict ${String(verdict)}`).toBe(
        true,
      );
    }
  });

  it("matches the lock-derived OVE production graph, bundle assignment and source manifest", () => {
    const lock = readJson<LockFile>("package-lock.json");
    const npmSbom = readJson<CycloneSbom>("docs/sbom-npm.cdx.json");
    const oveSbom = readJson<CycloneSbom>("docs/sbom-ove.cdx.json");
    const vendor = readJson<VendorManifest>(VENDOR_MANIFEST_PATH);

    assertVendorManifests(lock, vendor);
    const expected = oveGraphExpectation(lock);
    const componentRefs = oveSbom.components.map((component) => component["bom-ref"] ?? "");
    expect(new Set(componentRefs).size).toBe(componentRefs.length);
    expect(sorted(componentRefs)).toEqual(sorted(expected.expectedRefs));

    const rootRef = assertOveRootMetadata(oveSbom, vendor);
    assertOveDependencies(oveSbom, rootRef, expected);
    assertOveComponents(oveSbom, npmSbom, vendor, expected);
    assertJszipElection(npmSbom, "npm");
    assertJszipElection(oveSbom, "ove");
  });

  it("bundles license texts for every shipped package and the vendored OVE MIT grant", () => {
    const licenseTexts = readFileSync(
      path.join(REPO_ROOT, "THIRD-PARTY-LICENSE-TEXTS.txt"),
      "utf8",
    );
    const notices = readFileSync(path.join(REPO_ROOT, "THIRD-PARTY-NOTICES.md"), "utf8");
    const oveSbom = readJson<CycloneSbom>("docs/sbom-ove.cdx.json");
    const expected = shippedNoticeRefs(notices);
    for (const component of oveSbom.components) {
      if (propertyValue(component, "slapgene:first-party") === "true") {
        expected.add(`${component.name ?? ""}@${component.version ?? ""}`);
      }
    }
    expect(new Set(licenseTextPackageRefs(licenseTexts))).toEqual(expected);
    expect(licenseTexts).toContain("Copyright (c) 2023 Teselagen Biotechnology, Inc.");
    expect(licenseTexts).toContain("web/ove/LICENSE");
    expect(licenseTexts).toContain("@teselagen/bio-parsers@0.4.38");
    expect(licenseTexts).toContain("@teselagen/ui@0.10.24");
    expect(licenseTexts).toContain("Apache License");
    expect(licenseTexts).toContain("jszip@3.10.2");
    expect(licenseTexts).toContain("JSZip is dual licensed");
    expect(licenseTexts).toContain(
      "Copyright (c) 2009-2016 Stuart Knightley, David Duponchel, Franz Buchinger, António Afonso",
    );
    expect(notices).toContain("| `jszip` | 3.10.2 | MIT |");
    expect(notices).not.toContain("| `jszip` | 3.10.2 | (MIT OR GPL-3.0-or-later) |");
  });

  it("records authoritative upstream evidence for every shipped package without a license file", () => {
    const lock = readJson<LockFile>("package-lock.json");
    const manifest = readJson<LicenseEvidenceManifest>("scripts/rewrite/license-evidence.json");
    const licenseTexts = readFileSync(
      path.join(REPO_ROOT, "THIRD-PARTY-LICENSE-TEXTS.txt"),
      "utf8",
    );
    const notices = readFileSync(path.join(REPO_ROOT, "THIRD-PARTY-NOTICES.md"), "utf8");
    const npmSbom = readJson<CycloneSbom>("docs/sbom-npm.cdx.json");
    const oveSbom = readJson<CycloneSbom>("docs/sbom-ove.cdx.json");

    expect(manifest.schemaVersion).toBe(2);
    expect(manifest.noticeLocation).toEqual({
      source: "THIRD-PARTY-LICENSE-TEXTS.txt",
      packaged: "resources/licences/third-party-license-texts.txt",
    });
    assertFallbackIdentitySet(manifest, lock, notices, npmSbom);

    const context: EvidenceContext = {
      lock,
      licenseTexts,
      sbomBySource: [
        { label: "npm", sbom: npmSbom },
        { label: "ove", sbom: oveSbom },
      ],
    };
    for (const entry of manifest.fallbackPackages) assertFallbackEvidence(entry, context);
    for (const election of manifest.licenseElections) assertElectionEvidence(election);
    assertJszipInstalledEvidence(
      manifest.licenseElections.find((entry) => entry.ref === "jszip@3.10.2"),
    );
  });

  it("includes every optional platform package with lockfile license evidence", () => {
    const lock = readJson<LockFile>("package-lock.json");
    const manifest = readJson<LicenseEvidenceManifest>("scripts/rewrite/license-evidence.json");
    const sbom = readJson<CycloneSbom>("docs/sbom-npm.cdx.json");
    const components = new Map(
      sbom.components.map((component) => [component["bom-ref"] ?? "", component]),
    );
    const buildTimeEvidence = new Map(
      manifest.buildTimeOnlyPackages.map((entry) => [entry.ref, entry]),
    );
    const platformLockEntries = collectPlatformLockEntries(lock);
    expect(platformLockEntries.size).toBeGreaterThan(0);
    for (const [ref, lockEntry] of [...platformLockEntries].sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    )) {
      assertPlatformLockPackage(ref, lockEntry, components, buildTimeEvidence);
    }
  });

  it("marks verified build-time-only packages explicitly and rejects any shipped copy", () => {
    const lock = readJson<LockFile>("package-lock.json");
    const manifest = readJson<LicenseEvidenceManifest>("scripts/rewrite/license-evidence.json");
    const npmSbom = readJson<CycloneSbom>("docs/sbom-npm.cdx.json");
    const oveSbom = readJson<CycloneSbom>("docs/sbom-ove.cdx.json");
    const notices = readFileSync(path.join(REPO_ROOT, "THIRD-PARTY-NOTICES.md"), "utf8");
    const licenseTexts = readFileSync(
      path.join(REPO_ROOT, "THIRD-PARTY-LICENSE-TEXTS.txt"),
      "utf8",
    );

    const entries = manifest.buildTimeOnlyPackages;
    expect(new Set(entries.map((entry) => entry.ref)).size, "build-time-only refs unique").toBe(
      entries.length,
    );
    const sbomComponents = [...npmSbom.components, ...oveSbom.components];
    const markedRefs = sbomComponents
      .filter(
        (component) => propertyValue(component, "slapgene:license-verdict") === "build-time-only",
      )
      .map((component) => component["bom-ref"] ?? "");
    expect(sorted(markedRefs)).toEqual(sorted(entries.map((entry) => entry.ref)));
    const ownerBlockers = sbomComponents.filter(
      (component) =>
        propertyValue(component, "slapgene:license-verdict") === "needs-owner-decision",
    );
    expect(
      ownerBlockers,
      "verified build-time-only packages must not remain owner-decision blockers",
    ).toHaveLength(0);

    const context: BuildTimeOnlyContext = {
      lock,
      npmSbom,
      oveSbom,
      shippedRefs: shippedNoticeRefs(notices),
      licenseTextRefs: new Set(licenseTextPackageRefs(licenseTexts)),
    };
    assertBuildTimeOnlyEntries(entries, context);
  });

  // Each generator starts a separate Node process. Keep each assertion under
  // its own normal test timeout, especially on Windows runners.
  it.each([
    { script: "scripts/rewrite/generate-sbom.mjs", expected: "SBOM up to date" },
    {
      script: "scripts/rewrite/generate-ove-sbom.mjs",
      expected: "OVE workspace SBOM up to date",
    },
    { script: "scripts/rewrite/generate-notices.mjs", expected: "Notices up to date" },
    {
      script: "scripts/rewrite/generate-license-texts.mjs",
      expected: "License texts up to date",
    },
  ])("keeps $script reproducible", ({ script, expected }) => {
    const result = spawnSync(process.execPath, [path.join(REPO_ROOT, script), "--check"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    expect(result.status, `${script}\n${result.stdout}${result.stderr}`).toBe(0);
    expect(result.stdout).toContain(expected);
  });
});
