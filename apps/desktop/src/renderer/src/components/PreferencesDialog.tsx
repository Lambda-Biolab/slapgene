/**
 * Preferences dialog (documented SnapGene 9 navigation).
 *
 * Grouping and labels follow the documented sidebar: General, Display and
 * Enzymes. Only settings with a real consumer are editable. Every unsupported
 * preference is rendered as an explicit `Unavailable` row with its owning
 * slice, never as an enabled control that silently does nothing. Values are
 * persisted by the main process; the renderer never sees a path.
 */
import { useEffect, useState, type JSX } from "react";
import {
  assemblySettingsEqual,
  type HybridizationPolicy,
  type SettingsValues,
  type ThemePreference,
} from "../../../shared/ipc";
import { useDialogFocus } from "../dialog-focus";
import { publishViewOptions } from "../view-options";
import { assemblyWithSharedOverlapPreference } from "./assembly/assembly-settings";
import { PrimersSection } from "./PreferencesPrimers";

type SectionId = "general" | "display" | "enzymes" | "primers";

const SECTIONS: readonly { readonly id: SectionId; readonly label: string }[] = [
  { id: "general", label: "General" },
  { id: "display", label: "Display" },
  { id: "enzymes", label: "Enzymes" },
  { id: "primers", label: "Primers" },
];

interface UnavailablePreference {
  readonly label: string;
  readonly reason: string;
  readonly owner: string;
}

const UNAVAILABLE: Readonly<Record<SectionId, readonly UnavailablePreference[]>> = Object.freeze({
  general: [
    {
      label: "Release Channel",
      reason: "The rewrite has one channel and no update service.",
      owner: "R8 update policy",
    },
    {
      label: "Check for updates",
      reason: "The application is offline by default and ships no update client.",
      owner: "R8 update policy",
    },
    {
      label: "Open files in separate windows",
      reason: "The desktop shell owns one window with document tabs.",
      owner: "R7a multi-window work",
    },
  ],
  display: [
    {
      label: "Background Color",
      reason:
        "The map and sequence background follows the application theme; a per-document custom colour is not implemented.",
      owner: "the Appearance theme above",
    },
    {
      label: "Font Size",
      reason: "Sequence typography is owned by the pinned OVE row view.",
      owner: "R4a OVE rendering",
    },
  ],
  enzymes: [
    {
      label: "Default Enzyme Set",
      reason: "The catalog backs the gel tool, but enzyme preferences are not wired yet.",
      owner: "R5b (@slapgene/science enzyme catalog)",
    },
    {
      label: "Preferred enzyme suppliers",
      reason: "Supplier metadata is part of the unavailable enzyme catalog.",
      owner: "R5b (@slapgene/science enzyme catalog)",
    },
    {
      label: "Show enzyme sites that cut N times",
      reason: "Site filtering needs enzyme sites, which the renderer does not receive.",
      owner: "R5b (@slapgene/science enzyme catalog)",
    },
    {
      label: "Methylation sensitivity",
      reason: "Methylation-aware site search is not wired to the desktop shell.",
      owner: "R5b (@slapgene/science enzyme catalog)",
    },
  ],
  primers: [],
});

/**
 * The three stored preferences. `system` is a preference, not a resolved value:
 * it stays `system` on disk and the runtime derives the theme it means.
 */
const APPEARANCE_OPTIONS: readonly {
  readonly value: ThemePreference;
  readonly label: string;
}[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];

interface PreferencesDialogProps {
  readonly settings: SettingsValues;
  readonly settingsError: string | null;
  readonly onSave: (values: SettingsValues) => Promise<string | null>;
  readonly onClose: () => void;
}

function UnavailableRow({
  preference,
}: {
  readonly preference: UnavailablePreference;
}): JSX.Element {
  return (
    <div
      className="preference-row preference-row--unavailable"
      data-testid="preference-unavailable"
    >
      <div className="preference-row__heading">
        <span className="preference-row__label">{preference.label}</span>
        <span className="preference-row__badge">Unavailable</span>
      </div>
      <p className="preference-row__reason">{preference.reason}</p>
      <p className="preference-row__owner">Owner: {preference.owner}</p>
    </div>
  );
}

function PreferenceRow({
  label,
  hint,
  checked,
  testId,
  onChange,
}: {
  readonly label: string;
  readonly hint: string;
  readonly checked: boolean;
  readonly testId: string;
  readonly onChange: (checked: boolean) => void;
}): JSX.Element {
  return (
    <label className="preference-row preference-row--control">
      <input
        type="checkbox"
        checked={checked}
        data-testid={testId}
        onChange={(event) => {
          onChange(event.target.checked);
        }}
      />
      <span>
        <span className="preference-row__label">{label}</span>
        <span className="preference-row__reason">{hint}</span>
      </span>
    </label>
  );
}

/** The assembly group changed semantically or by an explicit v1/v2 edge. */
function assemblyPreferenceChanged(
  draft: SettingsValues["assembly"],
  stored: SettingsValues["assembly"],
): boolean {
  return (
    !assemblySettingsEqual(draft, stored) ||
    // VF06E: an owner who toggles a legacy absent value on and back off has
    // deliberately written explicit `v1-arm`; semantic equality alone would
    // hide that edit from Save and leave the legacy file untouched.
    draft.overlapSemantics !== stored.overlapSemantics
  );
}

/** True when the draft differs from the stored settings in any field. */
function settingsChanged(draft: SettingsValues, settings: SettingsValues): boolean {
  const draftPolicy = draft.hybridization;
  const storedPolicy = settings.hybridization;
  return (
    draft.general.openFilesFullScreen !== settings.general.openFilesFullScreen ||
    draft.display.showInfoPanel !== settings.display.showInfoPanel ||
    draft.display.showFeatureLabels !== settings.display.showFeatureLabels ||
    draft.display.showCutsiteLabels !== settings.display.showCutsiteLabels ||
    draft.display.showReverseStrand !== settings.display.showReverseStrand ||
    draft.display.appearance !== settings.display.appearance ||
    draftPolicy.largeTemplateThresholdBases !== storedPolicy.largeTemplateThresholdBases ||
    policyChanged(draftPolicy.smallTemplatePolicy, storedPolicy.smallTemplatePolicy) ||
    policyChanged(draftPolicy.largeTemplatePolicy, storedPolicy.largeTemplatePolicy) ||
    assemblyPreferenceChanged(draft.assembly, settings.assembly)
  );
}

function policyChanged(left: HybridizationPolicy, right: HybridizationPolicy): boolean {
  return (
    left.mismatchPolicy !== right.mismatchPolicy ||
    (left.anchoring ?? "3-prime") !== (right.anchoring ?? "3-prime") ||
    left.minimumAnnealedBases !== right.minimumAnnealedBases ||
    left.minimumTmCelsius !== right.minimumTmCelsius
  );
}

/** The body of the selected preference section. */
function SectionContent({
  section,
  draft,
  errors,
  onDraft,
  onErrors,
  onAppearance,
}: {
  readonly section: SectionId;
  readonly draft: SettingsValues;
  readonly errors: Readonly<Record<string, string>>;
  readonly onDraft: (update: (current: SettingsValues) => SettingsValues) => void;
  readonly onErrors: (
    update: (current: Readonly<Record<string, string>>) => Readonly<Record<string, string>>,
  ) => void;
  readonly onAppearance: (appearance: ThemePreference) => void;
}): JSX.Element {
  if (section === "general") return <GeneralSection draft={draft} onDraft={onDraft} />;
  if (section === "display") {
    return <DisplaySection draft={draft} onDraft={onDraft} onAppearance={onAppearance} />;
  }
  if (section === "primers") {
    return <PrimersSection draft={draft} errors={errors} onDraft={onDraft} onErrors={onErrors} />;
  }
  return <EnzymesSection />;
}

/** The General tab: the one preference that applies on the next launch. */
function GeneralSection({
  draft,
  onDraft,
}: {
  readonly draft: SettingsValues;
  readonly onDraft: (update: (current: SettingsValues) => SettingsValues) => void;
}): JSX.Element {
  return (
    <>
      <PreferenceRow
        label="Open files full screen by default"
        hint="Applies to the application window on the next launch."
        checked={draft.general.openFilesFullScreen}
        testId="preference-open-files-full-screen"
        onChange={(checked) => {
          onDraft((current) => ({
            ...current,
            general: { openFilesFullScreen: checked },
          }));
        }}
      />
      <PreferenceRow
        label="Keep the Assemble dialog open after creating a product"
        hint="A successful Assemble leaves the dialog open so another product can be built from the same design."
        checked={draft.assembly.keepOpenAfterAssemble}
        testId="preference-assembly-keep-open"
        onChange={(checked) => {
          onDraft((current) => ({
            ...current,
            assembly: { ...current.assembly, keepOpenAfterAssemble: checked },
          }));
        }}
      />
      <PreferenceRow
        label="Use shared overlap per junction (v2)"
        hint="Off by default: keeps legacy per-primer homology arms and existing saved files unchanged. On requests one shared terminal overlap per junction for new designs; shared-overlap range/Tm mode is not supported yet."
        checked={draft.assembly.overlapSemantics === "v2-shared"}
        testId="preference-assembly-v2-shared"
        onChange={(checked) => {
          onDraft((current) => ({
            ...current,
            assembly: assemblyWithSharedOverlapPreference(current.assembly, checked),
          }));
        }}
      />
      {UNAVAILABLE.general.map((preference) => (
        <UnavailableRow key={preference.label} preference={preference} />
      ))}
    </>
  );
}

/** The Display tab: appearance, which saves immediately, and the view toggles. */
function DisplaySection({
  draft,
  onDraft,
  onAppearance,
}: {
  readonly draft: SettingsValues;
  readonly onDraft: (update: (current: SettingsValues) => SettingsValues) => void;
  readonly onAppearance: (appearance: ThemePreference) => void;
}): JSX.Element {
  return (
    <>
      <fieldset className="preference-row" data-testid="preference-appearance">
        <legend className="preference-row__label">Appearance</legend>
        <p className="preference-row__reason">
          Light and Dark always use that palette. System follows the operating system, including
          while the application is running. The choice applies and is saved as soon as you pick it.
        </p>
        {APPEARANCE_OPTIONS.map((option) => (
          <label key={option.value}>
            <input
              type="radio"
              name="preference-appearance"
              value={option.value}
              checked={draft.display.appearance === option.value}
              data-testid={`preference-appearance-${option.value}`}
              onChange={() => {
                onAppearance(option.value);
              }}
            />
            <span> {option.label}</span>
          </label>
        ))}
      </fieldset>
      <PreferenceRow
        label="Show Info panel by default"
        hint="Opening a document shows the Info panel."
        checked={draft.display.showInfoPanel}
        testId="preference-show-info-panel"
        onChange={(checked) => {
          onDraft((current) => ({
            ...current,
            display: { ...current.display, showInfoPanel: checked },
          }));
        }}
      />
      <PreferenceRow
        label="Show DNA feature labels"
        hint="Draws feature names on the map and sequence views. The features stay drawn."
        checked={draft.display.showFeatureLabels}
        testId="preference-show-feature-labels"
        onChange={(checked) => {
          onDraft((current) => ({
            ...current,
            display: { ...current.display, showFeatureLabels: checked },
          }));
        }}
      />
      <PreferenceRow
        label="Show restriction-site labels"
        hint="Draws enzyme names beside their cut sites. The sites stay drawn."
        checked={draft.display.showCutsiteLabels}
        testId="preference-show-cutsite-labels"
        onChange={(checked) => {
          onDraft((current) => ({
            ...current,
            display: { ...current.display, showCutsiteLabels: checked },
          }));
        }}
      />
      <PreferenceRow
        label="Show the complement strand"
        hint="Applies to the sequence view. The map keeps its single-strand layout."
        checked={draft.display.showReverseStrand}
        testId="preference-show-reverse-strand"
        onChange={(checked) => {
          onDraft((current) => ({
            ...current,
            display: { ...current.display, showReverseStrand: checked },
          }));
        }}
      />
      {UNAVAILABLE.display.map((preference) => (
        <UnavailableRow key={preference.label} preference={preference} />
      ))}
    </>
  );
}

/** The Enzymes tab: every row is explicitly unavailable in this slice. */
function EnzymesSection(): JSX.Element {
  return (
    <>
      <p className="modal__hint">
        The restriction-enzyme catalog now backs the gel tool in-process, but no enzyme preference
        is wired yet, so every row below is explicitly unavailable.
      </p>
      {UNAVAILABLE.enzymes.map((preference) => (
        <UnavailableRow key={preference.label} preference={preference} />
      ))}
    </>
  );
}

export function PreferencesDialog({
  settings,
  settingsError,
  onSave,
  onClose,
}: PreferencesDialogProps): JSX.Element {
  const [section, setSection] = useState<SectionId>("general");
  const [draft, setDraft] = useState<SettingsValues>(settings);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(settingsError);
  const [primerErrors, setPrimerErrors] = useState<Readonly<Record<string, string>>>({});
  const dialogRef = useDialogFocus(onClose);

  useEffect(() => {
    setDraft(settings);
    setPrimerErrors({});
  }, [settings]);

  const changed = settingsChanged(draft, settings);
  const primerError = Object.values(primerErrors)[0] ?? null;
  const canSave = !saving && settingsError === null && changed && primerError === null;

  /**
   * Appearance is not a draft. Choosing it saves through the same settings
   * service the Save button uses, so the stored value and the running theme can
   * never disagree, and the main process pushes the resolved theme without a
   * relaunch. The rest of the draft rides along so switching appearance never
   * discards an edit made earlier in the dialog.
   */
  const saveAppearance = async (appearance: ThemePreference): Promise<void> => {
    if (appearance === draft.display.appearance || saving) return;
    const next: SettingsValues = {
      ...draft,
      display: { ...draft.display, appearance },
    };
    // Show the choice immediately; the persisted value confirms it a moment
    // later. A refusal puts the stored preference back in force.
    setDraft(next);
    setSaving(true);
    setError(null);
    const failure = await onSave(next);
    setSaving(false);
    if (failure !== null) {
      setError(failure);
      setDraft(settings);
      return;
    }
    // Reason: the update carried the rest of the draft, so any view toggle it
    // persisted must reach the mounted OVE surfaces now, exactly as the Save
    // button does. Otherwise the file and the running view disagree.
    publishViewOptions({
      showFeatureLabels: next.display.showFeatureLabels,
      showCutsiteLabels: next.display.showCutsiteLabels,
      showReverseStrand: next.display.showReverseStrand,
    });
  };

  const save = async (): Promise<void> => {
    setSaving(true);
    setError(null);
    const failure = await onSave(draft);
    setSaving(false);
    if (failure !== null) {
      setError(failure);
      return;
    }
    // Reason: the main process owns the file, but the mounted OVE surfaces need
    // the same values now. Publishing here reaches every live editor without a
    // relaunch, and the next launch reads the file itself.
    publishViewOptions({
      showFeatureLabels: draft.display.showFeatureLabels,
      showCutsiteLabels: draft.display.showCutsiteLabels,
      showReverseStrand: draft.display.showReverseStrand,
    });
    onClose();
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal preferences-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="preferences-dialog-title"
        data-testid="preferences-dialog"
      >
        <header className="modal__header">
          <h2 id="preferences-dialog-title">Preferences</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="preferences-dialog__body">
          <nav
            className="preferences-dialog__sections"
            role="tablist"
            aria-label="Preference sections"
          >
            {SECTIONS.map((candidate) => (
              <button
                key={candidate.id}
                type="button"
                role="tab"
                id={`preferences-tab-${candidate.id}`}
                aria-controls="preferences-content"
                aria-selected={section === candidate.id}
                className={
                  section === candidate.id
                    ? "preferences-dialog__section preferences-dialog__section--active"
                    : "preferences-dialog__section"
                }
                data-testid={`preference-section-${candidate.id}`}
                onClick={() => {
                  setSection(candidate.id);
                }}
              >
                {candidate.label}
              </button>
            ))}
          </nav>
          <div
            className="preferences-dialog__content"
            id="preferences-content"
            role="tabpanel"
            aria-labelledby={`preferences-tab-${section}`}
            data-section={section}
          >
            {settingsError !== null && (
              <p className="modal__error" role="alert" data-testid="preferences-settings-error">
                {settingsError}
              </p>
            )}
            {error !== null && settingsError === null && (
              <p className="modal__error" role="alert" data-testid="preferences-error">
                {error}
              </p>
            )}

            <SectionContent
              section={section}
              draft={draft}
              errors={primerErrors}
              onDraft={setDraft}
              onErrors={setPrimerErrors}
              onAppearance={(appearance) => {
                void saveAppearance(appearance);
              }}
            />
          </div>
        </div>
        <div className="modal__footer">
          <button type="button" className="link-button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={!canSave}
            data-testid="preferences-save"
            onClick={() => {
              void save();
            }}
          >
            Save
          </button>
        </div>
      </section>
    </div>
  );
}
