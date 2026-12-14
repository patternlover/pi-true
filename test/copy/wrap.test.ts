import { test } from "node:test";
import assert from "node:assert/strict";
import { loadHost } from "../../src/features/copy/surface.ts";
import { analyzeSegment, wrapLogicalLines } from "../../src/features/copy/wrap.ts";

const host = await loadHost();
const utils = host.utils;

test("analyzeSegment: English prose pair joins with the dropped space", () => {
  const segment = "hello world out there";
  const rows = utils.wrapTextWithAnsi(segment, 11);
  assert.deepEqual(rows.map((r) => r.trimEnd()), ["hello world", "out there"]);
  const analysis = analyzeSegment(segment, rows, utils);
  assert.ok(analysis);
  assert.deepEqual(analysis.joins, [" ", null]);
});

test("analyzeSegment: CJK break joins with empty string", () => {
  const segment = "今天是个非常好的日子用于测试自动换行";
  const rows = utils.wrapTextWithAnsi(segment, 10);
  assert.ok(rows.length > 1, `expected wrap, got ${JSON.stringify(rows)}`);
  const analysis = analyzeSegment(segment, rows, utils);
  assert.ok(analysis);
  assert.equal(analysis.joins[0], "");
});

test("analyzeSegment: long-token break joins with empty string", () => {
  const segment = "aaaaaaaaaabbbbbbbbbbcccccccccc";
  const rows = utils.wrapTextWithAnsi(segment, 10);
  assert.ok(rows.length > 1);
  const analysis = analyzeSegment(segment, rows, utils);
  assert.ok(analysis);
  assert.deepEqual(analysis.joins, ["", "", null]);
});

test("analyzeSegment: multiple dropped spaces are preserved", () => {
  const segment = "alpha  beta";
  const rows = utils.wrapTextWithAnsi(segment, 5);
  assert.deepEqual(rows.map((r) => r.trimEnd()), ["alpha", "beta"]);
  const analysis = analyzeSegment(segment, rows, utils);
  assert.ok(analysis);
  assert.equal(analysis.joins[0], "  ");
});

test("analyzeSegment: single row has no joins", () => {
  const analysis = analyzeSegment("short", utils.wrapTextWithAnsi("short", 40), utils);
  assert.ok(analysis);
  assert.deepEqual(analysis.joins, [null]);
});

test("analyzeSegment: returns null when rows are not slices of the segment", () => {
  assert.equal(analyzeSegment("hello world", ["goodbye", "world"], utils), null);
});

test("wrapLogicalLines: hard newline breaks pairs", () => {
  const analysis = wrapLogicalLines(["line one", "line two"], 40, utils);
  assert.ok(analysis);
  assert.deepEqual(analysis.rows, ["line one", "line two"]);
  assert.deepEqual(analysis.joins, [null, null]);
});

test("wrapLogicalLines: pairs only inside one logical line", () => {
  const analysis = wrapLogicalLines(["first line that wraps at twelve", "second line that wraps here"], 12, utils);
  assert.ok(analysis);
  assert.equal(analysis.rows[0], "first line");
  assert.equal(analysis.joins[0], " ", "wrap pair inside the first line");
  const lastOfFirstLine = analysis.rows.indexOf("at twelve");
  assert.ok(lastOfFirstLine > 0);
  assert.equal(analysis.joins[lastOfFirstLine], null, "no pair across logical lines");
  assert.equal(analysis.rows[lastOfFirstLine + 1], "second line", "next logical line starts a fresh row");
});

test("wrapLogicalLines: multi-line string with \\n inside one logical line", () => {
  const analysis = wrapLogicalLines(["aaa\nbbbb"], 3, utils);
  assert.ok(analysis);
  // pi-tui wraps the second hard line ("bbbb" does not fit) as "bbb"+"b"
  assert.deepEqual(analysis.rows.map((r) => r.trimEnd()), ["aaa", "bbb", "b"]);
  assert.deepEqual(analysis.joins, [null, "", null], "no join across the hard newline, empty joiner within the long token");
});

test("wrapLogicalLines: empty logical lines produce empty rows without joins", () => {
  const analysis = wrapLogicalLines(["", "x"], 10, utils);
  assert.ok(analysis);
  assert.deepEqual(analysis.rows, ["", "x"]);
  assert.deepEqual(analysis.joins, [null, null]);
});

test("wrapLogicalLines: preWrapped rows are used when lengths match", () => {
  const logical = ["hello world out there"];
  const joint = utils.wrapTextWithAnsi(logical[0], 11);
  const analysis = wrapLogicalLines(logical, 11, utils, joint);
  assert.ok(analysis);
  assert.deepEqual(analysis.rows, joint);
  assert.deepEqual(analysis.joins, [" ", null]);
});
