import { test } from "node:test";
import assert from "node:assert/strict";
import { ProvenanceRecord, type TableGrid } from "../../src/features/copy/record.ts";
import { resolveSelection, resolveProse } from "../../src/features/copy/resolve.ts";
import { assembleTsv } from "../../src/features/copy/tsv.ts";

function tableGrid(): TableGrid {
  return {
    columns: [
      { start: 3, width: 5 },
      { start: 11, width: 10 },
    ],
    rows: [
      { cells: ["Name", "Description"] },
      { cells: ["alpha", "first cell"] },
      { cells: ["beta", "second cell"] },
    ],
  };
}

function recordTable(): { record: ProvenanceRecord; grid: TableGrid } {
  const record = new ProvenanceRecord();
  const grid = tableGrid();
  const owner = {};
  const keys = [
    "│ Name  │ Descripti │",
    "│ alpha │ first cel │",
    "│ beta  │ second ce │",
  ];
  record.put(owner, keys[0], { kind: "tableRow", table: grid, sourceRow: 0 });
  record.put(owner, keys[1], { kind: "tableRow", table: grid, sourceRow: 1 });
  record.put(owner, keys[2], { kind: "tableRow", table: grid, sourceRow: 2 });
  return { record, grid };
}

test("assembleTsv joins covered rows and columns", () => {
  const grid = tableGrid();
  assert.equal(assembleTsv(grid, [1, 2], [0, 1]), "alpha\tfirst cell\nbeta\tsecond cell");
});

test("resolveSelection: prose pairs join with the recorded joiner", () => {
  const record = new ProvenanceRecord();
  const owner = {};
  record.put(owner, "one two three", { kind: "pair", joiner: " ", headPrefix: "", contPrefix: "", nextKey: "four five" });
  const result = resolveSelection({ rows: ["one two three", "four five"], rowKeys: ["one two three", "four five"], rowSpans: [{ start: 0, end: 40 }, { start: 0, end: 40 }] }, record);
  assert.equal(result, "one two three four five");
});

test("resolveSelection: pair does not join a different following row", () => {
  const record = new ProvenanceRecord();
  const owner = {};
  record.put(owner, "one two three", { kind: "pair", joiner: " ", headPrefix: "", contPrefix: "", nextKey: "four five" });
  const result = resolveSelection({ rows: ["one two three", "different"], rowKeys: ["one two three", "different"], rowSpans: [{ start: 0, end: 40 }, { start: 0, end: 40 }] }, record);
  assert.equal(result, "one two three\ndifferent");
});

test("resolveSelection: list continuation prefix is stripped before joining", () => {
  const record = new ProvenanceRecord();
  const owner = {};
  record.put(owner, "- item with a", { kind: "pair", joiner: " ", headPrefix: "", contPrefix: "  ", nextKey: "  wrapped line" });
  const result = resolveSelection({ rows: ["- item with a", "  wrapped line"], rowKeys: ["- item with a", "  wrapped line"], rowSpans: [{ start: 0, end: 40 }, { start: 0, end: 40 }] }, record);
  assert.equal(result, "- item with a wrapped line");
});

test("resolveSelection: blockquote continuation prefix is stripped", () => {
  const record = new ProvenanceRecord();
  const owner = {};
  record.put(owner, "│ quoted", { kind: "pair", joiner: " ", headPrefix: "", contPrefix: "│ ", nextKey: "│ text" });
  const result = resolveSelection({ rows: ["│ quoted", "│ text"], rowKeys: ["│ quoted", "│ text"], rowSpans: [{ start: 0, end: 40 }, { start: 0, end: 40 }] }, record);
  assert.equal(result, "│ quoted text");
});

test("resolveSelection: three-row soft wrap joins all rows", () => {
  const record = new ProvenanceRecord();
  const owner = {};
  record.put(owner, "aaa", { kind: "pair", joiner: " ", headPrefix: "", contPrefix: "", nextKey: "bbb" });
  record.put(owner, "bbb", { kind: "pair", joiner: "", headPrefix: "", contPrefix: "", nextKey: "ccc" });
  assert.equal(
    resolveSelection({ rows: ["aaa", "bbb", "ccc"], rowKeys: ["aaa", "bbb", "ccc"], rowSpans: [{ start: 0, end: 10 }, { start: 0, end: 10 }, { start: 0, end: 10 }] }, record),
    "aaa bbbccc",
  );
});

test("resolveSelection: unrecorded rows pass through unchanged", () => {
  const record = new ProvenanceRecord();
  assert.equal(resolveSelection({ rows: ["plain", "rows"], rowKeys: ["plain", "rows"], rowSpans: [{ start: 0, end: 10 }, { start: 0, end: 10 }] }, record), "plain\nrows");
});

test("resolveSelection: pair with a mismatching next row stays raw", () => {
  const record = new ProvenanceRecord();
  const owner = {};
  record.put(owner, "orphan", { kind: "pair", joiner: " ", headPrefix: "", contPrefix: "", nextKey: "expected" });
  assert.equal(resolveSelection({ rows: ["orphan", "next"], rowKeys: ["orphan", "next"], rowSpans: [{ start: 0, end: 10 }, { start: 0, end: 10 }] }, record), "orphan\nnext");
});

test("resolveSelection: CJK continuation joins without space", () => {
  const record = new ProvenanceRecord();
  const owner = {};
  record.put(owner, "今天天", { kind: "pair", joiner: "", headPrefix: "", contPrefix: "", nextKey: "气很好" });
  assert.equal(resolveSelection({ rows: ["今天天", "气很好"], rowKeys: ["今天天", "气很好"], rowSpans: [{ start: 0, end: 10 }, { start: 0, end: 10 }] }, record), "今天天气很好");
});

test("resolveSelection: one covered cell returns the cell text", () => {
  const { record } = recordTable();
  const result = resolveSelection({ rows: ["│ alpha │ first cel │"], rowKeys: ["│ alpha │ first cel │"], rowSpans: [{ start: 3, end: 8 }] }, record);
  assert.equal(result, "alpha");
});

test("resolveSelection: multi-line cell selection returns the whole cell text", () => {
  const record = new ProvenanceRecord();
  const owner = {};
  const grid: TableGrid = {
    columns: [{ start: 3, width: 10 }],
    rows: [{ cells: [] }, { cells: ["whole cell value"] }],
  };
  const row1 = "│ wrapped c │";
  const row2 = "│ ell rows  │";
  record.put(owner, row1, { kind: "tableRow", table: grid, sourceRow: 1 });
  record.put(owner, row2, { kind: "tableRow", table: grid, sourceRow: 1 });
  const result = resolveSelection({ rows: [row1, row2], rowKeys: [row1, row2], rowSpans: [{ start: 3, end: 13 }] }, record);
  assert.equal(result, "whole cell value");
});

test("resolveSelection: cells spanning rows and columns become TSV", () => {
  const { record } = recordTable();
  const result = resolveSelection({ rows: ["│ alpha │ first cel │", "│ beta  │ second ce │"], rowKeys: ["│ alpha │ first cel │", "│ beta  │ second ce │"], rowSpans: [{ start: 3, end: 21 }, { start: 3, end: 21 }] }, record);
  assert.equal(result, "alpha\tfirst cell\nbeta\tsecond cell");
});

test("resolveSelection: partially covered columns still yield whole cells", () => {
  const { record } = recordTable();
  const result = resolveSelection({ rows: ["│ alpha │ first cel │"], rowKeys: ["│ alpha │ first cel │"], rowSpans: [{ start: 4, end: 6 }] }, record);
  assert.equal(result, "alpha");
});

test("resolveSelection: header row included when covered", () => {
  const { record } = recordTable();
  const result = resolveSelection({ rows: ["│ Name  │ Descripti │", "│ alpha │ first cel │"], rowKeys: ["│ Name  │ Descripti │", "│ alpha │ first cel │"], rowSpans: [{ start: 3, end: 21 }, { start: 3, end: 21 }] }, record);
  assert.equal(result, "Name\tDescription\nalpha\tfirst cell");
});

test("resolveSelection: border rows are tolerated around table rows", () => {
  const { record, grid } = recordTable();
  const owner = {};
  record.put(owner, "├───────┼───────────┤", { kind: "tableBorder", table: grid });
  const result = resolveSelection({ rows: ["│ alpha │ first cel │", "├───────┼───────────┤"], rowKeys: ["│ alpha │ first cel │", "├───────┼───────────┤"], rowSpans: [{ start: 3, end: 21 }, { start: 3, end: 21 }] }, record);
  assert.equal(result, "alpha\tfirst cell");
});

test("resolveSelection: unrecorded non-blank row next to a table falls back", () => {
  const { record } = recordTable();
  const result = resolveSelection({ rows: ["│ alpha │ first cel │", "├───────┼───────────┤"], rowKeys: ["│ alpha │ first cel │", "├───────┼───────────┤"], rowSpans: [{ start: 3, end: 21 }, { start: 3, end: 21 }] }, record);
  assert.equal(result, null);
});

test("resolveSelection: mixed table and prose selection falls back to null", () => {
  const { record } = recordTable();
  const result = resolveSelection({ rows: ["some prose above", "│ alpha │ first cel │"], rowKeys: ["some prose above", "│ alpha │ first cel │"], rowSpans: [{ start: 0, end: 21 }, { start: 0, end: 21 }] }, record);
  assert.equal(result, null);
});

test("resolveSelection: blank rows next to a table do not break resolution", () => {
  const { record } = recordTable();
  const result = resolveSelection({ rows: ["", "│ alpha │ first cel │"], rowKeys: ["", "│ alpha │ first cel │"], rowSpans: [{ start: 3, end: 21 }, { start: 3, end: 21 }] }, record);
  assert.equal(result, "alpha\tfirst cell");
});

test("resolveSelection: two different tables fall back", () => {
  const record = new ProvenanceRecord();
  const gridA = tableGrid();
  const gridB = tableGrid();
  const owner = {};
  record.put(owner, "│ alpha │ first cel │", { kind: "tableRow", table: gridA, sourceRow: 1 });
  record.put(owner, "│ beta  │ second ce │", { kind: "tableRow", table: gridB, sourceRow: 1 });
  assert.equal(
    resolveSelection({ rows: ["│ alpha │ first cel │", "│ beta  │ second ce │"], rowKeys: ["│ alpha │ first cel │", "│ beta  │ second ce │"], rowSpans: [{ start: 0, end: 30 }, { start: 0, end: 30 }] }, record),
    null,
  );
});

test("resolveProse: merges a chain of pairs", () => {
  const record = new ProvenanceRecord();
  const owner = {};
  record.put(owner, "a", { kind: "pair", joiner: " ", headPrefix: "", contPrefix: "", nextKey: "b" });
  record.put(owner, "b", { kind: "pair", joiner: "-", headPrefix: "", contPrefix: "", nextKey: "c" });
  const rows = ["a", "b", "c"];
  const entries = rows.map((r) => record.get(r));
  assert.equal(resolveProse(rows, rows, entries, [{ start: 0, end: 10 }, { start: 0, end: 10 }, { start: 0, end: 10 }]), "a b-c");
});
