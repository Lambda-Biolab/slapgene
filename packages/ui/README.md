# `@slapgene/ui`

Typed design tokens and a small set of React primitives for the SlapGene
desktop chrome. This package is not a second component framework and not a
feature surface.

## Consumption

The package is an npm workspace (`@slapgene/ui`) whose exports map points at the
TypeScript and CSS sources, so consumers use the package specifier directly and
the root lockfile installs it like any other workspace:

```tsx
import { PanelHeader, Splitter, TabStrip, tokenValue } from "@slapgene/ui";
import "@slapgene/ui/tokens.css";
import "@slapgene/ui/primitives.css";
```

`react` is a peer dependency pinned to the repository's React 18.3.1, and the
package has no other runtime dependency. The desktop renderer declares
`@slapgene/ui` as a dependency and resolves it through the workspace link; no
path alias is needed.

## Provenance and limits

The token values are **declared derived design intent**, not sampled values. The
palette and chrome metrics carry over the earlier foundation shell values.

The package makes no pixel-sampling, matched-comparison or visual-parity claim.
Token tests verify the declared light and dark values and their contrast
contracts; they do not compare rendered screenshots with external captures.

## Token groups

| Group | Data | CSS properties |
|---|---|---|
| Colour | `COLOR_TOKENS`, `DARK_COLOR_TOKENS` | `--og-color-*` |
| Opacity | `OPACITY_TOKENS`, `DARK_OPACITY_TOKENS` | `--og-opacity-disabled`, `--og-opacity-disabled-icon` |
| Spacing | `SPACING_TOKENS`, `SPACING_SCALE_PX` | `--og-space-0` … `--og-space-11` |
| Type ramp | `TYPE_TOKENS`, `FONT_FAMILY_TOKENS`, `LINE_HEIGHT_TOKENS`, `FONT_WEIGHT_TOKENS` | `--og-font-*`, `--og-line-height-*` |
| Radii | `RADIUS_TOKENS` | `--og-radius-*` |
| Elevation | `ELEVATION_TOKENS` | `--og-shadow-*` |
| Motion | `MOTION_TOKENS`, `EASING_TOKENS` | `--og-motion-*`, `--og-easing-*` |
| Z-order | `Z_INDEX_TOKENS` | `--og-z-*` |
| Focus ring | `FOCUS_TOKENS` | `--og-focus-*` |
| Chrome layout | `LAYOUT_TOKENS` | `--og-rail-*`, `--og-info-*`, `--og-*height` |

`tokens.css` is the authored CSS mirror. `ui-tokens.test.ts` parses it and fails
when a value drifts from `tokens.ts`, when a renderer stylesheet references an
undefined token, or when a colour literal appears outside `tokens.ts` and
`tokens.css`.

## Themes

The token layer carries two themes. `:root` is the light palette and keeps every
value it has always had; `html[data-theme="dark"]` in `tokens.css` overrides the
colour and opacity tokens for the dark palette. `DARK_COLOR_TOKENS` mirrors
`COLOR_TOKENS` name for name. Four gel tokens keep the same value in both
themes because they describe the fixed imaging canvas; the dark-theme test pins
exactly that set, so any other unchanged value fails as a light surface left
behind in the dark palette.

The `data-theme` attribute on `<html>` is the single authority. There is no
`prefers-color-scheme` rule in any stylesheet and no theme value in React state:
a theme switch only rewrites the attribute, so no component re-renders and no
surface remounts. `DARK_CLASS`(`bp3-dark`) is applied to the same element by the
desktop shell for Blueprint 3 and OVE compatibility.

Helpers:

- `tokenValue(name, theme?)` resolves a token in `"light"` or `"dark"`;
  `tokensForTheme(theme)` returns the ordered token list for one theme.
- `CONTRAST_PAIRS[].themes` names the themes in which a pair must hold, and
  `contrastRatio(fg, bg)` computes the WCAG 2.2 ratio. `dark-tokens.test.ts`
  fails when a colour token has no dark counterpart, when the dark block and the
  typed palette drift, or when any per-theme pair misses its AA minimum.

Six tokens bridge the shell palette into the pinned OVE fork, which reads them
as `var(--og-color-ove-x, <literal fallback>)` so its standalone harness still
renders: `--og-color-ove-surface`, `-text`, `-axis`, `-grid`, `-selection` and
`-caret`. `-selection` is a non-text indicator and is gated at 3:1 against
`-surface`; `-grid` is a decorative separator and is deliberately not gated.

## Primitives

| Primitive | Semantics |
|---|---|
| `MenuSurface` | `role="menu"`, roving focus, `Escape` close, unavailable items focusable with a visible marker |
| `ToolbarButton` | icon + label, unavailable state with explicit accessible name |
| `IconButton` | compact icon action used by panel headers and the tool strip |
| `TabStrip` | `role="tablist"` with Arrow/Home/End roving focus; document variant renders the dirty-marker affordance |
| `PanelHeader` | titled heading row with optional actions |
| `Splitter` | focusable `role="separator"`, pointer drag and Arrow/Home/End keyboard resizing; `side` keeps the divider following the pointer for panes before or after it |
| `StatusItem` | labelled status segment with an unavailable state |
| `IconSlot` | fixed-size `aria-hidden` decorative icon slot |

## Contrast

`CONTRAST_PAIRS` is computed by the token test with WCAG 2.2 relative luminance
and `(L1 + 0.05) / (L2 + 0.05)`. Values below are the expected minimums; the test
recomputes them from the token data rather than trusting this table.

| Pair | Foreground / background | Ratio | Minimum |
|---|---|---|---|
| `text-on-surface` | `--og-color-text` / `--og-color-surface-raised` | 15.80 | 4.5 |
| `text-on-background` | `--og-color-text` / `--og-color-bg` | 14.36 | 4.5 |
| `muted-on-surface` | `--og-color-text-muted` / `--og-color-surface-raised` | 5.71 | 4.5 |
| `muted-on-background` | `--og-color-text-muted` / `--og-color-bg` | 5.19 | 4.5 |
| `accent-on-surface` | `--og-color-accent` / `--og-color-surface-raised` | 5.38 | 4.5 |
| `accent-on-accent-soft` | `--og-color-accent` / `--og-color-accent-soft` | 4.68 | 4.5 |
| `status-text-on-status-bg` | `--og-color-status-text` / `--og-color-status-bg` | 6.15 | 4.5 |
| `status-muted-on-status-bg` | `--og-color-status-text-muted` / `--og-color-status-bg` | 4.66 | 4.5 |
| `warning-text-on-warning-bg` | `--og-color-warning-text` / `--og-color-warning-bg` | 5.96 | 4.5 |
| `success-on-surface` | `--og-color-success` / `--og-color-surface` | 4.85 | 4.5 |
| `danger-on-surface` | `--og-color-danger` / `--og-color-surface` | 7.43 | 4.5 |
| `disabled-label-on-surface` | `--og-color-text-disabled` / `--og-color-surface-raised` | 6.86 | 4.5 |
| `focus-on-background` | `--og-color-focus` / `--og-color-bg` | 4.89 | 3.0 |
| `focus-on-surface` | `--og-color-focus` / `--og-color-surface-raised` | 5.38 | 3.0 |

Alpha-bearing status tokens (`status-text-subtle`, `status-border`, `shadow`,
`overlay`) are excluded from ratio checks until they are composited against a
known background. They are decorative (dividers, borders, scrims) in this
slice, so no text contrast depends on them.
