#!/usr/bin/env node
/**
 * Render the SlapGene third-party notices from the root npm and vendored OVE SBOMs.
 *
 * Inputs (all committed, all deterministic):
 *
 * - `docs/sbom-npm.cdx.json` — the root npm workspace tree.
 * - `docs/sbom-ove.cdx.json` — the OVE workspace subgraph of that same root lock.
 *
 * The generator does not read `node_modules` or the network. It groups every
 * third-party package by the obligation its licence creates in the packaged
 * artifact:
 *
 * - attribution required: shipped packages under a permissive licence; their
 *   permission and copyright notice must be retained.
 * - notice required: shipped packages with an Apache-2.0 NOTICE duty or an open
 *   copyleft/unknown verdict; a human decision or additional text is required.
 * - build-time only: development/build/test packages whose source remains in
 *   the public manifest and lockfile but whose package code is not compiled into
 *   or shipped by SlapGene. Listed for supply-chain traceability; exact licenses
 *   remain recorded and apply if the package is ever redistributed.
 *
 * Verdicts come from the shared policy in `license-policy.mjs`, and every
 * committed `slapgene:license-verdict` property is asserted to agree with it, so
 * the SBOM generator and notices cannot drift silently.
 *
 * `--check` exits 1 when the committed notices file is stale.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { loadLicenseEvidence } from "./license-evidence.mjs";
import {
  BUILD_TIME_ONLY,
  VERDICT_PROPERTY,
  involvesApache,
  licenseSubject,
  propertyValue,
  verdictForExpression,
} from "./license-policy.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DEFAULT_OUT = "THIRD-PARTY-NOTICES.md";

const SOURCES = [
  {
    id: "npm",
    label: "npm workspaces",
    artifact: "docs/sbom-npm.cdx.json",
    origin: "package-lock.json",
    group: "Electron bundles (npm tree)",
  },
  {
    id: "ove",
    label: "vendored OVE workspaces",
    artifact: "docs/sbom-ove.cdx.json",
    origin: "package-lock.json (OVE workspaces)",
    group: "Electron bundles (OVE source)",
  },
];

const NPM_DESKTOP_REF = "@slapgene/desktop@0.1.0";

// Reason: the renderer's Vite config aliases this npm devDependency into the
// bundle (`apps/desktop/vite.config.mts`, `events` -> the ove-adapter install).
// The desktop runtime closure cannot see it because it is declared under a
// workspace's devDependencies, but its bytes compile into `dist/renderer`, so it
// has an attribution obligation and must stay out of the build-time group.
const NPM_RENDERER_ALIASES = new Set(["events"]);
const LICENSE_EVIDENCE = loadLicenseEvidence();

function parseArgs(argv) {
  const options = { check: false, out: DEFAULT_OUT };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--check") {
      options.check = true;
    } else if (argument === "--out") {
      index += 1;
      if (!argv[index]) throw new Error("--out requires a path");
      options.out = argv[index];
    } else if (argument === "--help" || argument === "-h") {
      options.help = true;
    } else {
      throw new Error(`unknown argument: ${argument}`);
    }
  }
  return options;
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function compare(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function readSource(source) {
  const filePath = path.join(REPO_ROOT, source.artifact);
  const text = readFileSync(filePath);
  return { ...source, sbom: JSON.parse(text.toString("utf8")), sha256: sha256(text) };
}

function isFirstParty(sourceId, component) {
  if (sourceId === "npm") return propertyValue(component, "cdx:npm:package:private") === "true";
  return propertyValue(component, "slapgene:first-party") === "true";
}

/**
 * npm ships the runtime closure reachable from the desktop manifest. Development
 * nodes are not traversed, so build/test-only packages stay out of the shipped
 * groups. This is the same graph `npm sbom` emitted.
 */
function npmShippedRefs(sbom) {
  const byRef = new Map(sbom.components.map((component) => [component["bom-ref"], component]));
  const graph = new Map(
    (sbom.dependencies ?? []).map((entry) => [entry.ref, entry.dependsOn ?? []]),
  );
  const isDevelopment = (ref) =>
    propertyValue(byRef.get(ref) ?? {}, "cdx:npm:package:development") === "true";
  const seen = new Set();
  const stack = [NPM_DESKTOP_REF];
  while (stack.length > 0) {
    const ref = stack.pop();
    if (seen.has(ref) || isDevelopment(ref)) continue;
    seen.add(ref);
    for (const next of graph.get(ref) ?? []) stack.push(next);
  }
  seen.delete(NPM_DESKTOP_REF);
  for (const component of sbom.components) {
    if (NPM_RENDERER_ALIASES.has(component.name)) seen.add(component["bom-ref"]);
  }
  return seen;
}

function resolveRecordVerdict(sourceId, component, subject, firstParty, committed) {
  if (firstParty) return "allowed";
  const policyVerdict = verdictForExpression(subject);
  if (committed === BUILD_TIME_ONLY) {
    const evidence = LICENSE_EVIDENCE.buildTimeOnlyPackages.get(component["bom-ref"]);
    if (evidence === undefined) {
      throw new Error(
        `${sourceId} ${component["bom-ref"]}: build-time-only verdict has no manifest evidence`,
      );
    }
    if (evidence.license !== subject) {
      throw new Error(
        `${sourceId} ${component["bom-ref"]}: build-time-only manifest license ` +
          `${evidence.license} disagrees with SBOM license ${subject}`,
      );
    }
    return BUILD_TIME_ONLY;
  }
  if (committed !== undefined && committed !== policyVerdict) {
    throw new Error(
      `${sourceId} ${component["bom-ref"]}: committed verdict ${committed} disagrees with ` +
        `license-policy verdict ${policyVerdict} (licence ${subject})`,
    );
  }
  return policyVerdict;
}

function isShippedComponent(sourceId, component, shippedRefs, firstParty) {
  const bundle = propertyValue(component, "slapgene:bundles");
  if (sourceId === "npm") return { bundle, shipped: shippedRefs.has(component["bom-ref"]) };
  if (sourceId === "ove") return { bundle, shipped: bundle !== "not-bundled" && !firstParty };
  return { bundle, shipped: false };
}

function packagesFrom(source, shippedRefs) {
  const components = source.sbom.components ?? [];
  const records = [];
  for (const component of components) {
    const subject = licenseSubject(component);
    const committed = propertyValue(component, VERDICT_PROPERTY);
    const firstParty = isFirstParty(source.id, component);
    const verdict = resolveRecordVerdict(source.id, component, subject, firstParty, committed);
    const { bundle, shipped } = isShippedComponent(source.id, component, shippedRefs, firstParty);
    if (verdict === BUILD_TIME_ONLY && shipped) {
      throw new Error(
        `${source.id} ${component["bom-ref"]}: build-time-only package is present in a ` +
          "shipped artifact/source-bundle inventory",
      );
    }
    records.push({
      source: source.id,
      bomRef: component["bom-ref"],
      name: component.name,
      version: component.version,
      subject,
      verdict,
      involvedApache: involvesApache(subject),
      firstParty,
      shipped,
      bundle,
      origin: source.origin,
    });
  }
  return records;
}

function groupOf(record) {
  if (record.firstParty) return "first-party";
  if (!record.shipped) return "build-time";
  if (record.verdict !== "allowed-with-attribution" && record.verdict !== "allowed")
    return "notice";
  if (record.involvedApache) return "notice";
  return "attribution";
}

function formatCounts(records) {
  const counts = { attribution: 0, notice: 0, "build-time": 0, reference: 0, "first-party": 0 };
  for (const record of records) counts[groupOf(record)] += 1;
  return counts;
}

function formatVerdicts(records) {
  const counts = {
    allowed: 0,
    "allowed-with-attribution": 0,
    [BUILD_TIME_ONLY]: 0,
    "needs-owner-decision": 0,
    blocked: 0,
  };
  for (const record of records) {
    if (record.firstParty) continue;
    counts[record.verdict] = (counts[record.verdict] ?? 0) + 1;
  }
  return counts;
}

function formatShipLabel(record) {
  if (record.firstParty) return "first-party";
  if (record.source === "npm") return record.shipped ? "bundled (npm tree)" : "not shipped";
  if (record.bundle === "both") return "both bundles";
  if (record.bundle === "main") return "main bundle";
  if (record.bundle === "renderer") return "renderer bundle";
  return "not shipped";
}

function tableRows(records, { notes = false } = {}) {
  const sorted = [...records].sort(
    (left, right) =>
      compare(left.name.toLowerCase(), right.name.toLowerCase()) ||
      compare(left.version ?? "", right.version ?? "") ||
      compare(left.origin, right.origin),
  );
  const header = notes
    ? "| Package | Version | Licence | Ships in | Source | Duty |\n|---|---|---|---|---|---|"
    : "| Package | Version | Licence | Ships in | Source |\n|---|---|---|---|---|";
  const rows = sorted.map((record) => {
    const cells = [
      `\`${record.name}\``,
      record.version ?? "",
      record.subject.replace(/\|/gu, "\\|"),
      formatShipLabel(record),
      record.origin,
    ];
    if (notes) cells.push(duty(record));
    return `| ${cells.join(" | ")} |`;
  });
  return [header, ...rows].join("\n");
}

function duty(record) {
  if (record.verdict === "needs-owner-decision") {
    return "Open verdict: copyleft or partially copyleft expression. A permissive branch, if the expression offers one, is the one to elect; record the election before release.";
  }
  if (record.involvedApache) {
    return "Apache-2.0 §4(d): retain the licence text and any upstream `NOTICE` file contents.";
  }
  return "Retain the licence text and copyright notice.";
}

function render(sourceData) {
  const all = sourceData.flatMap((source) => source.records);
  const counts = formatCounts(all);
  const verdicts = formatVerdicts(all);
  const thirdParty = all.filter((record) => !record.firstParty);
  const lines = [];

  lines.push("# Third-party notices (R8g)");
  lines.push("");
  lines.push(
    "**Generated file.** Do not edit by hand. This document is rendered from the two",
    "committed CycloneDX SBOMs by `scripts/rewrite/generate-notices.mjs`; re-run that",
    "generator after any SBOM change and use `--check` to detect drift.",
  );
  lines.push("");
  lines.push(
    "It lists every third-party package in the two inventories with its version,",
    "declared licence and lockfile source, grouped by the obligation that licence",
    "creates for the packaged Electron application. The licence and attribution",
    "texts themselves are reproduced in `THIRD-PARTY-LICENSE-TEXTS.txt`, generated",
    "from the installed package tree and shipped beside this document under",
    "`resources/licences/`. The packaged application renders this document from a",
    "read-only copy under `resources/licences/` through Help ▸ Third-Party Licences",
    "(see §8).",
  );
  lines.push("");
  lines.push(
    "The pinned `web/ove` source compiles into **both** the main and renderer",
    "bundles, so its rows use `both bundles`, `main bundle` or `renderer bundle` in",
    "the `Ships in` column. The npm tree is classified by the runtime closure the",
    "desktop manifest declares; build and test packages stay out of the shipped",
    "groups.",
  );
  lines.push("");
  lines.push("## 1. Inputs");
  lines.push("");
  lines.push("| Inventory | SBOM | Components | Third-party | First-party | SHA-256 of the SBOM |");
  lines.push("|---|---|---:|---:|---:|---|");
  for (const source of sourceData) {
    const third = source.records.filter((record) => !record.firstParty).length;
    lines.push(
      `| ${source.label} | \`${source.artifact}\` | ${source.records.length} | ${third} | ` +
        `${source.records.length - third} | \`${source.sha256}\` |`,
    );
  }
  lines.push("");
  lines.push(
    `Totals: **${thirdParty.length}** third-party packages; ${verdicts["allowed"]} allowed, ` +
      `${verdicts["allowed-with-attribution"]} allowed-with-attribution, ` +
      `${verdicts[BUILD_TIME_ONLY]} build-time-only/not redistributed, ` +
      `${verdicts["needs-owner-decision"]} needs-owner-decision, ${verdicts.blocked} blocked.`,
  );
  lines.push("");
  lines.push("## 2. Obligations at a glance");
  lines.push("");
  lines.push("| Group | Packages | Consequence |");
  lines.push("|---|---:|---|");
  lines.push(
    `| Attribution required | ${counts.attribution} | Shipped permissive licences. Retain the copyright and permission text in the artifact's notices surface. |`,
  );
  lines.push(
    `| Notice required | ${counts.notice} | Shipped Apache-2.0 or open verdicts. Retain a ` +
      "`NOTICE` file where upstream ships one, or record the owner decision before release. |",
  );
  lines.push(
    `| Build-time only | ${counts["build-time"]} | Development, build and test dependencies declared in the public manifest and lockfile; their package code is not compiled into or shipped by SlapGene. No artifact obligation today; exact licenses remain in the SBOM and notice rows. |`,
  );
  lines.push(
    `| Reference only | ${counts.reference} | Legacy environment inventory, not part of the Electron artifact; no reference rows are present in the current npm and OVE inventories. |`,
  );
  lines.push(
    `| First-party | ${counts["first-party"]} | ` +
      "`@slapgene/*` workspaces and the vendored OVE packages, covered by their recorded license terms. |",
  );
  lines.push("");
  lines.push("## 3. Electron and Chromium");
  lines.push("");
  lines.push(
    "The packaged application is the Electron binary plus one bundled application",
    "payload. Electron is **not** compiled from the npm tree: `apps/desktop` pins",
    "`electron` 45.3.1 as a devDependency, `@electron/packager` downloads the matching",
    "`electron-v45.3.1-<platform>-<arch>.zip`, and the artifact ships that runtime.",
    "That runtime carries its own obligations, separate from the npm and OVE graphs:",
  );
  lines.push("");
  lines.push("| Component | Version | Licence | Notice instrument in the artifact |");
  lines.push("|---|---|---|---|");
  lines.push("| Electron | 45.3.1 | MIT | `LICENSE` (Electron contributors, MIT text) |");
  lines.push(
    "| Chromium and its third-party components | bundled with Electron 45.3.1 | mixed, enumerated in the file | `LICENSES.chromium.html` (Chromium credits, generated by `licenses.py`) |",
  );
  lines.push("");
  lines.push("Where those two files come from:");
  lines.push("");
  lines.push(
    "- `@electron/packager` copies `LICENSE` and `LICENSES.chromium.html` from the",
    "  Electron distribution archive into the artifact **root** on every platform.",
    "  They are siblings of the executable and of the application payload, not part",
    "  of it, and no renderer or main code reads them.",
    "- Verified paths after `npm run desktop:package:all`:",
    "  `SlapGene-linux-x64/LICENSE`, `SlapGene-win32-x64/LICENSE`,",
    "  `SlapGene-darwin-x64/LICENSE` and `SlapGene-darwin-arm64/LICENSE` (the same",
    "  layout for `LICENSES.chromium.html`). On macOS both files sit beside",
    "  `SlapGene.app`, not inside `Contents/Resources`.",
    "- Observed sizes for Electron 45.3.1: `LICENSE` 1,096 bytes and",
    "  `LICENSES.chromium.html` 5,598,206 bytes. The packaged-artifact verifier",
    "  (`apps/desktop/scripts/verify-package.mjs`) now fails when either file is",
    "  missing, empty, truncated or does not contain its expected text.",
  );
  lines.push("");
  lines.push(
    "Chromium's third-party components are not repeated in this document. They are",
    "enumerated in `LICENSES.chromium.html`, which is the notice instrument for the",
    "runtime and ships inside every artifact.",
  );
  lines.push("");
  lines.push("## 4. Attribution required");
  lines.push("");
  lines.push(
    "Shipped packages under permissive licences. The artifact's notices surface must",
    "retain each package's copyright line and permission text.",
  );
  lines.push("");
  lines.push(tableRows(all.filter((record) => groupOf(record) === "attribution")));
  lines.push("");
  lines.push("## 5. Notice required");
  lines.push("");
  lines.push(
    "Shipped packages that need more than plain attribution: an Apache-2.0 `NOTICE`",
    "file where upstream ships one, or an open owner decision for a copyleft or",
    "unresolved expression. The `Duty` column records what is outstanding.",
  );
  lines.push("");
  lines.push(
    tableRows(
      all.filter((record) => groupOf(record) === "notice"),
      { notes: true },
    ),
  );
  lines.push("");
  lines.push("## 6. Build-time only");
  lines.push("");
  lines.push(
    "npm install/build/test packages. They are not compiled into either bundle, so",
    "they create no artifact attribution obligation. They stay listed because the SBOM",
    "is also the vulnerability-response inventory.",
  );
  lines.push("");
  lines.push(tableRows(all.filter((record) => groupOf(record) === "build-time")));
  lines.push("");
  lines.push("## 7. Reference only: legacy environment");
  lines.push("");
  lines.push(
    "No reference-only entries are present in the current npm and OVE inventories.",
    "The legacy Qt/Python application is not shipped in the Electron artifact; if a",
    "legacy inventory source is added later, its rows appear here with their own",
    "per-package verdicts.",
  );
  lines.push("");
  lines.push(tableRows(all.filter((record) => groupOf(record) === "reference")));
  lines.push("");
  lines.push("## 8. Known limits");
  lines.push("");
  lines.push(
    "- This file and `third-party-license-texts.txt` ship as read-only resources",
    "  under `resources/licences/`, not inside the application payload. The payload",
    "  content scan treats Qt/Python tokens as forbidden in `resources/app`, and the",
    "  inventory is documentation rather than runtime code. Electron's own `LICENSE`",
    "  and `LICENSES.chromium.html` ship at the artifact root; the Help ▸ Third-Party",
    "  Licences dialog reads this document and the two SBOMs from main through a",
    "  path-free channel.",
    "- Licence **texts** are reproduced in `THIRD-PARTY-LICENSE-TEXTS.txt` for every",
    "  shipped third-party package and for the vendored OVE MIT grant. Packages whose",
    "  published npm tarball omits a `LICENSE` file are recorded there with their exact",
    "  upstream release, source URL, SHA-256 and copyright/licence text from",
    "  `scripts/rewrite/license-evidence.json`; no unpublished copyright line is invented.",
    "- The same package can appear twice: once in the root npm workspace inventory",
    "  (`package-lock.json`) and once in the OVE workspace subgraph (the same",
    "  `package-lock.json` restricted to the `web/ove` workspaces; upstream provenance",
    "  is recorded in `web/ove/VENDORED-SOURCE.json`). The `Source` column disambiguates",
    "  them.",
    "- Licence metadata missing from an upstream manifest is recorded with",
    "  `slapgene:license-evidence`. Explicit exact-version elections (for example JSZip",
    "  3.10.2 under the MIT branch) are recorded with their evidence; unresolved",
    "  disjunctions and copyleft-only packages keep `needs-owner-decision` unless",
    "  independently verified as `build-time-only/not redistributed` with manifest evidence.",
    "- Verified `build-time-only/not redistributed` entries keep their exact licenses",
    "  (including MPL-2.0, LGPL-3.0-only and CC-BY-4.0); they are not reclassified as",
    "  permissive. Development dependency source remains in the public manifest and",
    "  lockfile, but its package code is not shipped by SlapGene. Generation fails if a",
    "  build-time-only package is classified as shipped, bundled or packaged.",
  );
  return `${lines.join("\n")}\n`;
}

function assertBuildTimeOnlyEvidenceApplied(sourceData) {
  const applied = new Set();
  for (const source of sourceData) {
    for (const record of source.records) {
      if (record.verdict === BUILD_TIME_ONLY) applied.add(record.bomRef);
    }
  }
  const missing = [...LICENSE_EVIDENCE.buildTimeOnlyPackages.keys()].filter(
    (ref) => !applied.has(ref),
  );
  if (missing.length > 0) {
    throw new Error(
      `build-time-only evidence entries were not applied in the SBOMs: ${missing.join(", ")}`,
    );
  }
}

export function loadSourceData() {
  const sourceData = SOURCES.map((source) => {
    const loaded = readSource(source);
    const shippedRefs = source.id === "npm" ? npmShippedRefs(loaded.sbom) : new Set();
    return { ...loaded, records: packagesFrom(loaded, shippedRefs) };
  });
  assertBuildTimeOnlyEvidenceApplied(sourceData);
  return sourceData;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(
      "Usage: node scripts/rewrite/generate-notices.mjs [--check] [--out <path>]\n",
    );
    return;
  }
  const sourceData = loadSourceData();
  const rendered = render(sourceData);
  const outputPath = path.resolve(REPO_ROOT, options.out);

  if (options.check) {
    if (!existsSync(outputPath)) {
      throw new Error(`${options.out} does not exist; run without --check first`);
    }
    const current = readFileSync(outputPath, "utf8");
    if (current !== rendered) {
      throw new Error(
        `${options.out} is stale (expected ${sha256(rendered)}, found ${sha256(current)})`,
      );
    }
    const counts = formatCounts(sourceData.flatMap((source) => source.records));
    process.stdout.write(
      `Notices up to date: ${options.out} (${counts.attribution} attribution, ` +
        `${counts.notice} notice, ${counts["build-time"]} build-time, ${counts.reference} reference, ` +
        `sha256 ${sha256(rendered)})\n`,
    );
    return;
  }

  writeFileSync(outputPath, rendered);
  const counts = formatCounts(sourceData.flatMap((source) => source.records));
  const verdicts = formatVerdicts(sourceData.flatMap((source) => source.records));
  process.stdout.write(
    `Wrote ${options.out}: ${counts.attribution} attribution, ${counts.notice} notice, ` +
      `${counts["build-time"]} build-time, ${counts.reference} reference, ` +
      `${counts["first-party"]} first-party; verdicts ${verdicts["allowed"]}/${verdicts["allowed-with-attribution"]}/${verdicts[BUILD_TIME_ONLY]}/${verdicts["needs-owner-decision"]}; ` +
      `sha256 ${sha256(rendered)}\n`,
  );
}

const invokedDirectly =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
