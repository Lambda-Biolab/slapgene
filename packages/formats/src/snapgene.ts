/**
 * Clean-room SnapGene `.dna` reader and writer.
 *
 * The container is the TLV block stream documented in `docs/dna-format.md`.
 * This module never uses the fork's lossy `snapgeneToJson`; it parses the real
 * packets and retains every packet it does not regenerate so a save cannot
 * silently discard data.
 *
 * Regenerated on write: cookie `0x09`, DNA `0x00`, features `0x0A`, primers
 * `0x05`. The notes `0x06` packet is decoded into `metadata.properties` and
 * re-emitted verbatim until those properties change, then rebuilt canonically.
 * Retained verbatim and re-emitted in original order: additional properties
 * `0x08`, enzyme sets `0x03`/`0x0D`/`0x0E`/`0x1C`, align `0x11`, every history
 * `0x0B` packet, and any unknown packet type. A caller that supplies a History
 * graph opts into the R3h check: an unchanged graph re-emits the original
 * `0x0B` bytes, while a changed graph fails closed.
 */
import {
  documentPropertiesFromMetadata,
  parseHistoryGraph,
  parseMoleculeDocument,
  type Diagnostic,
  type Feature,
  type FeatureSegment,
  type HistoryGraph,
  type JsonObject,
  type MoleculeDocument,
  type Primer,
  type Qualifier,
  type Strand,
  type Topology,
} from "@slapgene/core";

import { base64ToBytes, bytesToBase64 } from "./base64.js";
import {
  classifyLocation,
  fromInclusiveRange,
  fromPrimerBindingRange,
  reverseComplement,
} from "./coordinates.js";
import { diagnostic, fail, succeed, warning, type CodecResult } from "./diagnostics.js";
import { decodeSnapgeneDocumentHistory, historyWriteFingerprint } from "./history-snapgene.js";
import { NATIVE_HISTORY_WRITER_DISPATCH } from "./history-snapgene-dispatch.js";
import { FORMAT_LIMITS } from "./limits.js";
import {
  buildNotesXml,
  isEmptyDocumentProperties,
  parseSnapgeneNotes,
  propertiesFingerprint,
  type ParsedSnapgeneNotes,
  type SnapgeneNotesRecord,
} from "./snapgene-notes.js";
import {
  childElements,
  escapeXmlAttribute,
  parseXml,
  serializeElement,
  type XmlElement,
} from "./xml.js";

const COOKIE_PACKET = 0x09;
const DNA_PACKET = 0x00;
const COMPRESSED_DNA_PACKET = 0x01;
const PRIMERS_PACKET = 0x05;
const NOTES_PACKET = 0x06;
const HISTORY_TREE_PACKET = 0x07;
const FEATURES_PACKET = 0x0a;
const HISTORY_NODE_PACKET = 0x0b;
const SNAPGENE_NAMESPACE = "http://www.snapgene.com/snapgene_data";

export interface SnapgeneParseOptions {
  /** Explicit document identity; never inferred from the file name. */
  readonly documentId: string;
  /** Explicit biological revision. */
  readonly revision: number;
  /** Display name; `.dna` has no reliable title field. */
  readonly name?: string;
}

interface TlvBlock {
  readonly type: number;
  readonly payload: Uint8Array;
  readonly offset: number;
}

interface BlockRef {
  readonly role: "dna" | "features" | "primers" | "raw";
  readonly type: number;
  readonly label?: string;
  readonly payloadBase64?: string;
}

interface SnapgeneMetadata {
  readonly format: "snapgene-dna";
  readonly fileType: number;
  readonly exportVersion: number;
  readonly importVersion: number;
  readonly blockOrder: readonly BlockRef[];
  readonly featuresNextValidId: string | null;
  readonly primersNextValidId: string | null;
  readonly hybridizationParams: Readonly<Record<string, string>> | null;
  readonly unmappedPrimers: readonly string[];
  readonly unmappedFeatures: readonly string[];
  readonly notes: SnapgeneNotesRecord | null;
}

interface SegmentMetadata {
  readonly color: string | null;
  readonly type: string;
  readonly attributes: Readonly<Record<string, string>>;
}

interface FeatureMetadata {
  readonly recentId: string | null;
  readonly directionality: string | null;
  readonly parsedColor: string | null;
  readonly attributes: Readonly<Record<string, string>>;
  readonly segments: readonly SegmentMetadata[];
  readonly qualifierAttributes: readonly Readonly<Record<string, string>>[];
  readonly qualifierValueAttributes: readonly Readonly<Record<string, string>>[];
  readonly rawChildren: readonly string[];
}

const FEATURE_KNOWN_ATTRIBUTES = new Set(["recentID", "name", "type", "directionality"]);
const SEGMENT_KNOWN_ATTRIBUTES = new Set(["range", "color", "type"]);

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" ? value : fallback;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

/** A map of the string-valued entries of an object; non-strings are dropped. */
function readStringRecord(source: unknown): Record<string, string> {
  const record: Record<string, string> = {};
  for (const [key, value] of Object.entries(asRecord(source) ?? {})) {
    if (typeof value === "string") {
      record[key] = value;
    }
  }
  return record;
}

function isBlockRole(value: unknown): value is BlockRef["role"] {
  return value === "dna" || value === "features" || value === "primers" || value === "raw";
}

function readBlockRef(entry: unknown): BlockRef | null {
  const record = asRecord(entry);
  if (record === null) {
    return null;
  }
  const role = record["role"];
  const type = record["type"];
  if (!isBlockRole(role) || typeof type !== "number" || !Number.isInteger(type)) {
    return null;
  }
  return {
    role,
    type,
    ...(typeof record["label"] === "string" ? { label: record["label"] } : {}),
    ...(typeof record["payloadBase64"] === "string"
      ? { payloadBase64: record["payloadBase64"] }
      : {}),
  };
}

function readBlockOrder(root: Record<string, unknown>): BlockRef[] {
  const raw = Array.isArray(root["blockOrder"]) ? root["blockOrder"] : [];
  const blockOrder: BlockRef[] = [];
  for (const entry of raw) {
    const reference = readBlockRef(entry);
    if (reference !== null) {
      blockOrder.push(reference);
    }
  }
  return blockOrder;
}

function readHybridizationParams(
  params: Record<string, unknown> | null,
): Record<string, string> | null {
  if (params === null) {
    return null;
  }
  const hybridizationParams: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      hybridizationParams[key] = String(value);
    }
  }
  return hybridizationParams;
}

function readSnapgeneMetadata(metadata: JsonObject): SnapgeneMetadata | null {
  const root = asRecord(metadata["snapgene"]);
  if (root === null || root["format"] !== "snapgene-dna") {
    return null;
  }
  return {
    format: "snapgene-dna",
    fileType: numberOr(root["fileType"], 1),
    exportVersion: numberOr(root["exportVersion"], 15),
    importVersion: numberOr(root["importVersion"], 19),
    blockOrder: readBlockOrder(root),
    featuresNextValidId: stringOrNull(root["featuresNextValidId"]),
    primersNextValidId: stringOrNull(root["primersNextValidId"]),
    hybridizationParams: readHybridizationParams(asRecord(root["hybridizationParams"])),
    unmappedPrimers: stringList(root["unmappedPrimers"]),
    unmappedFeatures: stringList(root["unmappedFeatures"]),
    notes: readNotesRecord(root["notes"]),
  };
}

/** The retained Notes record; absent or malformed means "no fingerprint". */
function readNotesRecord(source: unknown): SnapgeneNotesRecord | null {
  const record = asRecord(source);
  const fingerprint = record?.["fingerprint"];
  if (record === null || typeof fingerprint !== "string") {
    return null;
  }
  return {
    fingerprint,
    extras: stringList(record["extras"]),
    ...(typeof record["createdUtc"] === "string" ? { createdUtc: record["createdUtc"] } : {}),
    ...(typeof record["modifiedUtc"] === "string" ? { modifiedUtc: record["modifiedUtc"] } : {}),
  };
}

function readSegmentMetadata(entry: unknown): SegmentMetadata | null {
  const record = asRecord(entry);
  if (record === null) {
    return null;
  }
  return {
    color: stringOrNull(record["color"]),
    type: typeof record["type"] === "string" ? record["type"] : "standard",
    attributes: readStringRecord(record["attributes"]),
  };
}

function readSegmentMetadataList(value: unknown): SegmentMetadata[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const segments: SegmentMetadata[] = [];
  for (const entry of value) {
    const segment = readSegmentMetadata(entry);
    if (segment !== null) {
      segments.push(segment);
    }
  }
  return segments;
}

function readStringRecordList(value: unknown): Readonly<Record<string, string>>[] {
  return Array.isArray(value) ? value.map((entry) => readStringRecord(entry)) : [];
}

function readFeatureMetadata(feature: Feature): FeatureMetadata | null {
  const root = asRecord(feature.metadata["snapgene"]);
  if (root === null) {
    return null;
  }
  return {
    recentId: stringOrNull(root["recentId"]),
    directionality: stringOrNull(root["directionality"]),
    parsedColor: stringOrNull(root["parsedColor"]),
    attributes: readStringRecord(root["attributes"]),
    segments: readSegmentMetadataList(root["segments"]),
    qualifierAttributes: readStringRecordList(root["qualifierAttributes"]),
    qualifierValueAttributes: readStringRecordList(root["qualifierValueAttributes"]),
    rawChildren: stringList(root["rawChildren"]),
  };
}

function readPrimerBinding(primer: Primer): {
  location: string;
  boundStrand: string;
  attributes: Record<string, string>;
} | null {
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

function readPrimerAttributes(primer: Primer): Record<string, string> {
  const root = asRecord(primer.metadata["snapgene"]);
  const attributes: Record<string, string> = {};
  for (const [key, value] of Object.entries(asRecord(root?.["attributes"]) ?? {})) {
    if (typeof value === "string") {
      attributes[key] = value;
    }
  }
  return attributes;
}

function parseTlv(bytes: Uint8Array): { blocks: TlvBlock[]; diagnostics: Diagnostic[] } {
  const blocks: TlvBlock[] = [];
  const diagnostics: Diagnostic[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  while (offset < bytes.length) {
    if (offset + 5 > bytes.length) {
      diagnostics.push(
        diagnostic(
          "codec.dna.truncated-block",
          "$.blocks",
          `Truncated packet header at byte ${String(offset)}`,
        ),
      );
      break;
    }
    const type = bytes[offset] as number;
    const length = view.getUint32(offset + 1, false);
    const payloadStart = offset + 5;
    const payloadEnd = payloadStart + length;
    if (payloadEnd > bytes.length) {
      diagnostics.push(
        diagnostic(
          "codec.dna.truncated-block",
          "$.blocks",
          `Packet 0x${type.toString(16)} at byte ${String(offset)} declares ${String(length)} bytes past the end of the file`,
        ),
      );
      break;
    }
    blocks.push({ type, payload: bytes.subarray(payloadStart, payloadEnd), offset });
    if (blocks.length > FORMAT_LIMITS.maxBlocks) {
      diagnostics.push(
        diagnostic(
          "codec.dna.too-many-blocks",
          "$.blocks",
          `Packet count exceeds the ${String(FORMAT_LIMITS.maxBlocks)} block limit`,
        ),
      );
      break;
    }
    offset = payloadEnd;
  }
  return { blocks, diagnostics };
}

function readUint16(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function writeUint16(value: number): Uint8Array {
  const out = new Uint8Array(2);
  out[0] = (value >>> 8) & 0xff;
  out[1] = value & 0xff;
  return out;
}

function writeUint32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  out[0] = (value >>> 24) & 0xff;
  out[1] = (value >>> 16) & 0xff;
  out[2] = (value >>> 8) & 0xff;
  out[3] = value & 0xff;
  return out;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function tlv(type: number, payload: Uint8Array): Uint8Array {
  return concatBytes([new Uint8Array([type]), writeUint32(payload.length), payload]);
}

function parseRangeText(text: string): { start: number; end: number } | null {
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

function uniqueId(used: Set<string>, base: string, index: number): string {
  let candidate = base;
  if (used.has(candidate)) {
    candidate = `${base}:${String(index)}`;
  }
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${base}:${String(index)}:${String(suffix)}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

function decodeAscii(payload: Uint8Array): string {
  // The "ascii" TextDecoder label follows windows-1252 and accepts every byte;
  // SnapGene ASCII packets must be rejected when a byte is outside 7-bit ASCII.
  for (const byte of payload) {
    if (byte > 0x7f) {
      return "";
    }
  }
  return new TextDecoder("ascii").decode(payload);
}

function decodeUtf8(payload: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(payload);
  } catch {
    return null;
  }
}

interface ParsedFeatures {
  readonly features: readonly Feature[];
  readonly nextValidId: string | null;
  readonly unmapped: readonly string[];
  readonly diagnostics: readonly Diagnostic[];
}

const FEATURE_QUALIFIER_ATTRIBUTE_NAMES = new Set(["name"]);

/** Unknown attributes retained for re-emission. */
function unknownAttributes(
  attributes: Readonly<Record<string, string>>,
  known: ReadonlySet<string>,
): Record<string, string> {
  const unknown: Record<string, string> = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (!known.has(key)) {
      unknown[key] = value;
    }
  }
  return unknown;
}

function warnUnknownAttributes(
  unknown: Record<string, string>,
  path: string,
  diagnostics: Diagnostic[],
  code: string,
  kind: string,
): void {
  if (Object.keys(unknown).length === 0) {
    return;
  }
  diagnostics.push(
    warning(code, path, `Unknown ${kind} attributes retained: ${Object.keys(unknown).join(", ")}`),
  );
}

interface FeatureSegments {
  readonly physicalSegments: FeatureSegment[];
  readonly segmentMetadata: SegmentMetadata[];
}

/** Convert the `<Segment>` children into physical spans and their metadata. */
function convertFeatureSegments(
  element: XmlElement,
  moleculeLength: number,
  topology: Topology,
  featurePath: string,
  diagnostics: Diagnostic[],
): FeatureSegments {
  const physicalSegments: FeatureSegment[] = [];
  const segmentMetadata: SegmentMetadata[] = [];
  for (const segment of childElements(element, "Segment")) {
    const segmentType = segment.attributes["type"] ?? "standard";
    if (segmentType === "gap") {
      diagnostics.push(
        warning(
          "codec.dna.gap-segment",
          featurePath,
          "Gap segment has no core coordinate; it is retained in feature metadata and not rendered as a span",
        ),
      );
      continue;
    }
    const rangeText = segment.attributes["range"];
    const range = rangeText === undefined ? null : parseRangeText(rangeText);
    if (range === null) {
      diagnostics.push(
        diagnostic(
          "codec.dna.segment-range-invalid",
          featurePath,
          `Segment range ${JSON.stringify(rangeText)} is not a 1-based inclusive a-b range`,
        ),
      );
      continue;
    }
    const converted = fromInclusiveRange(
      range.start,
      range.end,
      moleculeLength,
      topology,
      featurePath,
      "codec.dna",
    );
    diagnostics.push(...converted.diagnostics);
    if (converted.segments.length === 0) {
      continue;
    }
    const segmentAttributes = unknownAttributes(segment.attributes, SEGMENT_KNOWN_ATTRIBUTES);
    warnUnknownAttributes(
      segmentAttributes,
      featurePath,
      diagnostics,
      "codec.dna.segment-attribute-unknown",
      "Segment",
    );
    for (const convertedSegment of converted.segments) {
      physicalSegments.push(convertedSegment);
      segmentMetadata.push({
        color: segment.attributes["color"] ?? null,
        type: segmentType,
        attributes: segmentAttributes,
      });
    }
  }
  return { physicalSegments, segmentMetadata };
}

interface FeatureChildren {
  readonly qualifiers: Qualifier[];
  readonly qualifierAttributes: Readonly<Record<string, string>>[];
  readonly qualifierValueAttributes: Readonly<Record<string, string>>[];
  readonly rawChildren: string[];
}

/** The value text of a `<V>` element, preferring its typed attributes. */
function qualifierValueText(value: XmlElement): string {
  return (
    value.attributes["text"] ?? value.attributes["predef"] ?? value.attributes["int"] ?? value.text
  );
}

/** Read the `<Q>` qualifiers and any unknown children retained verbatim. */
function readFeatureChildren(
  element: XmlElement,
  featurePath: string,
  diagnostics: Diagnostic[],
): FeatureChildren {
  const qualifiers: Qualifier[] = [];
  const qualifierAttributes: Record<string, string>[] = [];
  const qualifierValueAttributes: Record<string, string>[] = [];
  const rawChildren: string[] = [];
  for (const child of element.children) {
    if (child.name === "Segment") {
      continue;
    }
    if (child.name === "Q") {
      const key = child.attributes["name"];
      if (key === undefined || key.length === 0) {
        diagnostics.push(
          warning(
            "codec.dna.qualifier-name-missing",
            featurePath,
            "Qualifier without a name was skipped",
          ),
        );
        continue;
      }
      const extraAttributes = unknownAttributes(
        child.attributes,
        FEATURE_QUALIFIER_ATTRIBUTE_NAMES,
      );
      const values = childElements(child, "V");
      if (values.length === 0) {
        qualifiers.push({ key, value: "" });
        qualifierAttributes.push(extraAttributes);
        qualifierValueAttributes.push({});
        continue;
      }
      for (const value of values) {
        qualifiers.push({ key, value: qualifierValueText(value) });
        qualifierAttributes.push(extraAttributes);
        qualifierValueAttributes.push({ ...value.attributes });
      }
      continue;
    }
    rawChildren.push(serializeElement(child));
    diagnostics.push(
      warning(
        "codec.dna.unknown-feature-element",
        featurePath,
        `Unknown feature element <${child.name}> retained verbatim for re-emission`,
      ),
    );
  }
  return { qualifiers, qualifierAttributes, qualifierValueAttributes, rawChildren };
}

function readFeatureDirectionality(
  element: XmlElement,
  featurePath: string,
  diagnostics: Diagnostic[],
): { readonly strand: Strand; readonly directionality: string | null } {
  // A missing directionality is a valid non-directional feature; do not
  // collapse it to "1" or the writer will invent a forward arrow.
  const directionality = element.attributes["directionality"] ?? null;
  if (directionality !== null && directionality !== "1" && directionality !== "2") {
    diagnostics.push(
      warning(
        "codec.dna.directionality-unsupported",
        featurePath,
        `Directionality ${JSON.stringify(directionality)} has no core strand; imported as forward and retained in metadata`,
      ),
    );
  }
  return {
    strand: directionality === "2" ? "reverse" : "forward",
    directionality,
  };
}

function orderForStrand<T>(items: readonly T[], reverse: boolean): T[] {
  return reverse ? [...items].reverse() : [...items];
}

/** The feature color: the first segment color, warned when segments disagree. */
function featureColor(
  orderedMetadata: readonly SegmentMetadata[],
  featurePath: string,
  diagnostics: Diagnostic[],
): string | null {
  const colors = orderedMetadata
    .map((entry) => entry.color)
    .filter((color): color is string => color !== null);
  if (colors.length === 0) {
    return null;
  }
  if (new Set(colors).size > 1) {
    diagnostics.push(
      warning(
        "codec.dna.per-segment-colors",
        featurePath,
        "Segments use different colors; the first is the feature color and every segment color is retained",
      ),
    );
  }
  return colors[0] ?? null;
}

function featureRecordId(
  recentId: string | null,
  featureIndex: number,
  usedIds: Set<string>,
  featurePath: string,
  diagnostics: Diagnostic[],
): string {
  const idBase =
    recentId === null
      ? `snapgene:feature:index:${String(featureIndex)}`
      : `snapgene:feature:${recentId}`;
  const id = uniqueId(usedIds, idBase, featureIndex);
  if (id !== idBase) {
    diagnostics.push(
      warning(
        "codec.dna.duplicate-feature-id",
        featurePath,
        `Duplicate recentID ${JSON.stringify(recentId)}; assigned ${JSON.stringify(id)}`,
      ),
    );
  }
  return id;
}

/** Build one `<Feature>` element, or null when it has no representable span. */
function parseFeatureElement(
  element: XmlElement,
  featureIndex: number,
  moleculeLength: number,
  topology: Topology,
  usedIds: Set<string>,
  path: string,
  diagnostics: Diagnostic[],
): Feature | null {
  const featurePath = `${path}.Feature[${String(featureIndex)}]`;
  const idIndex = featureIndex + 1;
  const recentId = element.attributes["recentID"] ?? null;
  const type = element.attributes["type"] || "misc_feature";
  const name = element.attributes["name"] ?? "";
  const { strand, directionality } = readFeatureDirectionality(element, featurePath, diagnostics);
  const unknown = unknownAttributes(element.attributes, FEATURE_KNOWN_ATTRIBUTES);
  warnUnknownAttributes(
    unknown,
    featurePath,
    diagnostics,
    "codec.dna.feature-attribute-unknown",
    "Feature",
  );
  const { physicalSegments, segmentMetadata } = convertFeatureSegments(
    element,
    moleculeLength,
    topology,
    featurePath,
    diagnostics,
  );
  const { qualifiers, qualifierAttributes, qualifierValueAttributes, rawChildren } =
    readFeatureChildren(element, featurePath, diagnostics);
  if (physicalSegments.length === 0) {
    diagnostics.push(
      warning(
        "codec.dna.unrepresentable-feature",
        featurePath,
        "Feature has no representable segment and is retained as raw XML",
      ),
    );
    return null;
  }
  // Segments are stored in biological 5'->3' order. A reverse-strand feature's
  // file list is the reverse of that order, for an origin wrap too: the wrap
  // part order is what distinguishes the two molecules a `complement(join(..))`
  // can denote, so it is reversed rather than canonicalised.
  const reverse = strand === "reverse";
  const orderedSegments = orderForStrand(physicalSegments, reverse);
  const orderedMetadata = orderForStrand(segmentMetadata, reverse);
  const classified = classifyLocation(orderedSegments, topology, moleculeLength, featurePath);
  diagnostics.push(...classified.diagnostics);
  if (classified.location === null) {
    return null;
  }
  const color = featureColor(orderedMetadata, featurePath, diagnostics);
  const id = featureRecordId(recentId, idIndex, usedIds, featurePath, diagnostics);
  return {
    id,
    name,
    type,
    strand,
    location: classified.location,
    color,
    qualifiers,
    originNodeId: null,
    metadata: {
      snapgene: {
        recentId,
        directionality,
        parsedColor: color,
        attributes: unknown,
        segments: orderedMetadata,
        qualifierAttributes,
        qualifierValueAttributes,
        rawChildren,
      },
    } as unknown as JsonObject,
  };
}

function parseFeaturesXml(
  xml: string,
  moleculeLength: number,
  topology: Topology,
  usedIds: Set<string>,
  path: string,
): ParsedFeatures {
  const diagnostics: Diagnostic[] = [];
  const parsed = parseXml(xml, path);
  const root = parsed.root;
  if (root === null) {
    return { features: [], nextValidId: null, unmapped: [], diagnostics: parsed.diagnostics };
  }
  if (root.name !== "Features") {
    return {
      features: [],
      nextValidId: null,
      unmapped: [],
      diagnostics: [
        diagnostic(
          "codec.dna.features-root-invalid",
          path,
          `Expected a Features root, found ${root.name}`,
        ),
      ],
    };
  }
  const features: Feature[] = [];
  const unmapped: string[] = [];
  let featureIndex = 0;
  for (const element of childElements(root, "Feature")) {
    const feature = parseFeatureElement(
      element,
      featureIndex,
      moleculeLength,
      topology,
      usedIds,
      path,
      diagnostics,
    );
    featureIndex += 1;
    if (feature !== null) {
      features.push(feature);
    } else {
      unmapped.push(serializeElement(element));
    }
  }
  return {
    features,
    nextValidId: root.attributes["nextValidID"] ?? null,
    unmapped,
    diagnostics,
  };
}

function derivePrimerSequence(
  location: string,
  boundStrand: string,
  residues: string,
  topology: Topology,
  path: string,
): { sequence: string | null; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const range = parseRangeText(location);
  if (range === null) {
    return {
      sequence: null,
      diagnostics: [
        diagnostic(
          "codec.dna.primer-location-invalid",
          path,
          `BindingSite location ${JSON.stringify(location)} is not a-b`,
        ),
      ],
    };
  }
  const converted = fromPrimerBindingRange(range.start, range.end, residues.length, topology, path);
  diagnostics.push(...converted.diagnostics);
  if (converted.segments.length === 0) {
    return { sequence: null, diagnostics };
  }
  let genomic = "";
  for (const segment of converted.segments) {
    genomic += residues.slice(segment.start, segment.end);
  }
  if (genomic.length === 0) {
    diagnostics.push(
      diagnostic("codec.dna.primer-sequence-empty", path, "Binding site covers no residues"),
    );
    return { sequence: null, diagnostics };
  }
  const sequence = boundStrand === "1" ? reverseComplement(genomic) : genomic;
  if (!/^[ACGTURYSWKMBDHVN]+$/u.test(sequence)) {
    diagnostics.push(
      diagnostic(
        "codec.dna.primer-sequence-non-iupac",
        path,
        "Derived primer sequence is not uppercase IUPAC DNA",
      ),
    );
    return { sequence: null, diagnostics };
  }
  return { sequence, diagnostics };
}

interface ParsedPrimers {
  readonly primers: readonly Primer[];
  readonly nextValidId: string | null;
  readonly hybridizationParams: Readonly<Record<string, string>> | null;
  readonly unmapped: readonly string[];
  readonly diagnostics: readonly Diagnostic[];
}

const PRIMER_KNOWN_ATTRIBUTES = new Set(["name", "recentID"]);
const BINDING_SITE_KNOWN_ATTRIBUTES = new Set(["location", "boundStrand"]);

/** The stored `sequence` attribute, validated against the core DNA alphabet. */
function storedPrimerSequence(
  element: XmlElement,
  primerPath: string,
  diagnostics: Diagnostic[],
): string | null {
  const stored = element.attributes["sequence"] ?? null;
  if (stored === null) {
    return null;
  }
  const upper = stored.toUpperCase();
  if (upper !== stored) {
    diagnostics.push(
      warning(
        "codec.dna.primer-sequence-normalized",
        primerPath,
        "Lowercase primer sequence was uppercased for the core DNA alphabet",
      ),
    );
  }
  if (/^[ACGTURYSWKMBDHVN]+$/u.test(upper)) {
    return upper;
  }
  diagnostics.push(
    warning(
      "codec.dna.primer-sequence-invalid",
      primerPath,
      "Stored primer sequence is not uppercase IUPAC DNA; the binding site will be used instead",
    ),
  );
  return null;
}

/** Derive the primer sequence from its site, warning when that is impossible. */
function derivedPrimerSequence(
  location: string,
  boundStrand: string,
  residues: string,
  topology: Topology,
  primerPath: string,
  diagnostics: Diagnostic[],
): string | null {
  const derived = derivePrimerSequence(location, boundStrand, residues, topology, primerPath);
  diagnostics.push(...derived.diagnostics);
  if (derived.sequence === null) {
    diagnostics.push(
      warning(
        "codec.dna.primer-sequence-unprovable",
        primerPath,
        "Primer has no stored sequence and it cannot be derived from its binding site; retained as raw XML",
      ),
    );
    return null;
  }
  diagnostics.push(
    warning(
      "codec.dna.primer-sequence-derived",
      primerPath,
      "Primer has no stored sequence; the sequence was derived from its binding site",
    ),
  );
  return derived.sequence;
}

interface ResolvedPrimerSite {
  readonly binding: ReturnType<typeof readPrimerBinding>;
  readonly location: string;
  readonly boundStrand: string;
  /** True when the stored site still matches the primer sequence. */
  readonly storedSiteValid: boolean;
}

/** The stored binding site, or null when it is absent or no longer matches. */
function storedPrimerSite(primer: Primer, document: MoleculeDocument): ResolvedPrimerSite | null {
  const binding = readPrimerBinding(primer);
  const location = binding?.location ?? null;
  if (binding === null || location === null) {
    return null;
  }
  const boundStrand = binding.boundStrand;
  return bindingSiteMatchesPrimer(
    location,
    boundStrand,
    primer,
    document.residues,
    document.topology,
  )
    ? { binding, location, boundStrand, storedSiteValid: true }
    : null;
}

/** The stored binding site when it is still authoritative, else a re-derived one. */
function resolvePrimerSite(
  primer: Primer,
  document: MoleculeDocument,
  primerPath: string,
  diagnostics: Diagnostic[],
): ResolvedPrimerSite | null {
  const stored = storedPrimerSite(primer, document);
  if (stored !== null) {
    return stored;
  }
  const found = findBindingSite(primer, document.residues, document.topology);
  if (found.match === null) {
    diagnostics.push(
      warning(
        "codec.dna.primer-not-locatable",
        primerPath,
        found.ambiguous
          ? `Primer ${JSON.stringify(primer.name)} matches multiple sites and has no authoritative binding site; it was not written to the 0x05 packet`
          : `Primer ${JSON.stringify(primer.name)} does not occur in the sequence and was not written to the 0x05 packet`,
      ),
    );
    return null;
  }
  const binding = readPrimerBinding(primer);
  if (binding !== null) {
    diagnostics.push(
      warning(
        "codec.dna.primer-binding-recomputed",
        primerPath,
        `Primer ${JSON.stringify(primer.name)} no longer matches its stored binding site; the site was re-derived and stale site attributes were dropped`,
      ),
    );
  }
  return {
    binding,
    location: found.match.location,
    boundStrand: found.match.boundStrand,
    storedSiteValid: false,
  };
}

function primerRecordId(recentId: string | null, index: number, usedIds: Set<string>): string {
  const idBase =
    recentId === null ? `snapgene:primer:index:${String(index)}` : `snapgene:primer:${recentId}`;
  return uniqueId(usedIds, idBase, index);
}

function storedBindingSiteCount(primer: Primer): number {
  const root = asRecord(primer.metadata["snapgene"]);
  return Array.isArray(root?.["bindingSites"]) ? root["bindingSites"].length : 0;
}

/** True when the stored raw element still matches every core primer field. */
function primerRawUnchanged(raw: PrimerRawMetadata, primer: Primer): boolean {
  return (
    raw.rawXml !== null &&
    raw.parsedName === primer.name &&
    raw.parsedSequence === primer.sequence &&
    (raw.parsedNotes ?? "") === primer.notes
  );
}

function primerAttributesXml(primer: Primer): string[] {
  const attributes = readPrimerAttributes(primer);
  const recentIdMatch = /^snapgene:primer:(\d+)(?::|$)/u.exec(primer.id);
  const recentId =
    typeof attributes["recentID"] === "string" ? attributes["recentID"] : recentIdMatch?.[1];
  delete attributes["recentID"];
  delete attributes["sequence"];
  delete attributes["description"];
  const primerAttributes: string[] = [];
  if (recentId !== undefined) {
    primerAttributes.push(`recentID="${escapeAttribute(recentId)}"`);
  }
  primerAttributes.push(`name="${escapeAttribute(primer.name)}"`);
  primerAttributes.push(`sequence="${escapeAttribute(primer.sequence)}"`);
  if (primer.notes !== "") {
    primerAttributes.push(`description="${escapeAttribute(primer.notes)}"`);
  }
  for (const [key, value] of Object.entries(attributes)) {
    primerAttributes.push(`${key}="${escapeAttribute(value)}"`);
  }
  return primerAttributes;
}

function bindingSiteAttributesXml(site: ResolvedPrimerSite, document: MoleculeDocument): string[] {
  const siteAttributes: string[] = [
    `location="${escapeAttribute(site.location)}"`,
    `boundStrand="${escapeAttribute(site.boundStrand)}"`,
  ];
  const storedSite = site.storedSiteValid && site.binding !== null ? site.binding.attributes : {};
  for (const [key, value] of Object.entries(storedSite)) {
    siteAttributes.push(`${key}="${escapeAttribute(value)}"`);
  }
  if (!site.storedSiteValid) {
    const siteSequence = bindingSiteSequence(
      site.location,
      site.boundStrand,
      document.residues,
      document.topology,
    );
    if (siteSequence !== null) {
      siteAttributes.push(`annealedBases="${escapeAttribute(siteSequence)}"`);
    }
  }
  return siteAttributes;
}

/** An attribute value, or a fallback when the element (or attribute) is absent. */
function attributeOr(element: XmlElement | undefined, key: string, fallback: string): string {
  const value = element === undefined ? undefined : element.attributes[key];
  return value ?? fallback;
}

/** The primer sequence from its stored attribute or, failing that, its site. */
function resolvePrimerSequence(
  element: XmlElement,
  sites: readonly XmlElement[],
  residues: string,
  topology: Topology,
  primerPath: string,
  diagnostics: Diagnostic[],
): string | null {
  const stored = storedPrimerSequence(element, primerPath, diagnostics);
  if (stored !== null) {
    return stored;
  }
  if (sites.length === 0) {
    diagnostics.push(
      warning(
        "codec.dna.primer-sequence-unprovable",
        primerPath,
        "Primer has no BindingSite and no stored sequence; retained as raw XML",
      ),
    );
    return null;
  }
  const site = sites[0];
  return derivedPrimerSequence(
    attributeOr(site, "location", ""),
    attributeOr(site, "boundStrand", "0"),
    residues,
    topology,
    primerPath,
    diagnostics,
  );
}

type StoredBindingMetadata = {
  readonly location: string;
  readonly boundStrand: string;
  readonly attributes: Record<string, string>;
};

function storedBindingMetadata(
  site: XmlElement | undefined,
  location: string,
  boundStrand: string,
  siteAttributes: Record<string, string>,
): StoredBindingMetadata | null {
  if (site === undefined) {
    return null;
  }
  return { location, boundStrand, attributes: siteAttributes };
}

/** One `<Primer>` element, or null when the primer cannot be located. */
function parsePrimerElement(
  element: XmlElement,
  index: number,
  residues: string,
  topology: Topology,
  usedIds: Set<string>,
  path: string,
  diagnostics: Diagnostic[],
): Primer | null {
  const primerPath = `${path}.Primer[${String(index)}]`;
  const name = attributeOr(element, "name", "");
  const recentId = element.attributes["recentID"] ?? null;
  const rawXml = serializeElement(element);
  const sites = childElements(element, "BindingSite");
  const sequence = resolvePrimerSequence(
    element,
    sites,
    residues,
    topology,
    primerPath,
    diagnostics,
  );
  if (sequence === null) {
    return null;
  }
  if (sites.length > 1) {
    diagnostics.push(
      warning(
        "codec.dna.multiple-binding-sites",
        primerPath,
        "Primer has multiple BindingSites; every site is retained and re-emitted verbatim",
      ),
    );
  }
  const site = sites[0];
  const location = attributeOr(site, "location", "");
  const boundStrand = attributeOr(site, "boundStrand", "0");
  if (site === undefined) {
    diagnostics.push(
      warning(
        "codec.dna.primer-binding-missing",
        primerPath,
        "Primer has a stored sequence but no BindingSite; sequence is retained without binding metadata",
      ),
    );
  }
  const unknown = unknownAttributes(element.attributes, PRIMER_KNOWN_ATTRIBUTES);
  const siteAttributes =
    site === undefined ? {} : unknownAttributes(site.attributes, BINDING_SITE_KNOWN_ATTRIBUTES);
  // `description` is the only primer free-text field observed in real
  // SnapGene files; it maps to core `notes` and stays in `attributes` as well
  // so an untouched element is re-emitted from `rawXml` with its original
  // attribute order. SnapGene's primer packet as observed carries no
  // phosphorylation field, so `phosphorylated5Prime` is project-only and is
  // not claimed to survive `.dna`.
  const notes = attributeOr(element, "description", "");
  const id = primerRecordId(recentId, index + 1, usedIds);
  return {
    id,
    name,
    sequence,
    notes,
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata: {
      snapgene: {
        recentId,
        parsedName: name,
        parsedSequence: sequence,
        parsedNotes: notes,
        rawXml,
        attributes: unknown,
        bindingSite: storedBindingMetadata(site, location, boundStrand, siteAttributes),
        bindingSites: sites.map((entry) => serializeElement(entry)),
      },
    },
  };
}

function parsePrimersXml(
  xml: string,
  residues: string,
  topology: Topology,
  usedIds: Set<string>,
  path: string,
): ParsedPrimers {
  const diagnostics: Diagnostic[] = [];
  const parsed = parseXml(xml, path);
  const root = parsed.root;
  if (root === null) {
    return {
      primers: [],
      nextValidId: null,
      hybridizationParams: null,
      unmapped: [],
      diagnostics: parsed.diagnostics,
    };
  }
  if (root.name !== "Primers") {
    return {
      primers: [],
      nextValidId: null,
      hybridizationParams: null,
      unmapped: [],
      diagnostics: [
        diagnostic(
          "codec.dna.primers-root-invalid",
          path,
          `Expected a Primers root, found ${root.name}`,
        ),
      ],
    };
  }
  const paramsElement = childElements(root, "HybridizationParams")[0];
  const hybridizationParams = paramsElement === undefined ? {} : { ...paramsElement.attributes };
  const primers: Primer[] = [];
  const unmapped: string[] = [];
  let index = 0;
  for (const element of childElements(root, "Primer")) {
    const primer = parsePrimerElement(
      element,
      index,
      residues,
      topology,
      usedIds,
      path,
      diagnostics,
    );
    index += 1;
    if (primer !== null) {
      primers.push(primer);
    } else {
      unmapped.push(serializeElement(element));
    }
  }
  return {
    primers,
    nextValidId: root.attributes["nextValidID"] ?? null,
    hybridizationParams: paramsElement === undefined ? null : hybridizationParams,
    unmapped,
    diagnostics,
  };
}

/** File-level refusals that do not need the packet structure. */
function snapgenePreflight(bytes: Uint8Array): Diagnostic[] | null {
  if (bytes.length === 0) {
    return [diagnostic("codec.dna.empty-file", "$", "File is empty")];
  }
  const sqliteMagic = "SQLite format 3\u0000";
  if (
    bytes.length >= sqliteMagic.length &&
    decodeAscii(bytes.subarray(0, sqliteMagic.length)) === sqliteMagic
  ) {
    return [
      diagnostic(
        "codec.project.unsupported",
        "$",
        "This is a SlapGene project (.sdna) container, not a SnapGene .dna file; project import belongs to R3b",
      ),
    ];
  }
  if (bytes.length > FORMAT_LIMITS.maxFileBytes) {
    return [
      diagnostic(
        "codec.dna.too-large",
        "$",
        `File is ${String(bytes.length)} bytes; the limit is ${String(FORMAT_LIMITS.maxFileBytes)}`,
      ),
    ];
  }
  return null;
}

interface CookieHeader {
  readonly fileType: number;
  readonly exportVersion: number;
  readonly importVersion: number;
}

function readCookie(cookie: TlvBlock | undefined): CodecResult<CookieHeader> {
  if (cookie === undefined || cookie.type !== COOKIE_PACKET) {
    return fail([
      diagnostic(
        "codec.dna.missing-cookie",
        "$.blocks[0]",
        "A SnapGene file must start with a 0x09 cookie packet",
      ),
    ]);
  }
  if (cookie.payload.length < 14) {
    return fail([
      diagnostic(
        "codec.dna.bad-cookie",
        "$.blocks[0]",
        "Cookie packet is shorter than the 14-byte SnapGene header",
      ),
    ]);
  }
  const cookieText = decodeAscii(cookie.payload.subarray(0, 8));
  if (cookieText !== "SnapGene") {
    return fail([
      diagnostic(
        "codec.dna.bad-cookie",
        "$.blocks[0]",
        `Cookie magic is ${JSON.stringify(cookieText)}, expected "SnapGene"`,
      ),
    ]);
  }
  const fileType = readUint16(cookie.payload, 8);
  if (fileType !== 1) {
    return fail([
      diagnostic(
        "codec.dna.file-type-unsupported",
        "$.blocks[0].fileType",
        `SnapGene file type ${String(fileType)} is not DNA; this slice accepts DNA only`,
      ),
    ]);
  }
  return succeed({
    fileType,
    exportVersion: readUint16(cookie.payload, 10),
    importVersion: readUint16(cookie.payload, 12),
  });
}

interface PacketState {
  dnaPayload: Uint8Array | null;
  featuresXml: string | null;
  primersXml: string | null;
  blockOrder: BlockRef[];
}

function addDnaPacket(block: TlvBlock, state: PacketState): Diagnostic[] | null {
  if (state.dnaPayload !== null) {
    return [
      diagnostic(
        "codec.dna.multiple-dna-packets",
        "$.blocks",
        "A .dna file must contain exactly one DNA packet",
      ),
    ];
  }
  state.dnaPayload = block.payload;
  state.blockOrder.push({ role: "dna", type: DNA_PACKET });
  return null;
}

function addFeaturesPacket(block: TlvBlock, state: PacketState): Diagnostic[] | null {
  if (state.featuresXml !== null) {
    return [
      diagnostic(
        "codec.dna.multiple-feature-packets",
        "$.blocks",
        "Multiple 0x0A feature packets are not supported",
      ),
    ];
  }
  const featuresXml = decodeUtf8(block.payload);
  if (featuresXml === null) {
    return [
      diagnostic(
        "codec.dna.features-xml-invalid",
        `$.blocks@${String(block.offset)}`,
        "Feature packet is not valid UTF-8",
      ),
    ];
  }
  state.featuresXml = featuresXml;
  state.blockOrder.push({ role: "features", type: FEATURES_PACKET });
  return null;
}

function addPrimersPacket(block: TlvBlock, state: PacketState): Diagnostic[] | null {
  if (state.primersXml !== null) {
    return [
      diagnostic(
        "codec.dna.multiple-primer-packets",
        "$.blocks",
        "Multiple 0x05 primer packets are not supported",
      ),
    ];
  }
  const primersXml = decodeUtf8(block.payload);
  if (primersXml === null) {
    return [
      diagnostic(
        "codec.dna.primers-xml-invalid",
        `$.blocks@${String(block.offset)}`,
        "Primer packet is not valid UTF-8",
      ),
    ];
  }
  state.primersXml = primersXml;
  state.blockOrder.push({ role: "primers", type: PRIMERS_PACKET });
  return null;
}

function addRawPacket(block: TlvBlock, state: PacketState): Diagnostic[] | null {
  if (block.payload.length > FORMAT_LIMITS.maxRawBlockBytes) {
    return [
      diagnostic(
        "codec.dna.raw-block-too-large",
        `$.blocks@${String(block.offset)}`,
        `Opaque packet 0x${block.type.toString(16)} is ${String(block.payload.length)} bytes; the preserved raw-block limit is ${String(FORMAT_LIMITS.maxRawBlockBytes)}`,
      ),
    ];
  }
  state.blockOrder.push({
    role: "raw",
    type: block.type,
    label: packetLabel(block.type),
    payloadBase64: bytesToBase64(block.payload),
  });
  return null;
}

/** Route one packet to its slot, preserving the file's block order. */
function addPacket(block: TlvBlock, state: PacketState): Diagnostic[] | null {
  if (block.type === COOKIE_PACKET) {
    return null;
  }
  if (block.type === COMPRESSED_DNA_PACKET) {
    return [
      diagnostic(
        "codec.dna.compressed-dna-unsupported",
        `$.blocks@${String(block.offset)}`,
        "Compressed DNA packet 0x01 is not supported; refusing to guess at the sequence",
      ),
    ];
  }
  if (block.type === DNA_PACKET) {
    return addDnaPacket(block, state);
  }
  if (block.type === FEATURES_PACKET) {
    return addFeaturesPacket(block, state);
  }
  if (block.type === PRIMERS_PACKET) {
    return addPrimersPacket(block, state);
  }
  return addRawPacket(block, state);
}

interface CollectedPackets {
  readonly dnaPayload: Uint8Array;
  readonly featuresXml: string | null;
  readonly primersXml: string | null;
  readonly blockOrder: readonly BlockRef[];
}

function collectPackets(blocks: readonly TlvBlock[]): CodecResult<CollectedPackets> {
  const state: PacketState = {
    dnaPayload: null,
    featuresXml: null,
    primersXml: null,
    blockOrder: [],
  };
  for (const block of blocks) {
    const issues = addPacket(block, state);
    if (issues !== null) {
      return fail(issues);
    }
  }
  if (state.dnaPayload === null) {
    return fail([
      diagnostic("codec.dna.missing-dna-packet", "$.blocks", "No 0x00 DNA packet was found"),
    ]);
  }
  return succeed({
    dnaPayload: state.dnaPayload,
    featuresXml: state.featuresXml,
    primersXml: state.primersXml,
    blockOrder: state.blockOrder,
  });
}

interface DnaSequence {
  readonly flags: number;
  readonly topology: Topology;
  readonly strandedness: "single" | "double";
  readonly rawResidues: string;
  readonly residues: string;
}

/** Decode the DNA packet's flags byte and ASCII residues. */
function dnaSequence(payload: Uint8Array): CodecResult<DnaSequence> {
  if (payload.length < 1) {
    return fail([
      diagnostic("codec.dna.empty-dna-packet", "$.blocks", "DNA packet has no flags byte"),
    ]);
  }
  const flags = payload[0] as number;
  const rawResidues = decodeAscii(payload.subarray(1));
  if (rawResidues === "" && payload.length > 1) {
    return fail([
      diagnostic(
        "codec.dna.residues-non-ascii",
        "$.residues",
        "DNA packet contains a byte outside 7-bit ASCII",
      ),
    ]);
  }
  const residues = rawResidues.toUpperCase();
  if (residues.length > FORMAT_LIMITS.maxResidues) {
    return fail([
      diagnostic(
        "codec.dna.residues-too-long",
        "$.residues",
        `Sequence has ${String(residues.length)} residues; the limit is ${String(FORMAT_LIMITS.maxResidues)}`,
      ),
    ]);
  }
  return succeed({
    flags,
    topology: (flags & 0x01) !== 0 ? "circular" : "linear",
    strandedness: (flags & 0x02) !== 0 ? "double" : "single",
    rawResidues,
    residues,
  });
}

interface ParsedAnnotations {
  readonly features: ParsedFeatures;
  readonly primers: ParsedPrimers;
}

function parseAnnotationPackets(
  state: CollectedPackets,
  residues: string,
  topology: Topology,
): ParsedAnnotations {
  const features =
    state.featuresXml === null
      ? { features: [], nextValidId: null, unmapped: [], diagnostics: [] }
      : parseFeaturesXml(
          state.featuresXml,
          residues.length,
          topology,
          new Set<string>(),
          "$.features",
        );
  const primers =
    state.primersXml === null
      ? { primers: [], nextValidId: null, hybridizationParams: null, unmapped: [], diagnostics: [] }
      : parsePrimersXml(state.primersXml, residues, topology, new Set<string>(), "$.primers");
  return { features, primers };
}

const NOTES_PATH = "$.blocks.notes";

/**
 * Read the first `0x06` packet into core properties. A missing block yields
 * nothing; an unreadable one is a warning, never a failed import.
 */
function readNotesBlock(
  blockOrder: readonly BlockRef[],
  diagnostics: Diagnostic[],
): ParsedSnapgeneNotes | null {
  const entry = blockOrder.find((candidate) => candidate.type === NOTES_PACKET);
  if (entry === undefined || entry.payloadBase64 === undefined) {
    return null;
  }
  const parsed = parseSnapgeneNotes(decodeUtf8(base64ToBytes(entry.payloadBase64)), NOTES_PATH);
  diagnostics.push(...parsed.diagnostics);
  return parsed.parsed;
}

function isRetainedHistoryPacket(type: number): boolean {
  return type === HISTORY_TREE_PACKET || type === HISTORY_NODE_PACKET;
}

function retainedHistoryPacketCount(blockOrder: readonly BlockRef[]): number {
  return blockOrder.filter((entry) => entry.role === "raw" && isRetainedHistoryPacket(entry.type))
    .length;
}

function appendHistoryNotImportedDiagnostic(
  blockOrder: readonly BlockRef[],
  diagnostics: Diagnostic[],
): void {
  const historyPacketCount = retainedHistoryPacketCount(blockOrder);
  if (historyPacketCount > 0) {
    diagnostics.push(
      warning(
        "codec.dna.history-not-imported",
        "$.history",
        `The file contains ${String(historyPacketCount)} SnapGene History packet${historyPacketCount === 1 ? "" : "s"}; the flat .dna load path retains them as opaque metadata but does not import a History graph`,
      ),
    );
  }
}

/**
 * True when raw `.dna` bytes carry a retained History packet: the `0x07`
 * native History tree or a `0x0B` History node/legacy packet. The cookie and
 * packet headers are checked directly, independently of full document parsing,
 * so an existing target whose other packets the parser rejects (for example
 * compressed `0x01` DNA) still cannot be overwritten without noticing History.
 */
export function snapgeneBytesContainHistoryPackets(bytes: Uint8Array): boolean {
  if (snapgenePreflight(bytes) !== null) return false;
  const parsed = parseTlv(bytes);
  const cookie = readCookie(parsed.blocks[0]);
  if (!cookie.ok) return false;
  return parsed.blocks.some((block) => isRetainedHistoryPacket(block.type));
}

/** The document metadata a parsed file carries, including its Notes record. */
function parsedDocumentMetadata(
  cookie: CookieHeader,
  packets: CollectedPackets,
  features: ParsedFeatures,
  primers: ParsedPrimers,
  notes: ParsedSnapgeneNotes | null,
): JsonObject {
  const snapgene: Record<string, unknown> = {
    format: "snapgene-dna",
    fileType: cookie.fileType,
    exportVersion: cookie.exportVersion,
    importVersion: cookie.importVersion,
    blockOrder: packets.blockOrder,
    featuresNextValidId: features.nextValidId,
    primersNextValidId: primers.nextValidId,
    hybridizationParams: primers.hybridizationParams,
    unmappedPrimers: [...primers.unmapped],
    unmappedFeatures: [...features.unmapped],
  };
  if (notes !== null) {
    snapgene["notes"] = notes.record;
  }
  return {
    ...(notes === null ? {} : { properties: notes.properties }),
    snapgene,
  } as unknown as JsonObject;
}

export function parseSnapGeneDna(
  bytes: Uint8Array,
  options: SnapgeneParseOptions,
): CodecResult<MoleculeDocument> {
  const preflight = snapgenePreflight(bytes);
  if (preflight !== null) {
    return fail(preflight);
  }
  const parsed = parseTlv(bytes);
  if (parsed.diagnostics.length > 0) {
    return fail([...parsed.diagnostics]);
  }
  const cookie = readCookie(parsed.blocks[0]);
  if (!cookie.ok) {
    return cookie;
  }
  const packets = collectPackets(parsed.blocks);
  if (!packets.ok) {
    return packets;
  }
  const sequence = dnaSequence(packets.value.dnaPayload);
  if (!sequence.ok) {
    return sequence;
  }
  const { flags, topology, strandedness, rawResidues, residues } = sequence.value;
  const diagnostics: Diagnostic[] = [];
  if (residues !== rawResidues) {
    diagnostics.push(
      warning(
        "codec.dna.normalized-case",
        "$.residues",
        "Lowercase residues were uppercased for the core DNA alphabet",
      ),
    );
  }
  const { features, primers } = parseAnnotationPackets(packets.value, residues, topology);
  diagnostics.push(...features.diagnostics, ...primers.diagnostics);
  const notes = readNotesBlock(packets.value.blockOrder, diagnostics);
  appendHistoryNotImportedDiagnostic(packets.value.blockOrder, diagnostics);
  if (diagnostics.some((entry) => entry.severity === "error")) {
    return fail(diagnostics);
  }

  const metadata = parsedDocumentMetadata(cookie.value, packets.value, features, primers, notes);

  const document = {
    schemaVersion: 1,
    documentId: options.documentId,
    revision: options.revision,
    name: options.name ?? "Untitled",
    molecule: "dna",
    topology,
    strandedness,
    residues,
    features: features.features,
    primers: primers.primers,
    translations: [],
    editMarkers: [],
    methylation: {
      dam: (flags & 0x04) !== 0,
      dcm: (flags & 0x08) !== 0,
      ecoki: (flags & 0x10) !== 0,
    },
    metadata,
    provenance: [],
  };
  const validated = parseMoleculeDocument(document);
  if (!validated.ok) {
    return fail([...diagnostics, ...validated.diagnostics]);
  }
  return succeed(validated.value, diagnostics);
}

function packetLabel(type: number): string {
  const labels: Record<number, string> = {
    0x03: "enzyme-recognition-set",
    0x06: "notes",
    0x07: "unknown-07",
    0x08: "additional-sequence-properties",
    0x0b: "history-node",
    0x0d: "active-enzyme-set",
    0x0e: "custom-enzyme-sets",
    0x10: "aligned-sequences-container",
    0x11: "aligned-sequences",
    0x13: "uracil-positions",
    0x1c: "enzyme-visibilities",
  };
  return labels[type] ?? `unknown-${type.toString(16).padStart(2, "0")}`;
}

function escapeAttribute(value: string): string {
  return escapeXmlAttribute(value);
}

function nextValidIdFromFeatures(features: readonly Feature[]): number {
  let max = 0;
  for (const feature of features) {
    const metadata = readFeatureMetadata(feature);
    const raw = metadata?.recentId;
    if (raw !== null && raw !== undefined) {
      const parsed = Number(raw);
      if (Number.isSafeInteger(parsed) && parsed > max) {
        max = parsed;
      }
    }
  }
  return max + 1;
}

/** Running allocation for feature IDs that have no stored recentID. */
interface IdAllocation {
  next: number;
}

function initialFeatureAllocation(
  document: MoleculeDocument,
  metadata: SnapgeneMetadata | null,
): IdAllocation {
  const rawMetadataNext = Number(metadata?.featuresNextValidId);
  const assigned = Math.max(
    nextValidIdFromFeatures(document.features),
    Number.isSafeInteger(rawMetadataNext) && rawMetadataNext > 0 ? rawMetadataNext : 0,
  );
  return { next: assigned };
}

/** A feature's recentID and whether it should be emitted at all. */
function featureRecentId(
  feature: Feature,
  metadata: FeatureMetadata | null,
  allocation: IdAllocation,
): { readonly recentId: string | null; readonly emit: boolean } {
  const stored = metadata?.recentId ?? null;
  if (stored !== null) {
    return { recentId: stored, emit: true };
  }
  const match = /^snapgene:feature:(\d+)(?::|$)/u.exec(feature.id);
  if (match?.[1] !== undefined) {
    return { recentId: match[1], emit: true };
  }
  if (/^snapgene:feature:index:\d+$/u.test(feature.id)) {
    // The source feature had no recentID; omit it so the index-derived ID
    // survives parse -> write -> parse instead of being renumbered.
    return { recentId: null, emit: false };
  }
  const assigned = String(allocation.next);
  allocation.next += 1;
  return { recentId: assigned, emit: true };
}

/** The directionality attribute implied by the core strand and stored value. */
function featureDirectionality(feature: Feature, metadata: FeatureMetadata | null): string | null {
  if (feature.strand === "reverse") {
    return "2";
  }
  const raw = metadata?.directionality ?? null;
  if (raw === null) {
    return null;
  }
  if (raw === "2") {
    return "1";
  }
  // 0 (non-directional), 3 (bi-directional) and unknown values all map to the
  // forward core strand on import; keep the raw value on save.
  return raw;
}

function featureAttributesXml(
  feature: Feature,
  metadata: FeatureMetadata | null,
  recentId: string | null,
  emitRecentId: boolean,
  directionality: string | null,
): string[] {
  const attributes: string[] = [];
  if (emitRecentId && recentId !== null) {
    attributes.push(`recentID="${escapeAttribute(recentId)}"`);
  }
  attributes.push(
    `name="${escapeAttribute(feature.name)}"`,
    `type="${escapeAttribute(feature.type)}"`,
  );
  if (directionality !== null) {
    attributes.push(`directionality="${directionality}"`);
  }
  for (const [key, value] of Object.entries(metadata?.attributes ?? {})) {
    attributes.push(`${key}="${escapeAttribute(value)}"`);
  }
  return attributes;
}

function segmentColor(
  feature: Feature,
  stored: SegmentMetadata | undefined,
  parsedColor: string | null,
): string {
  return feature.color !== parsedColor && feature.color !== null
    ? feature.color
    : (stored?.color ?? feature.color ?? "#ff0000");
}

function storedSegmentType(stored: SegmentMetadata | undefined): string {
  return stored === undefined ? "standard" : stored.type;
}

function storedSegmentAttributes(
  stored: SegmentMetadata | undefined,
): Readonly<Record<string, string>> {
  return stored === undefined ? {} : stored.attributes;
}

function featureMetadataSegments(metadata: FeatureMetadata | null): readonly SegmentMetadata[] {
  return metadata === null ? [] : metadata.segments;
}

function featureParsedColor(metadata: FeatureMetadata | null): string | null {
  return metadata === null ? null : metadata.parsedColor;
}

function segmentsXml(feature: Feature, metadata: FeatureMetadata | null): string[] {
  // Metadata is stored in biological (transcription) order. A reverse-strand
  // feature must be written in the reverse of that order, so reverse the
  // metadata in lockstep with the segments. An origin wrap follows the same
  // rule: its two part orders denote two different molecules, so the stored
  // order decides the file order.
  const reverse = feature.strand === "reverse";
  const diskSegments = orderForStrand(feature.location.segments, reverse);
  const storedSegments = orderForStrand(featureMetadataSegments(metadata), reverse);
  const parsedColor = featureParsedColor(metadata);
  const parts: string[] = [];
  for (const [index, segment] of diskSegments.entries()) {
    const stored = storedSegments[index];
    const color = segmentColor(feature, stored, parsedColor);
    const segmentAttributes: string[] = [
      `range="${String(segment.start + 1)}-${String(segment.end)}"`,
      `color="${escapeAttribute(color)}"`,
      `type="${escapeAttribute(storedSegmentType(stored))}"`,
    ];
    for (const [key, value] of Object.entries(storedSegmentAttributes(stored))) {
      segmentAttributes.push(`${key}="${escapeAttribute(value)}"`);
    }
    parts.push(`<Segment ${segmentAttributes.join(" ")}/>`);
  }
  return parts;
}

function qualifierValueXml(
  entry: { readonly value: string; readonly index: number },
  storedValues: readonly Readonly<Record<string, string>>[],
): string {
  const storedValue = storedValues[entry.index] ?? {};
  const encodedAsStored =
    storedValue["text"] === entry.value ||
    storedValue["predef"] === entry.value ||
    storedValue["int"] === entry.value;
  const valueAttributes = encodedAsStored
    ? Object.entries(storedValue).map(([key, value]) => `${key}="${escapeAttribute(value)}"`)
    : [];
  if (valueAttributes.length === 0) {
    valueAttributes.push(`text="${escapeAttribute(entry.value)}"`);
  }
  return `<V ${valueAttributes.join(" ")}/>`;
}

function qualifierRunXml(
  runKey: string,
  runValues: readonly { readonly value: string; readonly index: number }[],
  runStartIndex: number,
  qualifierAttributes: readonly Readonly<Record<string, string>>[],
  qualifierValueAttributes: readonly Readonly<Record<string, string>>[],
): string {
  const attrs: string[] = [`name="${escapeAttribute(runKey)}"`];
  const extra = qualifierAttributes[runStartIndex] ?? {};
  for (const [key, value] of Object.entries(extra)) {
    attrs.push(`${key}="${escapeAttribute(value)}"`);
  }
  const values = runValues.map((entry) => qualifierValueXml(entry, qualifierValueAttributes));
  return `<Q ${attrs.join(" ")}>${values.join("")}</Q>`;
}

function qualifiersXml(feature: Feature, metadata: FeatureMetadata | null): string[] {
  const qualifierAttributes = metadata?.qualifierAttributes ?? [];
  const qualifierValueAttributes = metadata?.qualifierValueAttributes ?? [];
  const parts: string[] = [];
  let runKey: string | null = null;
  let runValues: { value: string; index: number }[] = [];
  let runStartIndex = 0;
  const flush = (): void => {
    if (runKey === null) {
      return;
    }
    parts.push(
      qualifierRunXml(
        runKey,
        runValues,
        runStartIndex,
        qualifierAttributes,
        qualifierValueAttributes,
      ),
    );
    runKey = null;
    runValues = [];
  };
  for (const [index, qualifier] of feature.qualifiers.entries()) {
    if (qualifier.key !== runKey) {
      flush();
      runKey = qualifier.key;
      runStartIndex = index;
    }
    runValues.push({ value: qualifier.value, index });
  }
  flush();
  return parts;
}

function featureXml(
  feature: Feature,
  metadata: FeatureMetadata | null,
  allocation: IdAllocation,
): string[] {
  const { recentId, emit } = featureRecentId(feature, metadata, allocation);
  const directionality = featureDirectionality(feature, metadata);
  const attributes = featureAttributesXml(feature, metadata, recentId, emit, directionality);
  return [
    `<Feature ${attributes.join(" ")}>`,
    ...segmentsXml(feature, metadata),
    ...qualifiersXml(feature, metadata),
    ...(metadata?.rawChildren ?? []),
    `</Feature>`,
  ];
}

function buildFeaturesXml(
  document: MoleculeDocument,
  metadata: SnapgeneMetadata | null,
  diagnostics: Diagnostic[],
): string {
  const parts: string[] = [`<?xml version="1.0" encoding="UTF-8"?>`, ""];
  const allocation = initialFeatureAllocation(document, metadata);
  for (const feature of document.features) {
    parts.push(...featureXml(feature, readFeatureMetadata(feature), allocation));
  }
  for (const raw of metadata?.unmappedFeatures ?? []) {
    parts.push(raw);
    diagnostics.push(
      warning(
        "codec.dna.unmapped-feature-rewritten",
        "$.features",
        "A feature that had no representable span is re-emitted from retained raw XML",
      ),
    );
  }
  parts[1] = `<Features nextValidID="${String(allocation.next)}" xmlns="${SNAPGENE_NAMESPACE}">`;
  parts.push(`</Features>`);
  return parts.join("");
}

interface PrimerRawMetadata {
  readonly rawXml: string | null;
  readonly parsedName: string | null;
  readonly parsedSequence: string | null;
  readonly parsedNotes: string | null;
}

function readPrimerRawMetadata(primer: Primer): PrimerRawMetadata {
  const root = asRecord(primer.metadata["snapgene"]);
  return {
    rawXml: typeof root?.["rawXml"] === "string" ? root["rawXml"] : null,
    parsedName: typeof root?.["parsedName"] === "string" ? root["parsedName"] : null,
    parsedSequence: typeof root?.["parsedSequence"] === "string" ? root["parsedSequence"] : null,
    parsedNotes: typeof root?.["parsedNotes"] === "string" ? root["parsedNotes"] : null,
  };
}

/** Primer-oriented sequence of a stored binding site (0-based inclusive). */
function bindingSiteSequence(
  location: string,
  boundStrand: string,
  residues: string,
  topology: Topology,
): string | null {
  const range = parseRangeText(location);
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

/** One strictly internal unpaired base, the frozen science `single-isolated` shape. */
function regionMatches(site: string, region: string): boolean {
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

/**
 * A stored binding site remains valid when its primer-oriented sequence is the
 * primer's annealed region: the 3' annealing suffix, or the 5' prefix of a
 * primer written by the 5'-anchored Add Primer mode. An edited 5' or 3' tail
 * therefore keeps its site, and the `.dna` record never needs an anchor field
 * (none is invented).
 *
 * One unpaired base is accepted when it is strictly internal, the frozen
 * science `single-isolated` rule: both ends of the region must pair. That keeps
 * a primer committed under the one-mismatch policy writable, the same evidence
 * the adapter's read authority uses.
 */
function bindingSiteMatchesPrimer(
  location: string,
  boundStrand: string,
  primer: Primer,
  residues: string,
  topology: Topology,
): boolean {
  const site = bindingSiteSequence(location, boundStrand, residues, topology);
  if (site === null || site.length === 0 || site.length > primer.sequence.length) {
    return false;
  }
  const suffix = primer.sequence.slice(primer.sequence.length - site.length);
  const prefix = primer.sequence.slice(0, site.length);
  return regionMatches(site, suffix) || regionMatches(site, prefix);
}

interface BindingSiteMatch {
  readonly location: string;
  readonly boundStrand: string;
}

function canonicalBindingLocation(index: number, length: number, moleculeLength: number): string {
  const end = (index + length - 1) % moleculeLength;
  return `${String(index)}-${String(end)}`;
}

function bindingMatches(
  sequence: string,
  residues: string,
  topology: Topology,
  boundStrand: string,
  matches: Map<string, BindingSiteMatch>,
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
      const location = canonicalBindingLocation(index, sequence.length, residues.length);
      matches.set(`${boundStrand}:${location}`, { location, boundStrand });
    }
    offset = index + 1;
  }
}

function findBindingSite(
  primer: Primer,
  residues: string,
  topology: Topology,
): { match: BindingSiteMatch | null; ambiguous: boolean } {
  const matches = new Map<string, BindingSiteMatch>();
  bindingMatches(primer.sequence, residues, topology, "0", matches);
  let complement: string;
  try {
    complement = reverseComplement(primer.sequence);
  } catch {
    complement = "";
  }
  if (complement.length > 0) {
    bindingMatches(complement, residues, topology, "1", matches);
  }
  if (matches.size === 0) {
    return { match: null, ambiguous: false };
  }
  if (matches.size > 1) {
    return { match: null, ambiguous: true };
  }
  return { match: [...matches.values()][0] ?? null, ambiguous: false };
}

function nextPrimerValidId(document: MoleculeDocument, metadata: SnapgeneMetadata | null): string {
  const computedNext =
    Math.max(
      0,
      ...document.primers.map((primer) => {
        const match = /^snapgene:primer:(\d+)(?::|$)/u.exec(primer.id);
        return match?.[1] === undefined ? 0 : Number(match[1]);
      }),
    ) + 1;
  const rawMetadataNext = Number(metadata?.primersNextValidId);
  return String(
    Math.max(computedNext, Number.isSafeInteger(rawMetadataNext) ? rawMetadataNext : 0),
  );
}

function hybridizationParamsXml(metadata: SnapgeneMetadata | null): string | null {
  const params = metadata?.hybridizationParams;
  if (params === null || params === undefined || Object.keys(params).length === 0) {
    return null;
  }
  const attributes = Object.entries(params)
    .map(([key, value]) => `${key}="${escapeAttribute(value)}"`)
    .join(" ");
  return `<HybridizationParams ${attributes}/>`;
}

/** An unchanged primer re-emits its original element byte-for-byte. */
function unchangedPrimerXml(primer: Primer): string | null {
  const raw = readPrimerRawMetadata(primer);
  return primerRawUnchanged(raw, primer) ? raw.rawXml : null;
}

/**
 * SnapGene 8.2.2 erases minimal unsimplified BindingSite records of 11 annealed
 * bases or fewer when it loads a `.dna` file; 12 bases is the observed retained
 * boundary. The writer cannot yet emit a reference-compatible bound-site shape,
 * so it refuses short generated sites instead of writing a file the reference
 * erases.
 */
const MIN_REFERENCE_COMPATIBLE_ANNEALED_BASES = 12;

/** One regenerated `<Primer>` element, or null when it cannot be located. */
function generatedPrimerXml(
  primer: Primer,
  index: number,
  document: MoleculeDocument,
  diagnostics: Diagnostic[],
): string | null {
  const primerPath = `$.primers[${String(index)}]`;
  if (storedBindingSiteCount(primer) > 1) {
    diagnostics.push(
      warning(
        "codec.dna.primer-binding-sites-dropped",
        primerPath,
        "The primer was edited; only its authoritative binding site is regenerated and the other retained sites are omitted",
      ),
    );
  }
  const site = resolvePrimerSite(primer, document, primerPath, diagnostics);
  if (site === null) {
    return null;
  }
  const annealedSequence = bindingSiteSequence(
    site.location,
    site.boundStrand,
    document.residues,
    document.topology,
  );
  if (
    annealedSequence !== null &&
    annealedSequence.length < MIN_REFERENCE_COMPATIBLE_ANNEALED_BASES
  ) {
    diagnostics.push(
      diagnostic(
        "codec.dna.primer-binding-too-short",
        primerPath,
        `Primer ${JSON.stringify(primer.name)} (${primer.id}) has a generated minimal unsimplified BindingSite with ${String(annealedSequence.length)} annealed nt; SnapGene 8.2.2 erases such sites of 11 nt or less on load and compatibility cannot be established, so the save is refused to avoid reference erasure`,
      ),
    );
    return null;
  }
  return `<Primer ${primerAttributesXml(primer).join(" ")}><BindingSite ${bindingSiteAttributesXml(site, document).join(" ")}/></Primer>`;
}

function buildPrimersXml(
  document: MoleculeDocument,
  metadata: SnapgeneMetadata | null,
  diagnostics: Diagnostic[],
): string {
  const parts: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<Primers nextValidID="${escapeAttribute(nextPrimerValidId(document, metadata))}" xmlns="${SNAPGENE_NAMESPACE}">`,
  ];
  const paramsXml = hybridizationParamsXml(metadata);
  if (paramsXml !== null) {
    parts.push(paramsXml);
  }
  for (const [index, primer] of document.primers.entries()) {
    // The primer packet has no phosphorylation attribute; report the optional
    // primer field as an explicit loss instead of implying it survived.
    if (primer.phosphorylated5Prime) {
      diagnostics.push(
        warning(
          "codec.dna.primer-phosphorylation-omitted",
          `$.primers[${String(index)}]`,
          "SnapGene .dna has no primer 5' phosphorylation field; the primer's phosphorylated5Prime flag is kept only in a SlapGene project",
        ),
      );
    }
    const xml =
      unchangedPrimerXml(primer) ?? generatedPrimerXml(primer, index, document, diagnostics);
    if (xml !== null) {
      parts.push(xml);
    }
  }
  for (const raw of metadata?.unmappedPrimers ?? []) {
    parts.push(raw);
    diagnostics.push(
      warning(
        "codec.dna.unmapped-primer-rewritten",
        "$.primers",
        "A primer with no derivable sequence is re-emitted from retained raw XML",
      ),
    );
  }
  parts.push(`</Primers>`);
  return parts.join("");
}

export interface SnapgeneWriteOptions {
  /**
   * Authoritative History graph, or `null` when the caller asserts the
   * document has none. Omit the property to keep the R3a opaque `0x0B`
   * passthrough without a history comparison.
   */
  readonly history?: HistoryGraph | null;
}

const HISTORY_UNSUPPORTED_PATH = "$.metadata.snapgene.blockOrder";

/**
 * The `0x0B` encoding stores residues only for every node snapshot. The current
 * node's features and primers are the enclosing document (written in the
 * feature/primer packets), but annotations placed on any other snapshot state
 * cannot be written back and must not be accepted as if they had been
 * persisted.
 */
function hasNonCurrentSnapshotData(document: MoleculeDocument): boolean {
  return (
    document.features.length > 0 ||
    document.primers.length > 0 ||
    document.translations.length > 0 ||
    document.editMarkers.length > 0 ||
    document.provenance.length > 0
  );
}

function retainedTreeWriteIssue(document: MoleculeDocument): readonly Diagnostic[] | null {
  const retainedTreePackets =
    readSnapgeneMetadata(document.metadata)?.blockOrder.filter(
      (entry) => entry.role === "raw" && entry.type === HISTORY_TREE_PACKET,
    ).length ?? 0;
  if (retainedTreePackets === 0) return null;
  return [
    diagnostic(
      "codec.dna.history-write-unsupported",
      HISTORY_UNSUPPORTED_PATH,
      `The document retains ${String(retainedTreePackets)} opaque 0x07 History tree packet${retainedTreePackets === 1 ? "" : "s"}; native SnapGene History write-back is not implemented`,
    ),
  ];
}

/**
 * Disabled production dispatch boundary for native History candidate writing.
 * The constant-false status is not a user toggle: it never returns bytes and
 * falls through to the existing unsupported refusal. A future separately
 * reviewed activation change must attach an approved candidate builder; this
 * boundary keeps that decision explicit and fail-closed until then.
 */
function missingNativeHistoryWriteIssue(): readonly Diagnostic[] {
  const dispatch = NATIVE_HISTORY_WRITER_DISPATCH;
  if (dispatch.enabled) {
    return [
      diagnostic(
        "codec.dna.history-write-unsupported",
        HISTORY_UNSUPPORTED_PATH,
        "Native SnapGene History writer dispatch is marked enabled but no production candidate builder is attached; candidate bytes are withheld",
      ),
    ];
  }
  return [
    diagnostic(
      "codec.dna.history-write-unsupported",
      HISTORY_UNSUPPORTED_PATH,
      "A core History graph cannot be written into SnapGene .dna because 0x0B history encoding is not implemented; only an unchanged imported graph can re-emit its original packet",
    ),
  ];
}

function historyWriteIssues(
  document: MoleculeDocument,
  history: HistoryGraph | null,
): readonly Diagnostic[] | null {
  const treeIssue = retainedTreeWriteIssue(document);
  if (treeIssue !== null) return treeIssue;
  const decoded = decodeSnapgeneDocumentHistory(document, {
    requireMatchingSnapshot: false,
  });
  if (!decoded.ok) {
    if (decoded.diagnostics.some((entry) => entry.code === "codec.history.multiple-packets")) {
      return [
        diagnostic(
          "codec.dna.history-write-unsupported",
          HISTORY_UNSUPPORTED_PATH,
          "Multiple History packets are present but unsupported; saving the molecule without their History is refused",
        ),
        ...decoded.diagnostics,
      ];
    }
    return decoded.diagnostics;
  }
  const raw = decoded.value;
  if (history === null) {
    if (raw === null) {
      return null;
    }
    return [
      diagnostic(
        "codec.dna.history-write-unsupported",
        HISTORY_UNSUPPORTED_PATH,
        "The document retains a 0x0B history packet but the supplied History graph is empty; removing SnapGene history on save is not implemented",
      ),
    ];
  }
  if (raw === null) {
    return missingNativeHistoryWriteIssue();
  }
  if (!raw.nodes.some((node) => node.residues === document.residues)) {
    return [
      diagnostic(
        "codec.dna.history-write-unsupported",
        HISTORY_UNSUPPORTED_PATH,
        "The document sequence does not match any snapshot in the retained 0x0B history; writing would associate the file with inconsistent history and is refused",
      ),
    ];
  }
  const currentEventId = raw.graph.currentEventId;
  const statesById = new Map(history.states.map((state) => [state.stateId, state]));
  const hasSnapshotData = (stateId: string): boolean => {
    const state = statesById.get(stateId);
    return (
      state?.kind === "snapshot" &&
      state.availability === "available" &&
      hasNonCurrentSnapshotData(state.document)
    );
  };
  const unsupportedSnapshot = history.events.find(
    (event) =>
      event.inputs.some((occurrence) => hasSnapshotData(occurrence.stateId)) ||
      (event.id !== currentEventId &&
        event.outputStateIds.some((stateId) => hasSnapshotData(stateId))),
  );
  if (unsupportedSnapshot !== undefined) {
    return [
      diagnostic(
        "codec.dna.history-write-unsupported",
        HISTORY_UNSUPPORTED_PATH,
        `History event ${JSON.stringify(unsupportedSnapshot.id)} carries annotations or provenance on a non-current snapshot; the 0x0B encoding stores residues only, so this change cannot be written back`,
      ),
    ];
  }
  if (historyWriteFingerprint(raw.graph) !== historyWriteFingerprint(history)) {
    return [
      diagnostic(
        "codec.dna.history-write-unsupported",
        HISTORY_UNSUPPORTED_PATH,
        "The History graph changed since import; SnapGene 0x0B history write-back is not implemented, so the save is refused instead of silently dropping the change",
      ),
    ];
  }
  return null;
}

/** Validate the document and the optional history argument. */
function validateWriteInput(
  document: MoleculeDocument,
  options: SnapgeneWriteOptions,
): CodecResult<MoleculeDocument> {
  const validated = parseMoleculeDocument(document);
  if (!validated.ok) {
    return fail(validated.diagnostics);
  }
  const doc = validated.value;
  if (options.history === undefined) {
    return succeed(doc);
  }
  if (options.history !== null) {
    const historyValidated = parseHistoryGraph(options.history);
    if (!historyValidated.ok) {
      return fail(historyValidated.diagnostics);
    }
  }
  const historyIssues = historyWriteIssues(doc, options.history);
  if (historyIssues !== null) {
    return fail(historyIssues);
  }
  return succeed(doc);
}

function cookiePayload(metadata: SnapgeneMetadata | null): Uint8Array {
  return concatBytes([
    new TextEncoder().encode("SnapGene"),
    writeUint16(metadata?.fileType ?? 1),
    writeUint16(metadata?.exportVersion ?? 15),
    writeUint16(metadata?.importVersion ?? 19),
  ]);
}

function dnaFlags(document: MoleculeDocument): number {
  let flags = 0;
  if (document.topology === "circular") {
    flags |= 0x01;
  }
  if (document.strandedness === "double") {
    flags |= 0x02;
  }
  if (document.methylation.dam) {
    flags |= 0x04;
  }
  if (document.methylation.dcm) {
    flags |= 0x08;
  }
  if (document.methylation.ecoki) {
    flags |= 0x10;
  }
  return flags;
}

function hasBlockRole(metadata: SnapgeneMetadata | null, role: BlockRef["role"]): boolean {
  return metadata?.blockOrder.some((entry) => entry.role === role) ?? false;
}

function defaultPacketOrder(featuresPresent: boolean, primersPresent: boolean): BlockRef[] {
  return [
    { role: "dna", type: DNA_PACKET },
    ...(featuresPresent ? [{ role: "features" as const, type: FEATURES_PACKET }] : []),
    ...(primersPresent ? [{ role: "primers" as const, type: PRIMERS_PACKET }] : []),
  ];
}

/** True when the document has properties but no `0x06` entry to hold them. */
function notesBlockNeeded(document: MoleculeDocument, metadata: SnapgeneMetadata | null): boolean {
  if (metadata !== null && metadata.blockOrder.some((entry) => entry.type === NOTES_PACKET)) {
    return false;
  }
  const properties = documentPropertiesFromMetadata(document.metadata);
  return properties !== null && !isEmptyDocumentProperties(properties);
}

/** Insert a new notes packet after the primer packet, as SnapGene orders it. */
function insertNotesEntry(order: BlockRef[]): void {
  let insertAt = order.length;
  for (const [index, entry] of order.entries()) {
    if (entry.role === "primers") {
      insertAt = index + 1;
    }
  }
  order.splice(insertAt, 0, { role: "raw", type: NOTES_PACKET });
}

/** The stored block order, completed with any packet the document needs. */
function packetOrder(
  metadata: SnapgeneMetadata | null,
  featuresPresent: boolean,
  primersPresent: boolean,
  notesPresent: boolean,
): BlockRef[] {
  const order =
    metadata !== null && metadata.blockOrder.length > 0
      ? [...metadata.blockOrder]
      : defaultPacketOrder(featuresPresent, primersPresent);
  if (!order.some((entry) => entry.role === "dna")) {
    order.unshift({ role: "dna", type: DNA_PACKET });
  }
  if (featuresPresent && !order.some((entry) => entry.role === "features")) {
    order.push({ role: "features", type: FEATURES_PACKET });
  }
  if (primersPresent && !order.some((entry) => entry.role === "primers")) {
    order.push({ role: "primers", type: PRIMERS_PACKET });
  }
  if (notesPresent && !order.some((entry) => entry.type === NOTES_PACKET)) {
    insertNotesEntry(order);
  }
  return order;
}

interface PacketBuild {
  readonly blocks: Uint8Array[];
  dnaBlock: Uint8Array | null;
  featuresBlock: Uint8Array | null;
  primersBlock: Uint8Array | null;
  notesBlock: Uint8Array | null;
}

function addDnaBlock(build: PacketBuild, document: MoleculeDocument): Diagnostic[] | null {
  if (build.dnaBlock !== null) {
    return [
      diagnostic(
        "codec.dna.multiple-dna-packets",
        "$.metadata",
        "Block order contains more than one DNA packet",
      ),
    ];
  }
  build.dnaBlock = tlv(
    DNA_PACKET,
    concatBytes([
      new Uint8Array([dnaFlags(document)]),
      new TextEncoder().encode(document.residues),
    ]),
  );
  build.blocks.push(build.dnaBlock);
  return null;
}

function addFeaturesBlock(
  build: PacketBuild,
  document: MoleculeDocument,
  metadata: SnapgeneMetadata | null,
  diagnostics: Diagnostic[],
): Diagnostic[] | null {
  if (build.featuresBlock !== null) {
    return [
      diagnostic(
        "codec.dna.multiple-feature-packets",
        "$.metadata",
        "Block order contains more than one feature packet",
      ),
    ];
  }
  build.featuresBlock = tlv(
    FEATURES_PACKET,
    new TextEncoder().encode(buildFeaturesXml(document, metadata, diagnostics)),
  );
  build.blocks.push(build.featuresBlock);
  return null;
}

function addPrimersBlock(
  build: PacketBuild,
  document: MoleculeDocument,
  metadata: SnapgeneMetadata | null,
  diagnostics: Diagnostic[],
): Diagnostic[] | null {
  if (build.primersBlock !== null) {
    return [
      diagnostic(
        "codec.dna.multiple-primer-packets",
        "$.metadata",
        "Block order contains more than one primer packet",
      ),
    ];
  }
  build.primersBlock = tlv(
    PRIMERS_PACKET,
    new TextEncoder().encode(buildPrimersXml(document, metadata, diagnostics)),
  );
  build.blocks.push(build.primersBlock);
  return null;
}

/**
 * The `0x06` block: keep the original payload unless the document's properties
 * no longer match the fingerprint captured at import, in which case rebuild it.
 */
function addNotesBlock(
  build: PacketBuild,
  entry: BlockRef,
  document: MoleculeDocument,
  metadata: SnapgeneMetadata | null,
): Diagnostic[] | null {
  if (build.notesBlock !== null) {
    return [
      diagnostic(
        "codec.dna.multiple-notes-packets",
        "$.metadata",
        "Block order contains more than one notes packet",
      ),
    ];
  }
  const properties = documentPropertiesFromMetadata(document.metadata);
  const record = metadata?.notes ?? null;
  const unchanged =
    properties === null ||
    (record !== null && record.fingerprint === propertiesFingerprint(properties));
  if (unchanged) {
    if (entry.payloadBase64 === undefined) {
      return [
        diagnostic(
          "codec.dna.raw-block-missing",
          "$.metadata",
          `Opaque packet 0x${entry.type.toString(16)} has no retained payload`,
        ),
      ];
    }
    build.notesBlock = tlv(NOTES_PACKET, base64ToBytes(entry.payloadBase64));
  } else {
    // `unchanged` is false only with a non-null properties value.
    build.notesBlock = tlv(
      NOTES_PACKET,
      new TextEncoder().encode(buildNotesXml(properties, record)),
    );
  }
  build.blocks.push(build.notesBlock);
  return null;
}

function addRawOrderedBlock(entry: BlockRef, build: PacketBuild): Diagnostic[] | null {
  if (entry.payloadBase64 === undefined) {
    return [
      diagnostic(
        "codec.dna.raw-block-missing",
        "$.metadata",
        `Opaque packet 0x${entry.type.toString(16)} has no retained payload`,
      ),
    ];
  }
  if (
    entry.type === COOKIE_PACKET ||
    entry.type === DNA_PACKET ||
    entry.type === FEATURES_PACKET ||
    entry.type === PRIMERS_PACKET
  ) {
    return [
      diagnostic(
        "codec.dna.raw-block-conflict",
        "$.metadata",
        `Opaque packet 0x${entry.type.toString(16)} collides with a regenerated packet`,
      ),
    ];
  }
  build.blocks.push(tlv(entry.type, base64ToBytes(entry.payloadBase64)));
  return null;
}

function addOrderedPacket(
  entry: BlockRef,
  build: PacketBuild,
  document: MoleculeDocument,
  metadata: SnapgeneMetadata | null,
  diagnostics: Diagnostic[],
): Diagnostic[] | null {
  if (entry.role === "dna") {
    return addDnaBlock(build, document);
  }
  if (entry.role === "features") {
    return addFeaturesBlock(build, document, metadata, diagnostics);
  }
  if (entry.role === "primers") {
    return addPrimersBlock(build, document, metadata, diagnostics);
  }
  if (entry.type === NOTES_PACKET) {
    return addNotesBlock(build, entry, document, metadata);
  }
  return addRawOrderedBlock(entry, build);
}

function orderedBlocks(
  order: readonly BlockRef[],
  document: MoleculeDocument,
  metadata: SnapgeneMetadata | null,
  diagnostics: Diagnostic[],
): CodecResult<Uint8Array[]> {
  const build: PacketBuild = {
    blocks: [tlv(COOKIE_PACKET, cookiePayload(metadata))],
    dnaBlock: null,
    featuresBlock: null,
    primersBlock: null,
    notesBlock: null,
  };
  for (const entry of order) {
    const issues = addOrderedPacket(entry, build, document, metadata, diagnostics);
    if (issues !== null) {
      return fail(issues);
    }
  }
  if (build.dnaBlock === null) {
    return fail([
      diagnostic("codec.dna.missing-dna-packet", "$.metadata", "Writer produced no DNA packet"),
    ]);
  }
  return succeed(build.blocks);
}

function unmappedPacketCount(
  metadata: SnapgeneMetadata | null,
  role: "features" | "primers",
): number {
  if (metadata === null) {
    return 0;
  }
  return role === "features" ? metadata.unmappedFeatures.length : metadata.unmappedPrimers.length;
}

function packetPresence(
  document: MoleculeDocument,
  metadata: SnapgeneMetadata | null,
): { readonly features: boolean; readonly primers: boolean } {
  return {
    features:
      document.features.length > 0 ||
      hasBlockRole(metadata, "features") ||
      unmappedPacketCount(metadata, "features") > 0,
    primers:
      document.primers.length > 0 ||
      hasBlockRole(metadata, "primers") ||
      unmappedPacketCount(metadata, "primers") > 0,
  };
}

export function writeSnapGeneDna(
  document: MoleculeDocument,
  options: SnapgeneWriteOptions = {},
): CodecResult<Uint8Array> {
  const diagnostics: Diagnostic[] = [];
  const validated = validateWriteInput(document, options);
  if (!validated.ok) {
    return validated;
  }
  const doc = validated.value;
  if (doc.molecule !== "dna") {
    return fail([
      diagnostic(
        "codec.dna.molecule-unsupported",
        "$.molecule",
        `SnapGene .dna writing supports DNA only, received ${doc.molecule}`,
      ),
    ]);
  }
  const metadata = readSnapgeneMetadata(doc.metadata);
  const properties = documentPropertiesFromMetadata(doc.metadata);
  // `.dna` has no strain element, so a non-empty strain is an explicit loss
  // report rather than a silent drop. It never influences methylation.
  if (properties !== null && properties.strain !== "") {
    diagnostics.push(
      warning(
        "codec.dna.strain-omitted",
        "$.metadata.properties.strain",
        "SnapGene .dna has no strain element; the document's optional strain metadata is kept only in a SlapGene project",
      ),
    );
  }
  const presence = packetPresence(doc, metadata);
  const order = packetOrder(
    metadata,
    presence.features,
    presence.primers,
    notesBlockNeeded(doc, metadata),
  );
  const blocks = orderedBlocks(order, doc, metadata, diagnostics);
  if (!blocks.ok) {
    return blocks;
  }
  if (diagnostics.some((entry) => entry.severity === "error")) {
    return fail(diagnostics);
  }
  return succeed(concatBytes(blocks.value), diagnostics);
}
