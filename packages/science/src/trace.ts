/**
 * Sanger trace decoding: ABI/ABIF (.ab1) and SCF (.scf) into one typed model.
 *
 * The readers are hand-written and bounds-checked: every declared offset and
 * length is validated against the input before a slice is taken, element counts
 * are capped, and a malformed file becomes a `TraceParseError` with a stable
 * `science.trace.*` code instead of a partially decoded trace. No filesystem or
 * legacy Python is imported; callers pass the file bytes.
 *
 * ABIF layout follows the ABIF File Format specification as implemented by the
 * legacy Biopython reader used by `opengene.io.ab1`: a 30-byte header, a 28-byte
 * directory entry stride and inline payloads for data of 4 bytes or fewer. SCF
 * follows the SCF v3.00 specification (big-endian header, four sample channels,
 * v3 double-delta samples, split peak/probability/base arrays; v2 interleaved
 * samples and 12-byte base records).
 *
 * Channel-to-base mapping for AB1 keeps the legacy default (DATA9=G, DATA10=A,
 * DATA11=T, DATA12=C). The dye-set name is recorded as metadata; the legacy
 * `opengene.io.ab1` reader also uses the default map, so no dye-aware remap is
 * claimed.
 */

/** Declared decode ceilings; a header exceeding these is rejected by name. */
export const TRACE_LIMITS = {
  maxSamples: 5_000_000,
  maxBases: 1_000_000,
  maxDirectoryEntries: 100_000,
} as const;

export type TraceDiagnosticCode =
  | "science.trace.empty-input"
  | "science.trace.unknown-format"
  | "science.trace.truncated-header"
  | "science.trace.truncated-body"
  | "science.trace.invalid-directory"
  | "science.trace.missing-tag"
  | "science.trace.unsupported-version"
  | "science.trace.inconsistent-lengths"
  | "science.trace.size-limit"
  | "science.trace.invalid-field";

/** A named trace decode failure; `code` is stable for callers and tests. */
export class TraceParseError extends Error {
  readonly code: TraceDiagnosticCode;
  readonly path: string;

  constructor(code: TraceDiagnosticCode, message: string, path = "$") {
    super(message);
    this.name = "TraceParseError";
    this.code = code;
    this.path = path;
  }
}

export type TraceFormat = "abi" | "scf";
export type TraceBase = "A" | "C" | "G" | "T";

export interface TraceChannels {
  readonly A: readonly number[];
  readonly C: readonly number[];
  readonly G: readonly number[];
  readonly T: readonly number[];
}

export interface TraceMetadata {
  readonly version: string;
  readonly sampleName: string;
  readonly dyeSet: string;
  readonly machineModel: string;
  readonly baseOrder: string;
  readonly comment: string;
}

export interface Trace {
  readonly format: TraceFormat;
  readonly name: string;
  readonly baseCalls: string;
  /** Peak position (AB1 PLOC1) or peak index (SCF) per base call; empty if absent. */
  readonly positions: readonly number[];
  /** Per-base confidence/quality bytes; empty if the format has none. */
  readonly quality: readonly number[];
  readonly channels: TraceChannels;
  readonly sampleCount: number;
  readonly metadata: TraceMetadata;
}

export interface TraceParseOptions {
  /** Optional display label; defaults to the decoded sample name. */
  readonly name?: string;
}

const ABIF_MAGIC = "ABIF";
const SCF_MAGIC = ".scf";
const TRACE_BASES: readonly TraceBase[] = ["A", "C", "G", "T"];

function latin1(bytes: Uint8Array, offset: number, size: number): string {
  let text = "";
  for (let index = 0; index < size; index += 1) {
    text += String.fromCharCode(bytes[offset + index] as number);
  }
  return text;
}

function ensureRange(
  bytes: Uint8Array,
  offset: number,
  size: number,
  code: TraceDiagnosticCode,
  path: string,
): void {
  if (offset < 0 || size < 0 || offset + size > bytes.length) {
    throw new TraceParseError(
      code,
      `Declared region [${String(offset)}, ${String(offset + size)}) exceeds the ${String(bytes.length)}-byte input`,
      path,
    );
  }
}

function readU16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] as number) << 8) | (bytes[offset + 1] as number);
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] as number) * 0x1000000 +
      ((bytes[offset + 1] as number) << 16) +
      ((bytes[offset + 2] as number) << 8) +
      (bytes[offset + 3] as number)) >>>
    0
  );
}

function readI16BE(bytes: Uint8Array, offset: number): number {
  const value = readU16BE(bytes, offset);
  return value >= 0x8000 ? value - 0x10000 : value;
}

function readI32BE(bytes: Uint8Array, offset: number): number {
  const value = readU32BE(bytes, offset);
  return value >= 0x80000000 ? value - 0x100000000 : value;
}

function decodeLatin1Range(bytes: Uint8Array, offset: number, size: number): string {
  return latin1(bytes, offset, size);
}

function trimText(value: string): string {
  return value.replace(/\0+$/u, "").trim();
}

function decodeUints(bytes: Uint8Array, offset: number, count: number, width: 1 | 2): number[] {
  const values = new Array<number>(count);
  for (let index = 0; index < count; index += 1) {
    const position = offset + index * width;
    values[index] =
      width === 1
        ? (bytes[position] as number)
        : ((bytes[position] as number) << 8) | (bytes[position + 1] as number);
  }
  return values;
}

function undeltaDouble(values: number[], mask: number): void {
  for (let pass = 0; pass < 2; pass += 1) {
    let previous = 0;
    for (let index = 0; index < values.length; index += 1) {
      previous = ((values[index] as number) + previous) & mask;
      values[index] = previous;
    }
  }
}

// ---------------------------------------------------------------------------
// ABIF (.ab1)
// ---------------------------------------------------------------------------

interface AbifHeader {
  readonly version: number;
  readonly directoryElementSize: number;
  readonly directoryCount: number;
  readonly directoryDataOffset: number;
}

interface AbifTag {
  readonly key: string;
  readonly elementType: number;
  readonly elementSize: number;
  readonly count: number;
  readonly dataSize: number;
  readonly data: Uint8Array;
  readonly path: string;
}

function parseAbifHeader(bytes: Uint8Array): AbifHeader {
  if (bytes.length < 30) {
    throw new TraceParseError(
      "science.trace.truncated-header",
      `ABIF header requires 30 bytes, received ${String(bytes.length)}`,
      "$.header",
    );
  }
  if (latin1(bytes, 0, 4) !== ABIF_MAGIC) {
    throw new TraceParseError(
      "science.trace.unknown-format",
      `ABIF magic must be ${JSON.stringify(ABIF_MAGIC)}`,
      "$.magic",
    );
  }
  const version = readU16BE(bytes, 4);
  const directoryElementSize = readU16BE(bytes, 16);
  const directoryCount = readU32BE(bytes, 18);
  const directoryDataOffset = readU32BE(bytes, 26);
  if (directoryElementSize !== 28) {
    throw new TraceParseError(
      "science.trace.invalid-directory",
      `ABIF directory element size must be 28, received ${String(directoryElementSize)}`,
      "$.header.elementSize",
    );
  }
  if (directoryCount === 0) {
    throw new TraceParseError(
      "science.trace.invalid-directory",
      "ABIF directory is empty",
      "$.header.elementCount",
    );
  }
  if (directoryCount > TRACE_LIMITS.maxDirectoryEntries) {
    throw new TraceParseError(
      "science.trace.size-limit",
      `ABIF directory declares ${String(directoryCount)} entries, above the ${String(TRACE_LIMITS.maxDirectoryEntries)} cap`,
      "$.header.elementCount",
    );
  }
  ensureRange(
    bytes,
    directoryDataOffset,
    directoryCount * directoryElementSize,
    "science.trace.truncated-body",
    "$.directory",
  );
  return { version, directoryElementSize, directoryCount, directoryDataOffset };
}

function parseAbifDirectory(bytes: Uint8Array, header: AbifHeader): Map<string, AbifTag> {
  const tags = new Map<string, AbifTag>();
  for (let index = 0; index < header.directoryCount; index += 1) {
    const entryOffset = header.directoryDataOffset + index * header.directoryElementSize;
    const path = `$.directory[${String(index)}]`;
    const tagName = latin1(bytes, entryOffset, 4).replace(/\0+$/u, "");
    const tagNumber = readU32BE(bytes, entryOffset + 4);
    const elementType = readU16BE(bytes, entryOffset + 8);
    const elementSize = readU16BE(bytes, entryOffset + 10);
    const count = readU32BE(bytes, entryOffset + 12);
    const dataSize = readU32BE(bytes, entryOffset + 16);
    const declaredOffset = readU32BE(bytes, entryOffset + 20);
    const dataOffset = dataSize <= 4 ? entryOffset + 20 : declaredOffset;
    ensureRange(bytes, dataOffset, dataSize, "science.trace.truncated-body", `${path}.data`);
    if (count > 0 && elementSize > 0 && count * elementSize > dataSize) {
      throw new TraceParseError(
        "science.trace.inconsistent-lengths",
        `ABIF tag ${tagName}${String(tagNumber)} declares ${String(count)} x ${String(elementSize)} bytes in ${String(dataSize)} bytes`,
        `${path}.data`,
      );
    }
    const key = `${tagName}${String(tagNumber)}`;
    tags.set(key, {
      key,
      elementType,
      elementSize,
      count,
      dataSize,
      data: bytes.subarray(dataOffset, dataOffset + dataSize),
      path,
    });
  }
  return tags;
}

function requireTag(tags: Map<string, AbifTag>, tagName: string, tagNumber: number): AbifTag {
  const tag = tags.get(`${tagName}${String(tagNumber)}`);
  if (tag === undefined) {
    throw new TraceParseError(
      "science.trace.missing-tag",
      `ABIF tag ${tagName}${String(tagNumber)} is required but absent`,
      `$.tags.${tagName}${String(tagNumber)}`,
    );
  }
  return tag;
}

function optionalTag(
  tags: Map<string, AbifTag>,
  tagName: string,
  tagNumber: number,
): AbifTag | undefined {
  return tags.get(`${tagName}${String(tagNumber)}`);
}

function decodeAbifInts(tag: AbifTag): number[] {
  if (tag.elementType === 3 || tag.elementType === 4) {
    if (tag.elementSize !== 2) {
      throw new TraceParseError(
        "science.trace.invalid-field",
        `ABIF tag ${tag.key} has element type ${String(tag.elementType)} but element size ${String(tag.elementSize)}`,
        `${tag.path}.elementSize`,
      );
    }
    const values = new Array<number>(tag.count);
    for (let index = 0; index < tag.count; index += 1) {
      values[index] =
        tag.elementType === 4 ? readI16BE(tag.data, index * 2) : readU16BE(tag.data, index * 2);
    }
    return values;
  }
  if (tag.elementType === 5) {
    if (tag.elementSize !== 4) {
      throw new TraceParseError(
        "science.trace.invalid-field",
        `ABIF tag ${tag.key} has element type 5 but element size ${String(tag.elementSize)}`,
        `${tag.path}.elementSize`,
      );
    }
    const values = new Array<number>(tag.count);
    for (let index = 0; index < tag.count; index += 1) {
      values[index] = readI32BE(tag.data, index * 4);
    }
    return values;
  }
  throw new TraceParseError(
    "science.trace.invalid-field",
    `ABIF tag ${tag.key} uses unsupported element type ${String(tag.elementType)} for an integer array`,
    `${tag.path}.elementType`,
  );
}

function decodeAbifText(tag: AbifTag): string {
  if (tag.elementType === 18) {
    // pString: one length byte followed by the characters.
    const start = tag.dataSize > 0 ? 1 : 0;
    return trimText(decodeLatin1Range(tag.data, start, tag.dataSize - start));
  }
  if (tag.elementType === 1 || tag.elementType === 2 || tag.elementType === 19) {
    return trimText(decodeLatin1Range(tag.data, 0, tag.dataSize));
  }
  throw new TraceParseError(
    "science.trace.invalid-field",
    `ABIF tag ${tag.key} uses unsupported element type ${String(tag.elementType)} for text`,
    `${tag.path}.elementType`,
  );
}

function decodeAbifQuality(tag: AbifTag): number[] {
  if (tag.elementType !== 1 && tag.elementType !== 2) {
    throw new TraceParseError(
      "science.trace.invalid-field",
      `ABIF quality tag ${tag.key} uses unsupported element type ${String(tag.elementType)}`,
      `${tag.path}.elementType`,
    );
  }
  const values = new Array<number>(tag.dataSize);
  for (let index = 0; index < tag.dataSize; index += 1) {
    values[index] = tag.data[index] as number;
  }
  return values;
}

function optionalAbifText(tags: Map<string, AbifTag>, tagName: string, tagNumber: number): string {
  const tag = optionalTag(tags, tagName, tagNumber);
  return tag === undefined ? "" : decodeAbifText(tag);
}

/** The primary base-call string, checked for presence and for the size cap. */
function abifBaseCalls(tags: Map<string, AbifTag>): string {
  const baseTag = optionalTag(tags, "PBAS", 2) ?? requireTag(tags, "PBAS", 1);
  const baseCalls = decodeAbifText(baseTag);
  if (baseCalls.length === 0) {
    throw new TraceParseError(
      "science.trace.invalid-field",
      "ABIF base-call tag is empty",
      `${baseTag.path}.data`,
    );
  }
  if (baseCalls.length > TRACE_LIMITS.maxBases) {
    throw new TraceParseError(
      "science.trace.size-limit",
      `ABIF declares ${String(baseCalls.length)} base calls, above the ${String(TRACE_LIMITS.maxBases)} cap`,
      "$.baseCalls",
    );
  }
  return baseCalls;
}

/** The optional peak positions, which must pair one-to-one with the base calls. */
function abifPositions(tags: Map<string, AbifTag>, baseCalls: string): number[] {
  const tag = optionalTag(tags, "PLOC", 1);
  if (tag === undefined) {
    return [];
  }
  const positions = decodeAbifInts(tag);
  if (positions.length !== baseCalls.length) {
    throw new TraceParseError(
      "science.trace.inconsistent-lengths",
      `ABIF PLOC1 has ${String(positions.length)} entries for ${String(baseCalls.length)} base calls`,
      "$.positions",
    );
  }
  return positions;
}

/** The optional quality scores, which must pair one-to-one with the base calls. */
function abifQuality(tags: Map<string, AbifTag>, baseCalls: string): number[] {
  const tag = optionalTag(tags, "PCON", 2);
  if (tag === undefined) {
    return [];
  }
  const quality = decodeAbifQuality(tag);
  if (quality.length !== baseCalls.length) {
    throw new TraceParseError(
      "science.trace.inconsistent-lengths",
      `ABIF PCON2 has ${String(quality.length)} entries for ${String(baseCalls.length)} base calls`,
      "$.quality",
    );
  }
  return quality;
}

/** The four colour channels, DATA9 through DATA12, in trace order. */
const CHANNEL_TAGS: readonly (readonly [TraceBase, number])[] = [
  ["G", 9],
  ["A", 10],
  ["T", 11],
  ["C", 12],
];

function abifChannels(tags: Map<string, AbifTag>): Map<TraceBase, number[]> {
  const decoded = new Map<TraceBase, number[]>();
  for (const [base, number] of CHANNEL_TAGS) {
    const tag = requireTag(tags, "DATA", number);
    const samples = decodeAbifInts(tag);
    if (samples.length > TRACE_LIMITS.maxSamples) {
      throw new TraceParseError(
        "science.trace.size-limit",
        `ABIF tag ${tag.key} declares ${String(samples.length)} samples, above the ${String(TRACE_LIMITS.maxSamples)} cap`,
        `${tag.path}.data`,
      );
    }
    decoded.set(base, samples);
  }
  return decoded;
}

/** Every channel carries the same number of samples as channel A. */
function requireChannelLengths(
  decoded: ReadonlyMap<TraceBase, number[]>,
  sampleCount: number,
): void {
  for (const base of TRACE_BASES) {
    if ((decoded.get(base)?.length ?? -1) !== sampleCount) {
      throw new TraceParseError(
        "science.trace.inconsistent-lengths",
        `ABIF channel ${base} does not have ${String(sampleCount)} samples`,
        "$.channels",
      );
    }
  }
}

/** The optional ABIF metadata strings, defaulting to empty. */
function abifMetadata(header: AbifHeader, tags: Map<string, AbifTag>): TraceMetadata {
  return {
    version: String(header.version),
    sampleName: optionalAbifText(tags, "SMPL", 1),
    dyeSet: optionalAbifText(tags, "DySN", 1),
    machineModel: optionalAbifText(tags, "MODL", 1),
    baseOrder: optionalAbifText(tags, "FWO_", 1),
    comment: optionalAbifText(tags, "CMNT", 1),
  };
}

export function parseAb1(bytes: Uint8Array, options?: TraceParseOptions): Trace {
  const header = parseAbifHeader(bytes);
  const tags = parseAbifDirectory(bytes, header);

  const baseCalls = abifBaseCalls(tags);
  const positions = abifPositions(tags, baseCalls);
  const quality = abifQuality(tags, baseCalls);

  const decoded = abifChannels(tags);
  const sampleCount = decoded.get("A")?.length ?? 0;
  requireChannelLengths(decoded, sampleCount);

  const metadata = abifMetadata(header, tags);
  return {
    format: "abi",
    name: options?.name ?? metadata.sampleName,
    baseCalls,
    positions,
    quality,
    channels: {
      A: decoded.get("A") as number[],
      C: decoded.get("C") as number[],
      G: decoded.get("G") as number[],
      T: decoded.get("T") as number[],
    },
    sampleCount,
    metadata,
  };
}

// ---------------------------------------------------------------------------
// SCF (.scf)
// ---------------------------------------------------------------------------

interface ScfHeader {
  readonly samples: number;
  readonly samplesOffset: number;
  readonly bases: number;
  readonly basesOffset: number;
  readonly commentsSize: number;
  readonly commentsOffset: number;
  readonly version: string;
  readonly sampleSize: 1 | 2;
}

function parseScfHeader(bytes: Uint8Array): ScfHeader {
  if (bytes.length < 128) {
    throw new TraceParseError(
      "science.trace.truncated-header",
      `SCF header requires 128 bytes, received ${String(bytes.length)}`,
      "$.header",
    );
  }
  if (latin1(bytes, 0, 4) !== SCF_MAGIC) {
    throw new TraceParseError(
      "science.trace.unknown-format",
      `SCF magic must be ${JSON.stringify(SCF_MAGIC)}`,
      "$.magic",
    );
  }
  const samples = readU32BE(bytes, 4);
  const samplesOffset = readU32BE(bytes, 8);
  const bases = readU32BE(bytes, 12);
  const basesOffset = readU32BE(bytes, 24);
  const commentsSize = readU32BE(bytes, 28);
  const commentsOffset = readU32BE(bytes, 32);
  const version = decodeLatin1Range(bytes, 36, 4);
  const sampleSizeValue = readU32BE(bytes, 40);
  if (sampleSizeValue !== 1 && sampleSizeValue !== 2) {
    throw new TraceParseError(
      "science.trace.invalid-field",
      `SCF sample size must be 1 or 2 bytes, received ${String(sampleSizeValue)}`,
      "$.header.sampleSize",
    );
  }
  const major = Number.parseInt(version.charAt(0), 10);
  if (major !== 2 && major !== 3) {
    throw new TraceParseError(
      "science.trace.unsupported-version",
      `SCF version ${JSON.stringify(version)} is not a supported 2.x or 3.x header`,
      "$.header.version",
    );
  }
  if (samples > TRACE_LIMITS.maxSamples) {
    throw new TraceParseError(
      "science.trace.size-limit",
      `SCF declares ${String(samples)} samples, above the ${String(TRACE_LIMITS.maxSamples)} cap`,
      "$.header.samples",
    );
  }
  if (bases > TRACE_LIMITS.maxBases) {
    throw new TraceParseError(
      "science.trace.size-limit",
      `SCF declares ${String(bases)} base calls, above the ${String(TRACE_LIMITS.maxBases)} cap`,
      "$.header.bases",
    );
  }
  ensureRange(
    bytes,
    samplesOffset,
    samples * 4 * sampleSizeValue,
    "science.trace.truncated-body",
    "$.samples",
  );
  ensureRange(bytes, basesOffset, bases * 12, "science.trace.truncated-body", "$.bases");
  if (commentsSize > 0) {
    ensureRange(bytes, commentsOffset, commentsSize, "science.trace.truncated-body", "$.comments");
  }
  return {
    samples,
    samplesOffset,
    bases,
    basesOffset,
    commentsSize,
    commentsOffset,
    version,
    sampleSize: sampleSizeValue,
  };
}

interface ScfDecoded {
  readonly baseCalls: string;
  readonly positions: number[];
  readonly quality: number[];
  readonly channels: TraceChannels;
}

function decodeScfChannels(bytes: Uint8Array, header: ScfHeader): TraceChannels {
  const channels: Record<TraceBase, number[]> = { A: [], C: [], G: [], T: [] };
  const mask = header.sampleSize === 1 ? 0xff : 0xffff;
  const major = Number.parseInt(header.version.charAt(0), 10);
  if (major >= 3) {
    for (let index = 0; index < TRACE_BASES.length; index += 1) {
      const base = TRACE_BASES[index] as TraceBase;
      const offset = header.samplesOffset + index * header.samples * header.sampleSize;
      const values = decodeUints(bytes, offset, header.samples, header.sampleSize);
      undeltaDouble(values, mask);
      channels[base] = values;
    }
    return channels;
  }
  const flat = decodeUints(bytes, header.samplesOffset, header.samples * 4, header.sampleSize);
  for (let index = 0; index < TRACE_BASES.length; index += 1) {
    const base = TRACE_BASES[index] as TraceBase;
    const values = new Array<number>(header.samples);
    for (let sample = 0; sample < header.samples; sample += 1) {
      values[sample] = flat[sample * 4 + index] as number;
    }
    channels[base] = values;
  }
  return channels;
}

function decodeScfBases(bytes: Uint8Array, header: ScfHeader): ScfDecoded {
  const major = Number.parseInt(header.version.charAt(0), 10);
  const positions = new Array<number>(header.bases);
  const quality = new Array<number>(header.bases);
  let baseCalls: string;
  if (major >= 3) {
    const probabilityOffset = header.basesOffset + header.bases * 4;
    const baseOffset = probabilityOffset + header.bases * 4;
    baseCalls = decodeLatin1Range(bytes, baseOffset, header.bases);
    for (let index = 0; index < header.bases; index += 1) {
      positions[index] = readU32BE(bytes, header.basesOffset + index * 4);
      const base = baseCalls.charAt(index).toUpperCase();
      const channel = TRACE_BASES.indexOf(base as TraceBase);
      quality[index] =
        channel >= 0 ? (bytes[probabilityOffset + channel * header.bases + index] as number) : 0;
    }
  } else {
    const characters = new Array<string>(header.bases);
    const probabilities = new Array<number>(4);
    for (let index = 0; index < header.bases; index += 1) {
      const record = header.basesOffset + index * 12;
      positions[index] = readU32BE(bytes, record);
      probabilities[0] = bytes[record + 4] as number;
      probabilities[1] = bytes[record + 5] as number;
      probabilities[2] = bytes[record + 6] as number;
      probabilities[3] = bytes[record + 7] as number;
      const character = String.fromCharCode(bytes[record + 8] as number);
      characters[index] = character;
      const channel = TRACE_BASES.indexOf(character.toUpperCase() as TraceBase);
      quality[index] = channel >= 0 ? (probabilities[channel] as number) : 0;
    }
    baseCalls = characters.join("");
  }
  return {
    baseCalls,
    positions,
    quality,
    channels: decodeScfChannels(bytes, header),
  };
}

function scfComments(bytes: Uint8Array, header: ScfHeader): Map<string, string> {
  const fields = new Map<string, string>();
  if (header.commentsSize === 0) {
    return fields;
  }
  const text = decodeLatin1Range(bytes, header.commentsOffset, header.commentsSize);
  for (const line of text.split(/\r?\n/u)) {
    const separator = line.indexOf("=");
    if (separator > 0) {
      const key = line.slice(0, separator).trim();
      const value = line.slice(separator + 1).trim();
      if (key.length > 0) {
        fields.set(key, value);
      }
    }
  }
  return fields;
}

function scfCommentText(bytes: Uint8Array, header: ScfHeader): string {
  if (header.commentsSize === 0) {
    return "";
  }
  return trimText(decodeLatin1Range(bytes, header.commentsOffset, header.commentsSize));
}

export function parseScf(bytes: Uint8Array, options?: TraceParseOptions): Trace {
  const header = parseScfHeader(bytes);
  const decoded = decodeScfBases(bytes, header);
  const comments = scfComments(bytes, header);
  const sampleName = comments.get("NAME") ?? "";
  const metadata: TraceMetadata = {
    version: header.version,
    sampleName,
    dyeSet: comments.get("DYEP") ?? "",
    machineModel: comments.get("MODL") ?? "",
    baseOrder: "ACGT",
    comment: scfCommentText(bytes, header),
  };
  return {
    format: "scf",
    name: options?.name ?? sampleName,
    baseCalls: decoded.baseCalls,
    positions: decoded.positions,
    quality: decoded.quality,
    channels: decoded.channels,
    sampleCount: header.samples,
    metadata,
  };
}

/** Auto-detect and decode an ABIF or SCF trace from its bytes. */
export function parseTrace(bytes: Uint8Array, options?: TraceParseOptions): Trace {
  if (bytes.length === 0) {
    throw new TraceParseError("science.trace.empty-input", "Trace input is empty", "$");
  }
  if (bytes.length < 4) {
    throw new TraceParseError(
      "science.trace.truncated-header",
      `Trace input is ${String(bytes.length)} bytes, too short for a format magic`,
      "$.magic",
    );
  }
  const magic = latin1(bytes, 0, 4);
  if (magic === ABIF_MAGIC) {
    return parseAb1(bytes, options);
  }
  if (magic === SCF_MAGIC) {
    return parseScf(bytes, options);
  }
  throw new TraceParseError(
    "science.trace.unknown-format",
    `Trace magic ${JSON.stringify(magic)} is neither ABIF nor .scf`,
    "$.magic",
  );
}
