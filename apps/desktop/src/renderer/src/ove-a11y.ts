/**
 * Accessibility remediation for the pinned OVE surface.
 *
 * OVE is a third-party rendering component vendored under `web/ove` and is not
 * editable from this slice. It ships several defects that axe reports as
 * critical or serious on every mounted surface: an unlabelled hidden clipboard
 * buffer, a `role="button"` editor root that contains real controls, and a
 * focusable scroll region with no keyboard access.
 *
 * The mounted editor has no OVE toolbar, menu bar or status bar (the shell owns
 * that chrome), so the shim repairs only what the panel still renders: it adds
 * or corrects ARIA attributes, roles and tab order, and never removes visible
 * content, changes geometry or hides OVE from assistive technology. A
 * `MutationObserver` reapplies the same corrections after OVE re-renders,
 * because the pinned fork does not accept the attributes as props.
 */

function setAttributeIfChanged(element: Element, name: string, value: string): void {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

/**
 * Fail loudly when the pinned OVE DOM no longer matches the selectors this
 * module repairs, for example after a `web/ove` re-pin. A silent no-op would
 * ship unlabelled commands and a `role="button"` editor root again; throwing
 * makes the regression visible in the app and in the Playwright `pageerror`
 * assertion.
 */
function assertPinnedOveDom(root: HTMLElement, panelLabel: string): void {
  // The React root renders asynchronously; the MutationObserver calls back once
  // the editor exists. An empty host is not a mismatch.
  if (root.childElementCount === 0) return;
  const missing: string[] = [];
  if (root.querySelector(".veEditor") === null) missing.push(".veEditor");
  if (panelLabel === "Sequence" && root.querySelector(".veRowView") === null) {
    missing.push(".veRowView");
  }
  if (missing.length > 0) {
    throw new Error(
      `OVE accessibility shim: the pinned web/ove DOM is missing ${missing.join(", ")}. ` +
        "Re-run the R8d accessibility sweep and update apps/desktop/src/renderer/src/ove-a11y.ts " +
        "after a web/ove re-pin.",
    );
  }
}

/**
 * Apply the OVE accessibility corrections beneath `root` once and after every
 * mutation. Returns a disposer that stops the observer.
 */
export function applyOveA11y(root: HTMLElement, panelLabel: string): () => void {
  const decorate = (): void => {
    // The editor root is a keyboard surface, not a single button. Naming the
    // group keeps its controls reachable without implying one giant command.
    for (const editor of root.querySelectorAll<HTMLElement>('.veEditor[role="button"]')) {
      setAttributeIfChanged(editor, "role", "group");
      setAttributeIfChanged(editor, "aria-label", `${panelLabel} editor`);
    }

    // Blueprint renders decorative icons with `aria-hidden` and, in a few OVE
    // places, `tabindex="0"`. A hidden icon must never be a tab stop.
    for (const hidden of root.querySelectorAll<HTMLElement>('[aria-hidden="true"][tabindex]')) {
      hidden.removeAttribute("tabindex");
    }

    // The 1px transparent input is a programmatic copy/paste buffer. It is
    // labelled honestly and removed from the tab order so it is never an
    // invisible keyboard stop.
    for (const clipboard of root.querySelectorAll<HTMLInputElement>("input.clipboard")) {
      setAttributeIfChanged(clipboard, "aria-label", "Clipboard buffer");
      if (clipboard.tabIndex !== -1) clipboard.tabIndex = -1;
    }

    // OVE's sequence rows scroll but are not focusable. A named focusable group
    // lets keyboard users scroll the rows with the arrow and page keys.
    for (const rowView of root.querySelectorAll<HTMLElement>(".veRowView")) {
      if (!rowView.hasAttribute("tabindex")) setAttributeIfChanged(rowView, "tabindex", "0");
      setAttributeIfChanged(rowView, "aria-label", "Sequence rows");
    }

    assertPinnedOveDom(root, panelLabel);
  };

  let scheduled = false;
  const schedule = (): void => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      decorate();
    });
  };

  decorate();
  const observer = new MutationObserver(schedule);
  observer.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class", "role", "tabindex"],
  });

  return (): void => {
    observer.disconnect();
  };
}
