/**
 * Test-only adapter for the production-owned single-edge native History
 * writer and the legacy fixture compatibility helpers.
 *
 * The reusable writer codec and serialization layers now live in
 * `packages/formats/src/history-snapgene-writer.ts`. This adapter keeps only
 * the historical short-primer fixture XML reconstruction and passes it as the
 * injected base-document serializer so exact legacy fixture bytes remain
 * reproducible without weakening the production short-binding refusal.
 */
import {
  type HistoryGraph,
  type MoleculeDocument,
  type Primer,
  type Topology,
} from "@slapgene/core";

import { fromPrimerBindingRange, reverseComplement } from "../src/coordinates.js";
import { type CodecResult } from "../src/diagnostics.js";
import { nativeHistoryWriter } from "../src/history-snapgene-writer.js";
import { writeSnapGeneDna } from "../src/snapgene.js";
import { escapeXmlAttribute } from "../src/xml.js";

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

/**
 * Test-only legacy fixture compatibility.
 *
 * The shared production writer now refuses generated minimal BindingSites of
 * 11 annealed bases or fewer. These synthetic History profiles deliberately use
 * short primers to pin their historical fixture bytes, so this local copy of
 * the former primer XML generator reproduces that exact XML and hands it to the
 * production writer as unchanged raw primer XML. No production option, export
 * or behavior is added, weakened or bypassed.
 */
interface LegacyBindingMetadata {
  readonly location: string;
  readonly boundStrand: string;
  readonly attributes: Record<string, string>;
}

interface LegacyResolvedSite {
  readonly binding: LegacyBindingMetadata | null;
  readonly location: string;
  readonly boundStrand: string;
  readonly storedSiteValid: boolean;
}

interface LegacyBindingSiteMatch {
  readonly location: string;
  readonly boundStrand: string;
}

function legacyReadPrimerBinding(primer: Primer): LegacyBindingMetadata | null {
  const root = asRecord(primer.metadata["snapgene"]);
  const binding = asRecord(root?.["bindingSite"]);
  if (binding === null || typeof binding["location"] !== "string") {
    return null;
  }
  const attributes: Record<string, string> = {};
  for (const [key, value] of Object.entries(asRecord(binding["attributes"]) ?? {})) {
    if (typeof value === "string") {
      attributes[key] = value;
    }
  }
  return {
    location: binding["location"],
    boundStrand: typeof binding["boundStrand"] === "string" ? binding["boundStrand"] : "0",
    attributes,
  };
}

function legacyReadPrimerAttributes(primer: Primer): Record<string, string> {
  const root = asRecord(primer.metadata["snapgene"]);
  const attributes: Record<string, string> = {};
  for (const [key, value] of Object.entries(asRecord(root?.["attributes"]) ?? {})) {
    if (typeof value === "string") {
      attributes[key] = value;
    }
  }
  return attributes;
}

function legacyParseRangeText(text: string): { start: number; end: number } | null {
  const match = /^(\d+)-(\d+)$/u.exec(text.trim());
  if (match === null) {
    return null;
  }
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
    return null;
  }
  return { start, end };
}

function legacyBindingSiteSequence(
  location: string,
  boundStrand: string,
  residues: string,
  topology: Topology,
): string | null {
  const range = legacyParseRangeText(location);
  if (range === null) {
    return null;
  }
  const converted = fromPrimerBindingRange(
    range.start,
    range.end,
    residues.length,
    topology,
    "$.primers",
  );
  if (converted.segments.length === 0) {
    return null;
  }
  let genomic = "";
  for (const segment of converted.segments) {
    genomic += residues.slice(segment.start, segment.end);
  }
  if (genomic.length === 0 || !/^[ACGTURYSWKMBDHVN]+$/u.test(genomic)) {
    return null;
  }
  return boundStrand === "1" ? reverseComplement(genomic) : genomic;
}

function legacyRegionMatches(site: string, region: string): boolean {
  if (region.length !== site.length) {
    return false;
  }
  let mismatch = -1;
  for (let index = 0; index < site.length; index += 1) {
    if (region[index] === site[index]) {
      continue;
    }
    if (mismatch !== -1) {
      return false;
    }
    mismatch = index;
  }
  return mismatch === -1 || (mismatch > 0 && mismatch < site.length - 1);
}

function legacyBindingSiteMatchesPrimer(
  location: string,
  boundStrand: string,
  primer: Primer,
  residues: string,
  topology: Topology,
): boolean {
  const site = legacyBindingSiteSequence(location, boundStrand, residues, topology);
  if (site === null || site.length === 0 || site.length > primer.sequence.length) {
    return false;
  }
  const suffix = primer.sequence.slice(primer.sequence.length - site.length);
  const prefix = primer.sequence.slice(0, site.length);
  return legacyRegionMatches(site, suffix) || legacyRegionMatches(site, prefix);
}

function legacyStoredPrimerSite(
  primer: Primer,
  document: MoleculeDocument,
): LegacyResolvedSite | null {
  const binding = legacyReadPrimerBinding(primer);
  const location = binding?.location ?? null;
  if (binding === null || location === null) {
    return null;
  }
  const boundStrand = binding.boundStrand;
  return legacyBindingSiteMatchesPrimer(
    location,
    boundStrand,
    primer,
    document.residues,
    document.topology,
  )
    ? { binding, location, boundStrand, storedSiteValid: true }
    : null;
}

function legacyCanonicalBindingLocation(
  index: number,
  length: number,
  moleculeLength: number,
): string {
  const end = (index + length - 1) % moleculeLength;
  return `${String(index)}-${String(end)}`;
}

function legacyBindingMatches(
  sequence: string,
  residues: string,
  topology: Topology,
  boundStrand: string,
  matches: Map<string, LegacyBindingSiteMatch>,
): void {
  if (sequence.length === 0 || sequence.length > residues.length) {
    return;
  }
  const search =
    topology === "circular" && sequence.length < residues.length
      ? `${residues}${residues.slice(0, sequence.length - 1)}`
      : residues;
  let offset = 0;
  while (offset <= search.length - sequence.length) {
    const index = search.indexOf(sequence, offset);
    if (index < 0) {
      return;
    }
    if (index < residues.length) {
      const location = legacyCanonicalBindingLocation(index, sequence.length, residues.length);
      matches.set(`${boundStrand}:${location}`, { location, boundStrand });
    }
    offset = index + 1;
  }
}

function legacyFindBindingSite(
  primer: Primer,
  residues: string,
  topology: Topology,
): { match: LegacyBindingSiteMatch | null } {
  const matches = new Map<string, LegacyBindingSiteMatch>();
  legacyBindingMatches(primer.sequence, residues, topology, "0", matches);
  let complement: string;
  try {
    complement = reverseComplement(primer.sequence);
  } catch {
    complement = "";
  }
  if (complement.length > 0) {
    legacyBindingMatches(complement, residues, topology, "1", matches);
  }
  if (matches.size !== 1) {
    return { match: null };
  }
  return { match: [...matches.values()][0] ?? null };
}

function legacyResolvePrimerSite(
  primer: Primer,
  document: MoleculeDocument,
): LegacyResolvedSite | null {
  const stored = legacyStoredPrimerSite(primer, document);
  if (stored !== null) {
    return stored;
  }
  const found = legacyFindBindingSite(primer, document.residues, document.topology);
  if (found.match === null) {
    return null;
  }
  return {
    binding: legacyReadPrimerBinding(primer),
    location: found.match.location,
    boundStrand: found.match.boundStrand,
    storedSiteValid: false,
  };
}

function legacyPrimerAttributesXml(primer: Primer): string[] {
  const attributes = legacyReadPrimerAttributes(primer);
  const recentIdMatch = /^snapgene:primer:(\d+)(?::|$)/u.exec(primer.id);
  const recentId =
    typeof attributes["recentID"] === "string" ? attributes["recentID"] : recentIdMatch?.[1];
  delete attributes["recentID"];
  delete attributes["sequence"];
  delete attributes["description"];
  const primerAttributes: string[] = [];
  if (recentId !== undefined) {
    primerAttributes.push(`recentID="${escapeXmlAttribute(recentId)}"`);
  }
  primerAttributes.push(`name="${escapeXmlAttribute(primer.name)}"`);
  primerAttributes.push(`sequence="${escapeXmlAttribute(primer.sequence)}"`);
  if (primer.notes !== "") {
    primerAttributes.push(`description="${escapeXmlAttribute(primer.notes)}"`);
  }
  for (const [key, value] of Object.entries(attributes)) {
    primerAttributes.push(`${key}="${escapeXmlAttribute(value)}"`);
  }
  return primerAttributes;
}

function legacyBindingSiteAttributesXml(
  site: LegacyResolvedSite,
  document: MoleculeDocument,
): string[] {
  const siteAttributes: string[] = [
    `location="${escapeXmlAttribute(site.location)}"`,
    `boundStrand="${escapeXmlAttribute(site.boundStrand)}"`,
  ];
  const storedSite = site.storedSiteValid && site.binding !== null ? site.binding.attributes : {};
  for (const [key, value] of Object.entries(storedSite)) {
    siteAttributes.push(`${key}="${escapeXmlAttribute(value)}"`);
  }
  if (!site.storedSiteValid) {
    const siteSequence = legacyBindingSiteSequence(
      site.location,
      site.boundStrand,
      document.residues,
      document.topology,
    );
    if (siteSequence !== null) {
      siteAttributes.push(`annealedBases="${escapeXmlAttribute(siteSequence)}"`);
    }
  }
  return siteAttributes;
}

function legacyGeneratedPrimerXml(primer: Primer, document: MoleculeDocument): string | null {
  const site = legacyResolvePrimerSite(primer, document);
  if (site === null) {
    return null;
  }
  return `<Primer ${legacyPrimerAttributesXml(primer).join(" ")}><BindingSite ${legacyBindingSiteAttributesXml(site, document).join(" ")}/></Primer>`;
}

function legacyFixtureDocument(document: MoleculeDocument): MoleculeDocument {
  return {
    ...document,
    primers: document.primers.map((primer) => {
      const rawXml = legacyGeneratedPrimerXml(primer, document);
      if (rawXml === null) {
        return primer;
      }
      const metadataRoot = asRecord(primer.metadata["snapgene"]);
      return {
        ...primer,
        metadata: {
          ...primer.metadata,
          snapgene: {
            ...(metadataRoot ?? {}),
            rawXml,
            parsedName: primer.name,
            parsedSequence: primer.sequence,
            parsedNotes: primer.notes,
          },
        },
      };
    }),
  };
}

/** Test-only legacy fixture serializer; keeps historical synthetic fixture bytes. */
export function writeLegacyFixtureSnapGeneDna(document: MoleculeDocument): CodecResult<Uint8Array> {
  return writeSnapGeneDna(legacyFixtureDocument(document));
}

/** Test-only adapter preserving historical synthetic fixture bytes. */
export function writeSnapgeneNativeHistoryDna(
  document: MoleculeDocument,
  history: HistoryGraph,
): CodecResult<Uint8Array> {
  return nativeHistoryWriter.buildNativeHistoryCandidate(document, history, {
    writeBaseDocument: writeLegacyFixtureSnapGeneDna,
  });
}
