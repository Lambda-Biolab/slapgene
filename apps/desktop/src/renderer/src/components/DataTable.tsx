/**
 * Shared document table with real sorting, filtering, keyboard navigation,
 * multi-row selection and a per-row context menu.
 *
 * The table is presentation-only: every row is derived from the canonical
 * document or History graph by the caller, and selection/actions are reported
 * upward so the application can write them through the single core authority.
 */
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { MenuSurface, type MenuItemModel } from "@slapgene/ui";

export interface DataTableColumn<Row> {
  readonly key: string;
  readonly label: string;
  readonly sortable?: boolean;
  readonly compare?: (left: Row, right: Row) => number;
  readonly cell: (row: Row) => ReactNode;
}

export interface DataTableRow<Row> {
  readonly id: string;
  readonly row: Row;
}

export interface DataTableProps<Row> {
  readonly label: string;
  readonly testId: string;
  readonly columns: readonly DataTableColumn<Row>[];
  readonly rows: readonly DataTableRow<Row>[];
  readonly rowLabel: (row: Row) => string;
  readonly filterText: (row: Row) => string;
  readonly emptyTitle: string;
  readonly emptyHint: string;
  readonly selectedIds: readonly string[];
  readonly activeId: string | null;
  readonly onSelect: (ids: readonly string[], activeId: string | null) => void;
  readonly rowTestId?: string;
  readonly contextMenuLabel?: string;
  readonly contextMenu?: (row: DataTableRow<Row>) => readonly MenuItemModel[];
  readonly onContextAction?: (row: DataTableRow<Row>, itemId: string) => void;
  readonly initialSortKey?: string;
}

type SortDirection = "ascending" | "descending";

interface SortState {
  readonly key: string;
  readonly direction: SortDirection;
}

const PAGE_SIZE = 10;

function rowElementId(prefix: string, index: number): string {
  return `${prefix}-grid-row-${String(index)}`;
}

function handleMenuKey<Row>(
  event: KeyboardEvent<HTMLTableElement>,
  ordered: readonly DataTableRow<Row>[],
  currentIndex: number,
  tableRef: RefObject<HTMLTableElement | null>,
  openMenu: (entry: DataTableRow<Row>, x: number, y: number) => void,
): void {
  const entry = ordered[currentIndex];
  if (entry === undefined) return;
  event.preventDefault();
  openMenuFromTable(tableRef, entry, currentIndex, openMenu);
}

function handleEscapeKey(
  event: KeyboardEvent<HTMLTableElement>,
  menu: { readonly rowId: string } | null,
  setMenu: (menu: null) => void,
  tableRef: RefObject<HTMLTableElement | null>,
): void {
  if (menu === null) return;
  event.preventDefault();
  setMenu(null);
  tableRef.current?.focus();
}

function selectRange<Row>(
  ordered: readonly DataTableRow<Row>[],
  currentIndex: number,
  anchorRef: { current: string | null },
  entry: DataTableRow<Row>,
  nextIndex: number,
  select: (ids: readonly string[], active: string | null) => void,
): void {
  const anchor = anchorRef.current ?? ordered[currentIndex]?.id ?? entry.id;
  anchorRef.current = anchor;
  select(rangeSelection(ordered, anchor, nextIndex), entry.id);
}

function menuItemsFor<Row>(
  menuRow: DataTableRow<Row> | undefined,
  contextMenu: ((row: DataTableRow<Row>) => readonly MenuItemModel[]) | undefined,
): readonly MenuItemModel[] {
  return menuRow === undefined ? [] : (contextMenu?.(menuRow) ?? []);
}

function selectionSummaryText<Row>(
  selectedIds: readonly string[],
  activeRow: DataTableRow<Row> | undefined,
  rowLabel: (row: Row) => string,
): string {
  if (selectedIds.length === 0) return "No rows selected.";
  if (selectedIds.length === 1 && activeRow !== undefined) {
    return `Selected “${rowLabel(activeRow.row)}”.`;
  }
  const active = activeRow === undefined ? "" : ` · active “${rowLabel(activeRow.row)}”`;
  return `Selected ${String(selectedIds.length)} rows${active}.`;
}

function sortAriaValue(
  activeSort: boolean,
  sortable: boolean,
  sort: SortState | null,
): "ascending" | "descending" | "none" | undefined {
  if (activeSort) return sort?.direction;
  return sortable ? "none" : undefined;
}

function sortMarker(activeSort: boolean, sort: SortState | null): string {
  if (!activeSort) return "⇅";
  return sort?.direction === "ascending" ? "▲" : "▼";
}

function rowClassName(active: boolean): string {
  return active ? "data-table__row data-table__row--active" : "data-table__row";
}

function cellClassName(key: string): string {
  return key === "name" ? "data-table__cell data-table__cell--name" : "data-table__cell";
}

function activeDescendant(baseId: string, activeIndex: number): string | undefined {
  return activeIndex >= 0 ? rowElementId(baseId, activeIndex) : undefined;
}

function nextRowIndex(key: string, length: number, current: number): number | null {
  switch (key) {
    case "ArrowDown":
      return Math.min(length - 1, current + 1);
    case "ArrowUp":
      return Math.max(0, current - 1);
    case "Home":
      return 0;
    case "End":
      return length - 1;
    case "PageDown":
      return Math.min(length - 1, current + PAGE_SIZE);
    case "PageUp":
      return Math.max(0, current - PAGE_SIZE);
    default:
      return null;
  }
}

function rangeSelection<Row>(
  ordered: readonly DataTableRow<Row>[],
  anchor: string,
  nextIndex: number,
): readonly string[] {
  const anchorIndex = ordered.findIndex((candidate) => candidate.id === anchor);
  const start = Math.min(anchorIndex, nextIndex);
  const end = Math.max(anchorIndex, nextIndex);
  return ordered.slice(start, end + 1).map((candidate) => candidate.id);
}

function openMenuFromTable<Row>(
  tableRef: RefObject<HTMLTableElement | null>,
  entry: DataTableRow<Row>,
  index: number,
  openMenu: (entry: DataTableRow<Row>, x: number, y: number) => void,
): void {
  const element = tableRef.current?.querySelector<HTMLElement>(
    `[data-row-index="${String(index)}"]`,
  );
  const rect = element?.getBoundingClientRect();
  openMenu(entry, rect?.left ?? 24, (rect?.bottom ?? 24) + 4);
}

export function DataTable<Row>({
  label,
  testId,
  columns,
  rows,
  rowLabel,
  filterText,
  emptyTitle,
  emptyHint,
  selectedIds,
  activeId,
  onSelect,
  rowTestId,
  contextMenuLabel,
  contextMenu,
  onContextAction,
  initialSortKey,
}: DataTableProps<Row>): JSX.Element {
  const baseId = useId().replace(/:/gu, "");
  const tableRef = useRef<HTMLTableElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<string | null>(activeId);
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<SortState | null>(() => {
    if (initialSortKey === undefined) return null;
    return { key: initialSortKey, direction: "ascending" };
  });
  const [menu, setMenu] = useState<{
    readonly rowId: string;
    readonly x: number;
    readonly y: number;
  } | null>(null);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const ordered = useMemo(() => {
    const activeColumn =
      sort === null ? undefined : columns.find((column) => column.key === sort.key);
    const compare =
      sort === null || activeColumn?.compare === undefined
        ? null
        : (left: Row, right: Row): number => {
            const result = activeColumn.compare?.(left, right) ?? 0;
            return sort.direction === "ascending" ? result : -result;
          };
    const needle = filter.trim().toLowerCase();
    const filtered =
      needle.length === 0
        ? rows
        : rows.filter((entry) => filterText(entry.row).toLowerCase().includes(needle));
    if (compare === null) return filtered;
    return filtered
      .map((entry, index) => ({ entry, index }))
      .sort((left, right) => {
        const result = compare(left.entry.row, right.entry.row);
        return result !== 0 ? result : left.index - right.index;
      })
      .map((value) => value.entry);
  }, [columns, filter, filterText, rows, sort]);

  const activeIndex = ordered.findIndex((entry) => entry.id === activeId);
  const menuRow = menu === null ? undefined : rows.find((entry) => entry.id === menu.rowId);

  useEffect(() => {
    if (menu !== null && menuRow === undefined) setMenu(null);
  }, [menu, menuRow]);

  useEffect(() => {
    if (anchorRef.current !== null && !ordered.some((entry) => entry.id === anchorRef.current)) {
      anchorRef.current = null;
    }
  }, [ordered]);

  useEffect(() => {
    if (menu === null) return undefined;
    const handlePointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Node && menuRef.current?.contains(target) === true) return;
      setMenu(null);
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
    };
  }, [menu]);

  useEffect(() => {
    const element = menuRef.current;
    if (element === null || menu === null || menuRow === undefined) return;
    const width = 248;
    const itemCount = contextMenu?.(menuRow)?.length ?? 0;
    const height = Math.min(360, 44 + itemCount * 30);
    const left = Math.max(8, Math.min(menu.x, window.innerWidth - width - 8));
    const top = Math.max(8, Math.min(menu.y, window.innerHeight - height - 8));
    element.style.setProperty("left", `${String(left)}px`);
    element.style.setProperty("top", `${String(top)}px`);
  }, [contextMenu, menu, menuRow]);

  const select = useCallback(
    (ids: readonly string[], active: string | null): void => {
      anchorRef.current = active;
      onSelect(ids, active);
    },
    [onSelect],
  );

  const toggleRow = (
    entry: DataTableRow<Row>,
    event: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean },
  ): void => {
    if (event.shiftKey) {
      const anchor = anchorRef.current ?? activeId;
      if (anchor !== null) {
        const anchorIndex = ordered.findIndex((candidate) => candidate.id === anchor);
        const targetIndex = ordered.findIndex((candidate) => candidate.id === entry.id);
        if (anchorIndex >= 0 && targetIndex >= 0) {
          const start = Math.min(anchorIndex, targetIndex);
          const end = Math.max(anchorIndex, targetIndex);
          const ids = ordered.slice(start, end + 1).map((candidate) => candidate.id);
          select(ids, entry.id);
          return;
        }
      }
    }
    if (event.ctrlKey || event.metaKey) {
      const next = new Set(selectedSet);
      if (next.has(entry.id)) next.delete(entry.id);
      else next.add(entry.id);
      const ids = ordered
        .filter((candidate) => next.has(candidate.id))
        .map((candidate) => candidate.id);
      select(ids, entry.id);
      return;
    }
    select([entry.id], entry.id);
  };

  const openMenu = (entry: DataTableRow<Row>, x: number, y: number): void => {
    if (contextMenu === undefined) return;
    if (!selectedSet.has(entry.id)) select([entry.id], entry.id);
    setMenu({ rowId: entry.id, x, y });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTableElement>): void => {
    if (ordered.length === 0) return;
    const currentIndex = activeIndex >= 0 ? activeIndex : 0;
    if (event.key === "F10" && event.shiftKey) {
      handleMenuKey(event, ordered, currentIndex, tableRef, openMenu);
      return;
    }
    if (event.key === "Escape") {
      handleEscapeKey(event, menu, setMenu, tableRef);
      return;
    }
    const nextIndex = nextRowIndex(event.key, ordered.length, currentIndex);
    if (nextIndex === null) return;
    event.preventDefault();
    const entry = ordered[nextIndex];
    if (entry === undefined) return;
    if (event.shiftKey) {
      selectRange(ordered, currentIndex, anchorRef, entry, nextIndex, select);
      return;
    }
    select([entry.id], entry.id);
  };

  const menuItems = menuItemsFor(menuRow, contextMenu);

  const activeRow = ordered.find((entry) => entry.id === activeId);
  const selectionSummary = selectionSummaryText<Row>(selectedIds, activeRow, rowLabel);

  const filterEmpty = rows.length > 0 && ordered.length === 0;

  return (
    <div className="data-table" data-testid={testId}>
      <div className="data-table__toolbar">
        <label className="data-table__filter">
          <span className="data-table__filter-label">Filter</span>
          <input
            type="search"
            className="data-table__filter-input"
            value={filter}
            placeholder={`Filter ${label.toLowerCase()}`}
            aria-label={`Filter ${label}`}
            onChange={(event) => {
              setFilter(event.target.value);
            }}
          />
        </label>
        <span className="data-table__count" data-testid={`${testId}-count`}>
          {String(ordered.length)} of {String(rows.length)} rows
        </span>
      </div>

      <div className="data-table__scroll">
        <table
          ref={tableRef}
          className="data-table__grid"
          role="grid"
          aria-label={label}
          aria-rowcount={ordered.length + 1}
          aria-colcount={columns.length}
          aria-activedescendant={activeDescendant(baseId, activeIndex)}
          tabIndex={0}
          onKeyDown={handleKeyDown}
        >
          <thead>
            <tr role="row" aria-rowindex={1}>
              {columns.map((column, columnIndex) => {
                const sortable = column.sortable === true && column.compare !== undefined;
                const activeSort = sort?.key === column.key;
                return (
                  <th
                    key={column.key}
                    role="columnheader"
                    scope="col"
                    aria-colindex={columnIndex + 1}
                    aria-sort={sortAriaValue(activeSort, sortable, sort)}
                  >
                    {sortable ? (
                      <button
                        type="button"
                        className="data-table__sort"
                        onClick={() => {
                          setSort((current) => {
                            if (current?.key !== column.key) {
                              return { key: column.key, direction: "ascending" };
                            }
                            return {
                              key: column.key,
                              direction:
                                current.direction === "ascending" ? "descending" : "ascending",
                            };
                          });
                        }}
                      >
                        <span>{column.label}</span>
                        <span className="data-table__sort-marker" aria-hidden="true">
                          {sortMarker(activeSort, sort)}
                        </span>
                      </button>
                    ) : (
                      column.label
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {ordered.map((entry, index) => {
              const selected = selectedSet.has(entry.id);
              return (
                <tr
                  key={entry.id}
                  id={rowElementId(baseId, index)}
                  role="row"
                  aria-selected={selected}
                  aria-rowindex={index + 2}
                  data-testid={rowTestId ?? `${testId}-row`}
                  data-row-id={entry.id}
                  data-row-index={index}
                  className={rowClassName(entry.id === activeId)}
                  onClick={(event) => {
                    toggleRow(entry, event);
                    tableRef.current?.focus();
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    openMenu(entry, event.clientX, event.clientY);
                  }}
                >
                  {columns.map((column, columnIndex) => (
                    <td
                      key={column.key}
                      role="gridcell"
                      aria-colindex={columnIndex + 1}
                      data-testid={`${testId}-cell-${column.key}`}
                      className={cellClassName(column.key)}
                    >
                      {column.cell(entry.row)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {rows.length === 0 && (
        <div className="data-table__empty" data-testid={`${testId}-empty`}>
          <p className="data-table__empty-title">{emptyTitle}</p>
          <p className="data-table__empty-hint">{emptyHint}</p>
        </div>
      )}
      {filterEmpty && (
        <div className="data-table__empty" data-testid={`${testId}-filtered-empty`}>
          <p className="data-table__empty-title">No rows match “{filter.trim()}”.</p>
          <p className="data-table__empty-hint">Clear the filter to see every row.</p>
        </div>
      )}

      <p className="data-table__selection" aria-live="polite" data-testid={`${testId}-selection`}>
        {selectionSummary}
      </p>

      {menu !== null && contextMenu !== undefined && (
        <div className="data-table__menu" ref={menuRef}>
          <MenuSurface
            id={`${baseId}-menu`}
            label={contextMenuLabel ?? `${label} row actions`}
            items={menuItems}
            onSelect={(itemId) => {
              const entry = ordered.find((candidate) => candidate.id === menu.rowId);
              if (entry !== undefined) onContextAction?.(entry, itemId);
              setMenu(null);
              tableRef.current?.focus();
            }}
            onClose={() => {
              setMenu(null);
              tableRef.current?.focus();
            }}
          />
        </div>
      )}
    </div>
  );
}
