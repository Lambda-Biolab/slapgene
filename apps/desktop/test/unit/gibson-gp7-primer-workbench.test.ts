/**
 * GP7: the shared editable Vector/Fragment primer workbench.
 *
 * The desktop unit suite runs without a DOM, so both panels render to static
 * markup and the authored stylesheet is read for the 1280x800 geometry
 * contract. The tests pin the full 5'->3' oligo, the 5' tail / restriction-site
 * extension / 3' annealer split, the source coordinates and strand, the
 * annealing and overlap Tm, GC and best-effort signal, the explicit stale
 * sentence, and the invalid-edit behaviour that keeps the typed text and the
 * named refusal together.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { reverseComplement } from "@slapgene/science";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  assemblyScienceEngine,
  revalidatePrimerPair,
  type AssemblyPrimerPairView,
  type AssemblyPrimerView,
} from "../../src/renderer/src/assembly-model";
import type { VectorPrimerFacts } from "../../src/renderer/src/components/wizard/gibson-preview-model";
import {
  lastValidPairFor,
  withLastValidPair,
  type FragmentRow,
  type RowDesign,
} from "../../src/renderer/src/components/assembly/assembly-helpers";
import { runPrimerDesigns } from "../../src/renderer/src/components/assembly/assembly-wizard-actions";
import { PrimerPairEditor } from "../../src/renderer/src/components/wizard/PrimerPairEditor";
import { reverseComplementPatch } from "../../src/renderer/src/components/wizard/primer-reverse-complement";
import { VectorPrimerPanel } from "../../src/renderer/src/components/wizard/VectorPrimerPanel";
import { VectorPrimerPanelSlot } from "../../src/renderer/src/components/assembly/vector-step";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const STYLES = readFileSync(path.resolve(TEST_DIR, "../../src/renderer/src/styles.css"), "utf8");

const noop = (): void => undefined;

const FORWARD_BINDING = "ACGTACGTACGTACGTACGT";
const REVERSE_BINDING = "TGCATGCATGCATGCATGCA";
const FORWARD_TAIL = "GGGG";
const FORWARD_SITE = "CCCGGG";
const REVERSE_TAIL = "TTTT";
const REVERSE_SITE = "GAATTC";

// Long synthetic locus names used to assert wrapping; not credentials.
const LONG_NAME = "insert_forward_with_a_very_long_locus_name_that_has_to_wrap_in_the_workbench"; // pragma: allowlist secret

function primer(overrides: Partial<AssemblyPrimerView> = {}): AssemblyPrimerView {
  return {
    name: "insert_forward",
    sequence: `${FORWARD_TAIL}${FORWARD_SITE}${FORWARD_BINDING}`,
    bindingRegion: FORWARD_BINDING,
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
      sequence: `${REVERSE_TAIL}${REVERSE_SITE}${REVERSE_BINDING}`,
      bindingRegion: REVERSE_BINDING,
      tail: REVERSE_TAIL,
      siteExtension: REVERSE_SITE,
      bindingStart: 120,
      bindingEnd: 140,
    }),
    ...overrides,
  };
}

function design(overrides: Partial<VectorPrimerFacts> = {}): VectorPrimerFacts {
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

function renderVector(view: VectorPrimerFacts | null, extra: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(
    createElement(VectorPrimerPanel, {
      design: view,
      origin: 0,
      sourceLength: 2445,
      onEdit: noop,
      ...extra,
    }),
  );
}

/** The balanced markup of the element carrying `data-testid="…"`. */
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

function ruleBody(selector: string): string {
  const pattern = new RegExp(`^${selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")} \\{`, "mu");
  const match = pattern.exec(STYLES);
  expect(match, `no rule for ${selector}`).not.toBeNull();
  if (match === null) return "";
  const start = match.index + match[0].length;
  const end = STYLES.indexOf("\n}", start);
  expect(end, `unterminated rule for ${selector}`).toBeGreaterThan(start);
  return STYLES.slice(start, end);
}

function inputTag(markup: string, testId: string): string {
  const at = markup.indexOf(`data-testid="${testId}"`);
  expect(at, `no ${testId}`).toBeGreaterThan(-1);
  return markup.slice(markup.lastIndexOf("<input", at), markup.indexOf(">", at));
}

function fieldMarkup(markup: string, testId: string): string {
  const at = markup.indexOf(`data-testid="${testId}"`);
  expect(at, `no ${testId}`).toBeGreaterThan(-1);
  return markup.slice(markup.lastIndexOf("<textarea", at), markup.indexOf("</textarea>", at) + 11);
}

function fieldValue(markup: string, testId: string): string {
  const element = fieldMarkup(markup, testId);
  expect(element.startsWith("<textarea"), `${testId} is the shared editor`).toBe(true);
  return element.replace(/^<textarea\b[^>]*>/u, "").replace(/<\/textarea>$/u, "");
}

function visibleText(markup: string): string {
  return markup
    .replace(/<[^>]+>/gu, " ")
    .replace(/&#x27;|&#39;|&apos;/gu, "'")
    .replace(/&amp;/gu, "&")
    .replace(/\s+/gu, " ")
    .trim();
}

describe("shared workbench: primer regions", () => {
  it("names and prints the 5' tail, restriction-site extension and 3' annealer", () => {
    const html = renderEditor(pair());

    expect(html).toContain("5′ homology tail");
    expect(html).toContain(FORWARD_TAIL);
    expect(html).toContain("5′ site extension");
    expect(html).toContain(FORWARD_SITE);
    expect(html).toContain("3′ annealing");
    expect(html).toContain(FORWARD_BINDING);
  });

  it("prints the full 5'->3' oligo and the primer name in each row", () => {
    const html = renderEditor(pair());

    expect(html).toContain(`${FORWARD_TAIL}${FORWARD_SITE}${FORWARD_BINDING}`);
    expect(html).toContain(`${REVERSE_TAIL}${REVERSE_SITE}${REVERSE_BINDING}`);
    expect(html).toContain("insert_forward");
    expect(html).toContain("insert_reverse");
  });

  it("reads the reverse row in the primer 5′→3′ frame beneath its oligo field", () => {
    const html = renderEditor(pair());
    const split = byTestId(html, "assembly-primer-split-0-1");

    expect(split).toContain('data-frame="primer"');
    expect(split.indexOf("5′ homology tail")).toBeLessThan(split.indexOf("5′ site extension"));
    expect(split.indexOf("5′ site extension")).toBeLessThan(split.indexOf("3′ annealing"));
    expect(html).toContain("Oligo 5′→3′ order (5′ left · 3′ right)");
    // Template-frame binding coordinates stay qualified as template facts.
    expect(html).toContain("template bases 121–140");
  });

  it("lists an absent tail and site extension explicitly instead of omitting them", () => {
    const html = renderEditor(
      pair({
        forward: primer({ sequence: FORWARD_BINDING, tail: "", siteExtension: "" }),
      }),
    );
    const split = byTestId(html, "assembly-primer-split-0-0");

    expect(split).toContain("5′ homology tail");
    expect(split).toContain("5′ site extension");
    expect(split).toContain("3′ annealing");
    expect(split).toContain("none");
  });
});

describe("shared workbench: measured facts", () => {
  it("reports annealing Tm, overlap Tm, GC, source coordinates and strand", () => {
    const html = renderEditor(pair());

    expect(visibleText(html)).toContain("Tm 61.2 °C");
    expect(visibleText(html)).toContain("overlap Tm 52.0 °C");
    expect(visibleText(html)).toContain("binding GC 55.0%");
    expect(visibleText(html)).toContain("source 41–60");
    expect(visibleText(html)).toContain("+ strand");
    expect(visibleText(html)).toContain("- strand");
  });

  it("states the science's best-effort fallback and the requested target", () => {
    const html = renderEditor(pair(), { bestEffort: true, targetTmCelsius: 62 });

    expect(html).toContain("Best-effort pair");
    expect(html).toContain("62.0 °C");
    expect(html).toContain("nearest design");
  });

  it("does not claim a fallback when the science matched the target", () => {
    const html = renderEditor(pair(), { bestEffort: false });

    expect(html).not.toContain("Best-effort pair");
  });

  it("keeps a long primer name and lets it wrap", () => {
    const html = renderEditor(pair({ forward: primer({ name: LONG_NAME }) }));

    expect(html).toContain(LONG_NAME);
    expect(ruleBody(".gibson-primer__line")).toContain("overflow-wrap: anywhere");
  });
});

describe("shared workbench: stale and invalid edits", () => {
  it("renders an explicit stale sentence, never a silent reversion", () => {
    const reason = "The Fragment region moved after this pair was designed.";
    const html = renderEditor(pair(), { staleReason: reason, origin: "edited" });

    const stale = byTestId(html, "assembly-primer-0-stale");
    expect(stale).toContain("Stale design");
    expect(stale).toContain(reason);
    expect(html).toContain("no fallback to the designed pair");
  });

  it("keeps the stale reason after the cleared design is gone", () => {
    const reason = "The Fragment region moved after this pair was designed.";
    const html = renderEditor(null, { staleReason: reason });

    const stale = byTestId(html, "assembly-primer-0-stale");
    expect(stale).toContain("Stale design");
    expect(stale).toContain(reason);
    expect(html).toContain('data-testid="assembly-row-primers-0"');
  });

  it("keeps the typed sequence and shows the refusal when the pair does not bind", () => {
    const typed = "ACGTACGT";
    const html = renderToStaticMarkup(
      createElement(PrimerPairEditor, {
        pair: pair({ forward: primer({ sequence: typed, bindingStart: null, bindingEnd: null }) }),
        amplicon: null,
        refusal: {
          code: "assembly.primer.no-amplicon",
          message: "The edited pair does not amplify the planned template",
        },
        origin: "edited",
        sectionId: "0",
        onChange: noop,
      }),
    );

    expect(fieldValue(html, "assembly-primer-sequence-0")).toBe(typed);
    expect(html).toContain("assembly.primer.no-amplicon");
    expect(html).toContain("The edited pair does not amplify the planned template");
    expect(html).toContain("no fallback to the designed pair");
  });
});

describe("Vector primer workbench", () => {
  it("renders both editable pairs with the full oligo and source binding", () => {
    const html = renderVector(design());

    expect(html).toContain('data-testid="assembly-gibson-vector-primers-forward"');
    expect(html).toContain('data-testid="assembly-gibson-vector-primers-reverse"');
    expect(fieldValue(html, "assembly-gibson-vector-primers-sequence-forward")).toBe(
      "ACGTACGTACGTACGTACGT",
    );
    expect(inputTag(html, "assembly-gibson-vector-primers-name-reverse")).toContain(
      'value="vector_reverse"',
    );
    expect(visibleText(html)).toContain("source binding 13–32 in the original molecule");
    expect(visibleText(html)).toContain("source binding 401–420 in the original molecule");
    expect(visibleText(html)).toContain("+ strand");
    expect(visibleText(html)).toContain("- strand");
    expect(visibleText(html)).toContain("Amplified vector: 1,737 bp");
  });

  it("keeps both sequence fields enabled when an edit handler is supplied", () => {
    const html = renderVector(design());
    const forward = fieldMarkup(html, "assembly-gibson-vector-primers-sequence-forward");
    const reverse = fieldMarkup(html, "assembly-gibson-vector-primers-sequence-reverse");

    expect(forward).not.toContain("readonly");
    expect(reverse).not.toContain("readonly");
    expect(html).not.toContain('hidden=""');
  });

  it("prints the tail / site / annealer split with an explicit none on the vector pair", () => {
    const html = renderVector(design());
    const split = byTestId(html, "assembly-gibson-vector-primers-split-forward");

    expect(split).toContain("5′ homology tail");
    expect(split).toContain("5′ site extension");
    expect(split).toContain("3′ annealing");
    expect(split).toContain("none");
  });

  it("shows the best-effort fallback and the stale sentence as text", () => {
    const html = renderVector(design(), {
      bestEffort: true,
      targetTmCelsius: 62,
      staleReason: "The vector region moved after this pair was designed.",
    });

    expect(html).toContain('data-testid="assembly-gibson-vector-primers-best-effort"');
    expect(html).toContain("Best-effort pair");
    expect(html).toContain("62.0 °C");
    expect(html).toContain('data-testid="assembly-gibson-vector-primers-stale"');
    expect(html).toContain("Stale design");
    expect(html).toContain("The vector region moved after this pair was designed.");
  });

  it("keeps the stale reason after the cleared vector pair is gone", () => {
    const reason = "The vector source or preparation changed after this pair was designed.";
    const html = renderVector(null, { staleReason: reason });

    const stale = byTestId(html, "assembly-gibson-vector-primers-stale");
    expect(stale).toContain("Stale design");
    expect(stale).toContain(reason);
  });

  it("keeps the cleared vector slot visible while its stale reason applies", () => {
    const reason = "The vector source or preparation changed after this pair was designed.";
    const html = renderToStaticMarkup(
      createElement(VectorPrimerPanelSlot, {
        origin: 0,
        sourceLength: 2445,
        design: null,
        error: null,
        designing: false,
        orientation: "+",
        requiresPcr: false,
        staleReason: reason,
      }),
    );

    expect(html).toContain('data-testid="assembly-gibson-vector-primers-stale"');
    expect(html).toContain(reason);
  });

  it("keeps the attempted text and the refusal for an invalid vector edit", () => {
    const typed = design({
      forward: {
        name: "vector_forward",
        sequence: "ACGTACGT",
        bindingStart: 0,
        bindingEnd: 0,
        tmCelsius: 40,
        gcPercent: 50,
      },
    });
    const html = renderVector(typed, {
      editRefusal: {
        code: "assembly.primer.vector-nonbinding",
        message: "The edited vector pair does not bind the original template",
      },
      edited: true,
    });

    expect(fieldValue(html, "assembly-gibson-vector-primers-sequence-forward")).toBe("ACGTACGT");
    expect(html).toContain("assembly.primer.vector-nonbinding");
    expect(html).toContain("The edited vector pair does not bind the original template");
    expect(html).toContain('data-testid="assembly-gibson-vector-primers-origin"');
  });
});

const DESIGNED_DESIGN: RowDesign = {
  pair: pair(),
  amplicon: {
    residues: "A".repeat(200),
    length: 200,
    start: 40,
    end: 240,
    sourceLength: 200,
  },
  origin: "designed",
  refusal: null,
  circularAssembly: true,
  targetTmCelsius: 60,
};

const REFUSED_DESIGN: RowDesign = {
  ...DESIGNED_DESIGN,
  pair: pair({ forward: primer({ sequence: "ACGTACGT" }) }),
  amplicon: null,
  origin: "edited",
  refusal: {
    code: "assembly.primer.no-amplicon",
    message: "The edited pair does not amplify the planned template",
  },
};

function row(design: RowDesign | null): FragmentRow {
  return {
    rowKey: "row-1",
    kind: "pasted",
    documentId: "",
    name: "Insert",
    pastedResidues: "ACGT",
    region: "whole",
    selection: null,
    orientation: "+",
    sourceMode: "template",
    design,
  };
}

describe("reverse complement action", () => {
  const EDIT_TEMPLATE = "ATGCCGTTAACCGGTTACGTAGCTAGCTAGCTAGGCTAACCGTTAACCGGTTACGT";
  const FORWARD_BINDING = EDIT_TEMPLATE.slice(0, 20);
  const REVERSE_BINDING = EDIT_TEMPLATE.slice(-20);
  const TEMPLATE = {
    key: "template",
    name: "Template",
    residues: EDIT_TEMPLATE,
    topology: "linear" as const,
  };

  it("reverse-complements the edited side through the science helper", () => {
    expect(reverseComplementPatch("AACCGG")).toEqual({ sequence: "CCGGTT" });
    // An empty or unreadable sequence has no truthful patch, so the control is
    // disabled rather than sending an invented sequence.
    expect(reverseComplementPatch("")).toBeNull();
    expect(reverseComplementPatch("ZZZ")).toBeNull();
  });

  it("revalidates a reverse-complemented nonbinding primer and keeps the attempted text", async () => {
    const designed = await revalidatePrimerPair(
      assemblyScienceEngine(),
      TEMPLATE,
      { forward: FORWARD_BINDING, reverse: reverseComplement(REVERSE_BINDING) },
      false,
    );
    expect(designed.ok).toBe(true);
    if (!designed.ok) return;

    // The reverse complement of the forward primer no longer anneals at the
    // template's 5' end, so the same revalidation the typed edit uses refuses.
    const attempted = reverseComplementPatch(FORWARD_BINDING);
    expect(attempted).not.toBeNull();
    if (attempted === null) return;
    const refused = await revalidatePrimerPair(
      assemblyScienceEngine(),
      TEMPLATE,
      { forward: attempted.sequence, reverse: reverseComplement(REVERSE_BINDING) },
      false,
    );
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.code.startsWith("science.pcr.")).toBe(true);

    const html = renderToStaticMarkup(
      createElement(PrimerPairEditor, {
        pair: pair({
          forward: primer({ sequence: attempted.sequence, bindingStart: null, bindingEnd: null }),
        }),
        amplicon: null,
        refusal: { code: refused.code, message: refused.message },
        origin: "edited",
        sectionId: "0",
        onChange: noop,
      }),
    );
    expect(fieldValue(html, "assembly-primer-sequence-0")).toBe(attempted.sequence);
    expect(html).toContain(refused.code);
  });

  it("renders the action in both the fragment and vector workbenches", () => {
    const fragment = renderEditor(pair());
    expect(visibleText(fragment)).toContain("Reverse Complement");
    expect(fragment).toContain('data-testid="assembly-primer-reverse-complement-0-0"');
    expect(fragment).toContain('data-testid="assembly-primer-reverse-complement-0-1"');
    expect(fragment).toContain(">Reverse Complement</button>");

    const vector = renderVector(design());
    expect(vector).toContain(
      'data-testid="assembly-gibson-vector-primers-reverse-complement-forward"',
    );
    expect(vector).toContain(
      'data-testid="assembly-gibson-vector-primers-reverse-complement-reverse"',
    );
  });
});

describe("last valid pair retention", () => {
  it("keeps the last valid pair when a later edit is refused and when the design is cleared", () => {
    const recorded = withLastValidPair({}, "row-1", DESIGNED_DESIGN);

    expect(recorded["row-1"]?.amplicon?.length).toBe(DESIGNED_DESIGN.amplicon?.length);
    // A refused edit never overwrites the snapshot, and a cleared design is
    // simply a row with no design: the snapshot is untouched in both cases.
    expect(withLastValidPair(recorded, "row-1", REFUSED_DESIGN)).toBe(recorded);
    expect(lastValidPairFor(recorded, "row-1")?.pair.forward.sequence).toBe(
      DESIGNED_DESIGN.pair.forward.sequence,
    );
    expect(lastValidPairFor(recorded, "row-2")).toBeNull();
    expect(lastValidPairFor({}, "row-1")).toBeNull();
  });

  it("feeds the run projection from the live design only, never the snapshot", () => {
    // The snapshot exists for the row, but the run sees no design: a cleared
    // row and a refused row both contribute nothing, exactly as before.
    expect(withLastValidPair({}, "row-1", DESIGNED_DESIGN)["row-1"]?.amplicon).not.toBeNull();
    expect(runPrimerDesigns([row(null)])).toEqual([]);
    expect(runPrimerDesigns([row(REFUSED_DESIGN)])).toEqual([]);
    expect(runPrimerDesigns([row(DESIGNED_DESIGN)])).toHaveLength(1);
  });

  it("renders the retained pair read-only beside a refused edit", () => {
    const html = renderToStaticMarkup(
      createElement(PrimerPairEditor, {
        pair: REFUSED_DESIGN.pair,
        amplicon: null,
        refusal: REFUSED_DESIGN.refusal,
        origin: "edited",
        sectionId: "0",
        onChange: noop,
        lastValid: DESIGNED_DESIGN,
      }),
    );
    const lastValid = byTestId(html, "assembly-primer-0-last-valid");

    expect(lastValid).toContain("Last valid design");
    expect(lastValid).toContain(FORWARD_BINDING);
    expect(lastValid).toContain(REVERSE_BINDING);
    expect(fieldMarkup(html, "0-last-valid-assembly-primer-sequence-0")).toContain("readonly");
    expect(fieldValue(html, "0-last-valid-assembly-primer-sequence-0")).toBe(
      DESIGNED_DESIGN.pair.forward.sequence,
    );
    expect(html).toContain('data-testid="assembly-primer-0-last-valid-amplicon"');
    // The live edit is still the pair on screen, with its own refusal.
    expect(fieldValue(html, "assembly-primer-sequence-0")).toBe("ACGTACGT");
    expect(html).toContain("assembly.primer.no-amplicon");
  });

  it("keeps the retained pair when the design is cleared entirely", () => {
    const html = renderEditor(null, {
      staleReason: "The Fragment region moved after this pair was designed.",
      lastValid: DESIGNED_DESIGN,
    });
    const lastValid = byTestId(html, "assembly-primer-0-last-valid");

    expect(lastValid).toContain("Last valid design");
    expect(lastValid).toContain(FORWARD_BINDING);
    expect(html).toContain('data-testid="assembly-primer-0-stale"');
    expect(html).toContain("The Fragment region moved after this pair was designed.");
  });

  it("shows no retained pair while the live pair is valid", () => {
    const html = renderEditor(pair(), { lastValid: DESIGNED_DESIGN });

    expect(html).not.toContain("assembly-primer-0-last-valid");
  });

  it("keeps the last valid vector pair and labels the refused amplicon honestly", () => {
    const typed = design({
      forward: {
        name: "vector_forward",
        sequence: "ACGTACGT",
        bindingStart: 0,
        bindingEnd: 0,
        tmCelsius: 40,
        gcPercent: 50,
      },
    });
    const html = renderVector(typed, {
      editRefusal: {
        code: "assembly.primer.vector-nonbinding",
        message: "The edited vector pair does not bind the original template",
      },
      edited: true,
      lastValid: design(),
    });
    const lastValid = byTestId(html, "assembly-gibson-vector-primers-last-valid");

    expect(lastValid).toContain("Last valid design");
    expect(fieldValue(html, "assembly-gibson-vector-primers-last-valid-sequence-forward")).toBe(
      "ACGTACGTACGTACGTACGT",
    );
    expect(
      fieldMarkup(html, "assembly-gibson-vector-primers-last-valid-sequence-forward"),
    ).toContain("readonly");
    // The live amplicon line no longer claims to belong to the refused oligo.
    expect(html).toContain("Last valid amplicon: 1,737 bp");
    expect(html).not.toContain("Amplified vector: 1,737 bp");
  });

  it("keeps the retained vector pair when the live design is cleared", () => {
    const html = renderVector(null, {
      staleReason: "The vector source or preparation changed after this pair was designed.",
      lastValid: design(),
    });

    expect(byTestId(html, "assembly-gibson-vector-primers-last-valid")).toContain(
      "Last valid design",
    );
    expect(html).toContain('data-testid="assembly-gibson-vector-primers-last-valid-amplicon"');
    expect(html).toContain('data-testid="assembly-gibson-vector-primers-stale"');
  });
});

describe("1280x800 workbench stylesheet contract", () => {
  it("sizes both primer fields compactly without a clipping rule", () => {
    const fields = ruleBody(".gibson-primer__fields");
    expect(fields).toContain("grid-template-columns");
    expect(fields).toContain("min-width: 0");
    expect(fields).not.toContain("max-height");
    expect(fields).not.toContain("overflow: hidden");
    expect(STYLES).toMatch(/@media \(max-width: 1099px\) \{[\s\S]*?\.gibson-primer__fields/u);
  });

  it("keeps the primer panel shrinkable in the schematic quadrant", () => {
    expect(ruleBody(".gibson-primers")).toContain("min-width: 0");
    expect(ruleBody(".gibson-primer")).toContain("min-width: 0");
  });

  it("renders the editable controls in the markup, not behind a hidden action", () => {
    const fragment = renderEditor(pair());
    const vector = renderVector(design());

    expect(fragment).toContain('data-testid="assembly-primer-sequence-0"');
    expect(fragment).toContain('data-testid="assembly-primer-sequence-1"');
    expect(fragment).not.toContain('hidden=""');
    expect(vector).toContain('data-testid="assembly-gibson-vector-primers-sequence-forward"');
    expect(vector).toContain('data-testid="assembly-gibson-vector-primers-sequence-reverse"');
  });
});
