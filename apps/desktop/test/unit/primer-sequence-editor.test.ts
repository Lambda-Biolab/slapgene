/**
 * The editable primer sequence field.
 *
 * The desktop unit suite runs in a Node environment (there is no jsdom or
 * @testing-library in this repo), so the field is rendered to static markup and
 * the assertions read the structure the window receives: the decoration layer,
 * its runs and treatments, the segment data and the accessible wiring. The
 * editing and paste behavior behind those nodes is the draft model's, covered by
 * `primer-draft-model.test.ts`; this file proves the field wires its sequence and
 * annotation props into a non-overlapping, aria-hidden decoration layer that the
 * textarea sits above.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PrimerSequenceEditor } from "../../src/renderer/src/components/primer/PrimerSequenceEditor";
import type { PrimerInsertionAnnotation } from "../../src/renderer/src/components/primer/primer-contracts";

const SEQUENCE = "GCAAAATTGACCGAATTCTA";

const ECO_RI: PrimerInsertionAnnotation = {
  id: "eco",
  kind: "restriction-site",
  label: "EcoRI",
  start: 6,
  end: 20,
  recognition: { start: 12, end: 18 },
  flank: { start: 6, end: 12 },
};

const CODON: PrimerInsertionAnnotation = {
  id: "codon",
  kind: "codon",
  label: "Ala (GCA)",
  start: 0,
  end: 3,
};

interface Run {
  readonly segment: string | undefined;
  readonly kind: string | undefined;
  readonly label: string | undefined;
  readonly start: number | undefined;
  readonly end: number | undefined;
  readonly title: string | undefined;
  readonly text: string;
}

function render(sequence: string, annotations: readonly PrimerInsertionAnnotation[] = []): string {
  return renderToStaticMarkup(
    createElement(PrimerSequenceEditor, {
      sequence,
      annotations,
      selection: { start: sequence.length, end: sequence.length },
      onSelect: () => undefined,
      onReplaceSequence: () => undefined,
    }),
  );
}

function attr(attributeText: string, name: string): string | undefined {
  return new RegExp(`\\s${name}="([^"]*)"`, "u").exec(attributeText)?.[1];
}

function numericAttr(attributeText: string, name: string): number | undefined {
  const raw = attr(attributeText, name);
  return raw === undefined ? undefined : Number.parseInt(raw, 10);
}

/** The balanced markup of the element carrying `data-testid="…"`. */
function byTestId(markup: string, testId: string): string {
  const marker = `data-testid="${testId}"`;
  const at = markup.indexOf(marker);
  expect(at).toBeGreaterThanOrEqual(0);
  const open = markup.lastIndexOf("<", at);
  const tag = /<\/?span\b[^>]*>/gu;
  tag.lastIndex = open;
  let depth = 0;
  for (let match = tag.exec(markup); match !== null; match = tag.exec(markup)) {
    depth += match[0].startsWith("</") ? -1 : 1;
    if (depth === 0) return markup.slice(open, match.index + match[0].length);
  }
  throw new Error(`unbalanced ${testId}`);
}

/** The runs inside the decoration layer, in document order, plain text included. */
function runsOf(layerMarkup: string): Run[] {
  const inner = layerMarkup
    .replace(/^<span[^>]*>/u, "")
    .replace(/<\/span>$/u, "")
    .replace(/^<span[^>]*>/u, "")
    .replace(/<\/span>$/u, "");
  const runs: Run[] = [];
  const pattern = /<span([^>]*)>([^<]*)<\/span>|([^<]+)/gu;
  for (const match of inner.matchAll(pattern)) {
    const plain = match[3];
    if (plain !== undefined) {
      if (plain.length > 0) {
        runs.push({
          segment: undefined,
          kind: undefined,
          label: undefined,
          start: undefined,
          end: undefined,
          title: undefined,
          text: plain,
        });
      }
      continue;
    }
    const attributes = match[1] ?? "";
    runs.push({
      segment: attr(attributes, "data-segment"),
      kind: attr(attributes, "data-annotation-kind"),
      label: attr(attributes, "data-annotation-label"),
      start: numericAttr(attributes, "data-annotation-start"),
      end: numericAttr(attributes, "data-annotation-end"),
      title: attr(attributes, "title"),
      text: match[2] ?? "",
    });
  }
  return runs;
}

function decorated(runs: readonly Run[]): Run[] {
  return runs.filter((run) => run.segment !== undefined);
}

describe("PrimerSequenceEditor decoration layer", () => {
  it("draws flank, recognition and insertion runs in order behind the field", () => {
    const markup = render(SEQUENCE, [ECO_RI]);
    const layer = byTestId(markup, "primer-sequence-decorations");
    expect(layer).toContain('aria-hidden="true"');
    expect(decorated(runsOf(layer)).map((run) => [run.segment, run.text])).toEqual([
      ["flank", "TTGACC"],
      ["recognition", "GAATTC"],
      ["insertion", "TA"],
    ]);
  });

  it("covers every base exactly once, plain or decorated", () => {
    const runs = runsOf(byTestId(render(SEQUENCE, [ECO_RI]), "primer-sequence-decorations"));
    expect(runs.map((run) => run.text).join("")).toBe(SEQUENCE);
    let cursor = 0;
    for (const run of runs) {
      if (run.segment === undefined) {
        expect(run.start).toBeUndefined();
      } else {
        expect(run.start).toBe(cursor);
        expect(run.end).toBe(cursor + run.text.length);
      }
      cursor += run.text.length;
    }
    expect(cursor).toBe(SEQUENCE.length);
  });

  it("draws an annotation with no recognition span as one insertion run", () => {
    const markup = render(SEQUENCE, [CODON]);
    const runs = decorated(runsOf(byTestId(markup, "primer-sequence-decorations")));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      segment: "insertion",
      kind: "codon",
      label: "Ala (GCA)",
      start: 0,
      end: 3,
      text: "GCA",
    });
  });

  it("keeps the field and its accessible wiring when nothing is decorated", () => {
    const markup = render(SEQUENCE);
    const layer = byTestId(markup, "primer-sequence-decorations");
    expect(decorated(runsOf(layer))).toEqual([]);
    expect(
      runsOf(layer)
        .map((run) => run.text)
        .join(""),
    ).toBe(SEQUENCE);
    expect(markup).toContain('data-testid="primer-sequence-input"');
    expect(markup).toContain('wrap="off"');
    expect(markup).toContain('aria-describedby="primer-sequence-editor-hint"');
    expect(markup).toContain("Primer sequence (5′ → 3′, DNA)");
  });

  it("names every run in its own hover text with 1-based primer coordinates", () => {
    const runs = decorated(
      runsOf(byTestId(render(SEQUENCE, [ECO_RI]), "primer-sequence-decorations")),
    );
    expect(runs.map((run) => run.title)).toEqual([
      "EcoRI · restriction-site flank · bases 7–12",
      "EcoRI · recognition motif · bases 13–18",
      "EcoRI · restriction-site · bases 19–20",
    ]);
  });
});

describe("PrimerSequenceEditor VR05 segments and caller hooks", () => {
  it("paints published segments behind the same textarea and links its accessible summary", () => {
    const markup = renderToStaticMarkup(
      createElement(PrimerSequenceEditor, {
        sequence: SEQUENCE,
        selection: { start: 4, end: 4 },
        segments: [
          { kind: "tail", start: 0, end: 4 },
          { kind: "binding", start: 4, end: SEQUENCE.length },
        ],
        labelText: "Sequence (5′→3′)",
        inputTestId: "workbench-sequence",
        idPrefix: "workbench-sequence-",
        segmentSummaryId: "workbench-sequence-segments",
        readoutMode: "selection",
        onSelect: () => undefined,
        onReplaceSequence: () => undefined,
      }),
    );
    const layer = byTestId(markup, "primer-sequence-decorations");
    const spans = [
      ...layer.matchAll(/<span[^>]*data-primer-segment="([^"]+)"[^>]*>([^<]*)<\/span>/gu),
    ];
    expect(spans.map((match) => [match[1], match[2]])).toEqual([
      ["tail", SEQUENCE.slice(0, 4)],
      ["binding", SEQUENCE.slice(4)],
    ]);
    expect(layer).toContain("primer-sequence-field__segment--primer-tail");
    expect(layer).toContain("primer-sequence-field__segment--primer-binding");
    expect(layer).toContain('data-primer-start="0"');
    expect(layer).toContain('data-primer-end="4"');
    expect(markup).toContain(
      'aria-describedby="workbench-sequence-primer-sequence-editor-hint workbench-sequence-segments"',
    );
    expect(markup).toContain('data-testid="workbench-sequence"');
    expect(markup).toContain("cursor 5/21");
    expect(markup).not.toContain("20 bases");
    expect(markup).toContain("<textarea");
  });

  it("keeps a read-only retained field selectable and tells the truth about its readout", () => {
    const markup = renderToStaticMarkup(
      createElement(PrimerSequenceEditor, {
        sequence: SEQUENCE,
        selection: { start: 0, end: 4 },
        readOnly: true,
        onSelect: () => undefined,
        onReplaceSequence: () => undefined,
      }),
    );
    expect(markup).toMatch(/<textarea\b[^>]*readonly=""/u);
    expect(markup).toContain("20 bases · selection 1–4 of 20");
  });
});
