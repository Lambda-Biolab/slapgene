/**
 * A palette popover for primers and features.
 *
 * The text field remains for exact hex values, but a colour is normally chosen
 * from SnapGene's seven swatches plus No Colour. Each option is a real button
 * with its colour name, so the palette is usable by keyboard and screen reader;
 * the popover closes on Escape or an outside pointer and returns focus to the
 * trigger.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type JSX } from "react";
import { createPortal } from "react-dom";

import { ANNOTATION_COLOR_PALETTE } from "@slapgene/ui";

import { ColorSwatch } from "./ColorSwatch";

interface ColorPickerProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  /** Human name used in the trigger, heading and option labels. */
  readonly label: string;
  /** The trigger's test id; the popover options are `${testId}-option-${name}`. */
  readonly testId?: string;
  readonly disabled?: boolean;
}

/** The id fragment for one option, safe in a test id. */
function optionId(name: string): string {
  return name.toLowerCase().replace(/[^a-z]+/gu, "-");
}

/** The swatch trigger and its palette popover. */
export function ColorPicker({
  value,
  onChange,
  label,
  testId,
  disabled = false,
}: ColorPickerProps): JSX.Element {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const titleId = `${useId()}-title`;

  // The palette portals to the body so a scrollable modal cannot clip it and a
  // modal backdrop cannot paint over it. Its coordinates come from the trigger
  // through CSSOM, keeping the strict style-src policy.
  useLayoutEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    const popover = popoverRef.current;
    if (trigger === null || popover === null) return;
    const triggerRect = trigger.getBoundingClientRect();
    const popoverRect = popover.getBoundingClientRect();
    const left = Math.max(8, Math.min(triggerRect.left, window.innerWidth - popoverRect.width - 8));
    let top = triggerRect.bottom + 8;
    if (top + popoverRect.height > window.innerHeight - 8) {
      top = Math.max(8, triggerRect.top - popoverRect.height - 8);
    }
    popover.style.left = `${String(left)}px`;
    popover.style.top = `${String(top)}px`;
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node) {
        if (rootRef.current?.contains(event.target) === true) return;
        if (popoverRef.current?.contains(event.target) === true) return;
      }
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    // Window capture runs before the dialog's document-level Escape handler, so
    // Escape closes the palette without closing the dialog that owns it.
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  return (
    <div className="color-picker" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="color-picker__trigger"
        aria-label={`Select ${label}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        data-testid={testId}
        onClick={() => {
          setOpen((current) => !current);
        }}
      >
        <ColorSwatch color={value.trim() === "" ? null : value.trim()} label={`${label} preview`} />
      </button>
      {open
        ? createPortal(
            <div
              ref={popoverRef}
              className="color-picker__popover"
              role="dialog"
              aria-modal="false"
              aria-labelledby={titleId}
            >
              <p className="color-picker__title" id={titleId}>
                {`Select ${label}`}
              </p>
              <div className="color-picker__grid">
                {ANNOTATION_COLOR_PALETTE.map((choice) => {
                  const selected = value.trim().toLowerCase() === choice.value;
                  return (
                    <button
                      key={choice.name}
                      type="button"
                      className="color-picker__option"
                      aria-label={choice.name}
                      aria-pressed={selected}
                      title={choice.name}
                      data-testid={
                        testId === undefined
                          ? undefined
                          : `${testId}-option-${optionId(choice.name)}`
                      }
                      onClick={() => {
                        onChange(choice.value);
                      }}
                    >
                      <ColorSwatch color={choice.value === "" ? null : choice.value} />
                      <span className="color-picker__option-name">{choice.name}</span>
                    </button>
                  );
                })}
              </div>
              <p className="color-picker__hint">
                Choose a swatch, or type a hex value in the field.
              </p>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
