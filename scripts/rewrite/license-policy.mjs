/**
 * Shared licence verdict policy for the committed npm and OVE SBOMs.
 *
 * The legacy `scripts/rewrite/generate-python-inventory.py` keeps a matching
 * policy for its separate reference inventory. `generate-notices.mjs` asserts
 * equality against each committed `slapgene:license-verdict` property so a
 * future drift fails loudly instead of shipping two contradicting answers.
 *
 * Verdict categories (see `docs/rewrite/sbom-and-licenses.md` §3.2):
 *
 * - `allowed`: first-party code, or a public-domain-equivalent licence with no
 *   notice condition.
 * - `allowed-with-attribution`: permissive licences whose notice and permission
 *   text must be retained in the artifact.
 * - `build-time-only`: independently verified development/build/test package
 *   whose source remains in the public manifest and lockfile but whose package
 *   code is not redistributed in any shipped artifact. This is not a permissive
 *   verdict: the exact license (including MPL/LGPL/CC-BY) is preserved and its
 *   obligations apply if the package is ever shipped.
 * - `needs-owner-decision`: copyleft, non-OSI terms, unknown or missing licence
 *   text, and disjunctive expressions that include a copyleft branch unless
 *   verified build-time-only with manifest evidence. A human decides before
 *   code ships.
 * - `blocked`: no package in these trees is blocked.
 */

export const BUILD_TIME_ONLY = "build-time-only";
export const VERDICT_PROPERTY = "slapgene:license-verdict";
export const LICENSE_EVIDENCE_PROPERTY = "slapgene:license-evidence";

// Public-domain equivalents with no practical notice obligation.
export const PUBLIC_DOMAIN = new Set([
  "0BSD",
  "CC0-1.0",
  "UNLICENSE",
  "PUBLIC-DOMAIN",
  "PUBLIC DOMAIN",
]);

// Licences that grant redistribution with a notice/attribution obligation.
export const PERMISSIVE = new Set([
  "MIT",
  "MIT-CMU",
  "ISC",
  "BSD-2-CLAUSE",
  "BSD-3-CLAUSE",
  "BLUEOAK-1.0.0",
  "APACHE-2.0",
  "PSF-2.0",
  "ZLIB",
  "CNRI-PYTHON",
]);

export const COPYLEFT_MARKERS = [
  "GPL",
  "AGPL",
  "LGPL",
  "MPL-",
  "EPL-",
  "CDDL",
  "SSPL",
  "CC-BY-SA",
  "EUPL",
  "OSL-",
];

// Reason: LicenseRef- ids are opaque. Only the Biopython agreement has an
// audited permissive-with-notice reading (R8f §4); every other ref stays open.
const PERMISSIVE_LICENSE_REFS = ["BIOPYTHON"];

function atomicVerdict(token) {
  const cleaned = token
    .trim()
    .replace(/^\(+|\)+$/gu, "")
    .trim()
    .toUpperCase();
  if (PUBLIC_DOMAIN.has(cleaned)) return "allowed";
  if (PERMISSIVE.has(cleaned)) return "allowed-with-attribution";
  // Reason: legacy packages declare "BSD" or a Trove classifier rather than an
  // SPDX id; the marker fallback keeps those attributed instead of unknown.
  if (["BSD", "MIT", "APACHE"].some((marker) => cleaned.includes(marker))) {
    return "allowed-with-attribution";
  }
  return "needs-owner-decision";
}

function licenseRefVerdict(upper) {
  return PERMISSIVE_LICENSE_REFS.some((marker) => upper.includes(marker))
    ? "allowed-with-attribution"
    : "needs-owner-decision";
}

function conjunctionVerdict(normalised) {
  const parts = normalised.split(" AND ").map((part) => part.trim());
  if (parts.every((part) => atomicVerdict(part) !== "needs-owner-decision")) {
    return "allowed-with-attribution";
  }
  return "needs-owner-decision";
}

function disjunctionVerdict(normalised) {
  const verdicts = normalised.split(" OR ").map((part) => atomicVerdict(part));
  if (verdicts.includes("allowed")) {
    return "allowed";
  }
  if (verdicts.length > 0 && verdicts.every((verdict) => verdict === "allowed-with-attribution")) {
    return "allowed-with-attribution";
  }
  return "needs-owner-decision";
}

/** Verdict for a licence expression or name, mirroring the Python generator. */
export function verdictForExpression(expression) {
  const raw = String(expression ?? "").trim();
  if (raw === "" || /NOASSERTION|UNKNOWN|UNLICENSED/iu.test(raw)) return "needs-owner-decision";
  const text = raw.replace(/^\(+|\)+$/gu, "").trim();
  const upper = text.toUpperCase();
  if (COPYLEFT_MARKERS.some((marker) => upper.includes(marker))) return "needs-owner-decision";
  if (upper.startsWith("LICENSEREF-")) return licenseRefVerdict(upper);
  const normalised = text.replace(/\s+(and|or)\s+/giu, (match) => match.toUpperCase());
  if (normalised.includes(" AND ")) return conjunctionVerdict(normalised);
  if (normalised.includes(" OR ")) return disjunctionVerdict(normalised);
  return atomicVerdict(text);
}

/** The licence string a CycloneDX component declares, or `NOASSERTION`. */
export function licenseSubject(component) {
  for (const entry of component.licenses ?? []) {
    if (typeof entry.expression === "string" && entry.expression !== "") return entry.expression;
    const inner = entry.license ?? {};
    if (typeof inner.id === "string" && inner.id !== "") return inner.id;
    if (typeof inner.name === "string" && inner.name !== "") return inner.name;
  }
  return "NOASSERTION";
}

/** Whether an expression carries an Apache-2.0 NOTICE obligation. */
export function involvesApache(expression) {
  const text = String(expression ?? "")
    .replace(/^\(+|\)+$/gu, "")
    .trim();
  if (!/APACHE[-\s]?2(\.0)?/iu.test(text)) return false;
  // Reason: in a disjunction the permissive branch can be elected, so the
  // Apache NOTICE duty only applies when Apache is not an alternative.
  return !/\sOR\s/iu.test(text);
}

/** Read a property value from a CycloneDX component. */
export function propertyValue(component, name) {
  return (component.properties ?? []).find((property) => property.name === name)?.value;
}
