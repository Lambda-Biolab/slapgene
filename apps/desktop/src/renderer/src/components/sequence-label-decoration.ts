/**
 * Repair the pinned fork's label hooks in the main Sequence row.
 *
 * Primer labels get a literal `undefined` class because `RowItem/Labels.js`
 * omits the primer key from its class map. This presentation shim gives them
 * the real class, makes each external label focusable and names it from OVE's
 * own full title; it also bounds each label to the row width left after its
 * inline position so long names ellipsize instead of protruding. It never
 * changes label text, geometry or document data.
 */
function repairPrimerClass(label: HTMLElement): void {
  if (!label.classList.contains("undefined")) return;
  label.classList.remove("undefined");
  label.classList.add("vePrimerLabel");
}

function nameLabel(label: HTMLElement): void {
  const title = label.getAttribute("title")?.trim() ?? "";
  const full = title === "" ? (label.textContent ?? "").trim() : title;
  if (full !== "" && label.getAttribute("aria-label") !== full) {
    label.setAttribute("aria-label", full);
  }
}

function boundLabelWidth(label: HTMLElement): void {
  if (!("style" in label) || typeof label.style !== "object" || label.style === null) return;
  const left = Number.parseFloat(label.style.left);
  if (!Number.isFinite(left)) return;
  const container =
    typeof label.closest === "function"
      ? label.closest<HTMLElement>(".veRowViewLabelsContainer")
      : null;
  if (container === null) return;
  const available = Math.max(0, Math.floor(container.getBoundingClientRect().width - left));
  const maxWidth = `${String(available)}px`;
  if (label.style.maxWidth !== maxWidth) label.style.maxWidth = maxWidth;
}

export function decorateSequenceLabels(root: ParentNode): void {
  const labels = root.querySelectorAll<HTMLElement>(
    '.ove-surface[data-panel="sequence"] .veRowViewLabelsContainer .veLabelText:not(.veCutsiteLabel)',
  );
  for (const label of labels) {
    repairPrimerClass(label);
    if (!label.hasAttribute("tabindex")) label.tabIndex = 0;
    nameLabel(label);
    boundLabelWidth(label);
  }
}
