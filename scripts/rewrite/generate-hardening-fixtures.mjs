/**
 * Deterministic performance fixture tiers for the R8b hardening slice.
 *
 * Every byte is derived from the fixed seed below and a small linear
 * congruential generator; there is no clock, locale, entropy source or network
 * input. The generator is deterministic across Node versions because it uses
 * only integer arithmetic and fixed string templates.
 *
 * The tiers are deliberately generated at test time instead of committed as
 * blobs: the large molecule is 250 kb and the annotation-heavy molecule carries
 * 2,000 annotations, which would bloat the repository for no review value. The
 * committed companion manifest (`tests/rewrite/performance/fixtures.manifest.json`)
 * records every size and SHA-256 so a silent change fails the harness.
 *
 * Run from the repository root:
 *
 *   node scripts/rewrite/generate-hardening-fixtures.mjs --out /tmp/opengene-fixtures
 *
 * The script is also imported by `tests/rewrite/performance/fixtures.ts`, which
 * adds the multi-document project container (it needs the TypeScript codecs).
 */
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const FIXTURE_SEED = 0x5eed_1a2b;

export const TIER_RESIDUES = Object.freeze({
  small: 5_000,
  medium: 50_000,
  large: 250_000,
  annotationHeavy: 5_000,
});

const ANNOTATION_COUNT = 2_000;
const ANNOTATION_FEATURE_COUNT = ANNOTATION_COUNT / 2;
const NAMESPACE = "http://www.snapgene.com/snapgene_data";
const BASES = "ACGT";

/** Small LCG: deterministic, integer-only, no Math.random. */
export function createRandom(seed = FIXTURE_SEED) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state;
  };
}

export function sequenceFor(residues, seed = FIXTURE_SEED) {
  const next = createRandom(seed);
  let out = "";
  for (let index = 0; index < residues; index += 1) {
    out += BASES[(next() >>> 8) % 4];
  }
  return out;
}

function encode(value) {
  return new TextEncoder().encode(value);
}

function tlv(type, payload) {
  const body = typeof payload === "string" ? encode(payload) : payload;
  const block = new Uint8Array(5 + body.length);
  block[0] = type;
  block[1] = (body.length >>> 24) & 0xff;
  block[2] = (body.length >>> 16) & 0xff;
  block[3] = (body.length >>> 8) & 0xff;
  block[4] = body.length & 0xff;
  block.set(body, 5);
  return block;
}

function concat(parts) {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function cookieBlock() {
  const payload = new Uint8Array(14);
  payload.set(encode("SnapGene"), 0);
  payload[8] = 0;
  payload[9] = 1;
  payload[10] = 0;
  payload[11] = 15;
  payload[12] = 0;
  payload[13] = 19;
  return tlv(0x09, payload);
}

function dnaBlock(residues, circular) {
  const body = new Uint8Array(1 + residues.length);
  body[0] = circular ? 0x01 : 0x00;
  body.set(encode(residues), 1);
  return tlv(0x00, body);
}

function featureXml(features) {
  const items = features.map((feature, index) => {
    const start = feature.start + 1;
    const end = feature.start + feature.length;
    return `<Feature recentID="${String(index + 1)}" name="${feature.name}" type="${feature.type}" directionality="1"><Segment range="${String(start)}-${String(end)}" color="${feature.color}" type="standard"/></Feature>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?><Features nextValidID="${String(features.length + 1)}" xmlns="${NAMESPACE}">${items.join("")}</Features>`;
}

function primerXml(primers) {
  const items = primers.map(
    (primer, index) =>
      `<Primer recentID="${String(index + 1)}" name="${primer.name}" sequence="${primer.sequence}"><BindingSite location="${String(primer.start)}-${String(primer.start + primer.sequence.length - 1)}" boundStrand="0" annealedBases="${primer.sequence}"/></Primer>`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?><Primers nextValidID="${String(primers.length + 1)}" xmlns="${NAMESPACE}"><HybridizationParams minContinuousMatchLen="15" minMeltingTemperature="55"/>${items.join("")}</Primers>`;
}

function annotations(residues, count) {
  const features = [];
  const primers = [];
  const featureCount = count / 2;
  const primerCount = count / 2;
  const step = Math.max(20, Math.floor(residues.length / (featureCount + 2)));
  for (let index = 0; index < featureCount; index += 1) {
    const length = 18 + (index % 24);
    const start = (index * step) % Math.max(1, residues.length - length - 1);
    features.push({
      start,
      length,
      name: `feature-${String(index + 1)}`,
      type: index % 5 === 0 ? "CDS" : "misc_feature",
      color: `#${(((index + 1) * 0x1f3a5b) & 0xff_ffff).toString(16).padStart(6, "0")}`,
    });
  }
  const primerLength = 20;
  for (let index = 0; index < primerCount; index += 1) {
    const start = (index * 2) % Math.max(1, residues.length - primerLength);
    primers.push({
      start,
      sequence: residues.slice(start, start + primerLength),
      name: `primer-${String(index + 1)}`,
    });
  }
  return { features, primers };
}

function snapgeneBytes(residues, circular, annotated) {
  const { features, primers } = annotated
    ? annotations(residues, ANNOTATION_COUNT)
    : {
        features: [
          { start: 0, length: 60, name: "tier feature", type: "CDS", color: "#112233" },
          {
            start: Math.floor(residues.length / 2),
            length: 45,
            name: "second feature",
            type: "misc_feature",
            color: "#445566",
          },
        ],
        primers: [],
      };
  const blocks = [cookieBlock(), dnaBlock(residues, circular), tlv(0x0a, featureXml(features))];
  if (primers.length > 0) {
    blocks.push(tlv(0x05, primerXml(primers)));
  }
  return concat(blocks);
}

function wrap(text, width) {
  const lines = [];
  for (let offset = 0; offset < text.length; offset += width) {
    lines.push(text.slice(offset, offset + width));
  }
  return lines;
}

function genbankText(name, residues, featureCount) {
  const features = [];
  const step = Math.floor(residues.length / (featureCount + 2));
  for (let index = 0; index < featureCount; index += 1) {
    const start = (index * step) % Math.max(1, residues.length - 70);
    const end = start + 60;
    features.push(
      [
        `     ${index % 2 === 0 ? "misc_feature" : "CDS"}     ${String(start + 1)}..${String(end)}`,
        `                     /label="gb-${String(index + 1)}"`,
        ...(index % 2 === 0 ? [] : [`                     /gene="gene-${String(index + 1)}"`]),
      ].join("\n"),
    );
  }
  const header = [
    `LOCUS       ${name} ${String(residues.length)} bp    DNA     circular SYN 12-NOV-2026`,
    `DEFINITION  deterministic R8b ${name} tier.`,
    "ACCESSION   .",
    "VERSION     .",
    "KEYWORDS    .",
    "SOURCE      synthetic construct",
    "  ORGANISM  synthetic construct",
    "            other sequences; artificial sequences.",
    "FEATURES             Location/Qualifiers",
    "     source          1.." + String(residues.length),
    '                     /organism="synthetic construct"',
    '                     /mol_type="genomic DNA"',
    ...features,
    "ORIGIN",
    ...wrap(residues.toLowerCase(), 60).map(
      (line, index) =>
        `        ${String(index * 60 + 1).padStart(9, " ")} ${line.match(/.{1,10}/gu)?.join(" ") ?? line}`,
    ),
    "//",
    "",
  ];
  return header.join("\n");
}

function fastaText(name, residues) {
  return [`>${name} dna deterministic R8b tier`, ...wrap(residues, 60), ""].join("\n");
}

function fastqText(name, residues) {
  const quality = residues
    .split("")
    .map((_, index) => String.fromCharCode(33 + 30 + ((index * 7) % 8)))
    .join("");
  return [`@${name} deterministic R8b tier`, residues, "+", quality, ""].join("\n");
}

function emblText(name, residues) {
  const featureLines = [
    "FT   source          1.." + String(residues.length),
    'FT                   /organism="synthetic construct"',
    'FT                   /mol_type="genomic DNA"',
    "FT   misc_feature    1..60",
    'FT                   /label="embl tier feature"',
  ];
  const sequenceLines = [];
  const prefix = "     ";
  for (let offset = 0; offset < residues.length; offset += 60) {
    const chunk = residues.slice(offset, offset + 60).toLowerCase();
    const groups = chunk.match(/.{1,10}/gu)?.join(" ") ?? chunk;
    const endText = String(Math.min(offset + 60, residues.length));
    const padding = " ".repeat(Math.max(1, 80 - prefix.length - groups.length - endText.length));
    sequenceLines.push(`${prefix}${groups}${padding}${endText}`);
  }
  return [
    `ID   ${name.toUpperCase()}; SV 1; circular; genomic DNA; STD; SYN; ${String(residues.length)} BP.`,
    "AC   X00002;",
    "SV   X00002.1",
    `DE   deterministic R8b ${name} EMBL tier`,
    "OS   synthetic construct",
    "XX",
    "FH   Key             Location/Qualifiers",
    "FH",
    ...featureLines,
    "XX",
    `SQ   Sequence ${String(residues.length)} BP;`,
    ...sequenceLines,
    "//",
    "",
  ].join("\n");
}

/**
 * Build every molecule fixture. Returns ordered `[path, bytes]` pairs so a
 * caller can hash them and the CLI can write them without re-deriving paths.
 */
export function buildMoleculeFixtures() {
  const files = new Map();
  const definitions = [
    ["small", TIER_RESIDUES.small, false],
    ["medium", TIER_RESIDUES.medium, false],
    ["large", TIER_RESIDUES.large, false],
    ["annotation-heavy", TIER_RESIDUES.annotationHeavy, true],
  ];
  for (const [tier, residues, annotated] of definitions) {
    const sequence = sequenceFor(residues, FIXTURE_SEED + residues);
    files.set(`dna/${tier}.dna`, snapgeneBytes(sequence, true, annotated));
    files.set(`fasta/${tier}.fasta`, encode(fastaText(tier, sequence)));
    files.set(`fastq/${tier}.fastq`, encode(fastqText(tier, sequence)));
    files.set(`embl/${tier}.embl`, encode(emblText(tier, sequence)));
    const featureCount = annotated ? ANNOTATION_FEATURE_COUNT : 2;
    files.set(`genbank/${tier}.gb`, encode(genbankText(tier, sequence, featureCount)));
  }
  return { files, seed: FIXTURE_SEED, tierResidues: TIER_RESIDUES };
}

export function describeFixtureFiles(files) {
  return [...files.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([path, bytes]) => ({
      path,
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    }));
}

function parseArgs(argv) {
  const options = { out: null };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--out") {
      options.out = argv[index + 1] ?? null;
      index += 1;
    }
  }
  return options;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const options = parseArgs(process.argv.slice(2));
  const target = options.out ?? join(process.cwd(), ".opengene-hardening-fixtures");
  const { files } = buildMoleculeFixtures();
  for (const [relative, bytes] of files) {
    const path = join(target, relative);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, bytes);
  }
  const manifest = {
    generator: "scripts/rewrite/generate-hardening-fixtures.mjs",
    seed: `0x${FIXTURE_SEED.toString(16)}`,
    tierResidues: TIER_RESIDUES,
    files: describeFixtureFiles(files),
  };
  await writeFile(
    join(target, "molecules.manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  process.stdout.write(`wrote ${String(files.size)} fixtures to ${target}\n`);
  for (const entry of manifest.files) {
    process.stdout.write(`${entry.path}\t${String(entry.bytes)}\t${entry.sha256}\n`);
  }
}
