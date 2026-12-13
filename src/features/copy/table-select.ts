/**
 * Table geometry for a live selection (DESIGN.md, "Selection layer").
 *
 * The record knows what pi rendered (TableGrid: column x-ranges plus the
 * source text of every cell). These functions turn a selection into a plan:
 * either one whole cell, or a rectangle of whole cells. They only read the
 * record through a `Lookup` (content row -> entry), so they can be unit-tested
 * without a TUI, and a row whose entry is missing simply ends a table.
 */
import type { Entry, TableGrid } from "./record.ts";
import { assembleTsv } from "./tsv.ts";

/** Entry of one content row, undefined when that row carries no record. */
export type Lookup = (row: number) => Entry | undefined;

export interface CellHit {
  grid: TableGrid;
  /** Source row of the table (0 = header). */
  sourceRow: number;
  column: number;
}

/** One whole cell: the selection of a drag that stays inside a single cell. */
export interface CellPlan extends CellHit {
  kind: "cell";
  /** First and last content row of the source row. */
  first: number;
  last: number;
}

/** A rectangle of whole cells, rows and columns inclusive. */
export interface RectPlan {
  kind: "rect";
  grid: TableGrid;
  rows: [number, number];
  columns: [number, number];
  /** First and last content row the plan occupies. */
  first: number;
  last: number;
}

export type Plan = CellPlan | RectPlan;

/** The grid an entry belongs to, for cell rows and border rows alike. */
export function gridOf(entry: Entry | undefined): TableGrid | undefined {
  if (entry?.kind === "tableRow" || entry?.kind === "tableBorder") return entry.table;
  return undefined;
}

/** Index of the column whose x-range holds `col`, counting the cell's left padding. */
export function columnAt(grid: TableGrid, col: number): number | undefined {
  for (let index = 0; index < grid.columns.length; index++) {
    const column = grid.columns[index];
    if (col >= column.start - 1 && col < column.start + column.width) return index;
  }
  return undefined;
}

/**
 * Column under `col`, or the nearest one: a pointer in the separator between
 * two cells still belongs to the closer cell, so a drag follows it instead of
 * jumping to the table edge.
 */
export function nearestColumn(grid: TableGrid, col: number): number {
  const exact = columnAt(grid, col);
  if (exact !== undefined) return exact;
  let best = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  grid.columns.forEach((column, index) => {
    const distance = col < column.start ? column.start - col : col - (column.start + column.width - 1);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  });
  return best;
}

/** First and last content row of the cell row `sourceRow`, starting from `row`. */
export function rowExtent(
  lookup: Lookup,
  row: number,
  grid: TableGrid,
  sourceRow: number,
): { first: number; last: number } {
  const sameRow = (at: number): boolean => {
    const entry = lookup(at);
    return entry?.kind === "tableRow" && entry.table === grid && entry.sourceRow === sourceRow;
  };
  let first = row;
  while (sameRow(first - 1)) first -= 1;
  let last = row;
  while (sameRow(last + 1)) last += 1;
  return { first, last };
}

/** First and last content row of every source row of the block, by source row index. */
export function blockRows(
  lookup: Lookup,
  top: number,
  bottom: number,
  grid: TableGrid,
): Map<number, { first: number; last: number }> {
  const rows = new Map<number, { first: number; last: number }>();
  for (let row = top; row <= bottom; row++) {
    const entry = lookup(row);
    if (entry?.kind !== "tableRow" || entry.table !== grid) continue;
    const known = rows.get(entry.sourceRow);
    if (known) known.last = row;
    else rows.set(entry.sourceRow, { first: row, last: row });
  }
  return rows;
}

/** First and last content row of the whole table block, starting from `row`. */
export function blockExtent(lookup: Lookup, row: number, grid: TableGrid): { top: number; bottom: number } {
  const inside = (at: number): boolean => gridOf(lookup(at)) === grid;
  let top = row;
  while (inside(top - 1)) top -= 1;
  let bottom = row;
  while (inside(bottom + 1)) bottom += 1;
  return { top, bottom };
}

/**
 * Source row of a content row inside a block: a border line belongs to the
 * cell row above it, so a drag that ends on a separator follows the pointer
 * instead of selecting nothing.
 */
function sourceRowAt(lookup: Lookup, row: number, grid: TableGrid, top: number): number {
  for (let at = row; at >= top; at--) {
    const entry = lookup(at);
    if (entry?.kind === "tableRow" && entry.table === grid) return entry.sourceRow;
  }
  return 0;
}

/** Whole content column range of a set of columns, first start to last end. */
export function columnWindow(grid: TableGrid, from: number, to: number): { start: number; end: number } {
  const first = grid.columns[from];
  const last = grid.columns[to];
  if (!first || !last) return { start: 0, end: 0 };
  return { start: first.start, end: last.start + last.width };
}

/**
 * The cell under (`entry`, `col`) when that row is a recorded table cell row.
 * The padding immediately before the text counts as the cell; borders, the
 * outer margin and the separators between cells do not.
 */
export function cellAt(entry: Entry | undefined, col: number): CellHit | undefined {
  if (entry?.kind !== "tableRow") return undefined;
  const column = columnAt(entry.table, col);
  if (column === undefined) return undefined;
  return { grid: entry.table, sourceRow: entry.sourceRow, column };
}

/**
 * Plan for a selection anchored in `anchor` (a cell hit) whose other end is
 * (`row`, `col`), clamped to the table the anchor is in. Returns undefined
 * when the anchor is not a cell, so the selection stays pi's own.
 */
export function planFor(
  lookup: Lookup,
  anchor: { row: number; hit: CellHit },
  focus: { row: number; col: number },
): Plan | undefined {
  const { grid, sourceRow, column } = anchor.hit;
  const block = blockExtent(lookup, anchor.row, grid);
  const clampedRow = Math.min(Math.max(focus.row, block.top), block.bottom);
  const focusRow = sourceRowAt(lookup, clampedRow, grid, block.top);
  const focusColumn = nearestColumn(grid, focus.col);

  if (focusRow === sourceRow && focusColumn === column) {
    const extent = rowExtent(lookup, anchor.row, grid, sourceRow);
    return { kind: "cell", grid, sourceRow, column, first: extent.first, last: extent.last };
  }
  const rowStart = Math.min(sourceRow, focusRow);
  const rowEnd = Math.max(sourceRow, focusRow);
  const columnStart = Math.min(column, focusColumn);
  const columnEnd = Math.max(column, focusColumn);
  const extents = blockRows(lookup, block.top, block.bottom, grid);
  const firstRow = extents.get(rowStart);
  const lastRow = extents.get(rowEnd);
  if (!firstRow || !lastRow) return undefined;
  return {
    kind: "rect",
    grid,
    rows: [rowStart, rowEnd],
    columns: [columnStart, columnEnd],
    first: firstRow.first,
    last: lastRow.last,
  };
}

/** Whole-cell selection range for the cell under `row`/`col`, if any (double click). */
export function cellPlanAt(
  lookup: Lookup,
  row: number,
  col: number,
): { grid: TableGrid; sourceRow: number; column: number; first: number; last: number } | undefined {
  const hit = cellAt(lookup(row), col);
  if (!hit) return undefined;
  const extent = rowExtent(lookup, row, hit.grid, hit.sourceRow);
  return { ...hit, ...extent };
}

/** Whole-row selection range for the table row under `row`, if `col` is inside the table (triple click). */
export function rowPlanAt(
  lookup: Lookup,
  row: number,
  col: number,
): { grid: TableGrid; sourceRow: number; first: number; last: number } | undefined {
  const entry = lookup(row);
  if (entry?.kind !== "tableRow") return undefined;
  const grid = entry.table;
  const window = columnWindow(grid, 0, grid.columns.length - 1);
  if (col < window.start - 1 || col >= window.end) return undefined;
  const extent = rowExtent(lookup, row, grid, entry.sourceRow);
  return { grid, sourceRow: entry.sourceRow, ...extent };
}

/**
 * Last visible column that holds a non-space character inside [from, to):
 * the highlight of a cell stops at its text instead of covering the cell's
 * padding. Lines are stripped of ANSI first, so this works on both the
 * content line (copying) and the screen line (drawing).
 */
let segmenter: Intl.Segmenter | undefined;

/** Characters that only ever draw a table's frame. */
const FRAME_CHARS = new Set(["│", "─", "┼"]);

/**
 * True when the window [from, to) of `line` holds cell text: something that is
 * neither whitespace nor a frame character. False for a line that is only a
 * border, only a separator, or padding — none of which a table selection
 * highlights.
 */
export function hasCellText(
  line: string,
  from: number,
  to: number,
  utils: { stripTerminalSequences(text: string): string; visibleWidth(text: string): number },
): boolean {
  if (to <= from) return false;
  const plain = utils.stripTerminalSequences(line);
  segmenter ??= new Intl.Segmenter();
  let column = 0;
  for (const { segment } of segmenter.segment(plain)) {
    if (column >= to) break;
    const width = utils.visibleWidth(segment);
    const next = column + width;
    if (next > from && segment.trim() !== "" && !FRAME_CHARS.has(segment)) return true;
    column = next;
  }
  return false;
}

export function textEndColumn(
  line: string,
  from: number,
  to: number,
  utils: { stripTerminalSequences(text: string): string; visibleWidth(text: string): number },
): number {
  if (to <= from) return from;
  const plain = utils.stripTerminalSequences(line);
  segmenter ??= new Intl.Segmenter();
  let column = 0;
  let end = from;
  for (const { segment } of segmenter.segment(plain)) {
    if (column >= to) break;
    const width = utils.visibleWidth(segment);
    const next = column + width;
    if (next > from && segment.trim() !== "") end = Math.min(to, next);
    column = next;
  }
  return Math.max(from, end);
}

/**
 * Copied text of a plan: one cell's source text (in-cell wraps already
 * rejoined) or the rectangle as TSV. Borders, margins and padding never reach
 * it: a cell's text is trimmed and the plan only covers cell content.
 */
export function planText(plan: Plan): string {
  if (plan.kind === "cell") {
    const cells = plan.grid.rows[plan.sourceRow]?.cells;
    return cells?.[plan.column] ?? "";
  }
  const rows: number[] = [];
  for (let row = plan.rows[0]; row <= plan.rows[1]; row++) rows.push(row);
  const columns: number[] = [];
  for (let column = plan.columns[0]; column <= plan.columns[1]; column++) columns.push(column);
  return assembleTsv(plan.grid, rows, columns);
}
