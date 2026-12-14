/** Unit: table selection geometry, without a TUI (DESIGN.md, selection layer). */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Entry, TableGrid } from "../../src/features/copy/record.ts";
import {
  blockRows,
  blockExtent,
  cellAt,
  cellPlanAt,
  hasCellText,
  columnAt,
  columnWindow,
  nearestColumn,
  planFor,
  planText,
  rowExtent,
  rowPlanAt,
  textEndColumn,
} from "../../src/features/copy/table-select.ts";

// A 3-column table: column 0 is "│ ab │" wide 2, column 1 wide 6, column 2 wide 3.
// Content rows 3..: header (row 3), a two-line row (4,5), a one-line row (6).
const GRID: TableGrid = {
  columns: [
    { start: 2, width: 2 },
    { start: 7, width: 6 },
    { start: 16, width: 3 },
  ],
  rows: [{ cells: ["ab", "head er", "xyz"] }, { cells: ["cd", "long cell\nvalue", "12"] }, { cells: ["ef", "gh", "345"] }],
};

const BORDER: Entry = { kind: "tableBorder", table: GRID };
const row = (sourceRow: number): Entry => ({ kind: "tableRow", table: GRID, sourceRow });

/** Content rows: 2 = top border, 3 = header, 4/5 = row 1, 6 = row 2, 7 = bottom border. */
const ROWS: Array<Entry | undefined> = [undefined, undefined, BORDER, row(0), row(1), row(1), row(2), BORDER];
const lookup = (index: number): Entry | undefined => ROWS[index];

test("columnAt: a cell owns its content and the padding before it", () => {
  assert.equal(columnAt(GRID, 2), 0);
  assert.equal(columnAt(GRID, 3), 0);
  assert.equal(columnAt(GRID, 1), 0, "left padding counts as the cell");
  assert.equal(columnAt(GRID, 4), undefined, "the border between cells belongs to no cell");
  assert.equal(columnAt(GRID, 99), undefined);
});

test("nearestColumn: a point between cells follows the closer one", () => {
  assert.equal(nearestColumn(GRID, 4), 0);
  assert.equal(nearestColumn(GRID, 6), 1);
  assert.equal(nearestColumn(GRID, 0), 0);
  assert.equal(nearestColumn(GRID, 999), 2);
});

test("rowExtent: visual lines of one cell row, both ways", () => {
  assert.deepEqual(rowExtent(lookup, 5, GRID, 1), { first: 4, last: 5 });
  assert.deepEqual(rowExtent(lookup, 4, GRID, 1), { first: 4, last: 5 });
  assert.deepEqual(rowExtent(lookup, 6, GRID, 2), { first: 6, last: 6 });
});

test("blockExtent: the table block, borders included, stops at prose", () => {
  assert.deepEqual(blockExtent(lookup, 4, GRID), { top: 2, bottom: 7 });
  assert.deepEqual(blockRows(lookup, 2, 7, GRID).get(1), { first: 4, last: 5 });
  assert.equal(blockRows(lookup, 2, 7, GRID).size, 3);
});

test("columnWindow: first column start to last column end", () => {
  assert.deepEqual(columnWindow(GRID, 0, 2), { start: 2, end: 19 });
  assert.deepEqual(columnWindow(GRID, 1, 1), { start: 7, end: 13 });
});

test("cellAt: only a recorded cell row answers, and only inside a column", () => {
  assert.deepEqual(cellAt(row(1), 8), { grid: GRID, sourceRow: 1, column: 1 });
  assert.equal(cellAt(BORDER, 8), undefined);
  assert.equal(cellAt(undefined, 8), undefined);
  assert.equal(cellAt(row(1), 4), undefined, "the separator is not a cell");
});

test("planFor: a drag that stays in one cell plans that whole cell", () => {
  const plan = planFor(lookup, { row: 4, hit: cellAt(row(1), 8)! }, { row: 5, col: 10 });
  assert.deepEqual(plan, { kind: "cell", grid: GRID, sourceRow: 1, column: 1, first: 4, last: 5 });
});

test("planFor: a drag that leaves the cell plans the rectangle of whole cells", () => {
  const plan = planFor(lookup, { row: 4, hit: cellAt(row(1), 8)! }, { row: 6, col: 17 });
  assert.equal(plan?.kind, "rect");
  if (plan?.kind !== "rect") return;
  assert.deepEqual(plan.rows, [1, 2]);
  assert.deepEqual(plan.columns, [1, 2]);
  assert.equal(plan.first, 4);
  assert.equal(plan.last, 6);
});

test("planFor: a pointer outside the table clamps to its last row and column", () => {
  const plan = planFor(lookup, { row: 4, hit: cellAt(row(1), 8)! }, { row: 200, col: 200 });
  assert.equal(plan?.kind, "rect");
  if (plan?.kind !== "rect") return;
  assert.deepEqual(plan.rows, [1, 2]);
  assert.deepEqual(plan.columns, [1, 2]);
  assert.equal(plan.last, 6);
});

test("planFor: a focus on a separator follows the cell row above it", () => {
  const plan = planFor(lookup, { row: 4, hit: cellAt(row(1), 8)! }, { row: 6, col: 8 });
  assert.equal(plan?.kind, "rect");
  if (plan?.kind !== "rect") return;
  assert.deepEqual(plan.rows, [1, 2]);
  assert.deepEqual(plan.columns, [1, 1]);
});

test("cellPlanAt / rowPlanAt: the whole cell and the whole row under a point", () => {
  assert.deepEqual(cellPlanAt(lookup, 5, 9), { grid: GRID, sourceRow: 1, column: 1, first: 4, last: 5 });
  assert.equal(cellPlanAt(lookup, 2, 9), undefined, "border rows are not cells");
  assert.deepEqual(rowPlanAt(lookup, 5, 9), { grid: GRID, sourceRow: 1, first: 4, last: 5 });
  assert.equal(rowPlanAt(lookup, 5, 0), undefined, "the outer margin is not the row");
});

test("planText: a cell as source text, a rectangle as TSV", () => {
  const cell = planFor(lookup, { row: 4, hit: cellAt(row(1), 8)! }, { row: 5, col: 10 })!;
  assert.equal(planText(cell), "long cell\nvalue");
  const rect = planFor(lookup, { row: 4, hit: cellAt(row(1), 8)! }, { row: 6, col: 17 })!;
  assert.equal(planText(rect), "long cell\nvalue\t12\ngh\t345");
});

test("textEndColumn: stops at the last non-space character of the window", () => {
  const utils = {
    stripTerminalSequences: (text: string) => text.replace(/\x1b\[[0-9;]*m/g, ""),
    // Width of one grapheme in this test is its length minus escape codes.
    visibleWidth: (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "").length,
  };
  assert.equal(textEndColumn("│ ab │ text   │", 2, 13, utils), 11);
  assert.equal(textEndColumn("│ ab │        │", 7, 13, utils), 7);
  assert.equal(textEndColumn("\x1b[1m ab \x1b[0m", 0, 4, utils), 3);
});

test("hasCellText: frame characters and padding are not text", () => {
  const utils = {
    stripTerminalSequences: (text: string) => text.replace(/\x1b\[[0-9;]*m/g, ""),
    visibleWidth: (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "").length,
  };
  assert.equal(hasCellText("│ ab │ text │", 2, 4, utils), true);
  assert.equal(hasCellText("│ ab │      │", 7, 12, utils), false);
  assert.equal(hasCellText("├────┼──────┤", 1, 11, utils), false);
  assert.equal(hasCellText("\x1b[1mab\x1b[0m", 0, 2, utils), true);
});
