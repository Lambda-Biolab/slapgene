/**
 * Persisted display view toggles.
 *
 * The three documented view toggles (feature labels, restriction-site labels and
 * the sequence view's complement strand) are real preferences: the settings file
 * stores them, the preferences dialog edits them, and the adapter applies them
 * through OVE's own panel configuration. The names match the adapter's
 * `ViewOptions` field for field so no translation table can drift from the
 * render it claims to control.
 *
 * The defaults are today's render: both label groups drawn and the complement
 * strand drawn in the sequence view. The map and linear row keep their
 * single-strand layout, so the complement toggle cannot change them.
 */
export interface DisplayViewOptions {
  /** OVE `annotationLabelVisibility.features` on every panel. */
  readonly showFeatureLabels: boolean;
  /** OVE `annotationLabelVisibility.cutsites` on every panel. */
  readonly showCutsiteLabels: boolean;
  /** OVE `annotationVisibility.reverseSequence` in the sequence panel. */
  readonly showReverseStrand: boolean;
}

export const DEFAULT_DISPLAY_VIEW_OPTIONS: DisplayViewOptions = Object.freeze({
  showFeatureLabels: true,
  showCutsiteLabels: true,
  showReverseStrand: true,
});
