/**
 * Regular mode: resolveCopiedText turns the text a terminal selection copied
 * (screen rows joined by "\n", trailing whitespace trimmed) back into the
 * logical text pi-true recorded. Pure function: fixtures are records, no TUI.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { visibleWidth } from "@earendil-works/pi-tui";
import { ProvenanceRecord, type Entry, type TableGrid } from "../../src/features/copy/record.ts";
import { resolveCopiedText } from "../../src/features/copy/text-resolve.ts";

const utils = { visibleWidth };

function recordWith(entries: Array<[string, Entry]>): ProvenanceRecord {
  const record = new ProvenanceRecord();
  const owner = {};
  for (const [key, entry] of entries) record.put(owner, key, entry);
  return record;
}

function pair(joiner: string, nextKey: string, headPrefix = "", contPrefix = ""): Entry {
  return { kind: "pair", joiner, headPrefix, contPrefix, nextKey };
}

/** A row copied whole from the screen: the record key is exactly what the terminal copies. */
function resolve(record: ProvenanceRecord, copied: string): string | undefined {
  return resolveCopiedText(copied, record, utils);
}

// --- prose -------------------------------------------------------------------

test("prose: a paragraph wrapped by the terminal is joined with the dropped space", () => {
  const record = recordWith([
    [" This is a long", pair(" ", " prose paragraph", " ", " ")],
    [" prose paragraph", { kind: "line", prefix: " " }],
  ]);
  assert.equal(resolve(record, " This is a long\n prose paragraph"), "This is a long prose paragraph");
});

test("prose: a run of wrapped rows joins into one paragraph", () => {
  const record = recordWith([
    [" one two", pair(" ", " three four", " ", " ")],
    [" three four", pair(" ", " five six", " ", " ")],
    [" five six", { kind: "line", prefix: " " }],
  ]);
  assert.equal(resolve(record, " one two\n three four\n five six"), "one two three four five six");
});

test("prose: CJK rows join with the empty joiner the wrapper recorded", () => {
  const record = recordWith([
    [" 今天天", pair("", " 气很好", " ", " ")],
    [" 气很好", { kind: "line", prefix: " " }],
  ]);
  assert.equal(resolve(record, " 今天天\n 气很好"), "今天天气很好");
});

test("prose: a hard newline between blocks is kept", () => {
  const record = recordWith([
    [" first paragraph", { kind: "line", prefix: " " }],
    [" second paragraph", { kind: "line", prefix: " " }],
  ]);
  assert.equal(resolve(record, " first paragraph\n second paragraph"), "first paragraph\nsecond paragraph");
});

test("prose: a copy that started mid-row keeps the partial first line", () => {
  const record = recordWith([
    [" alpha beta", pair(" ", " gamma delta", " ", " ")],
    [" gamma delta", { kind: "line", prefix: " " }],
  ]);
  assert.equal(resolve(record, "beta\n gamma delta"), "beta gamma delta");
});

test("prose: a copy that ended mid-row joins its prefix and strips the continuation", () => {
  const record = recordWith([
    [" first line", pair(" ", " second line", " ", " ")],
    [" second line", { kind: "line", prefix: " " }],
  ]);
  assert.equal(resolve(record, " first line\n second"), "first line second");
});

test("prose: a single line copied from column 0 loses its decoration", () => {
  const record = recordWith([[" padded text", { kind: "line", prefix: " " }]]);
  assert.equal(resolve(record, " padded"), "padded");
});

test("prose: list items join and strip both the bullet indent and the continuation margin", () => {
  const record = recordWith([
    ["- item with a", pair(" ", "  wrapped line", " ", "  ")],
    ["  wrapped line", { kind: "line", prefix: "  " }],
  ]);
  assert.equal(resolve(record, "- item with a\n  wrapped line"), "- item with a wrapped line");
});

test("prose: blockquote rows lose the quote border before joining", () => {
  const record = recordWith([
    [" │ quoted", pair(" ", "│ text", " ", "│ ")],
    ["│ text", { kind: "line", prefix: "│ " }],
  ]);
  assert.equal(resolve(record, " │ quoted\n│ text"), "│ quoted text");
});

test("prose: a wrapped code-block line comes back as the source line", () => {
  const record = recordWith([
    [" const value = someLongCall(first,", pair(" ", " second, third)", " ", " ")],
    [" second, third)", { kind: "line", prefix: " " }],
  ]);
  assert.equal(
    resolve(record, " const value = someLongCall(first,\n second, third)"),
    "const value = someLongCall(first, second, third)",
  );
});

test("prose: editor rows join like any other recorded rows", () => {
  const record = recordWith([
    [" typed text that", pair(" ", " wraps", " ", " ")],
    [" wraps", { kind: "line", prefix: " " }],
  ]);
  assert.equal(resolve(record, " typed text that\n wraps"), "typed text that wraps");
});

test("prose: a chain that the record does not confirm is left alone", () => {
  // The first row's recorded paire points at another row: these lines were not
  // rendered next to each other, so joining them would be a guess.
  const record = recordWith([
    [" one two", pair(" ", " three four", " ", " ")],
    [" something else", { kind: "line", prefix: " " }],
  ]);
  assert.equal(resolve(record, " one two\n something else"), undefined);
});

test("prose: a selection over unrecorded content is left alone", () => {
  const record = recordWith([[" recorded", { kind: "line", prefix: "" }]]);
  assert.equal(resolve(record, " recorded\n something another extension drew"), undefined);
});

test("prose: the same text as the clipboard is not a rewrite", () => {
  const record = recordWith([[" plain row", { kind: "line", prefix: "" }]]);
  assert.equal(resolve(record, "plain row"), undefined);
});

// --- ambiguity ---------------------------------------------------------------

test("prose: two rows matching the same partial line with different joins are ambiguous", () => {
  const record = recordWith([
    [" alpha", pair("-", " beta", " ", " ")],
    [" x alpha", pair("+", " beta", "", "")],
    [" beta", { kind: "line", prefix: " " }],
  ]);
  assert.equal(resolve(record, "alpha\n beta"), undefined);
});

test("prose: the chain of nextKey links decides between two rows", () => {
  const record = recordWith([
    [" alpha", pair("-", " beta", " ", " ")],
    [" x alpha", pair("+", "gamma", "", "")],
    [" beta", { kind: "line", prefix: " " }],
  ]);
  assert.equal(resolve(record, "alpha\n beta"), "alpha-beta");
});

test("prose: an exact row wins over a partial one", () => {
  const record = recordWith([
    [" alpha", { kind: "line", prefix: " " }],
    ["  alpha", pair("+", " beta", "", "")],
    [" beta", { kind: "line", prefix: " " }],
  ]);
  // " alpha" is a row of its own and a suffix of "  alpha": the whole row is
  // the reading the terminal copied from column 0.
  assert.equal(resolve(record, " alpha\n beta"), "alpha\nbeta");
});

// --- tables ------------------------------------------------------------------

/** A 2-column table rendered at paddingX=1: columns start after the margin and the border. */
function grid(): TableGrid {
  return {
    columns: [
      { start: 3, width: 5 },
      { start: 11, width: 10 },
    ],
    rows: [
      { cells: ["Name", "Descripti"] },
      { cells: ["alpha", "first cell"] },
      { cells: ["beta", "second cell"] },
    ],
  };
}

const TABLE_ROWS = {
  header: " │ Name  │ Descripti │",
  border: " ├───────┼───────────┤",
  alpha: " │ alpha │ first cell │",
  beta: " │ beta  │ second cell │",
};

function tableRecord(): ProvenanceRecord {
  const table = grid();
  return recordWith([
    [TABLE_ROWS.header, { kind: "tableRow", table, sourceRow: 0 }],
    [TABLE_ROWS.border, { kind: "tableBorder", table }],
    [TABLE_ROWS.alpha, { kind: "tableRow", table, sourceRow: 1 }],
    [TABLE_ROWS.beta, { kind: "tableRow", table, sourceRow: 2 }],
  ]);
}

test("table: a copy inside one cell returns that cell's text", () => {
  const record = tableRecord();
  assert.equal(resolve(record, " │ alph"), "alpha");
  assert.equal(resolve(record, "first cel"), "first cell");
});

test("table: a full row copies its cells as TSV", () => {
  const record = tableRecord();
  assert.equal(resolve(record, TABLE_ROWS.alpha), "alpha\tfirst cell");
});

test("table: cells across a row", () => {
  const record = tableRecord();
  assert.equal(resolve(record, "pha │ first cell │"), "alpha\tfirst cell");
});

test("table: rows by columns rectangle skips borders", () => {
  const record = tableRecord();
  assert.equal(
    resolve(record, `${TABLE_ROWS.alpha}\n${TABLE_ROWS.border}\n${TABLE_ROWS.beta}`),
    "alpha\tfirst cell\nbeta\tsecond cell",
  );
});

test("table: a partial first and last line still select whole cells", () => {
  const record = tableRecord();
  assert.equal(resolve(record, "pha │ first cell │\n │ beta  │ second"), "alpha\tfirst cell\nbeta\tsecond cell");
});

test("table: border rows alone are not a cell selection", () => {
  const record = tableRecord();
  assert.equal(resolve(record, `${TABLE_ROWS.header}\n${TABLE_ROWS.border}`), "Name\tDescripti");
});

test("table: a border line above the covered cells is skipped", () => {
  const record = tableRecord();
  assert.equal(resolve(record, `${TABLE_ROWS.border}\n${TABLE_ROWS.alpha}`), "alpha\tfirst cell");
});

test("table: mixing table rows with prose is left alone", () => {
  const record = recordWith([
    [" some prose", { kind: "line", prefix: " " }],
    [TABLE_ROWS.alpha, { kind: "tableRow", table: grid(), sourceRow: 1 }],
  ]);
  assert.equal(resolve(record, ` some prose\n${TABLE_ROWS.alpha}`), undefined);
});

test("table: two different tables in one copy are left alone", () => {
  const record = recordWith([
    [TABLE_ROWS.alpha, { kind: "tableRow", table: grid(), sourceRow: 1 }],
    [TABLE_ROWS.beta, { kind: "tableRow", table: grid(), sourceRow: 2 }],
  ]);
  assert.equal(resolve(record, `${TABLE_ROWS.alpha}\n${TABLE_ROWS.beta}`), undefined);
});

// --- edges -------------------------------------------------------------------

test("a trailing CRLF clipboard still resolves", () => {
  const record = recordWith([
    [" one two", pair(" ", " three", " ", " ")],
    [" three", { kind: "line", prefix: " " }],
  ]);
  assert.equal(resolve(record, " one two\r\n three\r\n"), "one two three\n");
});

test("an empty record or an empty clipboard resolves to nothing", () => {
  const empty = new ProvenanceRecord();
  assert.equal(resolve(empty, " anything"), undefined);
  const record = recordWith([[" one two", { kind: "line", prefix: " " }]]);
  assert.equal(resolve(record, ""), undefined);
  assert.equal(resolve(record, "\n\n"), undefined);
});
