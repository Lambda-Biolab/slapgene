/**
 * Typed design tokens for SlapGene.
 *
 * This module is the single source of truth for token names and values. The
 * authored mirror in `tokens.css` exposes the same values as CSS custom
 * properties. A unit test parses that file and fails when the two drift.
 *
 * The token values are data, not a styling runtime: no CSS-in-JS, no style
 * injection and no second component framework. Every token value is consumed
 * through `var(--og-...)` in `tokens.css`, `primitives.css` and the desktop
 * renderer stylesheet.
 */

export interface CssToken {
  /** Full custom-property name, including the `--og-` prefix. */
  readonly name: string;
  /** CSS value written verbatim into `tokens.css`. */
  readonly value: string;
  /** Where the token is allowed to be used. */
  readonly description: string;
}

/**
 * The two resolved themes. The preference (`light` | `dark` | `system`) lives in
 * settings; these are the values the DOM attribute and the token tables use.
 */
export type ThemeName = "light" | "dark";

export const THEME_NAMES: readonly ThemeName[] = ["light", "dark"];

export interface NumericToken extends CssToken {
  readonly px: number;
}

function color(name: string, value: string, description: string): CssToken {
  return { name: `--og-color-${name}`, value, description };
}

export const COLOR_TOKENS: readonly CssToken[] = [
  color("bg", "#f4f4f4", "Application workspace background"),
  color("surface", "#fafafa", "Secondary panel surface"),
  color("surface-raised", "#ffffff", "Document and toolbar surface"),
  color(
    "surface-hover",
    "#fafafa",
    "Hovered table row and list surface; light keeps the previous hover fill",
  ),
  color("surface-sunken", "#ebebeb", "Document tab strip and inset chrome"),
  color("surface-grid", "#ededed", "Empty canvas grid line"),
  color("border", "#c9c9c9", "Structural borders between chrome regions"),
  color("border-subtle", "#dedede", "Light dividers inside a panel"),
  color("border-strong", "#b0b0b0", "Hover and active control boundary"),
  color("text", "#1f2328", "Primary text"),
  color("text-muted", "#62676d", "Secondary text, hints and placeholders"),
  color("text-disabled", "#555b62", "Disabled control label; kept readable on purpose"),
  color("accent", "#0a66d8", "Selection, active state and links"),
  color("accent-strong", "#0857b8", "Accent button border"),
  color("accent-soft", "#e6f0ff", "Selected or active soft fill"),
  color("accent-border", "#a9c8f4", "Accent toggle border"),
  color("focus", "#0a66d8", "Keyboard focus ring"),
  color("status-bg", "#5d6268", "Status bar background"),
  color("status-text", "#ffffff", "Status bar primary text"),
  color(
    "status-text-muted",
    "#dfe0e1",
    "Status bar secondary text; opaque so its contrast ratio is measurable",
  ),
  color("status-text-subtle", "rgb(255 255 255 / 45%)", "Status bar divider"),
  color("gel-backdrop", "#242424", "Agarose gel imaging background"),
  color("gel-band", "#f4f4f4", "Agarose gel band"),
  color("gel-label", "#d2d2d2", "Agarose gel ladder size label"),
  color("gel-well", "#101010", "Agarose gel well"),
  color("status-border", "rgb(255 255 255 / 35%)", "Status bar badge border"),
  color("warning-bg", "#fff7e2", "Unavailable or provisional notice background"),
  color("warning-border", "#e2c98f", "Unavailable or provisional notice border"),
  color("warning-text", "#7a5a13", "Unavailable or provisional notice text"),
  color("danger", "#a21b1b", "Error text"),
  color("success", "#1a7f3c", "Confirmed state text"),
  color("shadow", "rgb(15 23 42 / 18%)", "Elevation shadow colour"),
  color("overlay", "rgb(15 23 42 / 40%)", "Scrim behind menus and popovers"),
  color("on-accent", "#ffffff", "Text and glyphs drawn on an accent fill"),
  color("ove-surface", "#ffffff", "OVE map, sequence and preview canvas background"),
  color("ove-text", "#1f2328", "OVE map and sequence label text"),
  color("ove-axis", "#62676d", "OVE rulers, axis lines, ticks and coordinate text"),
  color("ove-grid", "#dedede", "OVE lane separators and background grid"),
  color(
    "ove-selection",
    "#0095f5",
    "OVE selection highlight fill and stroke; the fork's light selection is #0099ff",
  ),
  color("ove-caret", "#0a66d8", "OVE caret and edit cursor"),
] as const;

/**
 * Authoring helper for the dark table: it copies the light token's name and
 * description and replaces only the value, so the two themes cannot drift in
 * meaning. An unknown name throws at module load, before any test runs.
 */
function darkColor(name: string, value: string): CssToken {
  const lightToken = COLOR_TOKENS.find((token) => token.name === `--og-color-${name}`);
  if (lightToken === undefined) throw new Error(`No light colour token named --og-color-${name}`);
  return { ...lightToken, value };
}

/**
 * Dark counterparts for every colour token, in the same order as
 * `COLOR_TOKENS`. These are charcoal, hue-neutral surfaces with a blue accent
 * family; each documented pair is verified by the per-theme contrast test, not
 * by eye. The four gel imaging tokens are deliberately identical in both themes
 * because they describe a fixed scientific canvas, not a theme surface; the
 * dark-theme test pins that set so any other unchanged value is a caught bug.
 *
 * The OVE bridge values keep the pinned fork's canvas in the same surface
 * family as the rest of the document area instead of reading as a separate
 * light product.
 */
export const DARK_COLOR_TOKENS: readonly CssToken[] = [
  darkColor("bg", "#17181a"),
  darkColor("surface", "#1e1f22"),
  darkColor("surface-raised", "#26282c"),
  // Hover lifts above the raised surface. The light convention (a hint darker
  // than the row) would read as pressed on charcoal, so dark inverts the
  // direction and keeps a neutral step distinct from `ove-grid` (#34373d).
  darkColor("surface-hover", "#32353a"),
  darkColor("surface-sunken", "#131416"),
  darkColor("surface-grid", "#34373d"),
  darkColor("border", "#3d4046"),
  darkColor("border-subtle", "#2e3036"),
  darkColor("border-strong", "#6e7379"),
  darkColor("text", "#e8e9ea"),
  darkColor("text-muted", "#a3a7ad"),
  darkColor("text-disabled", "#8f959c"),
  darkColor("accent", "#6cb0ff"),
  darkColor("accent-strong", "#9ccbff"),
  darkColor("accent-soft", "#1b2b40"),
  darkColor("accent-border", "#46617f"),
  darkColor("focus", "#7cc2ff"),
  darkColor("status-bg", "#26292e"),
  darkColor("status-text", "#f5f6f7"),
  darkColor("status-text-muted", "#c9cdd2"),
  darkColor("status-text-subtle", "rgb(255 255 255 / 50%)"),
  darkColor("gel-backdrop", "#242424"),
  darkColor("gel-band", "#f4f4f4"),
  darkColor("gel-label", "#d2d2d2"),
  darkColor("gel-well", "#101010"),
  darkColor("status-border", "rgb(255 255 255 / 30%)"),
  darkColor("warning-bg", "#3a2f16"),
  darkColor("warning-border", "#6e5624"),
  darkColor("warning-text", "#f0cd7a"),
  darkColor("danger", "#ff8f8f"),
  darkColor("success", "#63d69a"),
  darkColor("shadow", "rgb(0 0 0 / 55%)"),
  darkColor("overlay", "rgb(0 0 0 / 60%)"),
  darkColor("on-accent", "#0b1220"),
  darkColor("ove-surface", "#26282c"),
  darkColor("ove-text", "#e8e9ea"),
  darkColor("ove-axis", "#a3a7ad"),
  darkColor("ove-grid", "#34373d"),
  // A selection mark is a non-text indicator, so it must clear 3:1 on the
  // canvas; it also has to stay distinguishable from the data-driven feature
  // fills (around #3b506b / #445566) and from the lighter caret below.
  darkColor("ove-selection", "#4f83c4"),
  darkColor("ove-caret", "#7cc2ff"),
];

/** Ordered spacing scale in CSS pixels. Index is the token number. */
export const SPACING_SCALE_PX = [0, 2, 4, 6, 8, 10, 12, 16, 20, 24, 32, 40] as const;

export const SPACING_TOKENS: readonly NumericToken[] = SPACING_SCALE_PX.map((px, index) => ({
  name: `--og-space-${index}`,
  value: `${px}px`,
  px,
  description: "Spacing scale step; use the smallest step that separates the groups",
}));

export interface TypeScaleStep {
  readonly id: "xs" | "sm" | "md" | "lg" | "xl" | "2xl";
  readonly px: number;
  readonly description: string;
}

export const TYPE_SCALE: readonly TypeScaleStep[] = [
  { id: "xs", px: 11, description: "Badges, status labels and menu state markers" },
  { id: "sm", px: 12, description: "Status bar, shortcuts and dense metadata" },
  { id: "md", px: 13, description: "Default chrome and control label size" },
  { id: "lg", px: 15, description: "Panel headings" },
  { id: "xl", px: 18, description: "Empty-state heading" },
  { id: "2xl", px: 22, description: "Reserved for primary document headings" },
] as const;

export const TYPE_TOKENS: readonly NumericToken[] = TYPE_SCALE.map((step) => ({
  name: `--og-font-size-${step.id}`,
  value: `${step.px}px`,
  px: step.px,
  description: step.description,
}));

export const FONT_FAMILY_TOKENS: readonly CssToken[] = [
  {
    name: "--og-font-sans",
    value: 'system-ui, -apple-system, "Segoe UI", Roboto, Ubuntu, Cantarell, sans-serif',
    description: "Application UI font stack; no remote font is loaded",
  },
  {
    name: "--og-font-mono",
    value: 'ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace',
    description: "Numeric and sequence readouts",
  },
] as const;

export const LINE_HEIGHT_TOKENS: readonly CssToken[] = [
  { name: "--og-line-height-tight", value: "1.25", description: "Dense chrome rows" },
  { name: "--og-line-height-normal", value: "1.35", description: "Default body line height" },
  { name: "--og-line-height-relaxed", value: "1.5", description: "Readable panel prose" },
] as const;

export const FONT_WEIGHT_TOKENS: readonly NumericToken[] = [
  { name: "--og-font-weight-regular", value: "400", px: 400, description: "Default text" },
  { name: "--og-font-weight-medium", value: "500", px: 500, description: "Toolbar labels" },
  {
    name: "--og-font-weight-semibold",
    value: "600",
    px: 600,
    description: "Selected tabs and panel titles",
  },
  {
    name: "--og-font-weight-bold",
    value: "700",
    px: 700,
    description: "Status brand and section labels",
  },
] as const;

export const LETTER_SPACING_TOKENS: readonly CssToken[] = [
  {
    name: "--og-letter-spacing-label",
    value: "0.04em",
    description: "Uppercase section labels",
  },
] as const;

export interface RadiusToken extends NumericToken {
  readonly id: "sm" | "md" | "lg" | "pill";
}

export const RADIUS_TOKENS: readonly RadiusToken[] = [
  { id: "sm", name: "--og-radius-sm", value: "3px", px: 3, description: "Small controls" },
  { id: "md", name: "--og-radius-md", value: "4px", px: 4, description: "Default control radius" },
  { id: "lg", name: "--og-radius-lg", value: "6px", px: 6, description: "Panel and menu radius" },
  {
    id: "pill",
    name: "--og-radius-pill",
    value: "999px",
    px: 999,
    description: "Badge and pill radius",
  },
] as const;

export const ELEVATION_TOKENS: readonly CssToken[] = [
  { name: "--og-shadow-none", value: "none", description: "Flat chrome" },
  {
    name: "--og-shadow-raised",
    value: "0 1px 2px var(--og-color-shadow)",
    description: "Raised control or tab",
  },
  {
    name: "--og-shadow-overlay",
    value: "0 8px 24px var(--og-color-shadow)",
    description: "Menus, popovers and dialogs",
  },
] as const;

export const MOTION_TOKENS: readonly NumericToken[] = [
  { name: "--og-motion-fast", value: "90ms", px: 90, description: "Hover and focus feedback" },
  { name: "--og-motion-base", value: "140ms", px: 140, description: "Menu and panel transitions" },
  {
    name: "--og-motion-slow",
    value: "220ms",
    px: 220,
    description: "Reserved for panel layout changes",
  },
] as const;

export const EASING_TOKENS: readonly CssToken[] = [
  {
    name: "--og-easing-standard",
    value: "cubic-bezier(0.2, 0, 0.2, 1)",
    description: "Standard decelerating ease",
  },
] as const;

export const Z_INDEX_TOKENS: readonly NumericToken[] = [
  { name: "--og-z-base", value: "0", px: 0, description: "Document content" },
  { name: "--og-z-raised", value: "10", px: 10, description: "Sticky chrome" },
  { name: "--og-z-dropdown", value: "100", px: 100, description: "Menu dropdowns" },
  { name: "--og-z-popover", value: "200", px: 200, description: "Popovers and tooltips" },
  { name: "--og-z-modal", value: "300", px: 300, description: "Modal dialogs" },
  { name: "--og-z-toast", value: "400", px: 400, description: "Toasts" },
] as const;

export const FOCUS_TOKENS: readonly CssToken[] = [
  { name: "--og-focus-width", value: "2px", description: "Visible focus ring width" },
  { name: "--og-focus-offset", value: "2px", description: "Focus ring offset from the control" },
  { name: "--og-focus-style", value: "solid", description: "Focus ring line style" },
  {
    name: "--og-focus-color",
    value: "var(--og-color-focus)",
    description: "Focus ring colour token",
  },
] as const;

export const OPACITY_TOKENS: readonly CssToken[] = [
  {
    name: "--og-opacity-disabled",
    value: "0.6",
    description:
      "Dimming applied to a disabled button, tab or field; raised in dark so disabled labels keep their measured contrast",
  },
  {
    name: "--og-opacity-disabled-icon",
    value: "0.75",
    description:
      "Dimming applied to a disabled icon-button glyph; raised in dark for the same reason",
  },
] as const;

/**
 * Dark counterpart of `OPACITY_TOKENS`. Opacity composites against whatever is
 * beneath, so the light value that reads as a gentle grey-out turns a dark
 * surface muddy. Dark keeps the label at full strength: `--og-color-text-disabled`
 * is already the distinguishing signal there.
 */
export const DARK_OPACITY_TOKENS: readonly CssToken[] = OPACITY_TOKENS.map((token) => ({
  ...token,
  value: "1",
}));

export const LAYOUT_TOKENS: readonly NumericToken[] = [
  { name: "--og-rail-width", value: "272px", px: 272, description: "Default project rail width" },
  {
    name: "--og-rail-min-width",
    value: "200px",
    px: 200,
    description: "Minimum project rail width",
  },
  {
    name: "--og-rail-max-width",
    value: "420px",
    px: 420,
    description: "Maximum project rail width",
  },
  { name: "--og-info-width", value: "282px", px: 282, description: "Default Info panel width" },
  { name: "--og-info-min-width", value: "220px", px: 220, description: "Minimum Info panel width" },
  { name: "--og-info-max-width", value: "460px", px: 460, description: "Maximum Info panel width" },
  { name: "--og-splitter-width", value: "6px", px: 6, description: "Resizable splitter hit area" },
  {
    name: "--og-menubar-height",
    value: "28px",
    px: 28,
    description: "Application menu bar height",
  },
  {
    name: "--og-document-tabs-height",
    value: "34px",
    px: 34,
    description: "Document tab strip height",
  },
  { name: "--og-toolbar-height", value: "52px", px: 52, description: "Document toolbar height" },
  { name: "--og-view-tabs-height", value: "37px", px: 37, description: "View tab strip height" },
  { name: "--og-toolstrip-width", value: "40px", px: 40, description: "Vertical tool strip width" },
  { name: "--og-statusbar-height", value: "26px", px: 26, description: "Status bar height" },
  {
    name: "--og-tab-close-size",
    value: "24px",
    px: 24,
    description: "Document tab close-control target",
  },
  {
    name: "--og-tab-close-inset",
    value: "8px",
    px: 8,
    description: "Tab close-control inset from the tab's right border",
  },
  {
    name: "--og-tab-close-reserve",
    value: "40px",
    px: 40,
    description: "Trailing padding a closable document tab reserves for its close control",
  },
] as const;

export const TOKEN_GROUPS = {
  color: COLOR_TOKENS,
  spacing: SPACING_TOKENS,
  type: [
    ...FONT_FAMILY_TOKENS,
    ...TYPE_TOKENS,
    ...LINE_HEIGHT_TOKENS,
    ...FONT_WEIGHT_TOKENS,
    ...LETTER_SPACING_TOKENS,
  ],
  radius: RADIUS_TOKENS,
  elevation: ELEVATION_TOKENS,
  motion: [...MOTION_TOKENS, ...EASING_TOKENS],
  zIndex: Z_INDEX_TOKENS,
  focus: FOCUS_TOKENS,
  opacity: OPACITY_TOKENS,
  layout: LAYOUT_TOKENS,
} as const;

export const ALL_TOKENS: readonly CssToken[] = Object.values(TOKEN_GROUPS).flat();

/** Every token that changes value between the light and the dark theme. */
export const DARK_OVERRIDE_TOKENS: readonly CssToken[] = [
  ...DARK_COLOR_TOKENS,
  ...DARK_OPACITY_TOKENS,
];

const DARK_OVERRIDE_BY_NAME = new Map(
  DARK_OVERRIDE_TOKENS.map((token) => [token.name, token] as const),
);

const DARK_TOKENS: readonly CssToken[] = ALL_TOKENS.map(
  (token) => DARK_OVERRIDE_BY_NAME.get(token.name) ?? token,
);

/** The full token table for a resolved theme; light is `ALL_TOKENS` itself. */
export function tokensForTheme(theme: ThemeName): readonly CssToken[] {
  return theme === "dark" ? DARK_TOKENS : ALL_TOKENS;
}

export function tokenValue(name: string, theme: ThemeName = "light"): string {
  const token = tokensForTheme(theme).find((candidate) => candidate.name === name);
  if (token === undefined) throw new Error(`Unknown design token: ${name}`);
  return token.value;
}

export interface ContrastPair {
  readonly id: string;
  readonly foregroundToken: string;
  readonly backgroundToken: string;
  /** WCAG 2.2 minimum: 4.5 for normal text, 3.0 for UI graphics and large text. */
  readonly minimumRatio: number;
  readonly usage: string;
  /** Resolved themes in which this pair must hold. */
  readonly themes: readonly ThemeName[];
}

/**
 * Contrast pairs that the token test computes. Alpha-bearing status tokens are
 * documented but excluded here because they must be composited before a ratio
 * is meaningful.
 */
export const CONTRAST_PAIRS: readonly ContrastPair[] = [
  {
    id: "text-on-surface",
    foregroundToken: "--og-color-text",
    backgroundToken: "--og-color-surface-raised",
    minimumRatio: 4.5,
    usage: "Primary text on document and toolbar surfaces",
    themes: THEME_NAMES,
  },
  {
    id: "text-on-background",
    foregroundToken: "--og-color-text",
    backgroundToken: "--og-color-bg",
    minimumRatio: 4.5,
    usage: "Primary text on the workspace background",
    themes: THEME_NAMES,
  },
  {
    // A gate, not decoration: a hovered row paints its primary text on this
    // fill, so the state must not become a text-contrast regression in either
    // theme. The deliberate 1.20:1 dark lift over the raised surface is below
    // 3:1 by design and is an indicator convention, not a WCAG graphics target.
    id: "text-on-surface-hover",
    foregroundToken: "--og-color-text",
    backgroundToken: "--og-color-surface-hover",
    minimumRatio: 4.5,
    usage: "Primary text on a hovered table row or list surface",
    themes: THEME_NAMES,
  },
  {
    id: "muted-on-surface",
    foregroundToken: "--og-color-text-muted",
    backgroundToken: "--og-color-surface-raised",
    minimumRatio: 4.5,
    usage: "Secondary labels and hints on raised surfaces, including menus and popovers",
    themes: THEME_NAMES,
  },
  {
    id: "muted-on-background",
    foregroundToken: "--og-color-text-muted",
    backgroundToken: "--og-color-bg",
    minimumRatio: 4.5,
    usage: "Secondary labels on the workspace background",
    themes: THEME_NAMES,
  },
  {
    id: "text-on-surface-sunken",
    foregroundToken: "--og-color-text",
    backgroundToken: "--og-color-surface-sunken",
    minimumRatio: 4.5,
    usage: "Document tab strip labels and sunken chrome text",
    themes: THEME_NAMES,
  },
  {
    id: "muted-on-surface-sunken",
    foregroundToken: "--og-color-text-muted",
    backgroundToken: "--og-color-surface-sunken",
    minimumRatio: 4.5,
    usage: "Table header text, empty tab strip text and muted labels on sunken chrome",
    themes: THEME_NAMES,
  },
  {
    id: "text-on-accent-soft",
    foregroundToken: "--og-color-text",
    backgroundToken: "--og-color-accent-soft",
    minimumRatio: 4.5,
    usage: "Primary text on selected rows and active soft fills",
    themes: THEME_NAMES,
  },
  {
    id: "muted-on-accent-soft",
    foregroundToken: "--og-color-text-muted",
    backgroundToken: "--og-color-accent-soft",
    minimumRatio: 4.5,
    usage: "Secondary labels and metadata inside a selected row or hovered menu item",
    themes: THEME_NAMES,
  },
  {
    id: "accent-on-surface",
    foregroundToken: "--og-color-accent",
    backgroundToken: "--og-color-surface-raised",
    minimumRatio: 4.5,
    usage: "Link and active-tab text on raised surfaces",
    themes: THEME_NAMES,
  },
  {
    id: "accent-on-background",
    foregroundToken: "--og-color-accent",
    backgroundToken: "--og-color-bg",
    minimumRatio: 4.5,
    usage: "Accent labels on the workspace background",
    themes: THEME_NAMES,
  },
  {
    id: "accent-on-accent-soft",
    foregroundToken: "--og-color-accent",
    backgroundToken: "--og-color-accent-soft",
    minimumRatio: 4.5,
    usage: "Active toggle text on its soft fill",
    themes: THEME_NAMES,
  },
  {
    id: "on-accent-on-accent",
    foregroundToken: "--og-color-on-accent",
    backgroundToken: "--og-color-accent",
    minimumRatio: 4.5,
    usage: "Primary button label, brand mark and pressed lane number on the accent fill",
    themes: THEME_NAMES,
  },
  {
    id: "status-text-on-status-bg",
    foregroundToken: "--og-color-status-text",
    backgroundToken: "--og-color-status-bg",
    minimumRatio: 4.5,
    usage: "Status bar text",
    themes: THEME_NAMES,
  },
  {
    id: "status-muted-on-status-bg",
    foregroundToken: "--og-color-status-text-muted",
    backgroundToken: "--og-color-status-bg",
    minimumRatio: 4.5,
    usage: "Status bar labels, values and the foundation note",
    themes: THEME_NAMES,
  },
  {
    id: "warning-text-on-warning-bg",
    foregroundToken: "--og-color-warning-text",
    backgroundToken: "--og-color-warning-bg",
    minimumRatio: 4.5,
    usage: "Unavailable and provisional notice text",
    themes: THEME_NAMES,
  },
  {
    id: "success-on-surface",
    foregroundToken: "--og-color-success",
    backgroundToken: "--og-color-surface",
    minimumRatio: 4.5,
    usage: "Confirmed security posture rows",
    themes: THEME_NAMES,
  },
  {
    id: "danger-on-surface",
    foregroundToken: "--og-color-danger",
    backgroundToken: "--og-color-surface",
    minimumRatio: 4.5,
    usage: "Error messages",
    themes: THEME_NAMES,
  },
  {
    id: "danger-on-surface-raised",
    foregroundToken: "--og-color-danger",
    backgroundToken: "--og-color-surface-raised",
    minimumRatio: 4.5,
    usage: "Modal error messages on the dialog surface",
    themes: THEME_NAMES,
  },
  {
    id: "text-on-warning-bg",
    foregroundToken: "--og-color-text",
    backgroundToken: "--og-color-warning-bg",
    minimumRatio: 4.5,
    usage: "Primary text inside an unavailable or provisional notice",
    themes: THEME_NAMES,
  },
  {
    id: "warning-text-on-surface",
    foregroundToken: "--og-color-warning-text",
    backgroundToken: "--og-color-surface",
    minimumRatio: 4.5,
    usage: "Warning labels on panel surfaces",
    themes: THEME_NAMES,
  },
  {
    id: "disabled-label-on-surface",
    foregroundToken: "--og-color-text-disabled",
    backgroundToken: "--og-color-surface-raised",
    minimumRatio: 4.5,
    usage: "Disabled control labels stay readable, not merely decorative",
    themes: THEME_NAMES,
  },
  {
    id: "disabled-label-on-surface-secondary",
    foregroundToken: "--og-color-text-disabled",
    backgroundToken: "--og-color-surface",
    minimumRatio: 4.5,
    usage: "Disabled labels on secondary panel surfaces",
    themes: THEME_NAMES,
  },
  {
    id: "focus-on-background",
    foregroundToken: "--og-color-focus",
    backgroundToken: "--og-color-bg",
    minimumRatio: 3,
    usage: "Focus ring against the workspace background",
    themes: THEME_NAMES,
  },
  {
    id: "focus-on-surface",
    foregroundToken: "--og-color-focus",
    backgroundToken: "--og-color-surface-raised",
    minimumRatio: 3,
    usage: "Focus ring against raised surfaces",
    themes: THEME_NAMES,
  },
  {
    id: "control-border-on-surface",
    foregroundToken: "--og-color-border-strong",
    backgroundToken: "--og-color-surface-raised",
    minimumRatio: 3,
    // Dark only: the frozen light palette measures 2.17:1 here, a pre-existing
    // shortfall that cannot be fixed without changing the light values. The
    // dark palette must not inherit it.
    usage:
      "Hover and active control boundary against a raised surface; light records a known shortfall",
    themes: ["dark"],
  },
  {
    id: "ove-text-on-ove-surface",
    foregroundToken: "--og-color-ove-text",
    backgroundToken: "--og-color-ove-surface",
    minimumRatio: 4.5,
    usage: "OVE map and sequence labels on the OVE canvas",
    themes: THEME_NAMES,
  },
  {
    id: "ove-axis-on-ove-surface",
    foregroundToken: "--og-color-ove-axis",
    backgroundToken: "--og-color-ove-surface",
    minimumRatio: 4.5,
    usage: "OVE ruler, tick and coordinate text on the OVE canvas",
    themes: THEME_NAMES,
  },
  // There is intentionally no `ove-text-on-ove-selection` pair. A selection is
  // a non-text indicator painted over the canvas, not a text surface: a fill
  // that clears 3:1 against a charcoal canvas measures only 3.21:1 for the
  // light `ove-text`, and darkening it to suit text would drop it below 3:1.
  // Labels that do sit inside a selected region should take `on-accent`
  // (4.79:1 on this fill, measured); ordinary labels are gated against the
  // canvas by `ove-text-on-ove-surface`.
  {
    id: "ove-selection-on-ove-surface",
    foregroundToken: "--og-color-ove-selection",
    backgroundToken: "--og-color-ove-surface",
    minimumRatio: 3,
    usage:
      "OVE selection highlight on the canvas; a selected region must read as selected, not as another feature fill",
    themes: THEME_NAMES,
  },
  {
    id: "ove-caret-on-ove-surface",
    foregroundToken: "--og-color-ove-caret",
    backgroundToken: "--og-color-ove-surface",
    minimumRatio: 3,
    usage: "OVE caret and edit cursor against the canvas",
    themes: THEME_NAMES,
  },
  // `--og-color-ove-grid` is deliberately absent from this list: it paints lane
  // separators and the background grid, which carry no information on their own
  // (WCAG 1.4.11 applies to components and meaningful graphics, not decoration).
  // It measures 1.17:1 on the light canvas and 1.24:1 on the dark one, matching
  // the light grid's subtlety; the contrast evidence records both numbers.
] as const;

export const CONTRAST_METHOD =
  "WCAG 2.2 relative luminance and (L1 + 0.05) / (L2 + 0.05) contrast ratio, computed from token values";

export interface RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

function hexChannel(pair: string): number {
  return Number.parseInt(pair, 16) / 255;
}

/**
 * Parses the colour syntaxes used by the tokens: `#rgb`, `#rrggbb` and opaque
 * `rgb(...)` values. Alpha-bearing values return `null` because they must be
 * composited before a contrast ratio is meaningful.
 */
export function parseCssColor(value: string): RgbColor | null {
  const trimmed = value.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(trimmed);
  if (hex !== null) {
    const digits = hex[1];
    if (digits === undefined) return null;
    if (digits.length === 3) {
      return {
        r: hexChannel(`${digits[0]}${digits[0]}`),
        g: hexChannel(`${digits[1]}${digits[1]}`),
        b: hexChannel(`${digits[2]}${digits[2]}`),
      };
    }
    return {
      r: hexChannel(digits.slice(0, 2)),
      g: hexChannel(digits.slice(2, 4)),
      b: hexChannel(digits.slice(4, 6)),
    };
  }

  const rgb = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})\s*\)$/i.exec(trimmed);
  if (rgb !== null) {
    const [, r, g, b] = rgb;
    if (r === undefined || g === undefined || b === undefined) return null;
    return { r: Number(r) / 255, g: Number(g) / 255, b: Number(b) / 255 };
  }

  return null;
}

function linearChannel(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(color: RgbColor): number {
  return (
    0.2126 * linearChannel(color.r) +
    0.7152 * linearChannel(color.g) +
    0.0722 * linearChannel(color.b)
  );
}

export function contrastRatio(foreground: string, background: string): number {
  const fg = parseCssColor(foreground);
  const bg = parseCssColor(background);
  if (fg === null || bg === null) {
    throw new Error(`Unsupported contrast colour pair: ${foreground} on ${background}`);
  }
  const lighter = Math.max(relativeLuminance(fg), relativeLuminance(bg));
  const darker = Math.min(relativeLuminance(fg), relativeLuminance(bg));
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * The fixed annotation palette shared by primer and feature colour pickers.
 *
 * These are document values, not theme tokens: SnapGene stores the chosen hex,
 * so the swatches stay identical in light and dark. Keeping them here is what
 * lets the renderer choose a colour without naming a literal outside the token
 * module.
 */
interface AnnotationColorChoice {
  readonly name: string;
  readonly value: string;
}

export const ANNOTATION_COLOR_PALETTE: readonly AnnotationColorChoice[] = Object.freeze([
  { name: "No Colour", value: "" },
  { name: "Black", value: "#000000" },
  { name: "Red", value: "#ff0000" },
  { name: "Orange", value: "#ff8c00" },
  { name: "Green", value: "#008000" },
  { name: "Blue", value: "#0000ff" },
  { name: "Purple", value: "#800080" },
  { name: "Grey", value: "#808080" },
]);
