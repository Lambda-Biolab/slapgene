import type { JSX } from "react";
import { ToolbarButton } from "@slapgene/ui";
import type { DocumentSummary } from "../document-store";
import {
  CopyIcon,
  InfoIcon,
  ListIcon,
  PasteIcon,
  PrintIcon,
  RedoIcon,
  SaveIcon,
  ScissorsIcon,
  UndoIcon,
} from "./icons";

interface ToolbarProps {
  readonly document: DocumentSummary | null;
  readonly busy: boolean;
  readonly infoOpen: boolean;
  readonly railOpen: boolean;
  readonly hasSelection: boolean;
  /** A selected primer is copyable even though no residues are selected. */
  readonly hasCopySource: boolean;
  readonly dnaDocumentOpen: boolean;
  readonly onSave: () => void;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  readonly onCut: () => void;
  readonly onCopy: () => void;
  readonly onPaste: () => void;
  readonly onToggleInfo: () => void;
  readonly onToggleRail: () => void;
}

/**
 * Icon-based document toolbar bound to the workspace. Save, Undo and Redo act
 * on the active document and are disabled when the authority reports no such
 * action; Cut and Copy follow the same residue-selection guard as the Edit
 * menu, Paste follows the same DNA-document guard, and all three call the same
 * clipboard handlers. Print and the remaining future commands stay explicitly
 * unavailable. The document label is the real name and length or an honest
 * empty state.
 */
export function Toolbar({
  document,
  busy,
  infoOpen,
  railOpen,
  hasSelection,
  hasCopySource,
  dnaDocumentOpen,
  onSave,
  onUndo,
  onRedo,
  onCut,
  onCopy,
  onPaste,
  onToggleInfo,
  onToggleRail,
}: ToolbarProps): JSX.Element {
  const documentOpen = document !== null;
  const documentLabel =
    document === null ? "No document loaded" : `${document.name} · ${document.length} bp`;
  const saveUnavailable = !documentOpen || !document.dirty || busy;
  const undoUnavailable = !documentOpen || !document.canUndo;
  const redoUnavailable = !documentOpen || !document.canRedo;
  const cutUnavailable = !hasSelection;
  const copyUnavailable = !hasCopySource;
  const pasteUnavailable = !dnaDocumentOpen;

  return (
    <div className="toolbar" role="toolbar" aria-label="Document toolbar">
      <div className="toolbar__group" role="group" aria-label="File actions">
        <ToolbarButton
          label="Save"
          icon={<SaveIcon />}
          unavailable={saveUnavailable}
          unavailableReason={documentOpen ? "No unsaved changes" : "Open a document before saving"}
          onClick={onSave}
        />
        <ToolbarButton
          label="Undo"
          icon={<UndoIcon />}
          unavailable={undoUnavailable}
          unavailableReason={documentOpen ? "There is no edit to undo" : "Open a document first"}
          onClick={onUndo}
        />
        <ToolbarButton
          label="Redo"
          icon={<RedoIcon />}
          unavailable={redoUnavailable}
          unavailableReason={documentOpen ? "There is no edit to redo" : "Open a document first"}
          onClick={onRedo}
        />
      </div>
      <div className="toolbar__separator" aria-hidden="true" />
      <div className="toolbar__group" role="group" aria-label="Edit actions">
        <ToolbarButton
          label="Cut"
          icon={<ScissorsIcon />}
          unavailable={cutUnavailable}
          unavailableReason="Select residues first"
          onClick={onCut}
        />
        <ToolbarButton
          label="Copy"
          icon={<CopyIcon />}
          unavailable={copyUnavailable}
          unavailableReason="Select residues first"
          onClick={onCopy}
        />
        <ToolbarButton
          label="Paste"
          icon={<PasteIcon />}
          unavailable={pasteUnavailable}
          unavailableReason="Open a DNA document first"
          onClick={onPaste}
        />
      </div>
      <div className="toolbar__separator" aria-hidden="true" />
      <div className="toolbar__group" role="group" aria-label="Print actions">
        <ToolbarButton
          label="Print"
          icon={<PrintIcon />}
          unavailable
          unavailableReason="Printing arrives with a later desktop slice"
        />
      </div>
      <div className="toolbar__spacer" />
      <span className="toolbar__document" data-testid="toolbar-document" title={documentLabel}>
        {documentLabel}
      </span>
      <ToolbarButton
        label="Project"
        icon={<ListIcon />}
        pressed={railOpen}
        onClick={onToggleRail}
      />
      <ToolbarButton label="Info" icon={<InfoIcon />} pressed={infoOpen} onClick={onToggleInfo} />
    </div>
  );
}
