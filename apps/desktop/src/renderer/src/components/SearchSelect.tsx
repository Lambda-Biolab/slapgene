/**
 * A small, searchable select field.
 *
 * The native `select` cannot be typed into, which is the defect this control
 * fixes for the gel lane fields: the enzyme catalogue has hundreds of entries
 * and the primer pair has a handful, and both are quicker to reach by name.
 *
 * The control follows the WAI-ARIA 1.2 select-only combobox pattern with an
 * editable filter input: `role="combobox"`, a `listbox` popup, Up/Down to move,
 * Enter to choose, Escape to dismiss, and `aria-activedescendant` pointing at
 * the active option. The displayed value while closed is the selected option's
 * label, so the field still reads as a select when it is not being searched.
 *
 * The filtering and keyboard-index helpers are exported as pure functions so
 * the behaviour is unit-tested without a DOM; the Electron end-to-end test owns
 * the focus, click and rendering path.
 */
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent,
  type MutableRefObject,
} from "react";
import {
  filterSearchOptions,
  firstEnabledOptionIndex,
  stepEnabledOptionIndex,
  type SearchSelectOption,
} from "./search-select-model";

export type { SearchSelectOption } from "./search-select-model";

export interface SearchSelectProps {
  /** Accessible name of the combobox. */
  readonly label: string;
  /** The chosen value; `""` means nothing is chosen yet. */
  readonly value: string;
  readonly options: readonly SearchSelectOption[];
  readonly onChange: (value: string) => void;
  /** Shown while no option is selected, or as the open field's prompt. */
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly testId?: string;
  readonly className?: string;
  /** Named empty state when the typed filter matches no option. */
  readonly emptyMessage?: string;
}

/** The callbacks one key press may need, so each key's rule stays small. */
interface SelectKeyContext {
  readonly open: boolean;
  readonly filtered: readonly SearchSelectOption[];
  readonly activeIndex: number;
  readonly onOpen: () => void;
  readonly onClose: () => void;
  readonly onChoose: (option: SearchSelectOption) => void;
  readonly onStep: (direction: 1 | -1) => void;
  readonly onJump: (index?: number) => void;
  readonly onPickActive: () => void;
}

/** Move the active row down, or open the list first. */
function arrowDown(event: KeyboardEvent<HTMLInputElement>, context: SelectKeyContext): void {
  event.preventDefault();
  if (!context.open) {
    context.onOpen();
    return;
  }
  context.onStep(1);
}

/** Move the active row up, or open the list first. */
function arrowUp(event: KeyboardEvent<HTMLInputElement>, context: SelectKeyContext): void {
  event.preventDefault();
  if (!context.open) {
    context.onOpen();
    return;
  }
  context.onStep(-1);
}

/** Jump to the first enabled row. */
function homeKey(event: KeyboardEvent<HTMLInputElement>, context: SelectKeyContext): void {
  if (!context.open) return;
  event.preventDefault();
  context.onJump();
}

/** Jump to the last enabled row. */
function endKey(event: KeyboardEvent<HTMLInputElement>, context: SelectKeyContext): void {
  if (!context.open) return;
  event.preventDefault();
  context.onJump(context.filtered.length - 1);
}

/** Choose the active row, or open the list first. */
function enterKey(event: KeyboardEvent<HTMLInputElement>, context: SelectKeyContext): void {
  event.preventDefault();
  if (!context.open) {
    context.onOpen();
    return;
  }
  context.onPickActive();
}

/** Dismiss the popup, consuming the event so a parent dialog keeps open. */
function escapeKey(event: KeyboardEvent<HTMLInputElement>, context: SelectKeyContext): void {
  if (!context.open) return;
  event.preventDefault();
  event.stopPropagation();
  context.onClose();
}

/** Close the list as focus leaves the control. */
function tabKey(_event: KeyboardEvent<HTMLInputElement>, context: SelectKeyContext): void {
  context.onClose();
}

/** The key bindings of the combobox, one entry per handled key. */
const SELECT_KEY_HANDLERS: Readonly<
  Record<string, (event: KeyboardEvent<HTMLInputElement>, context: SelectKeyContext) => void>
> = {
  ArrowDown: arrowDown,
  ArrowUp: arrowUp,
  Home: homeKey,
  End: endKey,
  Enter: enterKey,
  Escape: escapeKey,
  Tab: tabKey,
};

/** Dispatch one key press to its binding; unhandled keys do nothing. */
function handleSelectKeyDown(
  event: KeyboardEvent<HTMLInputElement>,
  context: SelectKeyContext,
): void {
  const handler = SELECT_KEY_HANDLERS[event.key];
  if (handler === undefined) return;
  handler(event, context);
}

/** The control's class list, including the open modifier and the host's class. */
function listClasses(open: boolean, className: string | undefined): string {
  return ["search-select", open ? "search-select--open" : null, className ?? null]
    .filter((entry): entry is string => entry !== null)
    .join(" ");
}

/**
 * The searchable select control. Filtering and keyboard movement are the pure
 * helpers in `search-select-model`; this component owns focus, the listbox and
 * the visible selected value.
 */
export function SearchSelect({
  label,
  value,
  options,
  onChange,
  placeholder = "Search…",
  disabled = false,
  testId,
  className,
  emptyMessage = "No matching entries",
}: SearchSelectProps): JSX.Element {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(-1);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<Array<HTMLLIElement | null>>([]);
  const generatedId = useId();
  const listId = `search-select-list-${generatedId.replace(/[^a-zA-Z0-9-]/gu, "")}`;
  const optionId = (index: number): string => `${listId}-option-${String(index)}`;

  const selected = options.find((option) => option.value === value);
  const filtered = useMemo(() => filterSearchOptions(options, query), [options, query]);

  const openList = (): void => {
    if (disabled) return;
    setOpen(true);
    setQuery("");
    const selectedIndex = options.findIndex((option) => option.value === value);
    setActiveIndex(
      selectedIndex >= 0 && options[selectedIndex]?.disabled !== true
        ? selectedIndex
        : firstEnabledOptionIndex(options),
    );
  };

  const closeList = (): void => {
    setOpen(false);
    setQuery("");
    setActiveIndex(-1);
  };

  const choose = (option: SearchSelectOption): void => {
    if (option.disabled === true) return;
    closeList();
    onChange(option.value);
  };

  // A click anywhere else closes the popup; the option rows cancel mousedown
  // so the choice itself keeps focus on the input.
  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: PointerEvent): void => {
      const root = rootRef.current;
      if (root !== null && !root.contains(event.target as Node)) closeList();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return (): void => {
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  // Keep the keyboard-active row visible in a long catalogue.
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const element = optionRefs.current[activeIndex];
    if (element !== null && element !== undefined && typeof element.scrollIntoView === "function") {
      element.scrollIntoView({ block: "nearest" });
    }
  }, [activeIndex, open]);

  const display = inputDisplay(open, query, selected?.label, placeholder);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    handleSelectKeyDown(event, {
      open,
      filtered,
      activeIndex,
      onOpen: openList,
      onClose: closeList,
      onChoose: choose,
      onStep: (direction) => {
        setActiveIndex((current) => stepEnabledOptionIndex(filtered, current, direction));
      },
      onJump: (index) => {
        setActiveIndex(firstEnabledOptionIndex(filtered, index));
      },
      onPickActive: () => {
        const option = filtered[activeIndex];
        if (option !== undefined) choose(option);
      },
    });
  };

  const activeOption = open ? filtered[activeIndex] : undefined;
  const classes = listClasses(open, className);

  return (
    <div className={classes} ref={rootRef}>
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={activeDescendantId(open, activeOption, activeIndex, optionId)}
        aria-disabled={disabled || undefined}
        autoComplete="off"
        className="search-select__input"
        disabled={disabled}
        placeholder={display.placeholder}
        value={display.value}
        data-testid={testId}
        onClick={() => {
          if (!open) openList();
        }}
        onChange={(event) => {
          // While closed the input shows the selected label, so its new value
          // is the label plus the typed text. Start the filter from the typed
          // text alone; appending it to the label would match nothing.
          const typed =
            event.nativeEvent instanceof InputEvent ? (event.nativeEvent.data ?? "") : "";
          const next = open ? event.target.value : typed;
          setOpen(true);
          setQuery(next);
          setActiveIndex(firstEnabledOptionIndex(filterSearchOptions(options, next)));
        }}
        onKeyDown={onKeyDown}
      />
      {open && (
        <SelectPopover
          listId={listId}
          label={label}
          options={filtered}
          emptyMessage={emptyMessage}
          testId={testId}
          value={value}
          activeIndex={activeIndex}
          optionId={optionId}
          optionRefs={optionRefs}
          onChoose={choose}
          onActivate={setActiveIndex}
        />
      )}
    </div>
  );
}

/** The input's value and placeholder for the open and closed states. */
function inputDisplay(
  open: boolean,
  query: string,
  selectedLabel: string | undefined,
  placeholder: string,
): { readonly value: string; readonly placeholder: string } {
  if (open) return { value: query, placeholder: selectedLabel ?? placeholder };
  return { value: selectedLabel ?? "", placeholder };
}

/** The active option's element id, or none when no option is active. */
function activeDescendantId(
  open: boolean,
  activeOption: SearchSelectOption | undefined,
  activeIndex: number,
  optionId: (index: number) => string,
): string | undefined {
  if (!open || activeOption === undefined) return undefined;
  return optionId(activeIndex);
}

/** The listbox popup: the empty line, or the filtered option rows. */
function SelectPopover({
  listId,
  label,
  options,
  emptyMessage,
  testId,
  value,
  activeIndex,
  optionId,
  optionRefs,
  onChoose,
  onActivate,
}: {
  readonly listId: string;
  readonly label: string;
  readonly options: readonly SearchSelectOption[];
  readonly emptyMessage: string;
  readonly testId: string | undefined;
  readonly value: string;
  readonly activeIndex: number;
  readonly optionId: (index: number) => string;
  readonly optionRefs: MutableRefObject<Array<HTMLLIElement | null>>;
  readonly onChoose: (option: SearchSelectOption) => void;
  readonly onActivate: (index: number) => void;
}): JSX.Element {
  return (
    <div
      className="search-select__popover"
      onClick={(event) => {
        // The control may sit inside a form `<label>`; a click on an option
        // must not be forwarded to the input, which would reopen it.
        event.stopPropagation();
      }}
    >
      {options.length === 0 ? (
        <p
          className="search-select__empty"
          role="status"
          data-testid={testId === undefined ? undefined : `${testId}-empty`}
        >
          {emptyMessage}
        </p>
      ) : (
        <ul className="search-select__list" id={listId} role="listbox" aria-label={label}>
          {options.map((option, index) => (
            <li
              key={`${option.value}-${String(index)}`}
              ref={(element) => {
                optionRefs.current[index] = element;
              }}
              id={optionId(index)}
              role="option"
              aria-selected={option.value === value}
              aria-disabled={option.disabled || undefined}
              className={
                index === activeIndex
                  ? "search-select__option search-select__option--active"
                  : "search-select__option"
              }
              title={option.title}
              data-testid={testId === undefined ? undefined : `${testId}-option`}
              data-value={option.value}
              data-group={option.group}
              onMouseDown={(event) => {
                event.preventDefault();
              }}
              onPointerDown={(event) => {
                event.preventDefault();
              }}
              onMouseEnter={() => {
                if (option.disabled !== true) onActivate(index);
              }}
              onClick={() => {
                onChoose(option);
              }}
            >
              <span className="search-select__option-label">{option.label}</span>
              {option.description !== undefined && (
                <span className="search-select__option-description">{option.description}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
