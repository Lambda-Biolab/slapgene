import type { JSX } from "react";
import type { MapDisplayOptions } from "@slapgene/ove-adapter";
import { IconButton } from "@slapgene/ui";

import {
  AlignmentIcon,
  FeatureIcon,
  NumberingIcon,
  PrimerIcon,
  ScissorsIcon,
  TranslationIcon,
} from "./icons";
import { useViewerControls } from "./PlasmidViewControls";

interface ToolStripProps {
  /** The document whose Display checks the buttons edit; null disables them. */
  readonly documentId: string | null;
  readonly topology: "linear" | "circular";
}

/**
 * SnapGene's left display toolbar, in its order: enzymes, features, primers,
 * translations and ORFs, locations, alignments.
 *
 * Each button is one Display check on the active document, so every view of
 * that document and the Display dropdown share one state. Alignments
 * are named but disabled until the alignment viewer exists; a disabled button
 * with a reason is the honest state, not a toggle that draws nothing.
 */
export function ToolStrip({ documentId, topology }: ToolStripProps): JSX.Element {
  const key = documentId === null ? "tool-strip:no-document" : `tool:${documentId}`;
  const [controls, update] = useViewerControls(key, topology, documentId ?? key);
  const display = controls.display;
  const unavailable = documentId === null;
  const reason = "Open or activate a DNA document tab to use the viewer tools";
  const toggle = (patch: Partial<MapDisplayOptions>): void => {
    update({ display: { ...display, ...patch } });
  };

  return (
    <nav className="tool-strip" aria-label="Viewer display tools">
      <IconButton
        label="Show enzymes"
        pressed={display.showEnzymes}
        unavailable={unavailable}
        unavailableReason={reason}
        testId="viewer-tool-enzymes"
        onClick={() => {
          toggle({ showEnzymes: !display.showEnzymes });
        }}
      >
        <ScissorsIcon />
      </IconButton>
      <IconButton
        label="Show features"
        pressed={display.showFeatures}
        unavailable={unavailable}
        unavailableReason={reason}
        testId="viewer-tool-features"
        onClick={() => {
          toggle({ showFeatures: !display.showFeatures });
        }}
      >
        <FeatureIcon />
      </IconButton>
      <IconButton
        label="Show primers"
        pressed={display.showPrimers}
        unavailable={unavailable}
        unavailableReason={reason}
        testId="viewer-tool-primers"
        onClick={() => {
          toggle({ showPrimers: !display.showPrimers });
        }}
      >
        <PrimerIcon />
      </IconButton>
      <IconButton
        label="Show translations and ORFs"
        pressed={display.showTranslationsAndOrfs}
        unavailable={unavailable}
        unavailableReason={reason}
        testId="viewer-tool-translations"
        onClick={() => {
          toggle({ showTranslationsAndOrfs: !display.showTranslationsAndOrfs });
        }}
      >
        <TranslationIcon />
      </IconButton>
      <IconButton
        label="Show locations"
        pressed={display.showLocations}
        unavailable={unavailable}
        unavailableReason={reason}
        testId="viewer-tool-locations"
        onClick={() => {
          toggle({ showLocations: !display.showLocations });
        }}
      >
        <NumberingIcon />
      </IconButton>
      <IconButton
        label="Show alignments"
        unavailable
        unavailableReason="Alignments arrive with the alignment viewer"
        testId="viewer-tool-alignments"
      >
        <AlignmentIcon />
      </IconButton>
    </nav>
  );
}
