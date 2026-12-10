import assert from "node:assert/strict";
import { test } from "node:test";
import { deleteRange, orderedRange, snapToAtomic, textInRange, wordAt } from "../src/text.ts";

const lines = ["hello world", "second line", "third"];

test("orderedRange orders anchor and cursor, empty is undefined", () => {
	assert.equal(orderedRange({ line: 0, col: 2 }, { line: 0, col: 2 }), undefined);
	assert.deepEqual(orderedRange({ line: 1, col: 3 }, { line: 0, col: 1 }), {
		start: { line: 0, col: 1 },
		end: { line: 1, col: 3 },
	});
});

test("textInRange single and multi line", () => {
	assert.equal(textInRange(lines, { start: { line: 0, col: 6 }, end: { line: 0, col: 11 } }), "world");
	assert.equal(textInRange(lines, { start: { line: 0, col: 6 }, end: { line: 2, col: 3 } }), "world\nsecond line\nthi");
});

test("deleteRange joins the edges", () => {
	assert.deepEqual(deleteRange(lines, { start: { line: 0, col: 5 }, end: { line: 2, col: 0 } }), ["hellothird"]);
	assert.deepEqual(deleteRange(lines, { start: { line: 1, col: 0 }, end: { line: 1, col: 7 } }), [
		"hello world",
		"line",
		"third",
	]);
});

test("snapToAtomic never cuts a paste marker", () => {
	const l = ["a [paste #1 +20 lines] b"];
	const r = snapToAtomic(l, { start: { line: 0, col: 5 }, end: { line: 0, col: 10 } }, /\[paste #\d+[^\]]*\]/g);
	assert.equal(textInRange(l, r), "[paste #1 +20 lines]");
});

test("wordAt", () => {
	assert.deepEqual(wordAt("foo bar_baz.qux", 6), { start: 4, end: 11 });
	assert.deepEqual(wordAt("foo bar", 3), { start: 3, end: 4 });
	assert.deepEqual(wordAt("perché sì", 2), { start: 0, end: 6 });
});
