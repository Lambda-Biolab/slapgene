/**
 * Terminal-homology assembly (Gibson / NEBuilder HiFi and In-Fusion) as one
 * value-only science operation family.
 *
 * `gibson-assembly` ports `opengene.services.cloning.assembly_gibson` and
 * `in-fusion-assembly` ports `opengene.services.cloning.assembly_infusion`.
 * Their oracles are `pydna.assembly2.gibson_assembly` and
 * `pydna.assembly2.in_fusion_assembly`, which are the same
 * `common_function_assembly_products` graph search over the same `Assembly` and
 * differ in exactly one line: the junction algorithm. `gibson_overlap` is
 * `terminal_overlap(..., trim_ends="5'")` and `in_fusion_overlap` is
 * `terminal_overlap(..., trim_ends="3'")`. Both legacy wrappers default to
 * `overlap=20` and `circular=true`, so the two operations share every parameter
 * and the whole output shape.
 *
 * The oracle does not concatenate the fragments in request order: it builds a
 * directed graph over every fragment in both orientations, searches every
 * fragment order and orientation (`use_fragment_order=False,
 * use_all_fragments=True`), allows any terminal homology of at least `limit`
 * bases per junction, and returns every product it finds. The legacy wrapper
 * then keeps `products[0]`, which is an incidental ordering choice, not a
 * biological ranking.
 *
 * Both ports therefore return the whole product set with a `composition` array
 * and sort it by a documented canonical key. Neither exposes a first product,
 * and the returned order is not the pydna order.
 *
 * Algorithm correspondence (pydna 5.5.11):
 * - a junction `u -> v` exists when a suffix of `u` equals a prefix of `v` and
 *   is at least `overlap` bases long. pydna trims the overhang on the strand end
 *   named by `trim_end` before this test; every fragment here is blunt (both
 *   legacy wrappers build `Dseqrecord(residues)`), so neither trim direction
 *   moves a window and both operations reduce to exactly this suffix/prefix
 *   test. The trim direction still travels with the operation profile and is
 *   applied by `terminalOverlaps`, so a sticky-end model inherits the right rule
 *   instead of the Gibson one;
 * - circular products are cycles that use every fragment once, canonicalised to
 *   start at fragment 1 in the forward orientation (pydna's
 *   `circular_permutation_min_abs` plus its `x[0] > 0` filter);
 * - linear products are paths that use every fragment once, and pydna keeps one
 *   of the two reverse-complement node paths, whichever `all_simple_paths`
 *   reaches first; that is always the path whose first node comes first in
 *   pydna's node order `1..n, -1..-n`;
 * - a linear product may not start or end with a circular input fragment, and a
 *   linear middle fragment must not be covered whole by its incoming overlap
 *   (`Assembly.assembly_is_valid`);
 * - a linear assembly that is a cyclic sublist of a circular assembly (or of its
 *   reverse complement) is dropped (`filter_linear_subassemblies`);
 * - the pydna pre-validation guard (`max_assemblies=50`) raises
 *   `Too many assemblies (... pre-validation) to assemble`; the same request is
 *   refused here by name, with the same count.
 *
 * The product strings are the same as pydna's: a linear product is
 * `f1 + f2[o1:] + ... + fn[o(n-1):]`, and a circular product is that
 * concatenation truncated by the closing overlap, which keeps the first
 * fragment's origin at the start of the string. Without features this slice is
 * value-only: pydna remaps input features onto the product, and that behaviour
 * is deferred to the dialog slice rather than silently dropped.
 */
import type { ScienceSequenceInput } from "@slapgene/core";

import { reverseComplement } from "./dna.js";
import { ScienceHandlerRejection } from "./engine.js";
import type {
  GibsonAssemblyCompositionEntry,
  GibsonAssemblyContribution,
  GibsonAssemblyFragment,
  GibsonAssemblyJunction,
  GibsonAssemblyJunctionSide,
  GibsonAssemblyOutput,
  GibsonAssemblyParameters,
  GibsonAssemblyProduct,
  InFusionAssemblyOutput,
  InFusionAssemblyParameters,
} from "./operations.js";

/**
 * Legacy wrapper default for both operations
 * (`assembly_gibson(overlap=20)` and `assembly_infusion(overlap=20)`); pydna's
 * own default is 25.
 */
export const ASSEMBLY_DEFAULT_OVERLAP = 20;

/** pydna `Assembly(max_assemblies=50)` pre-validation guard, shared by both. */
export const ASSEMBLY_MAX_ASSEMBLIES = 50;

/** Gibson's published copy of the shared legacy default. */
export const GIBSON_DEFAULT_OVERLAP = ASSEMBLY_DEFAULT_OVERLAP;
/** Gibson's published copy of pydna's pre-validation guard. */
export const GIBSON_MAX_ASSEMBLIES = ASSEMBLY_MAX_ASSEMBLIES;
/** In-Fusion uses the same legacy defaults; published separately for symmetry. */
export const IN_FUSION_DEFAULT_OVERLAP = ASSEMBLY_DEFAULT_OVERLAP;
export const IN_FUSION_MAX_ASSEMBLIES = ASSEMBLY_MAX_ASSEMBLIES;

/**
 * Hard bound on explored graph nodes. pydna caps its cycle/path iterators at
 * 10,000 entries; the guard above normally refuses much earlier, so this only
 * stops a pathological request from exhausting the process.
 */
const MAX_EXPLORED_NODES = 200_000;

const ACGT_ONLY = /^[ACGT]+$/;

interface Fragment {
  readonly residues: string;
  readonly circular: boolean;
}

interface Graph {
  /** Oriented sequence for a signed node: `i` forward, `-i` reverse complement. */
  readonly sequences: ReadonlyMap<number, string>;
  /** `adjacency.get(u).get(v)` is the list of overlap lengths `u -> v` has. */
  readonly adjacency: ReadonlyMap<number, ReadonlyMap<number, readonly number[]>>;
}

interface Edge {
  readonly from: number;
  readonly to: number;
  readonly length: number;
}

/** pydna's `terminal_overlap(trim_ends=...)`: the strand end that is trimmed. */
export type AssemblyTrimEnds = "5'" | "3'";

/**
 * One operation profile. The graph search, product strings, ordering and
 * rejections are shared; only the pydna junction algorithm (therefore the trim
 * direction) and the operation's names differ.
 */
interface AssemblyProfile {
  /** Operation id, also the `science.<operation>.<suffix>` diagnostic prefix. */
  readonly operation: "gibson-assembly" | "in-fusion-assembly";
  /** Human label used in messages, matching the legacy wrapper's `method`. */
  readonly label: "Gibson" | "In-Fusion";
  /** `trim_ends` pydna's `terminal_overlap` receives for this operation. */
  readonly trimEnds: AssemblyTrimEnds;
}

const GIBSON_PROFILE: AssemblyProfile = {
  operation: "gibson-assembly",
  label: "Gibson",
  trimEnds: "5'",
};

const IN_FUSION_PROFILE: AssemblyProfile = {
  operation: "in-fusion-assembly",
  label: "In-Fusion",
  trimEnds: "3'",
};

/**
 * A fragment end as pydna's `Dseq.five_prime_end()` / `three_prime_end()`
 * reports it: the end type and its overhang in the 5'->3' direction.
 */
interface TerminalEnd {
  readonly type: "blunt" | "5'" | "3'" | "single";
  readonly overhang: string;
}

/**
 * Every fragment in this value model is a blunt double-stranded residue string,
 * which pydna reports as `("blunt", "")` at both ends. Sticky ends are not
 * expressible because both legacy wrappers build `Dseqrecord(residues)`; the
 * end is modelled explicitly because it is the pydna input `trim_ends` applies
 * to, not because the value model can vary it yet.
 */
const BLUNT_END: TerminalEnd = { type: "blunt", overhang: "" };

/**
 * pydna `_get_trim_end_info`: an end whose type equals `trimEnds` is trimmed by
 * its overhang length (`+len` at the 5' end, `-len` at the 3' end); any other
 * end contributes a zero-length window on the left and an open window on the
 * right.
 */
function trimWindow(
  end: TerminalEnd,
  trimEnds: AssemblyTrimEnds,
  side: "left" | "right",
): number | null {
  if (end.type !== trimEnds) {
    return side === "left" ? 0 : null;
  }
  return side === "left" ? end.overhang.length : -end.overhang.length;
}

/** The substring pydna tests after applying `trim_ends` to both fragment ends. */
function terminalSequence(residues: string, trimEnds: AssemblyTrimEnds): string {
  const left = trimWindow(BLUNT_END, trimEnds, "left") ?? 0;
  const right = trimWindow(BLUNT_END, trimEnds, "right");
  return residues.slice(left, right ?? undefined);
}

/**
 * pydna's `Assembly.assembly_is_valid` uses `location_boundaries(loc)[1]`; both
 * overlap locations are terminal, so the incoming overlap ends at `length` on
 * the middle fragment and the outgoing one ends at the fragment length. The
 * check therefore only fails when the incoming overlap covers the whole
 * fragment, and it is skipped for a circular middle fragment.
 */
function isLinearFragment(fragments: readonly Fragment[], node: number): boolean {
  const fragment = fragments[Math.abs(node) - 1];
  if (fragment === undefined) {
    throw new Error(`no fragment for node ${String(node)}`);
  }
  return !fragment.circular;
}

/**
 * All overlap lengths for a junction `u -> v`, longest first. pydna's
 * `terminal_overlap` keeps a match only when it is a suffix of the trimmed `u`
 * and a prefix of the trimmed `v` (`m[1] == 0 and m[0] + m[2] == len(stringx)`),
 * so this loop is exact.
 */
function terminalOverlaps(
  x: string,
  y: string,
  limit: number,
  trimEnds: AssemblyTrimEnds,
): readonly number[] {
  const stringx = terminalSequence(x, trimEnds);
  const stringy = terminalSequence(y, trimEnds);
  const maximum = Math.min(stringx.length, stringy.length);
  const overlaps: number[] = [];
  for (let length = maximum; length >= limit; length -= 1) {
    if (stringx.endsWith(stringy.slice(0, length))) {
      overlaps.push(length);
    }
  }
  return overlaps;
}

function buildGraph(
  fragments: readonly Fragment[],
  limit: number,
  trimEnds: AssemblyTrimEnds,
): Graph {
  const sequences = new Map<number, string>();
  fragments.forEach((fragment, index) => {
    const node = index + 1;
    sequences.set(node, fragment.residues);
    sequences.set(-node, reverseComplement(fragment.residues));
  });

  const adjacency = new Map<number, Map<number, number[]>>();
  const add = (from: number, to: number, lengths: readonly number[]): void => {
    const outgoing = adjacency.get(from) ?? new Map<number, number[]>();
    outgoing.set(to, [...(outgoing.get(to) ?? []), ...lengths]);
    adjacency.set(from, outgoing);
  };

  /** Both directions of one oriented pair, when it has a terminal overlap. */
  const connect = (u: number, v: number): void => {
    const uSequence = sequences.get(u);
    const vSequence = sequences.get(v);
    if (uSequence === undefined || vSequence === undefined) {
      throw new Error("missing oriented fragment sequence");
    }
    const lengths = terminalOverlaps(uSequence, vSequence, limit, trimEnds);
    if (lengths.length === 0) return;
    add(u, v, lengths);
    add(-v, -u, lengths);
  };

  // Reason: pydna only iterates the positive fragment index pairs and adds both
  // directions of every match, which covers all eight ordered orientation
  // combinations exactly once (see Assembly.__init__/add_edges_from_match).
  for (let i = 1; i <= fragments.length; i += 1) {
    for (let j = i + 1; j <= fragments.length; j += 1) {
      for (const u of [i, -i]) {
        for (const v of [j, -j]) {
          connect(u, v);
        }
      }
    }
  }

  return { sequences, adjacency };
}

function edgeLengths(graph: Graph, from: number, to: number): readonly number[] {
  return graph.adjacency.get(from)?.get(to) ?? [];
}

/**
 * pydna's node order for the linear path search is `1..n, -1..-n` (positive
 * nodes are inserted first, then the reverse complements). `all_simple_paths`
 * yields every path starting at the earlier node first, so between a path and
 * its reversed reverse complement the earlier first node wins.
 */
function linearNodeKey(node: number, count: number): number {
  const index = Math.abs(node) - 1;
  return node > 0 ? index : count + index;
}

function expandChoices(
  nodes: readonly number[],
  graph: Graph,
  includeClosingEdge: boolean,
): readonly Edge[][] {
  const junctions: { readonly from: number; readonly to: number }[] = [];
  const last = includeClosingEdge ? nodes.length : nodes.length - 1;
  for (let index = 0; index < last; index += 1) {
    const from = nodes[index];
    const to = nodes[(index + 1) % nodes.length];
    if (from === undefined || to === undefined) {
      throw new Error("incomplete assembly node path");
    }
    junctions.push({ from, to });
  }

  let combinations: Edge[][] = [[]];
  for (const junction of junctions) {
    const lengths = edgeLengths(graph, junction.from, junction.to);
    const next: Edge[][] = [];
    for (const combination of combinations) {
      for (const length of lengths) {
        next.push([...combination, { from: junction.from, to: junction.to, length }]);
      }
    }
    combinations = next;
  }
  return combinations;
}

/**
 * pydna `Assembly.assembly_is_valid(..., is_circular=True)`. The only extra
 * constraint beyond cycle closure and one use per fragment is that a linear
 * middle fragment is not covered whole by its incoming overlap; the wrap pair is
 * checked like every other pair, which this per-edge form covers.
 */
function isValidCircular(edges: readonly Edge[], fragments: readonly Fragment[]): boolean {
  return edges.every((edge) => {
    if (!isLinearFragment(fragments, edge.to)) {
      return true;
    }
    return incomingOverlapLeavesResidues(edge, fragments);
  });
}

/** A middle fragment must leave residues outside its incoming overlap. */
function incomingOverlapLeavesResidues(edge: Edge, fragments: readonly Fragment[]): boolean {
  const middleLength = fragments[Math.abs(edge.to) - 1]?.residues.length ?? 0;
  return edge.length < middleLength;
}

/** A linear product cannot begin or end with a circular input. */
function linearEndsBlockProduct(edges: readonly Edge[], fragments: readonly Fragment[]): boolean {
  const first = edges[0];
  const last = edges[edges.length - 1];
  if (first === undefined || last === undefined) {
    return true;
  }
  return (
    fragments[Math.abs(first.from) - 1]?.circular === true ||
    fragments[Math.abs(last.to) - 1]?.circular === true
  );
}

/** pydna `Assembly.assembly_is_valid(..., is_circular=False)`. */
function isValidLinear(edges: readonly Edge[], fragments: readonly Fragment[]): boolean {
  if (linearEndsBlockProduct(edges, fragments)) {
    return false;
  }
  for (let index = 0; index < edges.length - 1; index += 1) {
    const edge = edges[index];
    if (edge === undefined) {
      return false;
    }
    if (!isLinearFragment(fragments, edge.to)) {
      continue;
    }
    if (!incomingOverlapLeavesResidues(edge, fragments)) {
      return false;
    }
  }
  return true;
}

/** pydna `assembly_is_circular`: first node closes the path and the origin is inside it. */
function assemblyIsCircular(
  edges: readonly Edge[],
  graph: Graph,
  fragments: readonly Fragment[],
): boolean {
  const first = edges[0];
  const last = edges[edges.length - 1];
  if (first === undefined || last === undefined || first.from !== last.to) {
    return false;
  }
  if (fragments[Math.abs(first.from) - 1]?.circular === true) {
    return true;
  }
  const firstLength = graph.sequences.get(first.from)?.length ?? 0;
  return firstLength - first.length > 0;
}

function orientedSequence(graph: Graph, node: number): string {
  const sequence = graph.sequences.get(node);
  if (sequence === undefined) {
    throw new Error(`no sequence for node ${String(node)}`);
  }
  return sequence;
}

/** `composition` entries: 0-based fragment index and the strand it was read on. */
function nodeComposition(nodes: readonly number[]): GibsonAssemblyCompositionEntry[] {
  return nodes.map((node) => ({
    fragment: Math.abs(node) - 1,
    orientation: node > 0 ? 1 : -1,
  }));
}

/** A closed cycle: each next node is appended past its incoming overlap. */
function circularProduct(edges: readonly Edge[], graph: Graph): GibsonAssemblyProduct {
  const nodes = edges.map((edge) => edge.from);
  let concatenated = orientedSequence(graph, nodes[0] ?? 0);
  for (let index = 1; index < nodes.length; index += 1) {
    const node = nodes[index];
    const overlap = edges[index - 1];
    if (node === undefined || overlap === undefined) {
      throw new Error("incomplete circular assembly");
    }
    concatenated += orientedSequence(graph, node).slice(overlap.length);
  }
  const total =
    nodes.reduce((sum, node) => sum + orientedSequence(graph, node).length, 0) -
    edges.reduce((sum, edge) => sum + edge.length, 0);
  const residues = concatenated.slice(0, total);
  // The closing overlap trims the end of the concatenation, which belongs to
  // the last fragment's kept run.
  const contributions = productContributions(
    edges,
    graph,
    nodes,
    edges[edges.length - 1]?.length ?? 0,
  );
  return {
    residues,
    circular: true,
    composition: nodeComposition(nodes),
    contributions,
    terminalJunctions: terminalJunctions(edges, graph, total, true),
  };
}

/** An open path: the first node whole, then each next node past its overlap. */
function linearProduct(edges: readonly Edge[], graph: Graph): GibsonAssemblyProduct {
  const first = edges[0];
  if (first === undefined) {
    throw new Error("empty assembly");
  }
  const nodes = [first.from, ...edges.map((edge) => edge.to)];
  let concatenated = orientedSequence(graph, nodes[0] ?? 0);
  for (let index = 1; index < nodes.length; index += 1) {
    const node = nodes[index];
    const previous = edges[index - 1];
    if (node === undefined || previous === undefined) {
      throw new Error("incomplete linear assembly");
    }
    concatenated += orientedSequence(graph, node).slice(previous.length);
  }
  const contributions = productContributions(edges, graph, nodes, 0);
  return {
    residues: concatenated,
    circular: false,
    composition: nodeComposition(nodes),
    contributions,
    terminalJunctions: terminalJunctions(edges, graph, concatenated.length, false),
  };
}

/** One fragment's mutable kept run while the closing trim is applied. */
interface KeptRun {
  readonly fragment: number;
  readonly orientation: 1 | -1;
  readonly sourceStart: number;
  kept: number;
}

/**
 * The per-fragment source and product windows.
 *
 * Fragment `i` starts after its incoming overlap (`edges[i - 1]`), and a
 * circular product's closing overlap (`closingTrim`) is removed from the end of
 * the concatenation. Trimming backwards keeps the spans exact even when the
 * closing overlap reaches past the last fragment into earlier ones: those
 * fragments contribute less, or nothing, instead of the span being guessed.
 */
function productContributions(
  edges: readonly Edge[],
  graph: Graph,
  nodes: readonly number[],
  closingTrim: number,
): GibsonAssemblyContribution[] {
  const runs: KeptRun[] = nodes.map((node, index) => {
    const length = orientedSequence(graph, node).length;
    const incoming = index === 0 ? 0 : (edges[index - 1]?.length ?? 0);
    const orientation: 1 | -1 = node > 0 ? 1 : -1;
    return {
      fragment: Math.abs(node) - 1,
      orientation,
      sourceStart: incoming,
      kept: length - incoming,
    };
  });

  let remaining = closingTrim;
  for (let index = runs.length - 1; index >= 0 && remaining > 0; index -= 1) {
    const run = runs[index];
    if (run === undefined) continue;
    const trimmed = Math.min(run.kept, remaining);
    run.kept -= trimmed;
    remaining -= trimmed;
  }

  let productStart = 0;
  return runs.map((run) => {
    const productEnd = productStart + run.kept;
    const contribution: GibsonAssemblyContribution = {
      fragment: run.fragment,
      orientation: run.orientation,
      sourceStart: run.sourceStart,
      sourceEnd: run.sourceStart + run.kept,
      productStart,
      productEnd,
    };
    productStart = productEnd;
    return contribution;
  });
}

/**
 * The actual joins of one product, in product order.
 *
 * `edges[index]` joins the part at `index` to the next part in the product
 * order; for a circular product the last edge is the closing join back onto the
 * first part. The shared sequence is the left part's suffix, which the graph
 * only admits when it equals the right part's prefix.
 *
 * The window on the product is where the retained copy of that sequence sits.
 * An internal join keeps the left part's suffix at its untrimmed concatenation
 * position; the closing trim can only shorten the product from its end, so a
 * join whose shared bases were trimmed away reports no window instead of an
 * out-of-range coordinate. The closing join is trimmed from the end of the
 * concatenation, so its retained copy is the first part's prefix and the window
 * is the product's start.
 */
function terminalJunctions(
  edges: readonly Edge[],
  graph: Graph,
  productLength: number,
  circular: boolean,
): GibsonAssemblyJunction[] {
  let boundary = 0;
  return edges.map((edge, index) => {
    const closure = circular && index === edges.length - 1;
    const leftSequence = orientedSequence(graph, edge.from);
    const incoming = index === 0 ? 0 : (edges[index - 1]?.length ?? 0);
    boundary += leftSequence.length - incoming;
    const window = closure
      ? { start: 0, end: edge.length }
      : { start: boundary - edge.length, end: boundary };
    return {
      left: junctionSide(edge.from, edge.length, leftSequence.length, "suffix"),
      right: junctionSide(edge.to, edge.length, orientedSequence(graph, edge.to).length, "prefix"),
      sequence: leftSequence.slice(leftSequence.length - edge.length),
      length: edge.length,
      closure,
      // Reason: a closing trim can shorten the product past an internal join,
      // so the homology is not retained there. Publishing an empty list says
      // "unplaceable" instead of an out-of-range window a consumer would draw.
      productWindows:
        window.start >= 0 && window.end <= productLength && window.start <= window.end
          ? [window]
          : [],
    };
  });
}

/** One side of a join: a suffix of the left part or a prefix of the right part. */
function junctionSide(
  node: number,
  length: number,
  size: number,
  side: "suffix" | "prefix",
): GibsonAssemblyJunctionSide {
  return {
    fragment: Math.abs(node) - 1,
    orientation: node > 0 ? 1 : -1,
    start: side === "suffix" ? size - length : 0,
    end: side === "suffix" ? size : length,
  };
}

/** Build the product string and composition, replicating `pydna.assembly2.assemble`. */
function assembleProduct(
  edges: readonly Edge[],
  graph: Graph,
  fragments: readonly Fragment[],
): GibsonAssemblyProduct {
  return assemblyIsCircular(edges, graph, fragments)
    ? circularProduct(edges, graph)
    : linearProduct(edges, graph);
}

function edgesEqual(left: Edge, right: Edge): boolean {
  return left.from === right.from && left.to === right.to && left.length === right.length;
}

/** pydna `is_sublist(sublist, my_list, cyclic=True)`. */
function isCyclicSublist(sublist: readonly Edge[], list: readonly Edge[]): boolean {
  const size = list.length;
  if (sublist.length > size) {
    return false;
  }
  for (let start = 0; start < size; start += 1) {
    let matches = true;
    for (let offset = 0; offset < sublist.length; offset += 1) {
      const candidate = list[(start + offset) % size];
      if (candidate === undefined || !edgesEqual(sublist[offset] as Edge, candidate)) {
        matches = false;
        break;
      }
    }
    if (matches) {
      return true;
    }
  }
  return false;
}

/** pydna `reverse_complement_assembly`. */
function reverseComplementAssembly(edges: readonly Edge[]): readonly Edge[] {
  return edges
    .slice()
    .reverse()
    .map((edge) => ({ from: -edge.to, to: -edge.from, length: edge.length }));
}

interface SearchResult {
  readonly cycles: readonly (readonly number[])[];
  readonly linearPaths: readonly (readonly number[])[];
  readonly explored: number;
}

/**
 * Record a complete linear path unless its reverse complement already represents
 * it: pydna keeps the path whose first-node key is smaller.
 */
function recordLinearPath(
  start: number,
  nodes: readonly number[],
  count: number,
  linearPaths: number[][],
): void {
  const reverseFirst = nodes
    .slice()
    .reverse()
    .map((node) => -node)[0];
  if (reverseFirst === undefined) {
    return;
  }
  if (linearNodeKey(start, count) < linearNodeKey(reverseFirst, count)) {
    linearPaths.push([...nodes]);
  }
}

/**
 * Enumerate pydna's canonical node paths and cycles.
 *
 * Circular cycles always start at node `+1`, which is pydna's canonical
 * representative after `circular_permutation_min_abs` and its `x[0] > 0`
 * filter. Linear paths start from every node in pydna's order; the reverse
 * complement duplicate is removed by comparing the first-node keys.
 */
function searchPaths(
  graph: Graph,
  count: number,
  needLinear: boolean,
  steps: { value: number },
  profile: AssemblyProfile,
): SearchResult {
  const cycles: number[][] = [];
  const linearPaths: number[][] = [];

  const visited = new Set<number>([1]);
  const path: number[] = [1];
  const walkCycle = (): void => {
    steps.value += 1;
    if (steps.value > MAX_EXPLORED_NODES) {
      refuseSearchBound(profile);
    }
    const current = path[path.length - 1];
    if (current === undefined) {
      return;
    }
    if (path.length === count) {
      if (edgeLengths(graph, current, 1).length > 0) {
        cycles.push([...path]);
      }
      return;
    }
    const outgoing = graph.adjacency.get(current);
    if (outgoing === undefined) {
      return;
    }
    for (const [next, lengths] of outgoing) {
      if (lengths.length === 0 || visited.has(Math.abs(next))) {
        continue;
      }
      visited.add(Math.abs(next));
      path.push(next);
      walkCycle();
      path.pop();
      visited.delete(Math.abs(next));
    }
  };
  walkCycle();

  if (needLinear) {
    const starts = [
      ...Array.from({ length: count }, (_unused, index) => index + 1),
      ...Array.from({ length: count }, (_unused, index) => -(index + 1)),
    ];
    for (const start of starts) {
      const seen = new Set<number>([Math.abs(start)]);
      const nodes: number[] = [start];
      const walk = (): void => {
        steps.value += 1;
        if (steps.value > MAX_EXPLORED_NODES) {
          refuseSearchBound(profile);
        }
        if (nodes.length === count) {
          recordLinearPath(start, nodes, count, linearPaths);
          return;
        }
        const current = nodes[nodes.length - 1];
        if (current === undefined) {
          return;
        }
        const outgoing = graph.adjacency.get(current);
        if (outgoing === undefined) {
          return;
        }
        for (const [next, lengths] of outgoing) {
          if (lengths.length === 0 || seen.has(Math.abs(next))) {
            continue;
          }
          seen.add(Math.abs(next));
          nodes.push(next);
          walk();
          nodes.pop();
          seen.delete(Math.abs(next));
        }
      };
      walk();
    }
  }

  return { cycles, linearPaths, explored: steps.value };
}

function possibleAssemblyCount(
  paths: readonly (readonly number[])[],
  graph: Graph,
  circular: boolean,
): number {
  let total = 0;
  for (const path of paths) {
    let product = 1;
    const junctionCount = circular ? path.length : path.length - 1;
    for (let index = 0; index < junctionCount; index += 1) {
      const from = path[index];
      const to = path[(index + 1) % path.length];
      if (from === undefined || to === undefined) {
        product = 0;
        break;
      }
      product *= edgeLengths(graph, from, to).length;
    }
    total += product;
  }
  return total;
}

/**
 * pydna's node-search safety bound. It is not pydna's assembly-count guard;
 * it refuses a request that would exhaust the process with the same diagnostic
 * code the guard uses.
 */
function refuseSearchBound(profile: AssemblyProfile): never {
  throw new ScienceHandlerRejection(
    `science.${profile.operation}.too-many-assemblies`,
    `${profile.label} assembly search exceeded ${String(
      MAX_EXPLORED_NODES,
    )} explored nodes; the request is too large to enumerate safely and is refused with the same code as pydna's ${String(
      ASSEMBLY_MAX_ASSEMBLIES,
    )}-assembly pre-validation guard`,
    "$.parameters.fragments",
  );
}

function refuseTooMany(profile: AssemblyProfile, count: number): never {
  throw new ScienceHandlerRejection(
    `science.${profile.operation}.too-many-assemblies`,
    `Too many assemblies (${String(count)} pre-validation) to assemble; pydna refuses more than ${String(
      ASSEMBLY_MAX_ASSEMBLIES,
    )} and the legacy wrapper reports that as a failed ${profile.label} assembly`,
    "$.parameters.fragments",
  );
}

/**
 * The canonical presentation order. It is deterministic and independent of the
 * search order; it is not pydna's order and it is not a ranking. Consumers must
 * not read the first product as the legacy `products[0]`.
 */
function compareProducts(left: GibsonAssemblyProduct, right: GibsonAssemblyProduct): number {
  if (left.residues !== right.residues) {
    return left.residues < right.residues ? -1 : 1;
  }
  if (left.circular !== right.circular) {
    return left.circular ? 1 : -1;
  }
  const size = Math.min(left.composition.length, right.composition.length);
  for (let index = 0; index < size; index += 1) {
    const a = left.composition[index];
    const b = right.composition[index];
    if (a === undefined || b === undefined) {
      break;
    }
    if (a.fragment !== b.fragment) {
      return a.fragment - b.fragment;
    }
    if (a.orientation !== b.orientation) {
      return a.orientation - b.orientation;
    }
  }
  return left.composition.length - right.composition.length;
}

function normaliseFragments(
  fragments: readonly GibsonAssemblyFragment[],
  profile: AssemblyProfile,
): readonly Fragment[] {
  if (fragments.length < 2) {
    throw new ScienceHandlerRejection(
      `science.${profile.operation}.too-few-fragments`,
      `${profile.label} assembly needs at least two fragments, received ${String(
        fragments.length,
      )}; the legacy wrapper returns a single fragment unchanged instead of assembling it`,
      "$.parameters.fragments",
    );
  }
  return fragments.map((fragment, index) => {
    const residues = fragment.residues.toUpperCase();
    if (residues.length === 0) {
      throw new ScienceHandlerRejection(
        `science.${profile.operation}.empty-fragment`,
        `Fragment ${String(index)} has no residues; the legacy wrapper silently drops an empty fragment instead of reporting it`,
        `$.parameters.fragments[${String(index)}].residues`,
      );
    }
    if (!ACGT_ONLY.test(residues)) {
      const offending = [...residues].findIndex((base) => !"ACGT".includes(base));
      throw new ScienceHandlerRejection(
        `science.${profile.operation}.non-acgt-residue`,
        `Fragment ${String(index)} contains ${JSON.stringify(
          residues[offending] ?? "?",
        )} at position ${String(offending)}; overlap detection is defined only over A/C/G/T`,
        `$.parameters.fragments[${String(index)}].residues`,
      );
    }
    return { residues, circular: fragment.circular === true };
  });
}

/**
 * Shared handler body for the two terminal-homology operations.
 *
 * `inputs` is the envelope's required sequence input: the operation is
 * parameter-complete (the legacy wrappers also receive only fragment strings),
 * so exactly one DNA input is accepted and its residues are not read. The
 * molecule is checked so an RNA request cannot be mistaken for a DNA assembly.
 * `profile` selects the pydna junction algorithm and the diagnostic names; no
 * other behaviour differs between the two operations.
 */
function runTerminalAssembly(
  parameters: GibsonAssemblyParameters,
  inputs: readonly ScienceSequenceInput[],
  profile: AssemblyProfile,
): GibsonAssemblyOutput {
  requireAssemblySource(inputs, profile);
  const fragments = normaliseFragments(parameters.fragments, profile);
  const overlap = requirePositiveOverlap(parameters, profile);
  const circularOnly = parameters.circular ?? true;

  const graph = buildGraph(fragments, overlap, profile.trimEnds);
  const steps = { value: 0 };
  const { cycles, linearPaths } = searchPaths(
    graph,
    fragments.length,
    !circularOnly,
    steps,
    profile,
  );

  const circularCount = possibleAssemblyCount(cycles, graph, true);
  if (circularCount > ASSEMBLY_MAX_ASSEMBLIES) {
    refuseTooMany(profile, circularCount);
  }
  const linearCount = circularOnly ? 0 : possibleAssemblyCount(linearPaths, graph, false);
  if (linearCount > ASSEMBLY_MAX_ASSEMBLIES) {
    refuseTooMany(profile, linearCount);
  }

  const circularAssemblies = cycles
    .flatMap((cycle) => expandChoices(cycle, graph, true))
    .filter((edges) => isValidCircular(edges, fragments));

  const linearAssemblies = circularOnly
    ? []
    : linearPaths
        .flatMap((path) => expandChoices(path, graph, false))
        .filter((edges) => isValidLinear(edges, fragments));

  // pydna `filter_linear_subassemblies`: a linear path that is a rotation of a
  // closed circle (or of its reverse complement) is not a separate product.
  const circularUniverse = circularAssemblies.flatMap((edges) => [
    edges,
    reverseComplementAssembly(edges),
  ]);
  const filteredLinear = linearAssemblies.filter(
    (edges) => !circularUniverse.some((circle) => isCyclicSublist(edges, circle)),
  );

  const products = [
    ...circularAssemblies.map((edges) => assembleProduct(edges, graph, fragments)),
    ...filteredLinear.map((edges) => assembleProduct(edges, graph, fragments)),
  ].sort(compareProducts);

  if (products.length === 0) {
    refuseNoProduct(profile, fragments, overlap, circularOnly);
  }

  return { products };
}

/** Exactly one DNA source input: the operation is parameter-complete. */
function requireAssemblySource(
  inputs: readonly ScienceSequenceInput[],
  profile: AssemblyProfile,
): void {
  if (inputs.length !== 1) {
    throw new ScienceHandlerRejection(
      `science.${profile.operation}.input-count`,
      `${profile.label} assembly expects exactly one source sequence input, received ${String(
        inputs.length,
      )}; the fragments themselves are request parameters`,
      "$.inputs",
    );
  }
  const source = inputs[0];
  if (source === undefined || source.molecule !== "dna") {
    throw new ScienceHandlerRejection(
      `science.${profile.operation}.unsupported-molecule`,
      `${profile.label} assembly requires a DNA source input, received ${source?.molecule ?? "nothing"}; the legacy wrapper has no molecule field and would treat any residue string as DNA`,
      "$.inputs[0].molecule",
    );
  }
}

/** pydna clamps a non-positive overlap to 1; the port refuses it by name instead. */
function requirePositiveOverlap(
  parameters: GibsonAssemblyParameters,
  profile: AssemblyProfile,
): number {
  const overlap = parameters.overlap ?? ASSEMBLY_DEFAULT_OVERLAP;
  if (overlap <= 0) {
    throw new ScienceHandlerRejection(
      `science.${profile.operation}.non-positive-overlap`,
      `${profile.label} assembly requires a positive overlap, received ${String(
        overlap,
      )}; the legacy wrapper clamps a non-positive value to 1 before calling pydna`,
      "$.parameters.overlap",
    );
  }
  return overlap;
}

/** No product is a named refusal: a circular-only request has its own code. */
function refuseNoProduct(
  profile: AssemblyProfile,
  fragments: readonly Fragment[],
  overlap: number,
  circularOnly: boolean,
): never {
  if (circularOnly) {
    throw new ScienceHandlerRejection(
      `science.${profile.operation}.no-circular-product`,
      `No circular ${profile.label} assembly exists for ${String(
        fragments.length,
      )} fragments with terminal homology of at least ${String(
        overlap,
      )} bases; the legacy wrapper reports the same case as a failed circular assembly`,
      "$.parameters.fragments",
    );
  }
  throw new ScienceHandlerRejection(
    `science.${profile.operation}.no-product`,
    `No ${profile.label} assembly exists for ${String(
      fragments.length,
    )} fragments with terminal homology of at least ${String(overlap)} bases`,
    "$.parameters.fragments",
  );
}

/**
 * Handler for `gibson-assembly`: pydna's `gibson_overlap`, i.e.
 * `terminal_overlap(..., trim_ends="5'")`.
 */
export function runGibsonAssembly(
  parameters: GibsonAssemblyParameters,
  inputs: readonly ScienceSequenceInput[],
): GibsonAssemblyOutput {
  return runTerminalAssembly(parameters, inputs, GIBSON_PROFILE);
}

/**
 * Handler for `in-fusion-assembly`: pydna's `in_fusion_overlap`, i.e.
 * `terminal_overlap(..., trim_ends="3'")`.
 */
export function runInFusionAssembly(
  parameters: InFusionAssemblyParameters,
  inputs: readonly ScienceSequenceInput[],
): InFusionAssemblyOutput {
  return runTerminalAssembly(parameters, inputs, IN_FUSION_PROFILE);
}

/** One linear fragment offered for closure through its own terminal repeat. */
interface SingleFragmentClosureRequest {
  /** The fragment's residues, top strand, 5' to 3'. */
  readonly residues: string;
  /** Minimum closing homology in bases; defaults to the legacy 20. */
  readonly overlap?: number;
}

/**
 * The fragment does not close, or closes ambiguously. This is a named refusal,
 * not an exception: the caller decides how to present it.
 */
interface SingleFragmentClosureRefusal {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

/** The closed circle, built by the same arithmetic as a multi-fragment circle. */
interface SingleFragmentClosureSuccess {
  readonly ok: true;
  readonly product: GibsonAssemblyProduct;
}

type SingleFragmentClosureOutcome = SingleFragmentClosureSuccess | SingleFragmentClosureRefusal;

function refuseClosure(reason: string, message: string): SingleFragmentClosureRefusal {
  return { ok: false, code: `science.fragment-closure.${reason}`, message };
}

/** 0-based position of the first non-A/C/G/T base, or -1 when all are canonical. */
function firstNonAcgt(residues: string): number {
  return [...residues].findIndex((base) => !"ACGT".includes(base));
}

/**
 * Candidate closing-overlap lengths, longest first, excluding any length that
 * covers the fragment whole. A fragment may not be swallowed by its own closing
 * overlap: that is the same rule `isValidCircular` and
 * `incomingOverlapLeavesResidues` apply to a middle fragment's incoming
 * overlap. Both trim directions reduce to this suffix/prefix test for blunt
 * fragments, so one test covers Gibson and In-Fusion.
 */
function closureOverlaps(residues: string, limit: number): readonly number[] {
  return terminalOverlaps(residues, residues, limit, "5'").filter(
    (length) => length < residues.length,
  );
}

/**
 * Close ONE linear fragment through its unique direct terminal repeat.
 *
 * The closing homology must be unique: more than one admissible length means
 * the molecule could be closed at different positions, and picking one would
 * invent a product. A fragment with no admissible length is refused by name.
 * The product is produced by `circularProduct`, so the closing overlap is
 * counted once by the same code that closes a multi-fragment circle, and the
 * published junctions, contributions and windows are the shared shapes.
 */
export function closeSingleFragment(
  request: SingleFragmentClosureRequest,
): SingleFragmentClosureOutcome {
  const residues = request.residues.toUpperCase();
  if (residues.length === 0) {
    return refuseClosure(
      "empty-fragment",
      "The fragment has no residues; there is nothing to close",
    );
  }
  const offending = firstNonAcgt(residues);
  if (offending >= 0) {
    return refuseClosure(
      "non-acgt-residue",
      `Sequence contains ${JSON.stringify(
        residues[offending] ?? "?",
      )} at position ${String(offending)}; overlap detection is defined only over A/C/G/T`,
    );
  }
  const limit = request.overlap ?? ASSEMBLY_DEFAULT_OVERLAP;
  if (limit <= 0) {
    return refuseClosure(
      "non-positive-overlap",
      `Single-fragment closure requires a positive overlap, received ${String(
        limit,
      )}; the legacy wrapper clamps a non-positive value to 1 before calling pydna`,
    );
  }
  const lengths = closureOverlaps(residues, limit);
  if (lengths.length === 0) {
    return refuseClosure(
      "no-closure",
      `No terminal repeat of at least ${String(
        limit,
      )} bases closes the fragment of ${String(residues.length)} bases`,
    );
  }
  if (lengths.length > 1) {
    return refuseClosure(
      "ambiguous-closure",
      `The fragment closes through ${String(
        lengths.length,
      )} terminal repeats (${lengths.join(", ")} bases); selecting one would invent a molecule`,
    );
  }
  const length = lengths[0];
  if (length === undefined) {
    throw new Error("unique closure length missing");
  }
  const graph: Graph = { sequences: new Map([[1, residues]]), adjacency: new Map() };
  // Reason: reuse `circularProduct` so the overlap is counted once by the same
  // arithmetic that closes a multi-fragment circle, instead of duplicating the
  // string trim and contribution windows here.
  return {
    ok: true,
    product: circularProduct([{ from: 1, to: 1, length }], graph),
  };
}
