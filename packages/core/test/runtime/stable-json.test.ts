import { describe, expect, it } from "vitest";

import { deepEqualJson, deepFreeze, stableJson } from "../../src/runtime/stable-json.js";

describe("stable-json", () => {
  it("preserves a __proto__ key as data without changing Object.prototype", () => {
    const value = JSON.parse('{"a":1,"__proto__":{"polluted":true}}') as Record<string, unknown>;

    const text = stableJson(value);
    expect(text).toBe('{"__proto__":{"polluted":true},"a":1}');
    expect(JSON.parse(text)).toEqual(value);
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(value, "__proto__")).toBe(true);
  });

  it("sorts object keys while preserving array order", () => {
    expect(stableJson({ b: 2, a: [2, 1], c: { z: 1, y: 2 } })).toBe(
      '{"a":[2,1],"b":2,"c":{"y":2,"z":1}}',
    );
  });

  it("compares objects independent of key insertion order", () => {
    expect(deepEqualJson({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
    expect(deepEqualJson({ a: [1, 2] }, { a: [2, 1] })).toBe(false);
  });

  it("deep-freezes nested objects and arrays", () => {
    const value = deepFreeze({ a: [{ b: 1 }] });
    expect(Object.isFrozen(value)).toBe(true);
    expect(Object.isFrozen(value.a)).toBe(true);
    expect(Object.isFrozen(value.a[0])).toBe(true);
  });
});
