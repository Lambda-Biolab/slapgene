/**
 * One 0-based half-open span, drawable on a molecule of known length.
 *
 * It lives in its own module so a presentation helper can name a span without
 * importing the preview model, whose renderer-side imports would otherwise pull
 * the OVE adapter into every consumer.
 */
export interface PreviewSpan {
  readonly start: number;
  readonly end: number;
}
