/**
 * VR05: primer workbench presentation, long primers and structured metrics.
 *
 * The desktop unit suite runs in Node and renders static markup. These tests
 * pin the approved D10/VR05 contract at the component boundary: the editable
 * oligo is the shared PrimerSequenceEditor (one textarea, nucleotide-level
 * segment decoration behind its glyphs), 20/58/67/100/150 nt presentations
 * keep the complete sequence and authoritative segment endpoints, metrics are
 * structured and pair/amplicon facts stay singular, and Vector rows show the
 * same shared facts without duplicating the sequence in a lead.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type {
  AssemblyPrimerPairView,
  AssemblyPrimerView,
} from "../../src/renderer/src/assembly-model";
import type { VectorPrimerFacts } from "../../src/renderer/src/components/wizard/gibson-preview-model";
import { PrimerPairEditor } from "../../src/renderer/src/components/wizard/PrimerPairEditor";
import { VectorPrimerPanel } from "../../src/renderer/src/components/wizard/VectorPrimerPanel";

const noop = (): void => undefined;

const BINDING = "ACGTACGTACGTACGTACGT";
const FORWARD_TAIL = "GGGG";
const FORWARD_SITE = "CCCGGG";
const REVERSE_TAIL = "TTTT";
const REVERSE_SITE = "GAATTC";

function primer(overrides: Partial<AssemblyPrimerView> = {}): AssemblyPrimerView {
  return {
    name: "insert_forward",
    sequence: `${FORWARD_TAIL}${FORWARD_SITE}${BINDING}`,
    bindingRegion: BINDING,
    tail: FORWARD_TAIL,
    siteExtension: FORWARD_SITE,
    overlapLength: FORWARD_TAIL.length,
    tmCelsius: 61.2,
    overlapTmCelsius: 52,
    gcPercent: 55,
    bindingStart: 40,
    bindingEnd: 60,
    ...overrides,
  };
}

function pair(overrides: Partial<AssemblyPrimerPairView> = {}): AssemblyPrimerPairView {
  return {
    forward: primer(),
    reverse: primer({
      name: "insert_reverse",
      sequence: `${REVERSE_TAIL}${REVERSE_SITE}${BINDING}`,
      bindingRegion: BINDING,
      tail: REVERSE_TAIL,
      siteExtension: REVERSE_SITE,
      bindingStart: 120,
      bindingEnd: 140,
    }),
    ...overrides,
  };
}

function renderEditor(
  view: AssemblyPrimerPairView | null,
  flags: Record<string, unknown> = {},
): string {
  return renderToStaticMarkup(
    createElement(PrimerPairEditor, {
      pair: view,
      amplicon: { start: 0, end: 200, length: 200 },
      refusal: null,
      origin: "designed",
      sectionId: "0",
      onChange: noop,
      source: { origin: 0, length: 1000 },
      ...flags,
    }),
  );
}

function renderVector(design: VectorPrimerFacts, extra: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(
    createElement(VectorPrimerPanel, {
      design,
      origin: 0,
      sourceLength: 2445,
      onEdit: noop,
      ...extra,
    }),
  );
}

/** Extract one element's outer markup by data-testid, using the tag name. */
function byTestId(markup: string, testId: string): string {
  const marker = `data-testid="${testId}"`;
  const at = markup.indexOf(marker);
  expect(at, `no ${testId}`).toBeGreaterThanOrEqual(0);
  const open = markup.lastIndexOf("<", at);
  const tagName = /^<([a-z0-9]+)/iu.exec(markup.slice(open))?.[1];
  if (tagName === undefined) throw new Error(`unreadable ${testId}`);
  const tag = new RegExp(`</?${tagName}\\b[^>]*>`, "giu");
  tag.lastIndex = open;
  let depth = 0;
  for (let match = tag.exec(markup); match !== null; match = tag.exec(markup)) {
    depth += match[0].startsWith("</") ? -1 : 1;
    if (depth === 0) return markup.slice(open, match.index + match[0].length);
  }
  throw new Error(`unbalanced ${testId}`);
}

/** The sequence field text from a controlled textarea or input. */
function fieldValue(markup: string, testId: string): string {
  const element = byTestId(markup, testId);
  if (element.startsWith("<textarea")) {
    return element.replace(/^<textarea\b[^>]*>/u, "").replace(/<\/textarea>$/u, "");
  }
  const value = /\svalue="([^"]*)"/u.exec(element)?.[1] ?? "";
  return value;
}

/** The visible text of a markup fragment, with React's entity escapes decoded. */
function textContent(markup: string): string {
  return markup
    .replace(/<[^>]+>/gu, " ")
    .replace(/&#x27;|&#39;|&apos;/gu, "'")
    .replace(/&amp;/gu, "&")
    .replace(/&quot;/gu, '"')
    .replace(/\s+/gu, " ")
    .trim();
}

/** The primer's published parts in 5'->3' order, with authoritative endpoints. */
function authoritativeSegments(primerView: AssemblyPrimerView): readonly {
  readonly kind: "tail" | "extension" | "binding";
  readonly start: number;
  readonly end: number;
  readonly bases: string;
}[] {
  const parts = [
    { kind: "tail" as const, bases: primerView.tail },
    { kind: "extension" as const, bases: primerView.siteExtension },
    { kind: "binding" as const, bases: primerView.bindingRegion },
  ];
  let offset = 0;
  return parts.flatMap((part) => {
    const start = offset;
    offset += part.bases.length;
    return part.bases.length === 0 ? [] : [{ ...part, start, end: offset }];
  });
}

describe("VR05a nucleotide segment distinction in the editable oligo", () => {
  it("renders the shared sequence editor and colours published segments behind its glyphs", () => {
    const html = renderEditor(pair());
    const fieldMarkup = byTestId(html, "assembly-primer-sequence-0");

    expect(fieldMarkup.startsWith("<textarea")).toBe(true);
    expect(fieldMarkup).toContain("primer-sequence-field__input");
    expect(fieldValue(html, "assembly-primer-sequence-0")).toBe(
      `${FORWARD_TAIL}${FORWARD_SITE}${BINDING}`,
    );
    // No second independently editable oligo field remains for the row.
    expect(html).not.toContain('data-testid="primer-sequence-input"');

    const decorations = byTestId(html, "primer-sequence-decorations");
    expect(decorations).toContain('aria-hidden="true"');
    const segments = [
      ...decorations.matchAll(
        /<span[^>]*data-primer-segment="([^"]+)"[^>]*data-primer-start="(\d+)"[^>]*data-primer-end="(\d+)"[^>]*>([^<]*)<\/span>/gu,
      ),
    ];
    expect(
      segments.map((match) => [match[1], Number(match[2]), Number(match[3]), match[4]]),
    ).toEqual(
      authoritativeSegments(pair().forward).map((segment) => [
        segment.kind,
        segment.start,
        segment.end,
        segment.bases,
      ]),
    );
    expect(decorations).toContain("primer-sequence-field__segment--primer-tail");
    expect(decorations).toContain("primer-sequence-field__segment--primer-extension");
    expect(decorations).toContain("primer-sequence-field__segment--primer-binding");

    // The visible legend and accessible field description carry segment name,
    // length and base range, not only colour.
    const legend = byTestId(html, "assembly-primer-segments-0-0");
    expect(legend).toContain("5′ homology tail · 4 nt");
    expect(legend).toContain("5′ site extension · 6 nt");
    expect(legend).toContain("3′ annealing · 20 nt");
    expect(legend).toContain('id="assembly-primer-sequence-0-segment-summary"');
    expect(fieldMarkup).toContain(
      'aria-describedby="assembly-primer-sequence-0-primer-sequence-editor-hint assembly-primer-sequence-0-segment-summary',
    );
    expect(legend).toContain("bases 1–4");
    expect(legend).toContain("bases 5–10");
    expect(legend).toContain("bases 11–30");
  });

  it("makes the oligo frame and the template-binding orientation explicit", () => {
    const html = renderEditor(pair());
    const reverseRow =
      byTestId(html, "assembly-row-primers-0").split('data-primer-side="reverse"')[1] ?? "";

    expect(reverseRow).toContain("Oligo 5′→3′");
    expect(textContent(reverseRow)).toContain("- strand");
    expect(textContent(reverseRow)).toContain("template binding 121–140");
  });

  it("does not paint stale segment endpoints onto an edited sequence", () => {
    const html = renderEditor(pair({ forward: primer({ sequence: "ACGTACGT" }) }));
    const decorations = byTestId(html, "primer-sequence-decorations");

    expect(decorations).not.toContain("data-primer-segment=");
    expect(decorations).toContain("ACGTACGT");
    expect(fieldValue(html, "assembly-primer-sequence-0")).toBe("ACGTACGT");
  });
});

describe("VR05b long primer presentation", () => {
  for (const length of [20, 58, 67, 100, 150]) {
    it(`presents a ${String(length)} nt oligo with complete editable sequence and authoritative segments`, () => {
      const bindingLength = Math.min(20, length);
      const tailLength = Math.max(0, length - bindingLength - 6);
      const extensionLength = tailLength > 0 ? 6 : 0;
      const sequence =
        "G".repeat(tailLength) +
        "C".repeat(extensionLength) +
        "ACGT".repeat(30).slice(0, bindingLength);
      expect(sequence).toHaveLength(length);
      const long = primer({
        sequence,
        bindingRegion: sequence.slice(sequence.length - bindingLength),
        tail: sequence.slice(0, tailLength),
        siteExtension: sequence.slice(tailLength, tailLength + extensionLength),
        overlapLength: tailLength,
        overlapTmCelsius: tailLength < 2 ? null : 52,
      });
      const html = renderEditor(pair({ forward: long }));

      expect(fieldValue(html, "assembly-primer-sequence-0")).toBe(sequence);
      expect(byTestId(html, "assembly-primer-sequence-0").startsWith("<textarea")).toBe(true);
      expect(html).toContain(`${String(length)} nt`);
      const decorations = byTestId(html, "primer-sequence-decorations");
      const decoratedBases = [
        ...decorations.matchAll(/<span[^>]*data-primer-segment=[^>]*>([^<]*)<\/span>/gu),
      ]
        .map((match) => match[1] ?? "")
        .join("");
      expect(decoratedBases).toBe(sequence);
      expect([...decorations.matchAll(/data-primer-segment=/gu)]).toHaveLength(
        authoritativeSegments(long).length,
      );
    });
  }
});

describe("VR05b structured metrics and pair status", () => {
  it("renders structured scalar, coordinate and segment-length metrics", () => {
    const html = renderEditor(pair());
    const metrics = byTestId(html, "assembly-primer-inspection-0-0");

    expect(metrics.startsWith("<dl")).toBe(true);
    for (const [metric, text] of [
      ["length", "length 30 nt"],
      ["binding-tm", "binding Tm 61.2 °C"],
      ["overlap-tm", "overlap Tm 52.0 °C"],
      ["gc", "binding GC 55.0%"],
      ["orientation", "orientation Forward · + strand"],
      ["tail-length", "5' tail 4 nt"],
      ["binding-length", "binding length 20 nt"],
      ["binding-coords", "template binding 41–60"],
      ["source", "source 41–60"],
      ["site-extension", "site extension +CCCGGG"],
    ] as const) {
      const item = byTestId(metrics, `assembly-primer-metric-0-0-${metric}`);
      expect(textContent(item), metric).toContain(text);
    }
    expect(byTestId(html, "assembly-primer-sequence-0-length")).toContain("30 nt");
    // Amplicon length appears once in the pair status line, never duplicated in
    // the row metrics.
    expect(html.match(/200 bp with tails/gu)).toHaveLength(1);
  });

  it("names each primer visibly in its row identity and follows a renamed prop", () => {
    const html = renderEditor(pair());
    const rows = textContent(byTestId(html, "assembly-row-primers-0"));

    expect(rows).toContain("insert_forward");
    expect(rows).toContain("insert_reverse");
    expect(rows).toContain("Forward");
    expect(rows).toContain("Reverse");
    expect(rows.match(/insert_forward/gu)).toHaveLength(1);
    expect(rows.match(/insert_reverse/gu)).toHaveLength(1);

    const renamed = textContent(
      byTestId(
        renderEditor(pair({ forward: primer({ name: "custom_fwd" }) })),
        "assembly-row-primers-0",
      ),
    );
    expect(renamed).toContain("custom_fwd");
    expect(renamed).not.toContain("insert_forward");
  });

  it("omits the overlap Tm when the published primer has no tail", () => {
    const html = renderEditor(
      pair({
        forward: primer({
          sequence: BINDING,
          bindingRegion: BINDING,
          tail: "",
          siteExtension: "",
          overlapLength: 0,
        }),
      }),
    );
    const metrics = byTestId(html, "assembly-primer-inspection-0-0");

    expect(metrics).not.toContain('data-metric="overlap-tm"');
    expect(textContent(metrics)).toContain("5' tail 0 nt");
    expect(textContent(metrics)).toContain("binding length 20 nt");
    // The reverse row still reports its own published tail and overlap Tm.
    expect(textContent(byTestId(html, "assembly-primer-inspection-0-1"))).toContain(
      "overlap Tm 52.0 °C",
    );
  });

  it("renders one binding GC label and value for designed and edited views of the same binding site", () => {
    const designed = pair({ forward: primer({ gcPercent: 72.25 }) });
    const edited = pair({
      forward: primer({
        name: "edited_forward",
        sequence: `${"ACGT".repeat(33)}${BINDING}`,
        tail: "ACGT".repeat(33),
        overlapLength: 132,
        gcPercent: 72.25,
      }),
    });
    const designedMetric = textContent(
      byTestId(renderEditor(designed, { origin: "designed" }), "assembly-primer-metric-0-0-gc"),
    );
    const editedMetric = textContent(
      byTestId(renderEditor(edited, { origin: "edited" }), "assembly-primer-metric-0-0-gc"),
    );
    expect(designedMetric).toBe("binding GC 72.3%");
    expect(editedMetric).toBe(designedMetric);
    // The published value is rendered as-is; the all-ACGT edited tail would
    // compute a different literal full-oligo GC if the view derived one.
    expect(editedMetric).not.toContain("50.0%");
  });

  it("distinguishes a satisfying pair from a best-effort fallback explicitly", () => {
    const satisfied = renderEditor(pair(), { bestEffort: false, targetTmCelsius: 60 });
    expect(satisfied).toContain('data-state="satisfied"');
    expect(satisfied).toContain("Satisfies requested constraints");
    expect(satisfied).not.toContain("Best-effort pair");

    const bestEffort = renderEditor(pair(), { bestEffort: true, targetTmCelsius: 60 });
    expect(bestEffort).toContain('data-state="best-effort"');
    expect(bestEffort).toContain("Best-effort pair");
    expect(bestEffort).not.toContain('data-state="satisfied"');

    const unknown = renderEditor(pair());
    expect(unknown).not.toContain('data-state="satisfied"');
    expect(unknown).not.toContain('data-state="best-effort"');
  });

  it("keeps the stale, refusal and last-valid states outside the disclosure", () => {
    const html = renderEditor(
      pair({ forward: primer({ sequence: "ACGTACGT", bindingStart: null, bindingEnd: null }) }),
      {
        amplicon: null,
        refusal: { code: "assembly.primer.no-amplicon", message: "no product" },
        origin: "edited",
        staleReason: "The Fragment region moved.",
        lastValid: { pair: pair(), amplicon: { start: 40, end: 240, length: 200 } },
      },
    );

    for (const testId of [
      "assembly-primer-0-stale",
      "assembly-primer-edit-error-0",
      "assembly-primer-origin-0",
      "assembly-primer-0-last-valid",
      "assembly-primer-sequence-0",
    ]) {
      expect(html).toContain(`data-testid="${testId}"`);
    }
    const retained = byTestId(html, "0-last-valid-assembly-primer-sequence-0");
    expect(retained.startsWith("<textarea")).toBe(true);
    expect(retained).toContain("readonly");
  });
});

function vectorDesign(overrides: Partial<VectorPrimerFacts> = {}): VectorPrimerFacts {
  return {
    forward: {
      name: "vector_forward",
      sequence: "ACGTACGTACGTACGTACGT",
      bindingStart: 12,
      bindingEnd: 32,
      tmCelsius: 63.4,
      gcPercent: 50,
    },
    reverse: {
      name: "vector_reverse",
      sequence: "GCATGCATGCATGCATGCAT",
      bindingStart: 400,
      bindingEnd: 420,
      tmCelsius: 62.9,
      gcPercent: 50,
    },
    amplicon: { residues: "A".repeat(1737), length: 1737 },
    ...overrides,
  };
}

describe("VR05b Vector rows reconcile shared facts without sequence duplication", () => {
  it("shows structured metrics and prints the oligo once in the editor", () => {
    const html = renderVector(vectorDesign());
    const forward = byTestId(html, "assembly-gibson-vector-primers-forward");

    expect(fieldValue(html, "assembly-gibson-vector-primers-sequence-forward")).toBe(
      "ACGTACGTACGTACGTACGT",
    );
    expect(forward.startsWith("<article")).toBe(true);
    expect(fieldValue(forward, "assembly-gibson-vector-primers-sequence-forward")).toBe(
      "ACGTACGTACGTACGTACGT",
    );
    expect(forward).not.toContain("gibson-primer__line");
    expect(
      textContent(byTestId(forward, "assembly-gibson-vector-primers-facts-forward")),
    ).toContain("binding Tm 63.4 °C");
    expect(
      textContent(byTestId(forward, "assembly-gibson-vector-primers-facts-forward")),
    ).toContain("binding GC 50.0%");
    expect(
      textContent(byTestId(forward, "assembly-gibson-vector-primers-facts-forward")),
    ).toContain("source binding 13–32 in the original molecule");
    expect(
      textContent(byTestId(forward, "assembly-gibson-vector-primers-facts-forward")),
    ).toContain("orientation Forward · + strand");
    expect(textContent(forward)).not.toContain("2024");
    expect(forward).not.toContain("Base-level binding on the template");
  });

  it("names each vector primer visibly on its own row", () => {
    const html = renderVector(vectorDesign());
    const forward = textContent(byTestId(html, "assembly-gibson-vector-primers-forward"));
    const reverse = textContent(byTestId(html, "assembly-gibson-vector-primers-reverse"));

    expect(forward).toContain("vector_forward");
    expect(forward.match(/vector_forward/gu)).toHaveLength(1);
    expect(forward).not.toContain("vector_reverse");
    expect(reverse).toContain("vector_reverse");
    expect(reverse.match(/vector_reverse/gu)).toHaveLength(1);
    expect(reverse).not.toContain("vector_forward");
  });

  it("keeps the reverse-orientation refusal honest while still showing published facts", () => {
    const html = renderVector(vectorDesign(), { orientation: "-" });

    expect(html).toContain('data-testid="assembly-gibson-vector-primers-reverse"');
    expect(textContent(html)).toContain("reverse complement");
    expect(textContent(html)).toContain("no top-strand source coordinate is published");
    expect(textContent(html)).toContain("binding Tm 63.4 °C");
    expect(textContent(html)).toContain("binding GC 50.0%");
    expect(textContent(html)).toContain("Amplified vector: 1,737 bp");
  });
});
