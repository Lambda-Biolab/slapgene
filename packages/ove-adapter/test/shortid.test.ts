import { describe, expect, it, vi } from "vitest";

import shortid from "../src/shortid.js";

/**
 * The diagnosis measured 1,823,454 `shortid` calls for a single 250 kb load
 * (70,805 cut sites across ~26 cut-site recomputations). The replacement must
 * stay unique over at least that volume.
 */
const LARGE_DOCUMENT_ID_VOLUME = 2_000_000;

describe("bundle shortid replacement", () => {
  it("mints non-empty opaque ids that are valid React and object keys", () => {
    const id = shortid();
    expect(id).toMatch(/^ove-[0-9a-z]+-[0-9a-z]+$/u);
    expect(id.length).toBeLessThan(256);
    expect(id).not.toMatch(/\s/u);
  });

  it("stays unique over the id volume a large document produces", () => {
    const ids = new Set<string>();
    for (let index = 0; index < LARGE_DOCUMENT_ID_VOLUME; index += 1) {
      ids.add(shortid());
    }
    expect(ids.size).toBe(LARGE_DOCUMENT_ID_VOLUME);
  });

  it("never reaches cryptographic randomness", () => {
    const spy = vi.spyOn(globalThis.crypto, "getRandomValues");
    for (let index = 0; index < 10_000; index += 1) shortid();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("mirrors shortid's .generate entry point", () => {
    // Reference identity is the assertion: `.generate` is the module function
    // itself, never a detached copy, and it is not invoked here.
    expect(shortid.generate).toBe(shortid);
    expect(shortid.generate()).toMatch(/^ove-[0-9a-z]+-[0-9a-z]+$/u);
  });
});
