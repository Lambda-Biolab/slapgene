/**
 * Pure filtering and keyboard-index rules for `SearchSelect`.
 *
 * The combobox rendering lives in `SearchSelect.tsx`; these value-only helpers
 * are unit-tested in the node environment, which has no DOM.
 */

export interface SearchSelectOption {
  /** The value submitted by choosing this option; identical to a `select` value. */
  readonly value: string;
  /** The label shown in the field while closed and in the option row. */
  readonly label: string;
  /** Secondary text in the option row, e.g. a recognition site or sequence. */
  readonly description?: string;
  /** Optional grouping label; options keep their array order. */
  readonly group?: string;
  /** A shown but unchoosable entry, matching a disabled `option`. */
  readonly disabled?: boolean;
  /** The reason a disabled entry cannot be chosen. */
  readonly title?: string;
}

/** Case- and whitespace-insensitive comparison for option matching. */
export function normalizeSearchText(text: string): string {
  return text.trim().toLowerCase();
}

/**
 * The options whose label or description contains the typed text. An empty
 * query keeps every option, so opening the field shows the whole catalogue.
 */
export function filterSearchOptions(
  options: readonly SearchSelectOption[],
  query: string,
): readonly SearchSelectOption[] {
  const needle = normalizeSearchText(query);
  if (needle.length === 0) return options;
  return options.filter((option) => {
    const haystack = `${option.label} ${option.description ?? ""} ${option.value}`;
    return haystack.toLowerCase().includes(needle);
  });
}

/** The first choosable option index, or -1 when every option is disabled. */
export function firstEnabledOptionIndex(options: readonly SearchSelectOption[], start = 0): number {
  for (let offset = 0; offset < options.length; offset += 1) {
    const index = (start + offset) % options.length;
    if (options[index]?.disabled !== true) return index;
  }
  return -1;
}

/**
 * The next choosable option index in the arrow direction, wrapping at either
 * end. `-1` starts from the boundary the direction implies.
 */
export function stepEnabledOptionIndex(
  options: readonly SearchSelectOption[],
  current: number,
  delta: 1 | -1,
): number {
  if (options.length === 0) return -1;
  const origin = current < 0 ? (delta === 1 ? -1 : 0) : Math.min(current, options.length - 1);
  for (let step = 0; step < options.length; step += 1) {
    const index = (origin + delta * (step + 1) + options.length) % options.length;
    if (options[index]?.disabled !== true) return index;
  }
  return -1;
}
