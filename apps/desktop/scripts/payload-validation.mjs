import path from "node:path";

const NAMED_LINUX_PAYLOAD = /^SlapGene-linux-(?:x64|arm64)$/;

export function payloadArchMismatch(payload, arch) {
  const base = path.basename(payload);
  const expected = `SlapGene-linux-${arch}`;
  if (NAMED_LINUX_PAYLOAD.test(base) && base !== expected) {
    return `payload directory ${base} does not match --arch ${arch} (expected ${expected})`;
  }
  return null;
}

export function validatePayloadArch(payload, arch) {
  const mismatch = payloadArchMismatch(payload, arch);
  if (mismatch !== null) throw new Error(mismatch);
}
