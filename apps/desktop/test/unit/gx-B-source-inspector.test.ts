/**
 * GX6 (Lane B) — one compact source/preparation/region inspector.
 *
 * The inspector is a pure projection of frozen facts: source length comes from
 * the chosen document, selected length from the 1-based inclusive UI span, and
 * prepared length only from a frozen prep fact or planned part. Nothing here
 * digests, trims, rotates or otherwise computes DNA.
 *
 * Loaded with `vi.importActual` and a plain path so tsconfig.test.json, which
 * has no JSX setting, does not compile the renderer `.tsx`. The real code runs.
 */
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";

import type { Span } from "@slapgene/core";

interface SourceInspectorInput {
  readonly scope: "vector" | "fragment";
  readonly sourceName: string | null;
  readonly sourceLength: number | null;
  readonly topology: "linear" | "circular" | null;
  readonly selection: Span | null;
  readonly preparationLabel: string;
  readonly preparedLength: number | null;
  readonly circularNeedsPreparation: boolean;
}
interface InspectorRow {
  readonly key: "source" | "selected" | "preparation" | "prepared";
  readonly label: string;
  readonly value: string;
}
interface VectorModule {
  sourceInspectorRows(input: SourceInspectorInput): readonly InspectorRow[];
  SourceInspector: (props: {
    readonly input: SourceInspectorInput;
    readonly testId: string;
  }) => ReactNode;
}

const VECTOR_PATH = "../../src/renderer/src/components/assembly/vector-step";
let vector: VectorModule;

beforeAll(async () => {
  vector = (await vi.importActual(VECTOR_PATH)) as unknown as VectorModule;
});

const REGION: Span = { kind: "range", start: 150, end: 770 };
const WRAPPED: Span = { kind: "range", start: 2276, end: 150 };

const BASE: SourceInspectorInput = {
  scope: "vector",
  sourceName: "pGIBSON-VEC",
  sourceLength: 2427,
  topology: "circular",
  selection: REGION,
  preparationLabel: "Replace region by inverse PCR",
  preparedLength: 1807,
  circularNeedsPreparation: false,
};

describe("GX6 source inspector rows", () => {
  it("labels source, selected and prepared lengths as three distinct facts", () => {
    const rows = vector.sourceInspectorRows(BASE);
    const byKey = new Map(rows.map((row) => [row.key, row.value]));
    expect(byKey.get("source")).toContain("pGIBSON-VEC");
    expect(byKey.get("source")).toContain("2,427 bp");
    expect(byKey.get("selected")).toBe("151–770 · 620 bp");
    expect(byKey.get("preparation")).toBe("Replace region by inverse PCR");
    expect(byKey.get("prepared")).toBe("1,807 bp");
  });

  it("names a wrapped selection as crossing the origin with its own 1-based length", () => {
    const rows = vector.sourceInspectorRows({ ...BASE, selection: WRAPPED });
    expect(rows.find((row) => row.key === "selected")?.value).toBe(
      "2,277–150 · 301 bp · crosses origin",
    );
  });

  it("rests on Whole source when no region is selected", () => {
    const rows = vector.sourceInspectorRows({ ...BASE, selection: null });
    expect(rows.find((row) => row.key === "selected")?.value).toBe("Whole source");
  });

  it("keeps the prepared length pending until the frozen fact exists", () => {
    const rows = vector.sourceInspectorRows({ ...BASE, preparedLength: null });
    expect(rows.find((row) => row.key === "prepared")?.value).toBe("Pending primer design");
  });
});

describe("GX6 compact inspector markup", () => {
  it("shows the circular-source guidance only when the source needs a preparation", () => {
    const ready = renderToStaticMarkup(
      createElement(vector.SourceInspector, {
        input: BASE,
        testId: "assembly-source-inspector",
      }),
    );
    expect(ready).toContain('data-testid="assembly-source-inspector"');
    expect(ready).toContain("151–770 · 620 bp");
    expect(ready).not.toContain('data-testid="assembly-source-inspector-circular-guidance"');

    const unprepared = renderToStaticMarkup(
      createElement(vector.SourceInspector, {
        input: { ...BASE, circularNeedsPreparation: true },
        testId: "assembly-source-inspector",
      }),
    );
    expect(unprepared).toContain('data-testid="assembly-source-inspector-circular-guidance"');
    expect(unprepared).toContain("Circular source needs PCR or supported preparation");
  });
});
