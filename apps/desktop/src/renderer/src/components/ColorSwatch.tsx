import { useEffect, useRef, type JSX } from "react";

interface ColorSwatchProps {
  readonly color: string | null;
  readonly label?: string;
}

/**
 * Colour chip for a feature or primer. The value is applied through CSSOM
 * because the strict `style-src 'self'` policy forbids inline style attributes;
 * the colour itself is document data, never a hard-coded renderer constant.
 */
/** A lowercase six-digit hex value, or the input unchanged when it is not one. */
function previewColor(color: string | null): string | null {
  if (color === null) return null;
  const trimmed = color.trim();
  return /^#[0-9a-f]{6}$/iu.test(trimmed) ? trimmed.toLowerCase() : trimmed;
}

export function ColorSwatch({ color, label }: ColorSwatchProps): JSX.Element {
  const ref = useRef<HTMLSpanElement>(null);
  const preview = previewColor(color);
  useEffect(() => {
    const element = ref.current;
    if (element === null) return;
    if (preview === null) element.style.removeProperty("background-color");
    else element.style.setProperty("background-color", preview);
  }, [preview]);
  return (
    <span
      ref={ref}
      className="color-swatch"
      data-color={preview ?? "none"}
      aria-hidden="true"
      title={label ?? preview ?? "No colour recorded"}
    />
  );
}
