/**
 * Regenerate the multi-record FASTA, FASTQ and EMBL fixtures used by the R6c-1
 * tests, together with their provenance records.
 *
 * The sequences are authored here (not copied from a vendor file) and the
 * features, qualifier order and quality strings are chosen to exercise joins,
 * complements, ambiguous IUPAC residues and Phred boundaries. Run from the
 * repository root:
 *
 *   node packages/formats/scripts/make-sequence-format-fixtures.mjs
 */
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const fixtureDir = `${here}/../test/fixtures`;

const BASE = "ATGCGTACGTTAGCGATC".repeat(15).slice(0, 240);

const fasta = [
  ">fasta_record_1 dna primary record",
  BASE.slice(0, 120),
  ">fasta_record_2 second dna record",
  BASE.slice(120, 210),
  ">fasta_record_3 ambiguous residues",
  "ACGTRYSWKMBDHVN",
  "",
].join("\n");

const fastq = [
  "@fastq_record_1 dna first read",
  BASE.slice(0, 60),
  "+",
  `!${"I".repeat(58)}~`,
  "@fastq_record_2 second read",
  BASE.slice(60, 105),
  "+fastq_record_2 second read",
  "#".repeat(45),
  "",
].join("\n");

const emblFeatures = [
  "FT   source          1..240",
  'FT                   /organism="synthetic construct"',
  'FT                   /mol_type="genomic DNA"',
  "FT   CDS             join(1..30,61..90)",
  'FT                   /note="alpha"',
  'FT                   /gene="g1"',
  'FT                   /note="beta"',
  "FT   CDS             complement(join(31..60,91..120))",
  'FT                   /label="reverse join"',
  'FT                   /product="p1"',
  "FT   misc_feature    complement(150..170)",
  'FT                   /note="reverse single"',
  "FT   misc_feature    join(230..240,1..10)",
  'FT                   /note="wrap forward"',
  "FT   misc_feature    complement(join(231..240,1..5))",
  'FT                   /note="wrap reverse"',
];

function emblSequence(residues) {
  const lines = [];
  const prefix = " ".repeat(5);
  for (let offset = 0; offset < residues.length; offset += 60) {
    const chunk = residues.slice(offset, offset + 60).toLowerCase();
    const groups = chunk.match(/.{1,10}/gu)?.join(" ") ?? chunk;
    const endText = String(Math.min(offset + 60, residues.length));
    const padding = " ".repeat(Math.max(1, 80 - prefix.length - groups.length - endText.length));
    lines.push(`${prefix}${groups}${padding}${endText}`);
  }
  return lines;
}

const embl = [
  "ID   EMBLTEST; SV 2; circular; genomic DNA; STD; SYN; 240 BP.",
  "AC   X00001;",
  "SV   X00001.2",
  "DE   R6c-1 EMBL join and qualifier fixture",
  "OS   synthetic construct",
  "KW   join; complement.",
  "CC   Authored for the OpenGene formats tests.",
  "XX",
  "FH   Key             Location/Qualifiers",
  "FH",
  ...emblFeatures,
  "XX",
  "SQ   Sequence 240 BP;",
  ...emblSequence(BASE),
  "//",
  "",
].join("\n");

const emblSecond = [
  "ID   EMBLTEST2; SV 1; linear; genomic DNA; STD; PLN; 40 BP.",
  "AC   X00002;",
  "DE   Second EMBL record for multi-record mapping",
  "OS   synthetic construct",
  "XX",
  "FH   Key             Location/Qualifiers",
  "FH",
  "FT   misc_feature    complement(1..10)",
  'FT                   /note="second record reverse"',
  "XX",
  "SQ   Sequence 40 BP;",
  ...emblSequence(BASE.slice(0, 40)),
  "//",
  "",
].join("\n");

const multiEmbl = `${embl}${emblSecond}`;

async function emit(name, content, provenance) {
  const bytes = Buffer.from(content, "utf8");
  await writeFile(`${fixtureDir}/${name}`, bytes);
  const record = {
    fixture: name,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    byteLength: bytes.length,
    authored: true,
    generator: "packages/formats/scripts/make-sequence-format-fixtures.mjs",
    ...provenance,
  };
  await writeFile(`${fixtureDir}/${name}.provenance.json`, `${JSON.stringify(record, null, 2)}\n`);
}

await mkdir(fixtureDir, { recursive: true });
await emit("multi_record.fasta", fasta, {
  format: "fasta",
  purpose:
    "Three DNA records; the third uses every ambiguous IUPAC DNA symbol. Exercises multi-record mapping and round-trip equality.",
  records: [
    { id: "fasta_record_1", length: 120, description: "dna primary record" },
    { id: "fasta_record_2", length: 90, description: "second dna record" },
    { id: "fasta_record_3", length: 15, description: "ambiguous residues" },
  ],
});
await emit("multi_record.fastq", fastq, {
  format: "fastq",
  purpose:
    "Two Phred+33 records; the first quality string spans the full 33..126 range (! to ~). The second has an explicit plus-line identifier.",
  phredOffset: 33,
  records: [
    { id: "fastq_record_1", length: 60, quality: "! + 58 I + ~" },
    { id: "fastq_record_2", length: 45, quality: "45 x #" },
  ],
});
await emit("joined_features.embl", embl, {
  format: "embl",
  purpose:
    "Circular 240 bp record with forward and reverse joined features, complements, both origin-wrap orientations and deliberately ordered repeated qualifiers (note, gene, note).",
  topology: "circular",
  accession: "X00001",
  version: "X00001.2",
  features: [
    "source 1..240",
    "CDS join(1..30,61..90) qualifiers note,gene,note",
    "CDS complement(join(31..60,91..120))",
    "misc_feature complement(150..170)",
    "misc_feature join(230..240,1..10)",
    "misc_feature complement(join(231..240,1..5))",
  ],
});
await emit("multi_record.embl", multiEmbl, {
  format: "embl",
  purpose:
    "Two concatenated EMBL records: the circular join/qualifier record above plus a 40 bp linear record with a reverse complement feature. Exercises multi-record mapping and document IDs.",
  records: [
    { id: "EMBLTEST", topology: "circular", length: 240, features: 6 },
    { id: "EMBLTEST2", topology: "linear", length: 40, features: 1 },
  ],
});

console.log(
  "wrote multi_record.fasta, multi_record.fastq, joined_features.embl, multi_record.embl and provenance",
);
