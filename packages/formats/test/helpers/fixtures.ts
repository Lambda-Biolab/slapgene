/** Shared constants and TLV helpers for the formats tests. */

export const ANNOTATED_RESIDUES =
  "ATGCTTATACACAGGAAACGCTTCGCTCGCAGAACCTTGGTACCTCACGATGGCCCGCATAGTAAATAGGGAGCCAAGTTATGCTTTACAGGACTGCATTGTTCCTGGACTCATATGTGGAGCTGCCCATTGAAGCCGTGCCCGCTGCACGTTAGAACGGTACATAGAATTAGCAATACTAATTTTCGCTGTCTCCGGAGTAAGACGCAACCTTTCTGGGGGCGGGGACCGCGGACGTAA";

/** The pinned public upstream revision: a git SHA, not a credential. */
export {
  APPROVED_OVE_UPSTREAM_REPOSITORY as OVE_UPSTREAM_REPOSITORY,
  APPROVED_OVE_UPSTREAM_REVISION as OVE_UPSTREAM_REVISION,
} from "./vendor-provenance.js";

export interface TlvBlock {
  readonly type: number;
  readonly payload: Uint8Array;
}

export function tlv(type: number, payload: Uint8Array | string): Uint8Array {
  const body = typeof payload === "string" ? new TextEncoder().encode(payload) : payload;
  const block = new Uint8Array(5 + body.length);
  block[0] = type;
  block[1] = (body.length >>> 24) & 0xff;
  block[2] = (body.length >>> 16) & 0xff;
  block[3] = (body.length >>> 8) & 0xff;
  block[4] = body.length & 0xff;
  block.set(body, 5);
  return block;
}

export function cookieBlock(magic = "SnapGene", fileType = 1): Uint8Array {
  const payload = new Uint8Array(14);
  payload.set(new TextEncoder().encode(magic.slice(0, 8)), 0);
  payload[8] = (fileType >>> 8) & 0xff;
  payload[9] = fileType & 0xff;
  payload[10] = 0;
  payload[11] = 15;
  payload[12] = 0;
  payload[13] = 19;
  return tlv(0x09, payload);
}

export function dnaBlock(flags: number, residues: string): Uint8Array {
  const body = new Uint8Array(1 + residues.length);
  body[0] = flags;
  body.set(new TextEncoder().encode(residues), 1);
  return tlv(0x00, body);
}

export function buildDnaFile(blocks: readonly Uint8Array[]): Uint8Array {
  const length = blocks.reduce((total, block) => total + block.length, 0);
  const out = new Uint8Array(length);
  let offset = 0;
  for (const block of blocks) {
    out.set(block, offset);
    offset += block.length;
  }
  return out;
}

export function readTlvBlocks(bytes: Uint8Array): TlvBlock[] {
  const blocks: TlvBlock[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  while (offset + 5 <= bytes.length) {
    const type = bytes[offset] as number;
    const length = view.getUint32(offset + 1, false);
    if (offset + 5 + length > bytes.length) {
      break;
    }
    blocks.push({ type, payload: bytes.subarray(offset + 5, offset + 5 + length) });
    offset += 5 + length;
  }
  return blocks;
}

export function featuresXml(inner: string, nextValidId = "2"): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Features nextValidID="${nextValidId}" xmlns="http://www.snapgene.com/snapgene_data">${inner}</Features>`;
}

export function decodeText(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

export function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) {
    return false;
  }
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) {
      return false;
    }
  }
  return true;
}
