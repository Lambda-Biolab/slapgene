/**
 * Trace decoder behaviour on synthetic ABIF/SCF files.
 *
 * The generated fixtures in `tests/science/fixtures/traces` prove the decoder
 * against hash-pinned trace files; this suite builds the bytes in-test so the
 * format-specification branches (signed 32-bit tags, pString metadata, SCF v2
 * records, absent optional tags and every named refusal) are reached with
 * computed expectations instead of a mutated fixture whose contents drift.
 *
 * Layout follows the same specification the reader documents: a 30-byte ABIF
 * header plus 28-byte directory entries with inline payloads up to four bytes,
 * and a big-endian SCF header with split sample/base/comment blocks.
 */
import { describe, expect, it } from "vitest";

import { parseAb1, parseScf, TRACE_LIMITS, TraceParseError } from "../src/trace.js";

const TRACE_BASES = ["A", "C", "G", "T"] as const;
type Base = (typeof TRACE_BASES)[number];

interface AbifTagSpec {
  readonly name: string;
  readonly number: number;
  readonly elementType: number;
  readonly elementSize: number;
  readonly count: number;
  readonly data: Uint8Array;
}

function ascii(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function uint16Bytes(values: readonly number[]): Uint8Array {
  const bytes = new Uint8Array(values.length * 2);
  const view = new DataView(bytes.buffer);
  values.forEach((value, index) => {
    view.setUint16(index * 2, value, false);
  });
  return bytes;
}

function int32Bytes(values: readonly number[]): Uint8Array {
  const bytes = new Uint8Array(values.length * 4);
  const view = new DataView(bytes.buffer);
  values.forEach((value, index) => {
    view.setInt32(index * 4, value, false);
  });
  return bytes;
}

function textTag(name: string, number: number, text: string, elementType = 2): AbifTagSpec {
  const data = ascii(text);
  return { name, number, elementType, elementSize: 1, count: data.length, data };
}

function uint16Tag(name: string, number: number, values: readonly number[]): AbifTagSpec {
  return {
    name,
    number,
    elementType: 3,
    elementSize: 2,
    count: values.length,
    data: uint16Bytes(values),
  };
}

function int32Tag(name: string, number: number, values: readonly number[]): AbifTagSpec {
  return {
    name,
    number,
    elementType: 5,
    elementSize: 4,
    count: values.length,
    data: int32Bytes(values),
  };
}

function channelTags(channels: Readonly<Record<Base, readonly number[]>>): AbifTagSpec[] {
  return [
    uint16Tag("DATA", 9, channels.G),
    uint16Tag("DATA", 10, channels.A),
    uint16Tag("DATA", 11, channels.T),
    uint16Tag("DATA", 12, channels.C),
  ];
}

function buildAbif(tags: readonly AbifTagSpec[], version = 101): Uint8Array {
  const directoryOffset = 30;
  const payloads: { readonly offset: number; readonly data: Uint8Array }[] = [];
  let cursor = directoryOffset + tags.length * 28;
  for (const tag of tags) {
    if (tag.data.length <= 4) {
      continue;
    }
    payloads.push({ offset: cursor, data: tag.data });
    cursor += tag.data.length;
  }

  const bytes = new Uint8Array(cursor);
  bytes.set(ascii("ABIF"), 0);
  const view = new DataView(bytes.buffer);
  view.setUint16(4, version, false);
  view.setUint16(16, 28, false);
  view.setUint32(18, tags.length, false);
  view.setUint32(26, directoryOffset, false);

  tags.forEach((tag, index) => {
    const entry = directoryOffset + index * 28;
    bytes.set(ascii(tag.name.padEnd(4, "\0")), entry);
    view.setUint32(entry + 4, tag.number, false);
    view.setUint16(entry + 8, tag.elementType, false);
    view.setUint16(entry + 10, tag.elementSize, false);
    view.setUint32(entry + 12, tag.count, false);
    view.setUint32(entry + 16, tag.data.length, false);
    if (tag.data.length <= 4) {
      bytes.set(tag.data, entry + 20);
      return;
    }
    const payload = payloads.shift() as { readonly offset: number; readonly data: Uint8Array };
    view.setUint32(entry + 20, payload.offset, false);
    bytes.set(payload.data, payload.offset);
  });
  return bytes;
}

function expectCode(action: () => unknown, code: string): TraceParseError {
  try {
    action();
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(TraceParseError);
    const failure = error as TraceParseError;
    expect(failure.code).toBe(code);
    return failure;
  }
  throw new Error(`Expected TraceParseError ${code}`);
}

const CHANNELS: Readonly<Record<Base, readonly number[]>> = {
  A: [10, 20, 30, 40],
  C: [11, 21, 31, 41],
  G: [12, 22, 32, 42],
  T: [13, 23, 33, 43],
};

describe("synthetic ABIF decoding", () => {
  it("decodes signed 32-bit peak positions including sign extension", () => {
    const bytes = buildAbif([
      textTag("PBAS", 1, "ACGT"),
      int32Tag("PLOC", 1, [5, -2, 12, 7]),
      ...channelTags(CHANNELS),
    ]);

    const trace = parseAb1(bytes);

    expect(trace.format).toBe("abi");
    expect(trace.baseCalls).toBe("ACGT");
    expect(trace.positions).toEqual([5, -2, 12, 7]);
    expect(trace.quality).toEqual([]);
    expect(trace.sampleCount).toBe(4);
    expect(trace.channels).toEqual(CHANNELS);
    expect(trace.name).toBe("");
    expect(trace.metadata).toEqual({
      version: "101",
      sampleName: "",
      dyeSet: "",
      machineModel: "",
      baseOrder: "",
      comment: "",
    });
  });

  it("decodes every metadata element type and the quality bytes", () => {
    const bytes = buildAbif([
      textTag("PBAS", 1, "ACGT"),
      textTag("SMPL", 1, "synthetic-sample", 1),
      textTag("DySN", 1, "\x07dye-set", 18),
      textTag("MODL", 1, "model-x", 19),
      textTag("FWO_", 1, "GATC", 2),
      textTag("CMNT", 1, "", 18),
      {
        name: "PCON",
        number: 2,
        elementType: 1,
        elementSize: 1,
        count: 4,
        data: Uint8Array.from([30, 20, 10, 40]),
      },
      ...channelTags(CHANNELS),
    ]);

    const trace = parseAb1(bytes, { name: "display" });

    expect(trace.name).toBe("display");
    expect(trace.quality).toEqual([30, 20, 10, 40]);
    expect(trace.metadata).toEqual({
      version: "101",
      sampleName: "synthetic-sample",
      dyeSet: "dye-set",
      machineModel: "model-x",
      baseOrder: "GATC",
      comment: "",
    });
    expect(trace.channels.T).toEqual(CHANNELS.T);
  });

  it("rejects an ABIF input whose magic is not ABIF once the header is long enough", () => {
    const failure = expectCode(() => parseAb1(new Uint8Array(30)), "science.trace.unknown-format");
    expect(failure.message).toBe('ABIF magic must be "ABIF"');
  });

  it("rejects an ABIF directory element size other than 28", () => {
    const bytes = buildAbif(channelTags(CHANNELS));
    new DataView(bytes.buffer).setUint16(16, 29, false);

    const failure = expectCode(() => parseAb1(bytes), "science.trace.invalid-directory");
    expect(failure.message).toBe("ABIF directory element size must be 28, received 29");
  });

  it("rejects an empty ABIF directory", () => {
    const failure = expectCode(() => parseAb1(buildAbif([])), "science.trace.invalid-directory");
    expect(failure.message).toBe("ABIF directory is empty");
  });

  it("rejects a directory entry whose element count exceeds its payload", () => {
    const bytes = buildAbif([
      { name: "DUMM", number: 1, elementType: 2, elementSize: 1, count: 3, data: ascii("AB") },
    ]);

    const failure = expectCode(() => parseAb1(bytes), "science.trace.inconsistent-lengths");
    expect(failure.message).toBe("ABIF tag DUMM1 declares 3 x 1 bytes in 2 bytes");
  });

  it("rejects a 16-bit integer tag with a four-byte element size", () => {
    const bytes = buildAbif([
      textTag("PBAS", 1, "ACGT"),
      {
        name: "DATA",
        number: 9,
        elementType: 3,
        elementSize: 4,
        count: 1,
        data: Uint8Array.from([0, 1, 0, 2]),
      },
    ]);

    const failure = expectCode(() => parseAb1(bytes), "science.trace.invalid-field");
    expect(failure.message).toBe("ABIF tag DATA9 has element type 3 but element size 4");
  });

  it("rejects a 32-bit integer tag with a two-byte element size", () => {
    const bytes = buildAbif([
      textTag("PBAS", 1, "ACGT"),
      {
        name: "DATA",
        number: 9,
        elementType: 5,
        elementSize: 2,
        count: 2,
        data: Uint8Array.from([0, 1, 0, 2]),
      },
    ]);

    const failure = expectCode(() => parseAb1(bytes), "science.trace.invalid-field");
    expect(failure.message).toBe("ABIF tag DATA9 has element type 5 but element size 2");
  });

  it("rejects an integer tag with an unsupported element type", () => {
    const bytes = buildAbif([
      textTag("PBAS", 1, "ACGT"),
      {
        name: "DATA",
        number: 9,
        elementType: 6,
        elementSize: 2,
        count: 2,
        data: Uint8Array.from([0, 1, 0, 2]),
      },
    ]);

    const failure = expectCode(() => parseAb1(bytes), "science.trace.invalid-field");
    expect(failure.message).toBe(
      "ABIF tag DATA9 uses unsupported element type 6 for an integer array",
    );
  });

  it("rejects a text tag with an unsupported element type", () => {
    const bytes = buildAbif([textTag("PBAS", 1, "ACGT", 7)]);

    const failure = expectCode(() => parseAb1(bytes), "science.trace.invalid-field");
    expect(failure.message).toBe("ABIF tag PBAS1 uses unsupported element type 7 for text");
  });

  it("rejects an ABIF base-call tag that decodes to an empty string", () => {
    const bytes = buildAbif([textTag("PBAS", 1, "")]);

    const failure = expectCode(() => parseAb1(bytes), "science.trace.invalid-field");
    expect(failure.message).toBe("ABIF base-call tag is empty");
  });

  it("rejects a quality tag with an unsupported element type", () => {
    const bytes = buildAbif([
      textTag("PBAS", 1, "ACGT"),
      {
        name: "PCON",
        number: 2,
        elementType: 3,
        elementSize: 2,
        count: 2,
        data: Uint8Array.from([0, 1, 0, 2]),
      },
    ]);

    const failure = expectCode(() => parseAb1(bytes), "science.trace.invalid-field");
    expect(failure.message).toBe("ABIF quality tag PCON2 uses unsupported element type 3");
  });

  it("rejects quality scores that do not pair with the base calls", () => {
    const bytes = buildAbif([
      textTag("PBAS", 1, "ACGT"),
      {
        name: "PCON",
        number: 2,
        elementType: 1,
        elementSize: 1,
        count: 3,
        data: Uint8Array.from([1, 2, 3]),
      },
    ]);

    const failure = expectCode(() => parseAb1(bytes), "science.trace.inconsistent-lengths");
    expect(failure.message).toBe("ABIF PCON2 has 3 entries for 4 base calls");
  });

  it("rejects a colour channel whose sample count differs from channel A", () => {
    const bytes = buildAbif([
      textTag("PBAS", 1, "ACGT"),
      uint16Tag("DATA", 9, CHANNELS.G),
      uint16Tag("DATA", 10, [10, 20, 30, 40, 50]),
      uint16Tag("DATA", 11, CHANNELS.T),
      uint16Tag("DATA", 12, CHANNELS.C),
    ]);

    const failure = expectCode(() => parseAb1(bytes), "science.trace.inconsistent-lengths");
    expect(failure.message).toBe("ABIF channel C does not have 5 samples");
  });

  it("rejects base calls above the declared ceiling", () => {
    const bytes = buildAbif([textTag("PBAS", 1, "A".repeat(TRACE_LIMITS.maxBases + 1))]);

    const failure = expectCode(() => parseAb1(bytes), "science.trace.size-limit");
    expect(failure.message).toBe(
      `ABIF declares ${String(TRACE_LIMITS.maxBases + 1)} base calls, above the ${String(
        TRACE_LIMITS.maxBases,
      )} cap`,
    );
  });
});

interface ScfSamples {
  readonly channels: Readonly<Record<Base, readonly number[]>>;
  readonly positions: readonly number[];
  readonly qualities: Readonly<Record<Base, readonly number[]>>;
  readonly baseCalls: string;
  readonly comments: string;
}

function encodeDoubleDelta(values: readonly number[], mask: number): number[] {
  let previous = 0;
  const differences = values.map((value) => {
    const encoded = (value - previous) & mask;
    previous = value;
    return encoded;
  });
  previous = 0;
  return differences.map((value) => {
    const encoded = (value - previous) & mask;
    previous = value;
    return encoded;
  });
}

function buildScfV3(samples: ScfSamples): Uint8Array {
  const count = samples.channels.A.length;
  const sampleSize = 2;
  const samplesOffset = 128;
  const samplesLength = count * 4 * sampleSize;
  const basesOffset = samplesOffset + samplesLength;
  const probabilityOffset = basesOffset + samples.baseCalls.length * 4;
  const callsOffset = probabilityOffset + samples.baseCalls.length * 4;
  const commentsOffset = callsOffset + samples.baseCalls.length;
  const bytes = new Uint8Array(commentsOffset + samples.comments.length);
  const view = new DataView(bytes.buffer);

  bytes.set(ascii(".scf"), 0);
  view.setUint32(4, count, false);
  view.setUint32(8, samplesOffset, false);
  view.setUint32(12, samples.baseCalls.length, false);
  view.setUint32(24, basesOffset, false);
  view.setUint32(28, samples.comments.length, false);
  view.setUint32(32, commentsOffset, false);
  bytes.set(ascii("3.00"), 36);
  view.setUint32(40, sampleSize, false);

  TRACE_BASES.forEach((base, channel) => {
    const encoded = encodeDoubleDelta(samples.channels[base], 0xffff);
    const start = samplesOffset + channel * count * sampleSize;
    encoded.forEach((value, index) => {
      view.setUint16(start + index * sampleSize, value, false);
    });
    samples.qualities[base].forEach((quality, index) => {
      bytes[probabilityOffset + channel * samples.baseCalls.length + index] = quality;
    });
  });

  samples.positions.forEach((position, index) => {
    view.setUint32(basesOffset + index * 4, position, false);
  });
  bytes.set(ascii(samples.baseCalls), callsOffset);
  bytes.set(ascii(samples.comments), commentsOffset);
  return bytes;
}

function buildScfV2(samples: ScfSamples): Uint8Array {
  const count = samples.channels.A.length;
  const samplesOffset = 128;
  const samplesLength = count * 4;
  const basesOffset = samplesOffset + samplesLength;
  const commentsOffset = basesOffset + samples.baseCalls.length * 12;
  const bytes = new Uint8Array(commentsOffset + samples.comments.length);
  const view = new DataView(bytes.buffer);

  bytes.set(ascii(".scf"), 0);
  view.setUint32(4, count, false);
  view.setUint32(8, samplesOffset, false);
  view.setUint32(12, samples.baseCalls.length, false);
  view.setUint32(24, basesOffset, false);
  view.setUint32(28, samples.comments.length, false);
  view.setUint32(32, commentsOffset, false);
  bytes.set(ascii("2.00"), 36);
  view.setUint32(40, 1, false);

  for (let index = 0; index < count; index += 1) {
    TRACE_BASES.forEach((base, channel) => {
      bytes[samplesOffset + (index * 4 + channel)] = samples.channels[base][index] as number;
    });
  }

  for (let index = 0; index < samples.baseCalls.length; index += 1) {
    const record = basesOffset + index * 12;
    view.setUint32(record, samples.positions[index] as number, false);
    TRACE_BASES.forEach((base, channel) => {
      bytes[record + 4 + channel] = samples.qualities[base][index] as number;
    });
    bytes[record + 8] = samples.baseCalls.charCodeAt(index);
  }
  bytes.set(ascii(samples.comments), commentsOffset);
  return bytes;
}

const SCF_CHANNELS: Readonly<Record<Base, readonly number[]>> = {
  A: [100, 200, 300, 400],
  C: [101, 201, 301, 401],
  G: [102, 202, 302, 402],
  T: [103, 203, 303, 403],
};

describe("synthetic SCF decoding", () => {
  it("decodes a v3 file with double-delta samples, split probabilities and comments", () => {
    const bytes = buildScfV3({
      channels: SCF_CHANNELS,
      positions: [5, 12, 19, 26],
      qualities: {
        A: [1, 2, 3, 4],
        C: [5, 6, 7, 8],
        G: [9, 10, 11, 12],
        T: [13, 14, 15, 16],
      },
      baseCalls: "ACGT",
      comments: "NAME=synthetic-v3\nDYEP=dye-set\nMODL=model-x\n", // pragma: allowlist secret (synthetic metadata)
    });

    const trace = parseScf(bytes);

    expect(trace.format).toBe("scf");
    expect(trace.baseCalls).toBe("ACGT");
    expect(trace.positions).toEqual([5, 12, 19, 26]);
    expect(trace.quality).toEqual([1, 6, 11, 16]);
    expect(trace.channels).toEqual(SCF_CHANNELS);
    expect(trace.sampleCount).toBe(4);
    expect(trace.name).toBe("synthetic-v3");
    expect(trace.metadata).toEqual({
      version: "3.00",
      sampleName: "synthetic-v3",
      dyeSet: "dye-set",
      machineModel: "model-x",
      baseOrder: "ACGT",
      comment: "NAME=synthetic-v3\nDYEP=dye-set\nMODL=model-x", // pragma: allowlist secret (synthetic metadata)
    });
  });

  it("decodes a v2 file with interleaved samples and 12-byte base records", () => {
    const qualities: Record<Base, number[]> = { A: [], C: [], G: [], T: [] };
    for (let index = 0; index < 4; index += 1) {
      TRACE_BASES.forEach((base, channel) => {
        qualities[base].push(10 * index + channel + 1);
      });
    }
    const bytes = buildScfV2({
      channels: {
        A: [4, 8, 12, 16],
        C: [5, 9, 13, 17],
        G: [6, 10, 14, 18],
        T: [7, 11, 15, 19],
      },
      positions: [10, 20, 30, 40],
      qualities,
      baseCalls: "ACNT",
      comments: "",
    });

    const trace = parseScf(bytes);

    expect(trace.baseCalls).toBe("ACNT");
    expect(trace.positions).toEqual([10, 20, 30, 40]);
    expect(trace.quality).toEqual([1, 12, 0, 34]);
    expect(trace.channels).toEqual({
      A: [4, 8, 12, 16],
      C: [5, 9, 13, 17],
      G: [6, 10, 14, 18],
      T: [7, 11, 15, 19],
    });
    expect(trace.name).toBe("");
    expect(trace.metadata).toEqual({
      version: "2.00",
      sampleName: "",
      dyeSet: "",
      machineModel: "",
      baseOrder: "ACGT",
      comment: "",
    });
  });

  it("rejects an SCF input whose magic is not .scf once the header is long enough", () => {
    const bytes = buildScfV2({
      channels: SCF_CHANNELS,
      positions: [1, 2, 3, 4],
      qualities: { A: [1, 1, 1, 1], C: [1, 1, 1, 1], G: [1, 1, 1, 1], T: [1, 1, 1, 1] },
      baseCalls: "ACGT",
      comments: "",
    });
    bytes.set(ascii(".scx"), 0);

    const failure = expectCode(() => parseScf(bytes), "science.trace.unknown-format");
    expect(failure.message).toBe('SCF magic must be ".scf"');
  });

  it("rejects an SCF sample size that is neither one nor two bytes", () => {
    const bytes = buildScfV2({
      channels: SCF_CHANNELS,
      positions: [1, 2, 3, 4],
      qualities: { A: [1, 1, 1, 1], C: [1, 1, 1, 1], G: [1, 1, 1, 1], T: [1, 1, 1, 1] },
      baseCalls: "ACGT",
      comments: "",
    });
    new DataView(bytes.buffer).setUint32(40, 3, false);

    const failure = expectCode(() => parseScf(bytes), "science.trace.invalid-field");
    expect(failure.message).toBe("SCF sample size must be 1 or 2 bytes, received 3");
  });

  it("rejects an SCF base count above the declared ceiling", () => {
    const bytes = buildScfV2({
      channels: SCF_CHANNELS,
      positions: [1, 2, 3, 4],
      qualities: { A: [1, 1, 1, 1], C: [1, 1, 1, 1], G: [1, 1, 1, 1], T: [1, 1, 1, 1] },
      baseCalls: "ACGT",
      comments: "",
    });
    new DataView(bytes.buffer).setUint32(12, TRACE_LIMITS.maxBases + 1, false);

    const failure = expectCode(() => parseScf(bytes), "science.trace.size-limit");
    expect(failure.message).toBe(
      `SCF declares ${String(TRACE_LIMITS.maxBases + 1)} base calls, above the ${String(
        TRACE_LIMITS.maxBases,
      )} cap`,
    );
  });
});
