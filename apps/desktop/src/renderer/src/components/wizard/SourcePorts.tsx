/**
 * The two SnapGene source ports: the recent-document list, the file browser,
 * and an OS-file drop target.
 *
 * Both buttons are real. The shell owns the document library and the open-file
 * channel, so this component shows the list it is given and hands a choice
 * back; the dialog resolves the chosen file into an open document and applies
 * it to the vector or a fragment row. Nothing here opens a document itself: a
 * dropped file is handed to the parent, which opens it through the main-process
 * document authority. A drop resolves to exactly one file or a named refusal,
 * so a bad drop can never change the current source.
 */
import type { DragEvent, JSX } from "react";

import type { RecentEntry } from "../../../../shared/ipc";

export type SourceDropRefusalCode = "drop-non-file" | "drop-empty" | "drop-multiple";

/** Named, visible status for each drop refusal. No path is ever named here. */
export const SOURCE_DROP_REFUSALS: Readonly<Record<SourceDropRefusalCode, string>> = Object.freeze({
  "drop-non-file": "Only a file can be a source; drag one single-record DNA file onto this port.",
  "drop-empty": "No file was dropped; drag one single-record DNA file onto this port.",
  "drop-multiple": "Only one file can be a source; drop a single-record DNA file.",
});

/** The part of a `DataTransfer` the single-file rule reads. */
interface DropTransferLike {
  readonly files: { readonly length: number; readonly [index: number]: File | undefined };
  readonly types: readonly string[];
}

type SourceDropResolution =
  | { readonly kind: "file"; readonly file: File }
  | { readonly kind: "refused"; readonly code: SourceDropRefusalCode };

/**
 * Resolve one drop to a single file or a named refusal. The file's bytes and
 * path are not read here: the trusted preload resolves the path and the store
 * opens the document. A non-file drag, an empty drop or several files only
 * produce a refusal, so the selected source is left untouched.
 */
function resolveSourceDrop(dataTransfer: DropTransferLike | null): SourceDropResolution {
  if (dataTransfer === null || !dataTransfer.types.includes("Files")) {
    return { kind: "refused", code: "drop-non-file" };
  }
  if (dataTransfer.files.length === 0) return { kind: "refused", code: "drop-empty" };
  if (dataTransfer.files.length > 1) return { kind: "refused", code: "drop-multiple" };
  const file = dataTransfer.files[0];
  if (file === undefined) return { kind: "refused", code: "drop-empty" };
  return { kind: "file", file };
}

export interface SourcePortsProps {
  readonly scope: string;
  /** The store's recent-file list, in store order. */
  readonly recent: readonly RecentEntry[];
  /** Opens the shell's file picker; resolving null is a cancelled picker. */
  readonly onBrowse: () => void;
  /** Opens one recent entry through the store's ordinary open path. */
  readonly onChooseRecent: (recentId: string) => void;
  /** Hands exactly one dropped file to the parent to open as a source. */
  readonly onDropFile: (file: File) => void;
  /** Reports a named drop refusal; the current source is unchanged. */
  readonly onDropRefusal: (code: SourceDropRefusalCode) => void;
  /** True while a pick is in flight; both buttons and the drop target wait. */
  readonly busy: boolean;
  /** The open list's state and its toggle. */
  readonly open: boolean;
  readonly onToggleOpen: () => void;
}

export function SourcePorts({
  scope,
  recent,
  onBrowse,
  onChooseRecent,
  onDropFile,
  onDropRefusal,
  busy,
  open,
  onToggleOpen,
}: SourcePortsProps): JSX.Element {
  const drop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    if (busy) return;
    const resolution = resolveSourceDrop(event.dataTransfer);
    if (resolution.kind === "file") onDropFile(resolution.file);
    else onDropRefusal(resolution.code);
  };
  return (
    <div
      className="assembly-source-ports"
      data-testid={`assembly-source-ports-${scope}`}
      data-drop-scope={scope}
      onDragOver={(event) => {
        event.preventDefault();
      }}
      onDrop={drop}
    >
      <button
        type="button"
        className="link-button"
        disabled={busy || recent.length === 0}
        aria-describedby={recent.length === 0 ? `source-recent-empty-${scope}` : undefined}
        aria-expanded={open}
        aria-controls={`assembly-source-recent-list-${scope}`}
        onClick={onToggleOpen}
        data-testid={`assembly-source-recent-${scope}`}
        data-recent-count={recent.length}
      >
        Recent…
      </button>
      <button
        type="button"
        className="link-button"
        disabled={busy}
        onClick={onBrowse}
        data-testid={`assembly-source-browse-${scope}`}
      >
        Browse…
      </button>
      <span
        className="modal__hint"
        data-testid={`assembly-source-drop-hint-${scope}`}
        title="Use Browse… for multi-record files."
      >
        Drop a single-record DNA file
        <span className="visually-hidden"> or use Browse… for multi-record files.</span>
      </span>
      {recent.length === 0 && (
        <span
          className="visually-hidden"
          id={`source-recent-empty-${scope}`}
          data-testid={`assembly-source-ports-empty-${scope}`}
        >
          No files have been opened in this session yet, so Recent… has nothing to list; Browse…
          opens one.
        </span>
      )}
      {open && recent.length > 0 && (
        <ul
          className="assembly-source-recents"
          id={`assembly-source-recent-list-${scope}`}
          aria-label={`Recent files for the ${scope === "vector" ? "vector" : "fragment rows"}`}
        >
          {recent.map((entry, index) => (
            <li key={entry.recentId}>
              <button
                type="button"
                className="link-button"
                disabled={busy}
                onClick={() => {
                  onChooseRecent(entry.recentId);
                }}
                data-testid={`assembly-source-recent-${scope}-${String(index)}`}
              >
                {entry.name} · {entry.formatId} · opened {entry.openedAt.slice(0, 10)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
