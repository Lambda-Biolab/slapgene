/**
 * Regenerate the preservation `.dna` and `.gb` fixtures used by the formats
 * tests, together with their provenance records.
 *
 * The `.dna` fixture is an authored SnapGene TLV stream (not a mock): every
 * packet type the formats tests must preserve is present, including an unknown
 * packet and two raw history packets. The `.gb` fixture carries the same
 * bases with authored joined, wrapped and repeated-qualifier features. Run from
 * the repository root:
 *
 *   node packages/formats/scripts/make-preservation-fixture.mjs
 */
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SEQUENCE =
  "ATGCTTATACACAGGAAACGCTTCGCTCGCAGAACCTTGGTACCTCACGATGGCCCGCATAGTAAATAGGGAGCCAAGTTATGCTTTACAGGACTGCATTGTTCCTGGACTCATATGTGGAGCTGCCCATTGAAGCCGTGCCCGCTGCACGTTAGAACGGTACATAGAATTAGCAATACTAATTTTCGCTGTCTCCGGAGTAAGACGCAACCTTTCTGGGGGCGGGGACCGCGGACGTAA";

const complement = (value) =>
  value.replaceAll(/[ACGT]/gu, (base) => ({ A: "T", C: "G", G: "C", T: "A" })[base]);
const reverseComplement = (value) => complement(value).split("").reverse().join("");

const forwardPrimer = SEQUENCE.slice(10, 30);
const reversePrimer = reverseComplement(SEQUENCE.slice(50, 70));

const namespace = "http://www.snapgene.com/snapgene_data";

const featuresXml = `<?xml version="1.0" encoding="UTF-8"?><Features nextValidID="5" xmlns="${namespace}"><Feature recentID="1" name="repeat qual" type="CDS" directionality="1" customAttr="keep"><Segment range="1-30" color="#112233" type="standard"/><Q name="note"><V text="alpha"/><V text="beta"/></Q><Q name="gene"><V text="g1"/></Q><Q name="note"><V text="gamma"/></Q><Custom>keep me</Custom></Feature><Feature recentID="2" name="rev join" type="CDS" directionality="2"><Segment range="41-50" color="#445566" type="standard"/><Segment range="61-70" color="#445566" type="standard"/></Feature><Feature recentID="3" name="wrap fwd" type="misc_feature" directionality="1"><Segment range="201-240" color="#778899" type="standard"/><Segment range="1-10" color="#778899" type="standard"/></Feature><Feature recentID="4" name="wrap rev" type="misc_feature" directionality="2"><Segment range="231-240" color="#99aabb" type="standard"/><Segment range="1-5" color="#99aabb" type="standard"/></Feature></Features>`;

// Primer BindingSite coordinates are 0-based inclusive (unlike Feature Segment
// ranges, which are 1-based inclusive). 10-29 is the 21st..30th base on disk.
const primersXml = `<?xml version="1.0" encoding="UTF-8"?><Primers nextValidID="4" xmlns="${namespace}"><HybridizationParams minContinuousMatchLen="15" minMeltingTemperature="55"/><Primer recentID="1" name="fwd primer" sequence="${forwardPrimer}"><BindingSite location="10-29" boundStrand="0" annealedBases="${forwardPrimer}"/></Primer><Primer recentID="2" name="rev primer" sequence="${reversePrimer}"><BindingSite location="50-69" boundStrand="1" annealedBases="${reversePrimer}"/></Primer><Primer recentID="3" name="unmapped primer"/></Primers>`;

const notesXml = `<?xml version="1.0" encoding="UTF-8"?><Notes xmlns="${namespace}"><Comments>preserve notes</Comments></Notes>`;
const additionalXml = `<?xml version="1.0" encoding="UTF-8"?><AdditionalSequenceProperties xmlns="${namespace}"><UpstreamStickiness>0</UpstreamStickiness></AdditionalSequenceProperties>`;

const tlv = (type, payload) => {
  const body = typeof payload === "string" ? new TextEncoder().encode(payload) : payload;
  const block = new Uint8Array(5 + body.length);
  block[0] = type;
  block[1] = (body.length >>> 24) & 0xff;
  block[2] = (body.length >>> 16) & 0xff;
  block[3] = (body.length >>> 8) & 0xff;
  block[4] = body.length & 0xff;
  block.set(body, 5);
  return block;
};

const cookie = new Uint8Array(14);
cookie.set(new TextEncoder().encode("SnapGene"), 0);
cookie[8] = 0;
cookie[9] = 1; // DNA
cookie[10] = 0;
cookie[11] = 15; // export version
cookie[12] = 0;
cookie[13] = 19; // import version

const dnaPayload = new Uint8Array(1 + SEQUENCE.length);
dnaPayload[0] = 0x07; // circular | double-stranded | Dam methylated
dnaPayload.set(new TextEncoder().encode(SEQUENCE), 1);

const blocks = [
  tlv(0x09, cookie),
  tlv(0x00, dnaPayload),
  tlv(0x0a, featuresXml),
  tlv(0x03, "GAATTC,AAGCTT"),
  tlv(0x05, primersXml),
  tlv(0x08, additionalXml),
  tlv(0x06, notesXml),
  tlv(0x0b, new Uint8Array([0x00, 0x01, 0x02, 0x03])),
  tlv(0x77, new TextEncoder().encode("unknown-packet")),
  tlv(0x0b, new Uint8Array([0x10, 0x20, 0x30])),
];

const total = blocks.reduce((sum, block) => sum + block.length, 0);
const output = new Uint8Array(total);
let offset = 0;
for (const block of blocks) {
  output.set(block, offset);
  offset += block.length;
}

const genbank = [
  "LOCUS       annotated_preservation    240 bp    DNA     circular SYN 01-JAN-1980",
  "DEFINITION  annotated_preservation.",
  "ACCESSION   annotated_preservation",
  "VERSION     annotated_preservation",
  "FEATURES             Location/Qualifiers",
  "     CDS             complement(join(41..50,61..70))",
  '                     /label="rev join"',
  '                     /gene="g1"',
  '                     /note="alpha"',
  '                     /note="beta"',
  '                     /color="#445566"',
  "     misc_feature    join(201..240,1..10)",
  '                     /label="wrap fwd"',
  '                     /color="#778899"',
  "     misc_feature    complement(join(1..5,231..240))",
  '                     /label="wrap rev"',
  '                     /color="#99aabb"',
  "     misc_feature    201..210",
  '                     /label="color feature"',
  '                     /note="one"',
  '                     /note="two"',
  '                     /color="#112233"',
  "ORIGIN",
  ...Array.from({ length: Math.ceil(SEQUENCE.length / 60) }, (_, index) => {
    const offset = index * 60;
    const chunk = SEQUENCE.slice(offset, offset + 60).toLowerCase();
    return `${String(offset + 1).padStart(9)} ${chunk.match(/.{1,10}/gu)?.join(" ") ?? ""}`;
  }),
  "//",
  "",
].join("\r\n");

const fixtureDir = dirname(
  fileURLToPath(new URL("../test/fixtures/annotated_preservation.dna", import.meta.url)),
);
const target = fileURLToPath(
  new URL("../test/fixtures/annotated_preservation.dna", import.meta.url),
);
const genbankTarget = fileURLToPath(
  new URL("../test/fixtures/annotated_preservation.gb", import.meta.url),
);
await mkdir(fixtureDir, { recursive: true });
await writeFile(target, output);
const genbankBytes = Buffer.from(genbank, "utf8");
await writeFile(genbankTarget, genbankBytes);

const provenanceFor = (file, bytes, format, purpose) => ({
  fixture: file,
  sha256: createHash("sha256").update(bytes).digest("hex"),
  byteLength: bytes.length,
  authored: true,
  generator: "packages/formats/scripts/make-preservation-fixture.mjs",
  format,
  purpose,
});

await writeFile(
  `${target}.provenance.json`,
  `${JSON.stringify(
    provenanceFor(
      "annotated_preservation.dna",
      output,
      "snapgene-dna",
      "Authored SnapGene TLV stream with repeated qualifiers, color, reverse join, forward and reverse origin wraps, stored-sequence and unmapped primers, raw history packets, notes, enzyme set and unknown 0x77 packet.",
    ),
    null,
    2,
  )}\n`,
);
await writeFile(
  `${genbankTarget}.provenance.json`,
  `${JSON.stringify(
    provenanceFor(
      "annotated_preservation.gb",
      genbankBytes,
      "genbank",
      "Authored GenBank record with a reverse join, forward and reverse origin wraps, repeated qualifiers and feature colors.",
    ),
    null,
    2,
  )}\n`,
);

process.stdout.write(
  `wrote ${target} (${output.length} bytes) and ${genbankTarget} (${genbankBytes.length} bytes)\n` +
    `forward primer: ${forwardPrimer}\nreverse primer: ${reversePrimer}\n`,
);
