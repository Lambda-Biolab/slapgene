import type { JSX } from "react";
import { TabStrip } from "@slapgene/ui";
import { VIEWS, type ViewId } from "../shell-state";

interface ViewTabsProps {
  readonly activeView: ViewId;
  readonly onChange: (view: ViewId) => void;
  /** Unique per pane, so split panes do not share tab/panel ids. */
  readonly idPrefix?: string;
}

/** Six document view tabs with tokenised styling and roving keyboard focus. */
export function ViewTabs({ activeView, onChange, idPrefix = "view" }: ViewTabsProps): JSX.Element {
  return (
    <TabStrip
      label="Document views"
      idPrefix={idPrefix}
      activeId={activeView}
      onSelect={(id) => {
        const view = VIEWS.find((candidate) => candidate.id === id);
        if (view !== undefined) onChange(view.id);
      }}
      items={VIEWS.map((view) => ({
        id: view.id,
        label: view.label,
        controls: `${idPrefix}-panel-${view.id}`,
      }))}
    />
  );
}
