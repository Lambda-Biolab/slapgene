/**
 * GU8 follow-up: the primer dialog's editable overlap request, facts-driven
 * sections and committed regeneration seed.
 *
 * The unit suite has no DOM, so the dialog renders to static markup and the
 * pure field validator is driven directly. These tests pin that both modes'
 * entered values survive a toggle, that the request carries the chosen numbers,
 * that direct rows never sit under "PCR templates", and that a raw code stays
 * behind a Details disclosure. State wiring belongs to the coordinator;
 * nothing here starts a design call.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type {
  AssemblyPrimerPairView,
  PrimerOverlapMode,
} from "../../src/renderer/src/assembly-model";
import type { PrimerRegenerationOutcome } from "../../src/renderer/src/assembly-wizard-model";
import {
  primerDesignOutcomeError,
  type PrimerChoice,
  type RegenerationSeed,
} from "../../src/renderer/src/components/assembly/assembly-helpers";
import type { PrimerDialogSections } from "../../src/renderer/src/components/assembly/assembly-derivations";
import {
  OverlappingPrimerDialog,
  overlapSemanticsCopy,
} from "../../src/renderer/src/components/assembly/dialogs";
import { PrimerRefusal } from "../../src/renderer/src/components/assembly/primer-refusal";
import { PrimerPairEditor } from "../../src/renderer/src/components/wizard/PrimerPairEditor";
import {
  primerChoiceRequest,
  primerFieldState,
} from "../../src/renderer/src/components/assembly/primer-request";

/** The dialog's optional policy prop, named locally so the module keeps it private. */
type OverlapPolicyProps = NonNullable<
  Parameters<typeof OverlappingPrimerDialog>[0]["overlapPolicy"]
>;

/** The dialog's field error for one editable-overlap argument set. */
function overlapFieldError(args: {
  readonly mode: PrimerOverlapMode;
  readonly fixedLengthText: string;
  readonly rangeMinText: string;
  readonly rangeMaxText: string;
  readonly overlapTargetText: string;
}) {
  return primerFieldState({
    targetText: "60",
    overlapTargetText: args.overlapTargetText,
    overlapMode: args.mode,
    fixedLengthText: args.fixedLengthText,
    rangeMinText: args.rangeMinText,
    rangeMaxText: args.rangeMaxText,
  }).fieldError;
}

const noop = (): void => undefined;
const choose = async () => ({ ok: true as const });

const regeneration: {
  readonly forward: PrimerRegenerationOutcome;
  readonly reverse: PrimerRegenerationOutcome;
} = {
  forward: {
    ok: true,
    target: {
      primer: "forward",
      enzyme: "EcoRI",
      label: "EcoRI",
      recognition: "GAATTC",
      cutOffset: 1,
    },
  },
  reverse: {
    ok: true,
    target: {
      primer: "reverse",
      enzyme: "BamHI",
      label: "BamHI",
      recognition: "GGATCC",
      cutOffset: 1,
    },
  },
};

function choice(overlapMode: PrimerOverlapMode = "tm"): PrimerChoice {
  return {
    targetTmCelsius: 60,
    overlapTmTarget: 50,
    overlapMode,
    overlapWindow: { min: 15, max: 25, target: 20 },
    phosphorylate5Prime: false,
    amplifyVector: false,
  };
}

function renderDialog(
  overrides: {
    readonly overlapPolicy?: OverlapPolicyProps;
    readonly sections?: PrimerDialogSections;
    readonly regenerationSeed?: RegenerationSeed;
  } = {},
): string {
  return renderToStaticMarkup(
    createElement(OverlappingPrimerDialog, {
      vectorName: "Backbone",
      fragments: [{ name: "Insert A", region: "1..400" }],
      circularAssembly: true,
      regeneration,
      choice: choice(),
      onChoose: choose,
      onClose: noop,
      ...(overrides.overlapPolicy === undefined ? {} : { overlapPolicy: overrides.overlapPolicy }),
      ...(overrides.sections === undefined ? {} : { sections: overrides.sections }),
      ...(overrides.regenerationSeed === undefined
        ? {}
        : { regenerationSeed: overrides.regenerationSeed }),
    }),
  );
}

function visibleText(markup: string): string {
  return markup
    .replace(/<[^>]+>/gu, " ")
    .replace(/&#x27;|&#39;|&apos;/gu, "'")
    .replace(/&amp;/gu, "&")
    .replace(/\s+/gu, " ")
    .trim();
}

function fieldValue(markup: string, testId: string): string {
  const element = gxByTestId(markup, testId);
  if (element.startsWith("<textarea")) {
    return element.replace(/^<textarea\b[^>]*>/u, "").replace(/<\/textarea>$/u, "");
  }
  return /\svalue="([^"]*)"/u.exec(element)?.[1] ?? "";
}

function occurrences(html: string, needle: string): number {
  return html.split(needle).length - 1;
}

/** The input element carrying `testId`, from its open tag to its close. */
function inputMarkup(html: string, testId: string): string {
  const at = html.indexOf(`data-testid="${testId}"`);
  expect(at, testId).toBeGreaterThan(-1);
  return html.slice(html.lastIndexOf("<input", at), html.indexOf(">", at) + 1);
}

/** True when the element with `testId` sits inside a `<details>` disclosure. */
function insideDetails(html: string, testId: string): boolean {
  const at = html.indexOf(`data-testid="${testId}"`);
  if (at < 0) return false;
  return html.lastIndexOf("<details", at) > html.lastIndexOf("</details>", at);
}

/** The normal visible view: markup outside every `<details>` disclosure. */
function outsideDetails(html: string): string {
  return html.replace(/<details\b[\s\S]*?<\/details>/gu, "");
}

/** The one preparation-facts view the coordinator supplies from lane B. */
function sections(overrides: Partial<PrimerDialogSections> = {}): PrimerDialogSections {
  return {
    amplificationRows: [
      { name: "Backbone", region: "whole molecule (required PCR)", role: "vector" },
      { name: "Insert A", region: "1..400", role: "fragment" },
    ],
    directRows: [{ name: "Insert B", region: "used directly", role: "fragment" }],
    vectorAmplification: "required",
    showVectorSection: true,
    showRegeneration: true,
    regeneration: { forward: regeneration.forward, reverse: regeneration.reverse },
    ...overrides,
  };
}

describe("compact primer dialog shell", () => {
  it("groups templates, annealing Tm, overlap fields and Advanced with compact one-line labels", () => {
    const html = renderDialog();
    expect(html).toContain('data-testid="assembly-primer-dialog"');
    expect(html).toContain('class="modal modal--fitted assembly-primer-dialog"');
    expect(html).toContain('data-testid="assembly-primer-templates"');
    expect(html).toContain('data-testid="assembly-primer-annealing"');
    expect(html).toContain('data-testid="assembly-primer-overlap"');
    expect(html).toContain('data-testid="assembly-primer-advanced"');
    expect(html).toContain("Choose overlapping PCR primers");
    expect(html).toContain("PCR products");
    expect(html).toContain("Template-binding Tm target");
    expect(html).toContain("Fixed length");
    expect(html).toContain("Choose within a range");
    expect(html).toContain("Overlap Tm target");
    expect(html).toContain("Choose primers");
    expect(gxByTestId(html, "assembly-primer-annealing")).toContain("°C");
    expect(gxByTestId(html, "assembly-primer-overlap")).toContain("bp");
  });

  it("moves long explanatory prose out of the normal visible body into collapsed Help", () => {
    const html = renderDialog();
    const visible = outsideDetails(html);

    for (const prose of [
      "not a cycling annealing-temperature prescription",
      "not a requested shared junction",
      "The bounded mode searches from the minimum to the maximum",
      "Design one pair for each required PCR template",
    ]) {
      expect(visible, prose).not.toContain(prose);
      expect(html, prose).toContain(prose);
    }
    expect(insideDetails(html, "assembly-primer-binding-tm-hint")).toBe(true);
    expect(insideDetails(html, "assembly-primer-overlap-semantics-note")).toBe(true);
    expect(insideDetails(html, "assembly-primer-overlap-hint")).toBe(true);
    expect(insideDetails(html, "assembly-primer-templates-help")).toBe(true);
  });

  it("keeps every shipped test id and the dialog's focus contract", () => {
    const html = renderDialog();
    for (const id of [
      "assembly-gibson-regions",
      "assembly-primer-target-tm",
      "assembly-primer-overlap-tm-target",
      "assembly-primer-overlap-40",
      "assembly-primer-overlap-tm",
      "assembly-primer-overlap-hint",
      "assembly-primer-amplify-vector",
      "assembly-primer-phosphorylate-5-prime",
      "assembly-primer-regenerate",
      "assembly-primer-regenerate-upstream",
      "assembly-primer-regenerate-downstream",
      "assembly-primer-choose",
    ]) {
      expect(html, id).toContain(`data-testid="${id}"`);
    }
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('tabindex="-1"');
  });

  it("puts optional controls behind a native, keyboard-operable disclosure", () => {
    const html = renderDialog();
    expect(html).toContain("<details");
    expect(html).toContain("<summary>Advanced</summary>");
    expect(insideDetails(html, "assembly-primer-phosphorylate-5-prime")).toBe(true);
    expect(insideDetails(html, "assembly-primer-regenerate")).toBe(true);
    expect(insideDetails(html, "assembly-primer-amplify-vector")).toBe(true);
  });

  it("drops the Product-minimum workaround sentence", () => {
    const html = renderDialog();
    expect(html).not.toContain("lower that value or choose the 40-base option");
    expect(html).not.toContain("Product tab’s Minimum overlap");
    expect(html).not.toContain("is amplified only when the vector box in Advanced is checked");
  });
});

describe("editable overlap request", () => {
  it("seeds both modes' number fields from the supplied policy", () => {
    const ranged = renderDialog({
      overlapPolicy: { mode: "range", min: 18, max: 30, targetLength: 40 },
    });
    expect(inputMarkup(ranged, "assembly-primer-overlap-fixed-length")).toContain('value="40"');
    expect(inputMarkup(ranged, "assembly-primer-overlap-range-min")).toContain('value="18"');
    expect(inputMarkup(ranged, "assembly-primer-overlap-range-max")).toContain('value="30"');

    const fixed = renderDialog({
      overlapPolicy: { mode: "fixed", min: 18, max: 30, targetLength: 24 },
    });
    expect(inputMarkup(fixed, "assembly-primer-overlap-fixed-length")).toContain('value="24"');
  });

  it("refuses out-of-window Tm, a non-positive fixed length and an inverted range", () => {
    const base = {
      mode: "tm" as const,
      fixedLengthText: "40",
      rangeMinText: "15",
      rangeMaxText: "25",
      overlapTargetText: "50",
    };
    expect(overlapFieldError(base)).toBeNull();
    expect(overlapFieldError({ ...base, overlapTargetText: "90" })?.code).toBe(
      "assembly.overlap-policy.invalid-overlap-tm",
    );
    expect(overlapFieldError({ ...base, mode: "fixed40", fixedLengthText: "0" })?.code).toBe(
      "assembly.overlap-policy.invalid-fixed-length",
    );
    // The fixed arm ignores the Tm target, so an out-of-window stored value
    // cannot block a design that never reads it.
    expect(overlapFieldError({ ...base, mode: "fixed40", overlapTargetText: "90" })).toBeNull();
    expect(overlapFieldError({ ...base, rangeMinText: "30", rangeMaxText: "15" })?.code).toBe(
      "assembly.overlap-policy.invalid-range",
    );
  });

  it("sends the chosen fixed length or bounded window in PrimerChoice", () => {
    const args = {
      target: 60,
      targetValid: true,
      overlapTarget: 50,
      overlapTargetValid: true,
      fixedLength: 24,
      rangeMin: 18,
      rangeMax: 30,
      rangeTarget: 20,
      circularAssembly: true,
      amplifyVector: false,
      phosphorylate5Prime: false,
      regenerateUpstream: false,
      regenerateDownstream: false,
      regeneration,
      fragmentCount: 1,
    };
    const fixed = primerChoiceRequest({ ...args, overlapMode: "fixed40" });
    expect(fixed?.fixedOverlapLength).toBe(24);
    expect(fixed?.overlapWindow).toBeUndefined();

    const ranged = primerChoiceRequest({ ...args, overlapMode: "tm" });
    // The window target is a base count, not the 50 °C duplex Tm.
    expect(ranged?.overlapWindow).toEqual({ min: 18, max: 30, target: 20 });
    expect(ranged?.overlapTmTarget).toBe(50);
    expect(ranged?.fixedOverlapLength).toBeUndefined();

    // Editing a bound past the committed target keeps the target inside the
    // requested window; the science refuses an out-of-window target.
    const shifted = primerChoiceRequest({ ...args, overlapMode: "tm", rangeMin: 30, rangeMax: 40 });
    expect(shifted?.overlapWindow).toEqual({ min: 30, max: 40, target: 30 });
  });

  it("R3: carries the committed overlap semantics into the accepted choice", () => {
    const args = {
      target: 60,
      targetValid: true,
      overlapTarget: 50,
      overlapTargetValid: true,
      fixedLength: 24,
      rangeMin: 18,
      rangeMax: 30,
      rangeTarget: 20,
      circularAssembly: true,
      amplifyVector: false,
      phosphorylate5Prime: false,
      regenerateUpstream: false,
      regenerateDownstream: false,
      regeneration,
      fragmentCount: 1,
    };
    const v2 = primerChoiceRequest({
      ...args,
      overlapMode: "fixed40",
      overlapSemantics: "v2-shared",
    });
    expect(v2?.overlapSemantics).toBe("v2-shared");
    // An older caller that carries no semantic still gets no invented field.
    expect(
      primerChoiceRequest({ ...args, overlapMode: "fixed40" })?.overlapSemantics,
    ).toBeUndefined();
  });
});

describe("facts-driven sections", () => {
  it("puts only amplification rows under PCR templates and direct rows under Used directly", () => {
    const html = renderDialog({ sections: sections() });
    const regionsAt = html.indexOf('data-testid="assembly-gibson-regions"');
    const regions = html.slice(regionsAt, html.indexOf("</ul>", regionsAt));
    expect(regions).toContain("Insert A");
    expect(regions).not.toContain("Insert B");
    expect(html).toContain("Used directly");
    expect(html).toContain('data-testid="assembly-primer-direct-rows"');
    expect(html).toContain("needs a required PCR");
  });

  it("hides the vector control and regeneration when facts say none", () => {
    const html = renderDialog({
      sections: sections({
        vectorAmplification: "none",
        showVectorSection: false,
        showRegeneration: false,
        amplificationRows: [{ name: "Insert A", region: "1..400", role: "fragment" }],
      }),
    });
    expect(html).not.toContain("needs a required PCR");
    expect(html).not.toContain('data-testid="assembly-primer-amplify-vector"');
    expect(html).not.toContain('data-testid="assembly-primer-regenerate"');
    expect(html).not.toContain("Backbone");
  });
});

describe("regeneration seed", () => {
  it("seeds both boxes and states an unavailable side inline without its code", () => {
    const html = renderDialog({
      regenerationSeed: {
        regenerateUpstream: true,
        regenerateDownstream: false,
        unavailable: [
          {
            side: "upstream",
            code: "assembly.site.no-half-site",
            message: "The upstream half-site is no longer derivable.",
          },
        ],
      },
    });
    expect(inputMarkup(html, "assembly-primer-regenerate-upstream")).toContain("checked");
    expect(inputMarkup(html, "assembly-primer-regenerate-downstream")).not.toContain("checked");
    expect(html).toContain('data-testid="assembly-primer-regenerate-unavailable-upstream"');
    expect(html).toContain("The upstream half-site is no longer derivable.");
    expect(html).not.toContain("assembly.site.no-half-site");
  });
});

describe("one compact refusal", () => {
  const error = { code: "assembly.science.no-pair", message: "No pair clears the target Tm" };

  it("states the message once and hides the raw code behind Details", () => {
    const html = renderToStaticMarkup(createElement(PrimerRefusal, { error }));
    expect(occurrences(html, error.message)).toBe(1);
    expect(html).toContain('data-testid="assembly-primer-error"');
    expect(html).toContain('data-testid="assembly-primer-error-code"');
    expect(insideDetails(html, "assembly-primer-error-code")).toBe(true);
  });
});

/* ------------------------------------------------------------------------- *
 * GX8 Lane C: honest labels for the compact dialog and the workbench.
 * Kept in this already-registered renderer test module because the shared
 * desktop tsconfigs list test files explicitly and are not owned by this lane.
 * ------------------------------------------------------------------------- */

/** The balanced markup of the element carrying `testId`, including its children. */
function gxByTestId(html: string, testId: string): string {
  const at = html.indexOf(`data-testid="${testId}"`);
  expect(at, `no ${testId}`).toBeGreaterThan(-1);
  const open = html.lastIndexOf("<", at);
  const tagName = /^<([a-z0-9]+)/iu.exec(html.slice(open))?.[1];
  if (tagName === undefined) throw new Error(`unreadable ${testId}`);
  // Void elements have no closing tag; the open tag is the whole element.
  if (["input", "br", "hr", "img", "meta", "link"].includes(tagName)) {
    return html.slice(open, html.indexOf(">", at) + 1);
  }
  const tag = new RegExp(`</?${tagName}\\b[^>]*>`, "giu");
  tag.lastIndex = open;
  let depth = 0;
  for (let match = tag.exec(html); match !== null; match = tag.exec(html)) {
    depth += match[0].startsWith("</") ? -1 : 1;
    if (depth === 0) return html.slice(open, match.index + match[0].length);
  }
  throw new Error(`unbalanced ${testId}`);
}

function renderGxDialog(
  overrides: {
    readonly sections?: PrimerDialogSections;
    readonly sharedOverlapVerified?: boolean;
    readonly regenerationSeed?: RegenerationSeed;
  } = {},
): string {
  return renderToStaticMarkup(
    createElement(OverlappingPrimerDialog, {
      vectorName: "Backbone",
      fragments: [{ name: "Insert A", region: "1..400" }],
      circularAssembly: true,
      regeneration,
      choice: choice(),
      onChoose: choose,
      onClose: noop,
      sections: overrides.sections ?? sections(),
      sharedOverlapVerified: overrides.sharedOverlapVerified,
      regenerationSeed: overrides.regenerationSeed,
    }),
  );
}

describe("GX8 primer dialog contract", () => {
  it("gx-C-dialog-lists-only-required-pcr-products-and-names-direct-neighbors-as-homology-source", () => {
    const html = renderGxDialog();
    const regionsAt = html.indexOf('data-testid="assembly-gibson-regions"');
    const regions = html.slice(regionsAt, html.indexOf("</ul>", regionsAt));
    const directAt = html.indexOf('data-testid="assembly-primer-direct-rows"');
    const direct = html.slice(directAt, html.indexOf("</ul>", directAt));

    expect(html).toContain("PCR products");
    expect(html).not.toContain("PCR products to design");
    expect(gxByTestId(html, "assembly-primer-templates-caption")).toContain(
      "required PCR templates",
    );
    expect(regions).toContain("Backbone");
    expect(regions).toContain("Insert A");
    expect(regions).not.toContain("Insert B");
    expect(direct).toContain("Insert B");
    expect(html).toContain("Used directly · homology source (never amplified)");
    expect(gxByTestId(html, "assembly-primer-homology-source")).toContain(
      "no primer pair is designed for them",
    );
  });

  it("gx-C-dialog-labels-template-binding-tm-distinct-from-cycling-annealing", () => {
    const html = renderGxDialog();

    expect(html).toContain("Template-binding Tm target");
    expect(gxByTestId(html, "assembly-primer-annealing")).toContain("°C");
    expect(insideDetails(html, "assembly-primer-binding-tm-hint")).toBe(true);
    expect(gxByTestId(html, "assembly-primer-binding-tm-hint")).toContain(
      "not a cycling annealing-temperature prescription",
    );
    expect(gxByTestId(html, "assembly-primer-binding-tm-hint")).toContain("achieved binding Tm");
    // The collapsed help sentence says exactly which Tm the target refers to.
    expect(html).toContain("PCR annealing target");
  });

  it("gx-C-dialog-keeps-per-primer-wording-until-a-junction-planner-is-verified", () => {
    const legacyHtml = renderGxDialog();
    const legacy = gxByTestId(legacyHtml, "assembly-primer-overlap-semantics");
    expect(legacy).toContain("Homology addition per primer");
    expect(legacy).not.toContain("Shared overlap per junction");
    expect(insideDetails(legacyHtml, "assembly-primer-overlap-semantics-note")).toBe(true);
    expect(gxByTestId(legacyHtml, "assembly-primer-overlap-semantics-note")).toContain(
      "not a requested shared junction",
    );

    expect(overlapSemanticsCopy(false).heading).toBe("Homology addition per primer");
    expect(overlapSemanticsCopy(true).heading).toBe("Shared overlap per junction");

    const sharedHtml = renderGxDialog({ sharedOverlapVerified: true });
    const shared = gxByTestId(sharedHtml, "assembly-primer-overlap-semantics");
    expect(shared).toContain("Shared overlap per junction");
    expect(shared).not.toContain("Homology addition per primer");
    expect(insideDetails(sharedHtml, "assembly-primer-overlap-semantics-note")).toBe(true);
    expect(gxByTestId(sharedHtml, "assembly-primer-overlap-semantics-note")).toContain(
      "asymmetric allocations are allowed",
    );
    expect(gxByTestId(sharedHtml, "assembly-primer-overlap-semantics-note")).toContain(
      "achieved junction is reported separately",
    );
  });

  it("gx-C-dialog-reopen-and-cancel-leave-the-seed-props-unchanged", () => {
    const committed = choice();
    const facts = sections();
    const seed: RegenerationSeed = {
      regenerateUpstream: true,
      regenerateDownstream: false,
      unavailable: [],
    };
    const snapshot = JSON.stringify({ committed, facts, seed });
    const props = {
      vectorName: "Backbone",
      fragments: [{ name: "Insert A", region: "1..400" }],
      circularAssembly: true,
      regeneration,
      choice: committed,
      onChoose: choose,
      onClose: noop,
      sections: facts,
      regenerationSeed: seed,
    };

    const first = renderToStaticMarkup(createElement(OverlappingPrimerDialog, props));
    const second = renderToStaticMarkup(createElement(OverlappingPrimerDialog, props));

    // Reopening with the same committed choice draws the same fields, and a
    // render never writes into the seed the coordinator owns.
    expect(second).toBe(first);
    expect(JSON.stringify({ committed, facts, seed })).toBe(snapshot);
    expect(gxByTestId(first, "assembly-primer-regenerate-upstream")).toContain("checked");
    expect(first).toContain('data-testid="assembly-primer-close"');
    expect(first).toContain(">Close</button>");
    expect(first).toContain('data-testid="assembly-primer-help"');
  });
});

describe("GX8 forward and reverse workbench", () => {
  const pair: AssemblyPrimerPairView = {
    forward: {
      name: "insert_forward",
      sequence: "GGGGACGTACGTACGTACGTACGT",
      bindingRegion: "ACGTACGTACGTACGTACGT",
      tail: "GGGG",
      siteExtension: "",
      overlapLength: 4,
      tmCelsius: 61.2,
      overlapTmCelsius: 52,
      gcPercent: 55,
      bindingStart: 40,
      bindingEnd: 60,
    },
    reverse: {
      name: "insert_reverse",
      sequence: "TTTTGCATGCATGCATGCATGCA",
      bindingRegion: "GCATGCATGCATGCATGCA",
      tail: "TTTT",
      siteExtension: "",
      overlapLength: 4,
      tmCelsius: 62.5,
      overlapTmCelsius: 51,
      gcPercent: 50,
      bindingStart: 120,
      bindingEnd: 140,
    },
  };

  function renderWorkbench(value: AssemblyPrimerPairView): string {
    return renderToStaticMarkup(
      createElement(PrimerPairEditor, {
        pair: value,
        amplicon: { start: 40, end: 240, length: 200 },
        refusal: null,
        origin: "designed",
        sectionId: "0",
        onChange: noop,
      }),
    );
  }

  it("gx-C-workbench-shows-both-5-prime-to-3-prime-oligos-segments-and-binding-facts", () => {
    const html = renderWorkbench(pair);

    expect(html).toContain(pair.forward.sequence);
    expect(html).toContain(pair.reverse.sequence);
    expect(html).toContain("5′ homology tail");
    expect(html).toContain("3′ annealing");
    expect(visibleText(html)).toContain("binding Tm 61.2 °C");
    expect(visibleText(html)).toContain("overlap Tm 52.0 °C");
    expect(html).toContain("template bases 41–60");
    expect(visibleText(html)).toContain("+ strand");
    expect(visibleText(html)).toContain("- strand");
  });

  it("gx-C-workbench-keeps-a-hand-edit-and-never-falls-back-to-the-design", () => {
    const html = renderToStaticMarkup(
      createElement(PrimerPairEditor, {
        pair: {
          ...pair,
          forward: { ...pair.forward, sequence: "ACGTACGT", bindingStart: null, bindingEnd: null },
        },
        amplicon: null,
        refusal: { code: "assembly.primer.no-amplicon", message: "No amplicon for the edit" },
        origin: "edited",
        sectionId: "0",
        onChange: noop,
      }),
    );

    expect(fieldValue(html, "assembly-primer-sequence-0")).toBe("ACGTACGT");
    expect(html).toContain("No amplicon for the edit");
    expect(html).toContain("no fallback to the designed pair");
  });
});

/* ------------------------------------------------------------------------- *
 * VF06E: compact approved-style v2 shared-overlap dialog and truthful policy.
 * The committed v2 semantics is fixed length only; range/Tm is disabled with
 * its named reason rather than silently falling back to v1/40.
 * ------------------------------------------------------------------------- */

function renderVf06eDialog(args: {
  readonly choice: PrimerChoice;
  readonly sections?: PrimerDialogSections;
}): string {
  return renderToStaticMarkup(
    createElement(OverlappingPrimerDialog, {
      vectorName: "Backbone",
      fragments: [{ name: "Insert A", region: "1..400" }],
      circularAssembly: true,
      regeneration,
      choice: args.choice,
      onChoose: choose,
      onClose: noop,
      ...(args.sections === undefined ? {} : { sections: args.sections }),
    }),
  );
}

function v2Choice(overrides: Partial<PrimerChoice> = {}): PrimerChoice {
  return {
    ...choice("fixed40"),
    fixedOverlapLength: 40,
    overlapSemantics: "v2-shared",
    ...overrides,
  };
}

describe("VF06E shared-overlap v2 design dialog", () => {
  it("vf06e-dialog-v2-fixed-shows-shared-heading-and-named-range-refusal", () => {
    const html = renderVf06eDialog({ choice: v2Choice(), sections: sections() });

    const semantics = gxByTestId(html, "assembly-primer-overlap-semantics");
    expect(semantics).toContain("Shared overlap per junction");
    expect(semantics).not.toContain("Homology addition per primer");

    expect(inputMarkup(html, "assembly-primer-overlap-40")).toMatch(/checked=""/u);
    expect(inputMarkup(html, "assembly-primer-overlap-40")).not.toContain("disabled");
    expect(inputMarkup(html, "assembly-primer-overlap-fixed-length")).toContain('value="40"');
    expect(inputMarkup(html, "assembly-primer-overlap-fixed-length")).not.toContain("disabled");

    // The range/Tm option is visibly disabled with its named reason.
    const tmRadio = inputMarkup(html, "assembly-primer-overlap-tm");
    expect(tmRadio).toContain("disabled");
    expect(tmRadio).not.toMatch(/checked=""/u);
    expect(inputMarkup(html, "assembly-primer-overlap-range-min")).toContain("disabled");
    expect(inputMarkup(html, "assembly-primer-overlap-range-max")).toContain("disabled");
    expect(inputMarkup(html, "assembly-primer-overlap-tm-target")).toContain("disabled");
    expect(gxByTestId(html, "assembly-primer-overlap-tm-field")).toMatch(/hidden=""/u);
    expect(gxByTestId(html, "assembly-primer-overlap-range-fields")).toMatch(/hidden=""/u);

    const reason = gxByTestId(html, "assembly-primer-overlap-shared-range-unsupported");
    expect(reason).toContain("Shared-overlap range is not yet supported for v2 shared semantics");
    expect(reason).toContain("use fixed length or return to legacy per-primer arms");
    expect(reason).toContain("assembly.overlap.shared-range-unsupported");
    expect(insideDetails(html, "assembly-primer-overlap-shared-range-unsupported")).toBe(false);

    const request = gxByTestId(html, "assembly-primer-overlap-request");
    expect(request).toContain("Requested shared junction: 40 bp");
    expect(request).not.toMatch(/achieved\s+\d+\s*bp/iu);
    expect(insideDetails(html, "assembly-primer-overlap-request")).toBe(true);
    expect(outsideDetails(html)).not.toContain("Requested shared junction");
  });

  it("vf06e-dialog-v2-range-choice-opens-v2-fixed-without-v1-fallback", () => {
    // Even a caller handing a stored range mode opens the supported v2 fixed
    // length 41, never a silent v1/40 reinterpretation.
    const html = renderVf06eDialog({
      choice: v2Choice({ overlapMode: "tm", fixedOverlapLength: 41 }),
      sections: sections(),
    });

    expect(gxByTestId(html, "assembly-primer-overlap-semantics")).toContain(
      "Shared overlap per junction",
    );
    expect(inputMarkup(html, "assembly-primer-overlap-40")).toMatch(/checked=""/u);
    expect(inputMarkup(html, "assembly-primer-overlap-tm")).toContain("disabled");
    expect(inputMarkup(html, "assembly-primer-overlap-fixed-length")).toContain('value="41"');
    expect(gxByTestId(html, "assembly-primer-overlap-request")).toContain(
      "Requested shared junction: 41 bp",
    );
    expect(gxByTestId(html, "assembly-primer-overlap-shared-range-unsupported")).toContain(
      "assembly.overlap.shared-range-unsupported",
    );
    expect(html).not.toContain("Homology arm added per primer");
    const visible = outsideDetails(html);
    expect(visible).toContain("Fixed length");
    expect(visible).toContain("Choose within a range");
    expect(visible).not.toContain("not a requested shared junction");
  });

  it("vf06e-dialog-v1-range-mode-stays-enabled-and-honestly-labeled", () => {
    const html = renderVf06eDialog({
      choice: choice("tm"),
      sections: sections(),
    });

    expect(gxByTestId(html, "assembly-primer-overlap-semantics")).toContain(
      "Homology addition per primer",
    );
    expect(gxByTestId(html, "assembly-primer-overlap-semantics")).not.toContain(
      "Shared overlap per junction",
    );
    expect(inputMarkup(html, "assembly-primer-overlap-tm")).toMatch(/checked=""/u);
    expect(inputMarkup(html, "assembly-primer-overlap-tm")).not.toContain("disabled");
    expect(inputMarkup(html, "assembly-primer-overlap-40")).not.toContain("disabled");
    expect(inputMarkup(html, "assembly-primer-overlap-range-min")).not.toContain("disabled");
    expect(inputMarkup(html, "assembly-primer-overlap-tm-target")).not.toContain("disabled");
    expect(gxByTestId(html, "assembly-primer-overlap-tm-field")).not.toMatch(/hidden=""/u);
    expect(gxByTestId(html, "assembly-primer-overlap-range-fields")).not.toMatch(/hidden=""/u);
    expect(html).not.toContain('data-testid="assembly-primer-overlap-shared-range-unsupported"');
    expect(html).not.toContain("assembly.overlap.shared-range-unsupported");
    const visible = outsideDetails(html);
    expect(visible).toContain("Choose within a range");
    expect(visible).not.toContain("Bounded overlap range, chosen by the overlap target Tm");
    expect(visible).not.toContain("The bounded mode searches");
  });

  it("vf06e-dialog-v1-fixed-mode-keeps-per-primer-wording", () => {
    const html = renderVf06eDialog({
      choice: { ...choice("fixed40"), fixedOverlapLength: 40 },
      sections: sections(),
    });

    expect(inputMarkup(html, "assembly-primer-overlap-40")).toMatch(/checked=""/u);
    expect(inputMarkup(html, "assembly-primer-overlap-tm")).not.toContain("disabled");
    expect(gxByTestId(html, "assembly-primer-overlap-request")).toContain(
      "Homology arm added per primer: 40 bp",
    );
    expect(gxByTestId(html, "assembly-primer-overlap-request")).not.toContain("requested shared");
    expect(insideDetails(html, "assembly-primer-overlap-request")).toBe(true);
    expect(gxByTestId(html, "assembly-primer-overlap-semantics")).toContain(
      "Homology addition per primer",
    );
    expect(gxByTestId(html, "assembly-primer-overlap-tm-field")).toMatch(/hidden=""/u);
  });

  it("vf06e-dialog-pcr-checklist-is-compact-facts-without-inert-controls", () => {
    const html = renderVf06eDialog({ choice: v2Choice(), sections: sections() });
    const templates = gxByTestId(html, "assembly-primer-templates");
    expect(templates).toContain("required PCR templates");
    expect(templates).toContain("never amplified");
    expect(templates).toContain("no primer pair is designed for them");
    expect(templates).not.toContain("each designed pair carries its template-binding region");

    const regions = gxByTestId(html, "assembly-gibson-regions");
    expect(regions).toContain("Backbone");
    expect(regions).toContain("Insert A");
    expect(regions).not.toContain("Insert B");
    expect(regions).not.toContain("<input");
    expect(regions).toContain('class="assembly-primer__checklist"');
    expect(regions).toContain("✓");
    expect(regions).toContain("assembly-primer__checklist-region");

    const direct = gxByTestId(html, "assembly-primer-direct-rows");
    expect(direct).toContain("Insert B");
    expect(direct).not.toContain("<input");
    expect(outsideDetails(html)).not.toContain("Each target is the actual shared terminal overlap");
  });

  it("vf06e-dialog-design-refusal-maps-to-visible-named-error-without-closing", () => {
    expect(primerDesignOutcomeError({ ok: true })).toBeNull();
    expect(
      primerDesignOutcomeError({
        ok: false,
        code: "assembly.science.shared-overlap-shortfall",
        message: "The requested shared overlap cannot be supplied by these templates",
      }),
    ).toEqual({
      code: "assembly.science.shared-overlap-shortfall",
      message: "The requested shared overlap cannot be supplied by these templates",
    });
    // The rendered dialog still carries its stable choose action and no
    // second close path; a refusal only sets this inline error state.
    const html = renderVf06eDialog({ choice: v2Choice(), sections: sections() });
    expect(html).toContain('data-testid="assembly-primer-choose"');
    expect(html).toContain('data-testid="assembly-primer-dialog"');
  });
});
