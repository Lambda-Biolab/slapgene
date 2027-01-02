import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  SBOM_SOURCES,
  auditLicenceData,
  buildLicenceData,
  groupedComponents,
  needsOwnerDecision,
  parseNoticesMarkdown,
  type SbomInput,
} from "../../src/renderer/src/licences";

/**
 * R8j licence surface data tests.
 *
 * Main serves the committed generated notices document, the two committed
 * SBOMs and the project `LICENSE` to the renderer as text; the renderer parses
 * and joins them. These tests read the same files through `node:fs` and prove
 * that:
 *
 * - the parsed inventory is the committed data,
 * - the notices document and the SBOMs agree in both directions, so a
 *   component present in only one source fails rather than disappearing, and
 * - every `needs-owner-decision` component in the SBOMs is rendered.
 */

const REPO_ROOT = path.resolve(__dirname, "../../../..");

function read(relativePath: string): string {
  return readFileSync(path.join(REPO_ROOT, relativePath), "utf8");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

const NOTICES_MARKDOWN = read("THIRD-PARTY-NOTICES.md");

const SBOMS: readonly SbomInput[] = [
  { id: "npm", source: SBOM_SOURCES.npm, text: read("docs/sbom-npm.cdx.json") },
  { id: "ove", source: SBOM_SOURCES.ove, text: read("docs/sbom-ove.cdx.json") },
];

const NOTICES = buildLicenceData(NOTICES_MARKDOWN, SBOMS);

const PROJECT_LICENCE_TEXT = read("LICENSE").trim();

interface SbomComponentLike {
  readonly name?: string;
  readonly version?: string;
  readonly properties?: readonly { readonly name?: string; readonly value?: string }[];
}

function firstPartyProperty(sbom: SbomInput): string {
  return sbom.id === "npm" ? "cdx:npm:package:private" : "slapgene:first-party";
}

function parsedComponents(sbom: SbomInput): readonly SbomComponentLike[] {
  const parsed = JSON.parse(sbom.text) as { readonly components?: readonly SbomComponentLike[] };
  return parsed.components ?? [];
}

function thirdPartyComponents(sbom: SbomInput): readonly SbomComponentLike[] {
  const property = firstPartyProperty(sbom);
  return parsedComponents(sbom).filter(
    (component) =>
      !(component.properties ?? []).some(
        (entry) => entry.name === property && entry.value === "true",
      ),
  );
}

function thirdPartyKeys(sbom: SbomInput): string[] {
  return thirdPartyComponents(sbom).map(
    (component) => `${sbom.source}::${component.name}@${component.version}`,
  );
}

function verdictOf(sbom: SbomInput, name: string, version: string): string | undefined {
  return parsedComponents(sbom)
    .find((component) => component.name === name && component.version === version)
    ?.properties?.find((property) => property.name === "slapgene:license-verdict")?.value;
}

function noticeLineFor(
  source: string,
  name: string,
  version: string,
): {
  readonly lines: readonly string[];
  readonly index: number;
} {
  const lines = NOTICES_MARKDOWN.split("\n");
  const prefix = `| \`${name}\` | ${version} |`;
  const index = lines.findIndex(
    (line) => line.startsWith(prefix) && line.includes(`| ${source} |`),
  );
  expect(index, `no notices row for ${source}::${name}@${version}`).toBeGreaterThanOrEqual(0);
  return { lines, index };
}

function thirdPartyVerdictCounts(): {
  readonly packages: number;
  readonly allowed: number;
  readonly allowedWithAttribution: number;
  readonly buildTimeOnly: number;
  readonly needsOwnerDecision: number;
  readonly blocked: number;
} {
  const counts = {
    packages: 0,
    allowed: 0,
    allowedWithAttribution: 0,
    buildTimeOnly: 0,
    needsOwnerDecision: 0,
    blocked: 0,
  };
  for (const sbom of SBOMS) {
    for (const component of thirdPartyComponents(sbom)) {
      if (component.name === undefined || component.version === undefined) {
        throw new Error(`SBOM component without name or version in ${sbom.source}`);
      }
      const verdict = verdictOf(sbom, component.name, component.version);
      counts.packages += 1;
      if (verdict === "allowed") counts.allowed += 1;
      else if (verdict === "allowed-with-attribution") counts.allowedWithAttribution += 1;
      else if (verdict === "build-time-only") counts.buildTimeOnly += 1;
      else if (verdict === "needs-owner-decision") counts.needsOwnerDecision += 1;
      else if (verdict === "blocked") counts.blocked += 1;
      else throw new Error(`${sbom.source}::${component.name}@${component.version} has no verdict`);
    }
  }
  return counts;
}

describe("about and third-party licence data", () => {
  it("renders the committed generated notices document", () => {
    const expected = thirdPartyVerdictCounts();
    expect(NOTICES.components).toHaveLength(expected.packages);
    expect(NOTICES.totals).toEqual(expected);
    const groupCounts = { attribution: 0, notice: 0, "build-time": 0, reference: 0 };
    for (const component of NOTICES.components) groupCounts[component.group] += 1;
    expect(NOTICES.groupCounts).toEqual(groupCounts);
    expect(PROJECT_LICENCE_TEXT.startsWith("Apache License")).toBe(true);
    expect(PROJECT_LICENCE_TEXT).toContain("Version 2.0");
  });

  it("parses exactly the committed notices document", () => {
    // The parsed inventory must be the committed generated file, so the dialog
    // cannot render a hand-written second list.
    expect(
      NOTICES.components.map(
        (component) => `${component.source}:${component.name}@${component.version}`,
      ),
    ).toEqual(
      parseNoticesMarkdown(NOTICES_MARKDOWN).rows.map(
        (row) => `${row.source}:${row.name}@${row.version}`,
      ),
    );
    expect(auditLicenceData(NOTICES_MARKDOWN, SBOMS)).toEqual({
      missingFromNotices: [],
      missingFromSbom: [],
      duplicateRows: [],
      missingVerdicts: [],
      totalMismatch: null,
    });
  });

  it("keeps every component from both sources with no extras on either side", () => {
    const rendered = new Set(
      NOTICES.components.map(
        (component) => `${component.source}::${component.name}@${component.version}`,
      ),
    );
    for (const sbom of SBOMS) {
      for (const key of thirdPartyKeys(sbom)) {
        expect(rendered.has(key), `${key} is missing from the rendered list`).toBe(true);
      }
    }
    const expected = new Set(SBOMS.flatMap((sbom) => thirdPartyKeys(sbom)));
    expect(rendered).toEqual(expected);
  });

  it("fails when a component appears in one source but not the other", () => {
    const ove = SBOMS[1];
    if (ove === undefined) throw new Error("the OVE SBOM is required");
    const target = thirdPartyComponents(ove).find((component) => component.name === "jszip");
    if (target?.name === undefined || target.version === undefined) {
      throw new Error("the OVE SBOM must contain jszip");
    }
    const targetKey = `${ove.source}::${target.name}@${target.version}`;
    const { lines, index } = noticeLineFor(ove.source, target.name, target.version);
    const withoutTarget = [...lines.slice(0, index), ...lines.slice(index + 1)].join("\n");
    expect(withoutTarget).not.toBe(NOTICES_MARKDOWN);

    const noticesGap = auditLicenceData(withoutTarget, SBOMS);
    expect(noticesGap.missingFromNotices).toEqual([targetKey]);
    expect(() => buildLicenceData(withoutTarget, SBOMS)).toThrow(
      new RegExp(`in the SBOMs but not in the notices document: ${escapeRegExp(targetKey)}`, "u"),
    );

    const npm = SBOMS[0];
    if (npm === undefined) throw new Error("the npm SBOM is required");
    const withExtra = JSON.parse(npm.text) as {
      components: { name?: string; version?: string; properties?: unknown[] }[];
    };
    withExtra.components.push({
      name: "injected-package",
      version: "1.0.0",
      properties: [{ name: "slapgene:license-verdict", value: "allowed" }],
    });
    const sbomGap = auditLicenceData(NOTICES_MARKDOWN, [
      { ...npm, text: JSON.stringify(withExtra) },
      ...SBOMS.slice(1),
    ]);
    expect(sbomGap.missingFromNotices).toEqual(["package-lock.json::injected-package@1.0.0"]);

    const inventedRow = "| `invented-package` | 9.9.9 | MIT | not shipped | package-lock.json |";
    const withRow = NOTICES_MARKDOWN.replace(
      "## 6. Build-time only\n",
      `## 6. Build-time only\n\n${inventedRow}\n\n`,
    );
    const rowGap = auditLicenceData(withRow, SBOMS);
    expect(rowGap.missingFromSbom).toEqual(["package-lock.json::invented-package@9.9.9"]);
  });

  it("fails when a notices row is duplicated", () => {
    const ove = SBOMS[1];
    if (ove === undefined) throw new Error("the OVE SBOM is required");
    const target = thirdPartyComponents(ove).find((component) => component.name === "jszip");
    if (target?.name === undefined || target.version === undefined) {
      throw new Error("the OVE SBOM must contain jszip");
    }
    const targetKey = `${ove.source}::${target.name}@${target.version}`;
    const { lines, index } = noticeLineFor(ove.source, target.name, target.version);
    const duplicated = [...lines.slice(0, index + 1), lines[index], ...lines.slice(index + 1)].join(
      "\n",
    );
    expect(duplicated).not.toBe(NOTICES_MARKDOWN);

    const audit = auditLicenceData(duplicated, SBOMS);
    expect(audit.duplicateRows).toEqual([targetKey]);
    expect(() => buildLicenceData(duplicated, SBOMS)).toThrow(/duplicated notices rows/u);
  });

  it("fails when an SBOM component has no committed verdict", () => {
    const npm = SBOMS[0];
    const ove = SBOMS[1];
    if (npm === undefined || ove === undefined)
      throw new Error("both committed SBOMs are required");
    const parsed = JSON.parse(ove.text) as {
      components: {
        name?: string;
        version?: string;
        properties?: { name?: string; value?: string }[];
      }[];
    };
    const target = parsed.components.find((component) => component.name === "jszip");
    if (target?.name === undefined || target.version === undefined) {
      throw new Error("the OVE SBOM must contain jszip");
    }
    const before = target.properties?.length ?? 0;
    target.properties = (target.properties ?? []).filter(
      (property) => property.name !== "slapgene:license-verdict",
    );
    expect(target.properties).toHaveLength(before - 1);
    const targetKey = `${ove.source}::${target.name}@${target.version}`;

    const sboms = [npm, { ...ove, text: JSON.stringify(parsed) }];
    const audit = auditLicenceData(NOTICES_MARKDOWN, sboms);
    expect(audit.missingVerdicts).toEqual([targetKey]);
    expect(() => buildLicenceData(NOTICES_MARKDOWN, sboms)).toThrow(/without a committed verdict/u);
  });

  it("fails when the totals line drifts", () => {
    const totals = NOTICES.totals;
    const drifted = NOTICES_MARKDOWN.replace(
      `Totals: **${totals.packages}** third-party packages;`,
      `Totals: **${totals.packages + 1}** third-party packages;`,
    );
    expect(drifted).not.toBe(NOTICES_MARKDOWN);

    const audit = auditLicenceData(drifted, SBOMS);
    expect(audit.totalMismatch).toContain(`counts ${totals.packages + 1}/`);
    expect(() => buildLicenceData(drifted, SBOMS)).toThrow(/totals line counts/u);
  });

  it("renders verified build-time-only packages without false owner-decision blockers", () => {
    const expectedOwner = new Set(
      SBOMS.flatMap((sbom) =>
        thirdPartyComponents(sbom)
          .filter(
            (component) =>
              component.name !== undefined &&
              component.version !== undefined &&
              verdictOf(sbom, component.name, component.version) === "needs-owner-decision",
          )
          .map((component) => `${sbom.source}::${component.name}@${component.version}`),
      ),
    );
    const owner = needsOwnerDecision(NOTICES);
    expect(
      new Set(
        owner.map((component) => `${component.source}::${component.name}@${component.version}`),
      ),
    ).toEqual(expectedOwner);
    expect(owner).toHaveLength(0);
    const buildTimeOnly = NOTICES.components.filter(
      (component) => component.verdict === "build-time-only",
    );
    expect(buildTimeOnly.length).toBeGreaterThan(0);
    for (const component of buildTimeOnly) {
      expect(component.group).toBe("build-time");
      expect(component.duty).toBeNull();
    }
    const licences = new Map(
      buildTimeOnly.map((component) => [
        `${component.source}::${component.name}@${component.version}`,
        component.licence,
      ]),
    );
    expect(licences.get(`${SBOM_SOURCES.npm}::axe-core@4.14.0`)).toBe("MPL-2.0");
    expect(licences.get(`${SBOM_SOURCES.npm}::caniuse-lite@1.0.30001826`)).toBe("CC-BY-4.0");
    expect(licences.get(`${SBOM_SOURCES.npm}::lightningcss@1.33.0`)).toBe("MPL-2.0");

    const cogplexity = NOTICES.components.find(
      (component) =>
        component.source === SBOM_SOURCES.npm &&
        component.name === "cogplexity" &&
        component.version === "0.1.0",
    );
    expect(cogplexity?.licence).toBe("MIT");
    expect(cogplexity?.verdict).toBe("allowed-with-attribution");
    expect(cogplexity?.group).toBe("build-time");

    const attributedJszip = NOTICES.components.find(
      (component) => component.name === "jszip" && component.source === SBOM_SOURCES.ove,
    );
    expect(attributedJszip?.licence).toBe("MIT");
    expect(attributedJszip?.verdict).toBe("allowed-with-attribution");
    expect(attributedJszip?.group).toBe("attribution");
  });

  it("groups the rendered rows exactly once and in obligation order", () => {
    const groups = groupedComponents(NOTICES);
    expect(groups.map((entry) => entry.group)).toEqual([
      "attribution",
      "notice",
      "build-time",
      "reference",
    ]);
    const total = groups.reduce((sum, entry) => sum + entry.components.length, 0);
    expect(total).toBe(NOTICES.components.length);
    const keys = NOTICES.components.map(
      (component) => `${component.source}:${component.name}@${component.version}`,
    );
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("joins the committed verdicts from the SBOMs", () => {
    const rendered = new Map(
      NOTICES.components.map((component) => [
        `${component.source}::${component.name}@${component.version}`,
        component,
      ]),
    );
    for (const sbom of SBOMS) {
      for (const component of thirdPartyComponents(sbom)) {
        if (component.name === undefined || component.version === undefined) {
          throw new Error(`SBOM component without name or version in ${sbom.source}`);
        }
        const key = `${sbom.source}::${component.name}@${component.version}`;
        const verdict = verdictOf(sbom, component.name, component.version);
        expect(rendered.get(key)?.verdict, key).toBe(verdict);
      }
    }
  });

  it("pins the bundled OVE fork to the licence surface revision", () => {
    expect(NOTICES.ove).not.toBeNull();
    const viteConfig = read("apps/desktop/vite.config.mts");
    const expectedPin = /EXPECTED_OVE_UPSTREAM_REVISION = "([a-z0-9]+)"/u.exec(viteConfig)?.[1];
    expect(expectedPin).toBe("a72264c8e681c3aa91050abbeafc635c429cbbae");
    expect(expectedPin).toMatch(/^[0-9a-f]{40}$/u);
    expect(NOTICES.ove?.upstreamRevision).toBe(expectedPin);
    expect(NOTICES.ove?.name).toBe("@teselagen/source");
    expect(NOTICES.ove?.licence).toBe("MIT");
  });

  it("carries the Electron and Chromium notice pointer", () => {
    expect(NOTICES.runtime.map((entry) => entry.component)).toEqual([
      "Electron",
      "Chromium and its third-party components",
    ]);
    const electron = NOTICES.runtime[0];
    expect(electron?.licence).toBe("MIT");
    expect(electron?.instrument).toContain("LICENSE");
    const chromium = NOTICES.runtime[1];
    expect(chromium?.instrument).toContain("LICENSES.chromium.html");
  });
});
