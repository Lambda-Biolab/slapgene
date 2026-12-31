/**
 * Committed malformed-input corpus for R8b.
 *
 * Each entry is a small hostile byte sequence aimed at one codec. The corpus is
 * intentionally committed (not generated at test time) so a reviewer can read
 * the exact bytes; this script reproduces them and the manifest. Run from the
 * repository root:
 *
 *   node tests/rewrite/malformed/make-corpus.mjs
 *
 * Every case names the diagnostic a correct parser must emit. Bounds are
 * deliberately generous (a malformed file must be fast, not merely bounded);
 * a case that needs more than the bound is a hang regressing, not a budget.
 */
import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { zipSync } from "fflate";
import { compress, initWasmSync } from "lzma-wasm";

initWasmSync();

const here = fileURLToPath(new URL(".", import.meta.url));
const corpusDir = join(here, "corpus");
const namespace = "http://www.snapgene.com/snapgene_data";
const encoder = new TextEncoder();

function bytes(value) {
  return typeof value === "string" ? encoder.encode(value) : value;
}

function concat(parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function tlv(type, payload) {
  const body = bytes(payload);
  return concat([Uint8Array.of(type), uint32be(body.length), body]);
}

function uint32be(value) {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, false);
  return out;
}

function cookie() {
  const payload = new Uint8Array(14);
  payload.set(encoder.encode("SnapGene"), 0);
  payload[9] = 1;
  payload[11] = 15;
  payload[13] = 19;
  return tlv(0x09, payload);
}

function dnaBlock(residues) {
  return tlv(0x00, concat([Uint8Array.of(0x01), bytes(residues)]));
}

function featureBlock(inner) {
  return tlv(
    0x0a,
    `<?xml version="1.0" encoding="UTF-8"?><Features nextValidID="2" xmlns="${namespace}">${inner}</Features>`,
  );
}

function validDna(extra = []) {
  return concat([
    cookie(),
    dnaBlock("ATGCGTACGTTAGCGATC"),
    featureBlock(
      '<Feature recentID="1" name="f" type="misc_feature" directionality="1"><Segment range="1-5" color="#112233" type="standard"/></Feature>',
    ),
    ...extra,
  ]);
}

function zip(entries) {
  return zipSync(entries, { level: 9 });
}

export function crc32(data) {
  let crc = 0xffff_ffff;
  for (let index = 0; index < data.length; index += 1) {
    crc ^= data[index];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb8_8320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffff_ffff) >>> 0;
}

function eocdOffset(data) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let offset = data.length - 22; offset >= 0; offset -= 1) {
    if (view.getUint32(offset, true) === 0x0605_4b50) {
      if (offset + 22 + view.getUint16(offset + 20, true) === data.length) return offset;
    }
  }
  throw new Error("no EOCD");
}

function centralEntries(data) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const eocd = eocdOffset(data);
  const count = view.getUint16(eocd + 10, true);
  let cursor = view.getUint32(eocd + 16, true);
  const entries = [];
  for (let index = 0; index < count; index += 1) {
    if (view.getUint32(cursor, true) !== 0x0201_4b50) throw new Error("bad central entry");
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    entries.push({
      offset: cursor,
      length: 46 + nameLength + extraLength + commentLength,
      name: new TextDecoder().decode(data.subarray(cursor + 46, cursor + 46 + nameLength)),
    });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return { entries, eocd };
}

function duplicateFirstEntry(data) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const { entries, eocd } = centralEntries(data);
  const first = entries[0];
  if (first === undefined) throw new Error("no entries");
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  const out = new Uint8Array(data.length + first.length);
  out.set(data.subarray(0, centralOffset + centralSize), 0);
  out.set(data.subarray(first.offset, first.offset + first.length), centralOffset + centralSize);
  out.set(data.subarray(eocd), centralOffset + centralSize + first.length);
  const outView = new DataView(out.buffer);
  const newEocd = centralOffset + centralSize + first.length;
  outView.setUint16(newEocd + 8, entries.length + 1, true);
  outView.setUint16(newEocd + 10, entries.length + 1, true);
  outView.setUint32(newEocd + 12, centralSize + first.length, true);
  return out;
}

/** Patch the uncompressed-size field of the first central-directory entry. */
function patchUncompressedSize(data, declared) {
  const out = new Uint8Array(data);
  const { entries } = centralEntries(out);
  const first = entries[0];
  if (first === undefined) throw new Error("no entries");
  new DataView(out.buffer).setUint32(first.offset + 24, declared, true);
  return out;
}

function xz(value) {
  return compress(typeof value === "string" ? encoder.encode(value) : value, {
    format: "xz",
    level: 6,
  });
}

function historySubrecord(tag, data) {
  return concat([Uint8Array.of(tag), uint32be(data.length), data]);
}

function historyRecord(nodeId, manipulationXml, snapshotXml) {
  const manipulation = typeof manipulationXml === "string" ? xz(manipulationXml) : manipulationXml;
  const snapshot = typeof snapshotXml === "string" ? xz(snapshotXml) : snapshotXml;
  return concat([
    uint32be(nodeId),
    historySubrecord(0x1d, manipulation),
    historySubrecord(0x1e, snapshot),
  ]);
}

function nodeXml(nodeId, parentId) {
  const parent = parentId === undefined ? "" : ` parentId="${String(parentId)}"`;
  return `<Node nodeId="${String(nodeId)}"${parent} timestamp="2026-01-01T00:00:00+00:00"><residues>ATGCGTACGTTAGCGATC</residues></Node>`;
}

function patchDictionary(stream, code) {
  const out = new Uint8Array(stream);
  if (out[12] !== 2 || out[13] !== 0 || out[14] !== 0x21 || out[15] !== 1) {
    throw new Error("unexpected XZ block shape");
  }
  out[16] = code;
  const crcOffset = 12 + (out[12] + 1) * 4 - 4;
  new DataView(out.buffer).setUint32(crcOffset, crc32(out.subarray(12, crcOffset)), true);
  return out;
}

const oversized = "A".repeat(1_000_001);

function fastaOversized() {
  return `>oversized dna\n${oversized}\n`;
}

function genbankOversized() {
  const lines = [];
  for (let offset = 0; offset < oversized.length; offset += 60) {
    lines.push(
      `        ${String(offset + 1).padStart(9, " ")} ${oversized.slice(offset, offset + 60).toLowerCase()}`,
    );
  }
  return [
    `LOCUS       oversized ${String(oversized.length)} bp    DNA     circular SYN 12-NOV-2026`,
    "DEFINITION  oversized record.",
    "ORIGIN",
    ...lines,
    "//",
    "",
  ].join("\n");
}

function emblOversized() {
  const lines = [];
  for (let offset = 0; offset < oversized.length; offset += 60) {
    lines.push(
      `     ${oversized.slice(offset, offset + 60).toLowerCase()} ${String(Math.min(offset + 60, oversized.length))}`,
    );
  }
  return [
    `ID   OVERSIZE; SV 1; circular; genomic DNA; STD; SYN; ${String(oversized.length)} BP.`,
    "XX",
    `SQ   Sequence ${String(oversized.length)} BP;`,
    ...lines,
    "//",
    "",
  ].join("\n");
}

function fastqOversized() {
  return `@oversized\n${oversized}\n+\n${"I".repeat(oversized.length)}\n`;
}

export function validProject() {
  return zip({
    "manifest.json": encoder.encode(
      JSON.stringify({
        schemaVersion: 1,
        formatVersion: 2,
        projectId: "malformed-corpus",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        documents: [],
      }),
    ),
    "documents/x.json": encoder.encode("{}"),
  });
}

function buildCases() {
  const cases = [];
  const add = (id, codec, file, code, extra = {}) =>
    cases.push({
      id,
      codec,
      file,
      code,
      maxMilliseconds: 3_000,
      description: extra.description ?? "",
      ...extra,
    });

  // SnapGene .dna -----------------------------------------------------------
  add("dna-empty", "dna", "dna/empty.dna", "codec.dna.empty-file", {
    description: "zero-byte file",
  });
  add("dna-truncated-tlv-header", "dna", "dna/truncated-header.dna", "codec.dna.truncated-block", {
    description: "packet header declares 14 payload bytes with none present",
  });
  add(
    "dna-declared-length-lie",
    "dna",
    "dna/declared-length-lie.dna",
    "codec.dna.truncated-block",
    { description: "DNA packet declares 1,000,000 bytes over a 17-byte payload" },
  );
  add(
    "dna-duplicate-feature-packets",
    "dna",
    "dna/duplicate-features.dna",
    "codec.dna.multiple-feature-packets",
    { description: "two 0x0A feature packets" },
  );
  add("dna-nul-in-xml", "dna", "dna/nul-features.dna", "codec.xml.invalid", {
    description: "NUL byte inside the feature XML",
  });
  add("dna-non-utf8-xml", "dna", "dna/non-utf8-features.dna", "codec.dna.features-xml-invalid", {
    description: "0xFF in the feature XML is invalid UTF-8",
  });
  add("dna-oversized-residues", "dna", "dna/oversized.dna", "codec.dna.residues-too-long", {
    description: "1,000,001 residues exceed the core 1,000,000 ceiling",
  });

  // GenBank ----------------------------------------------------------------
  add("genbank-empty", "genbank", "genbank/empty.gb", "codec.genbank.empty-file", {
    description: "zero-byte file",
  });
  add(
    "genbank-truncated-header",
    "genbank",
    "genbank/truncated-header.gb",
    "codec.genbank.sequence-missing",
    { description: "LOCUS line with no sequence or terminator" },
  );
  add(
    "genbank-declared-length-lie",
    "genbank",
    "genbank/declared-length-lie.gb",
    "codec.genbank.length-mismatch",
    { description: "LOCUS declares 1,000 bp; ORIGIN carries 10" },
  );
  add("genbank-nul-byte", "genbank", "genbank/nul-byte.gb", "codec.genbank.invalid-residues", {
    description: "NUL byte in the sequence block",
  });
  add(
    "genbank-oversized-residues",
    "genbank",
    "genbank/oversized.gb",
    "codec.genbank.residues-too-long",
    { description: "1,000,001 residues" },
  );

  // FASTA ------------------------------------------------------------------
  add("fasta-empty", "fasta", "fasta/empty.fasta", "codec.fasta.empty-file");
  add("fasta-truncated-header", "fasta", "fasta/truncated-header.fasta", "codec.fasta.missing-id", {
    description: "bare '>' with no identifier",
  });
  add("fasta-nul-byte", "fasta", "fasta/nul-byte.fasta", "codec.fasta.invalid-residues", {
    description: "NUL byte inside residues",
  });
  add("fasta-oversized-record", "fasta", "fasta/oversized.fasta", "codec.fasta.residues-too-long");

  // FASTQ ------------------------------------------------------------------
  add("fastq-empty", "fastq", "fastq/empty.fastq", "codec.fastq.empty-file");
  add("fastq-truncated-record", "fastq", "fastq/truncated.fastq", "codec.fastq.truncated", {
    description: "record ends after the '+' line",
  });
  add(
    "fastq-quality-length-lie",
    "fastq",
    "fastq/quality-length-lie.fastq",
    "codec.fastq.quality-length-mismatch",
    { description: "8 residues with a 4-character quality string" },
  );
  add("fastq-nul-quality", "fastq", "fastq/nul-byte.fastq", "codec.fastq.quality-out-of-range", {
    description: "NUL in the quality block",
  });
  add("fastq-oversized-record", "fastq", "fastq/oversized.fastq", "codec.fastq.residues-too-long");

  // EMBL -------------------------------------------------------------------
  add("embl-empty", "embl", "embl/empty.embl", "codec.embl.empty-file");
  add(
    "embl-truncated-header",
    "embl",
    "embl/truncated-header.embl",
    "codec.embl.missing-terminator",
    {
      description: "ID line with no SQ block or '//' terminator",
    },
  );
  add(
    "embl-declared-length-lie",
    "embl",
    "embl/declared-length-lie.embl",
    "codec.embl.length-mismatch",
    { description: "ID declares 1,000 BP; SQ carries 10" },
  );
  add("embl-nul-byte", "embl", "embl/nul-byte.embl", "codec.embl.invalid-residues", {
    description: "NUL byte inside the sequence block",
  });
  add("embl-oversized-record", "embl", "embl/oversized.embl", "codec.embl.residues-too-long");

  // Project container ------------------------------------------------------
  const validProjectBytes = validProject();
  add("project-truncated", "project", "project/truncated.opengene", "codec.project.unreadable", {
    description: "valid archive cut to 40 bytes",
  });
  add(
    "project-duplicate-entry",
    "project",
    "project/duplicate-entry.opengene",
    "codec.project.duplicate-entry",
  );
  add(
    "project-zip-bomb",
    "project",
    "project/zip-bomb.opengene",
    "codec.project.compression-ratio",
    {
      description: "one 64 MiB zero entry at a >1000:1 expansion ratio",
    },
  );
  add(
    "project-path-traversal",
    "project",
    "project/traversal.opengene",
    "codec.project.unsafe-entry",
    {
      description: "'../evil' entry name",
    },
  );
  add(
    "project-nul-entry-name",
    "project",
    "project/nul-entry.opengene",
    "codec.project.unsafe-entry",
    {
      description: "entry name containing a NUL byte",
    },
  );
  add(
    "project-oversized-entry",
    "project",
    "project/oversized-entry.opengene",
    "codec.project.entry-too-large",
    { description: "central directory declares a 100 MiB uncompressed entry" },
  );
  add(
    "project-missing-manifest",
    "project",
    "project/missing-manifest.opengene",
    "codec.project.manifest-missing",
  );
  add(
    "project-invalid-json",
    "project",
    "project/invalid-json.opengene",
    "codec.project.invalid-json",
    {
      description: "manifest.json is '{'",
    },
  );

  // SnapGene 0x0B history decoder -----------------------------------------
  add(
    "history-truncated-node",
    "history",
    "history/truncated-node.bin",
    "codec.history.truncated-node",
    {
      description: "subrecord header declares 1,000 bytes past the payload",
    },
  );
  add(
    "history-duplicate-node-id",
    "history",
    "history/duplicate-node-id.bin",
    "codec.history.duplicate-node-id",
  );
  add(
    "history-xz-size-bomb",
    "history",
    "history/xz-size-bomb.bin",
    "codec.history.snapshot-too-large",
    {
      description: "XZ snapshot declares 3 MiB against the 2 MiB snapshot limit",
    },
  );
  add(
    "history-xz-ratio-bomb",
    "history",
    "history/xz-ratio-bomb.bin",
    "codec.history.snapshot-ratio-exceeded",
  );
  add("history-non-utf8-xml", "history", "history/non-utf8-xml.bin", "codec.history.xml-not-utf8");
  add(
    "history-dictionary-too-large",
    "history",
    "history/dictionary-too-large.bin",
    "codec.history.xz-dictionary-too-large",
  );
  add("history-invalid-xz", "history", "history/invalid-xz.bin", "codec.history.xz-invalid");

  const files = new Map();
  files.set("dna/empty.dna", new Uint8Array(0));
  files.set("dna/truncated-header.dna", Uint8Array.from([0x09, 0x00, 0x00, 0x00, 14]));
  files.set(
    "dna/declared-length-lie.dna",
    concat([
      cookie(),
      Uint8Array.from([0x00, 0x00, 0x0f, 0x42, 0x40]),
      bytes("ATGCGTACGTTAGCGATC"),
    ]),
  );
  files.set(
    "dna/duplicate-features.dna",
    validDna([
      featureBlock(
        '<Feature recentID="2" name="g" type="misc_feature"><Segment range="2-6" type="standard"/></Feature>',
      ),
    ]),
  );
  const nulFeature = concat([
    encoder.encode(
      `<?xml version="1.0" encoding="UTF-8"?><Features nextValidID="2" xmlns="${namespace}"><Feature recentID="1" name="a\u0000b" type="misc_feature" directionality="1"><Segment range="1-5" color="#112233" type="standard"/></Feature></Features>`,
    ),
  ]);
  files.set(
    "dna/nul-features.dna",
    concat([cookie(), dnaBlock("ATGCGTACGTTAGCGATC"), tlv(0x0a, nulFeature)]),
  );
  const nonUtf8 = concat([
    encoder.encode(
      `<?xml version="1.0" encoding="UTF-8"?><Features nextValidID="2" xmlns="${namespace}"><Feature recentID="1" name="`,
    ),
    Uint8Array.of(0xff, 0xfe),
    encoder.encode(
      `" type="misc_feature" directionality="1"><Segment range="1-5" color="#112233" type="standard"/></Feature></Features>`,
    ),
  ]);
  files.set(
    "dna/non-utf8-features.dna",
    concat([cookie(), dnaBlock("ATGCGTACGTTAGCGATC"), tlv(0x0a, nonUtf8)]),
  );
  files.set("dna/oversized.dna", concat([cookie(), dnaBlock(oversized)]));

  files.set("genbank/empty.gb", new Uint8Array(0));
  files.set("genbank/truncated-header.gb", encoder.encode("LOCUS       broken\n"));
  files.set(
    "genbank/declared-length-lie.gb",
    encoder.encode(
      [
        "LOCUS       broken 1000 bp    DNA     linear   SYN 12-NOV-2026",
        "DEFINITION  length lie.",
        "ORIGIN",
        "        1 atgcgtacgt",
        "//",
        "",
      ].join("\n"),
    ),
  );
  files.set(
    "genbank/nul-byte.gb",
    concat([
      encoder.encode(
        [
          "LOCUS       nul 24 bp    DNA     linear   SYN 12-NOV-2026",
          "DEFINITION  nul byte.",
          "ORIGIN",
          "        1 atgcgtacgt",
        ].join("\n") + "\n",
      ),
      Uint8Array.of(0x00),
      encoder.encode("\n//\n"),
    ]),
  );
  files.set("genbank/oversized.gb", encoder.encode(genbankOversized()));

  files.set("fasta/empty.fasta", new Uint8Array(0));
  files.set("fasta/truncated-header.fasta", encoder.encode(">\nACGT\n"));
  files.set(
    "fasta/nul-byte.fasta",
    concat([encoder.encode(">nul dna\nACGT"), Uint8Array.of(0x00), encoder.encode("ACGT\n")]),
  );
  files.set("fasta/oversized.fasta", encoder.encode(fastaOversized()));

  files.set("fastq/empty.fastq", new Uint8Array(0));
  files.set("fastq/truncated.fastq", encoder.encode("@read\nACGT\n+\n"));
  files.set("fastq/quality-length-lie.fastq", encoder.encode("@read\nACGTACGT\n+\nIIIIIIIIIIII\n"));
  files.set(
    "fastq/nul-byte.fastq",
    concat([encoder.encode("@read\nACGT\n+\nII"), Uint8Array.of(0x00), encoder.encode("I\n")]),
  );
  files.set("fastq/oversized.fastq", encoder.encode(fastqOversized()));

  files.set("embl/empty.embl", new Uint8Array(0));
  files.set(
    "embl/truncated-header.embl",
    encoder.encode("ID   BROKEN; SV 1; linear; genomic DNA; STD; SYN; 10 BP.\nXX\n"),
  );
  files.set(
    "embl/declared-length-lie.embl",
    encoder.encode(
      [
        "ID   LIE; SV 1; linear; genomic DNA; STD; SYN; 1000 BP.",
        "XX",
        "SQ   Sequence 1000 BP;",
        "     atgcgtacgt                                                             10",
        "//",
        "",
      ].join("\n"),
    ),
  );
  files.set(
    "embl/nul-byte.embl",
    concat([
      encoder.encode(
        [
          "ID   NUL; SV 1; linear; genomic DNA; STD; SYN; 24 BP.",
          "XX",
          "SQ   Sequence 24 BP;",
          "     atgcgtacgt",
        ].join("\n") + "\n",
      ),
      Uint8Array.of(0x00),
      encoder.encode("\n//\n"),
    ]),
  );
  files.set("embl/oversized.embl", encoder.encode(emblOversized()));

  files.set("project/truncated.opengene", validProjectBytes.subarray(0, 40));
  files.set("project/duplicate-entry.opengene", duplicateFirstEntry(validProjectBytes));
  files.set(
    "project/zip-bomb.opengene",
    zip({
      "manifest.json": encoder.encode("{}"),
      "documents/bomb.json": new Uint8Array(64 * 1024 * 1024),
    }),
  );
  files.set(
    "project/traversal.opengene",
    zip({ "manifest.json": encoder.encode("{}"), "../evil.json": encoder.encode("x") }),
  );
  files.set(
    "project/nul-entry.opengene",
    zip({ "manifest.json": encoder.encode("{}"), "bad\u0000name.json": encoder.encode("x") }),
  );
  files.set(
    "project/oversized-entry.opengene",
    patchUncompressedSize(validProjectBytes, 100 * 1024 * 1024),
  );
  files.set("project/missing-manifest.opengene", zip({ "documents/x.json": encoder.encode("{}") }));
  files.set("project/invalid-json.opengene", zip({ "manifest.json": encoder.encode("{") }));

  const manipulation = "<Manipulation/>";
  files.set(
    "history/truncated-node.bin",
    concat([uint32be(1), Uint8Array.of(0x1e), uint32be(1000)]),
  );
  files.set(
    "history/duplicate-node-id.bin",
    concat([
      historyRecord(1, manipulation, nodeXml(1)),
      historyRecord(1, manipulation, nodeXml(1)),
    ]),
  );
  files.set(
    "history/xz-size-bomb.bin",
    historyRecord(1, manipulation, xz(new Uint8Array(3 * 1024 * 1024))),
  );
  files.set(
    "history/xz-ratio-bomb.bin",
    historyRecord(1, manipulation, xz(new Uint8Array(1_500_000))),
  );
  files.set(
    "history/non-utf8-xml.bin",
    historyRecord(
      1,
      manipulation,
      xz(
        concat([
          encoder.encode(
            '<Node nodeId="1" timestamp="2026-01-01T00:00:00+00:00"><residues>ATGCGTACGTTAGCGATC</residues><Metadata><Item key="',
          ),
          Uint8Array.of(0xff, 0xfe),
          encoder.encode('">x</Item></Metadata></Node>'),
        ]),
      ),
    ),
  );
  files.set(
    "history/dictionary-too-large.bin",
    concat([
      uint32be(1),
      historySubrecord(0x1d, xz(manipulation)),
      historySubrecord(0x1e, patchDictionary(xz(nodeXml(1)), 40)),
    ]),
  );
  files.set(
    "history/invalid-xz.bin",
    concat([
      uint32be(1),
      historySubrecord(0x1d, xz(manipulation)),
      historySubrecord(0x1e, encoder.encode("not-an-xz-stream")),
    ]),
  );

  return { cases, files };
}

export function buildCorpus() {
  const { cases, files } = buildCases();
  const manifest = {
    generator: "tests/rewrite/malformed/make-corpus.mjs",
    maxRssMegabytes: 1536,
    cases: cases.map((entry) => {
      const data = files.get(entry.file);
      if (data === undefined) throw new Error(`no corpus bytes for ${entry.file}`);
      return {
        ...entry,
        bytes: data.length,
        sha256: createHash("sha256").update(data).digest("hex"),
      };
    }),
  };
  return { manifest, files };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { manifest, files } = buildCorpus();
  await rm(corpusDir, { recursive: true, force: true });
  for (const [relative, data] of files) {
    const path = join(corpusDir, relative);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, data);
  }
  await writeFile(join(here, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  process.stdout.write(`wrote ${String(files.size)} corpus files\n`);
  for (const entry of manifest.cases) {
    process.stdout.write(`${entry.codec}\t${entry.id}\t${entry.code}\t${String(entry.bytes)}\n`);
  }
}
