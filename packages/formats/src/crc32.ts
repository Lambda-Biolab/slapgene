/**
 * CRC-32 (IEEE 802.3) for container-entry and recovery-journal integrity.
 *
 * This is corruption detection, not authentication: a checksum catches a
 * truncated ZIP entry, a torn journal record or a forged uncompressed-size
 * field. It makes no security claim and is not a substitute for a MAC.
 */

const TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

/** Unsigned CRC-32 of `bytes`, starting from `seed` (default 0). */
export function crc32(bytes: Uint8Array, seed = 0): number {
  let value = (seed ^ 0xffffffff) >>> 0;
  for (let index = 0; index < bytes.length; index += 1) {
    value = (TABLE[(value ^ (bytes[index] as number)) & 0xff] as number) ^ (value >>> 8);
  }
  return (value ^ 0xffffffff) >>> 0;
}

/** Lowercase eight-digit hexadecimal form used in journal envelopes. */
export function crc32Hex(bytes: Uint8Array): string {
  return crc32(bytes).toString(16).padStart(8, "0");
}
