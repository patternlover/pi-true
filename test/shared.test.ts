import assert from "node:assert/strict";
import { test } from "node:test";
import { fgToBg, styleFromTheme } from "../src/shared/style.ts";
import { wordRangeAt } from "../src/shared/word.ts";

test("fgToBg converts truecolor, 256 and basic colors", () => {
	assert.equal(fgToBg("\x1b[38;2;10;20;30m"), "\x1b[48;2;10;20;30m");
	assert.equal(fgToBg("\x1b[38;5;99m"), "\x1b[48;5;99m");
	assert.equal(fgToBg("\x1b[35m"), "\x1b[45m");
	assert.equal(fgToBg("nope"), undefined);
});

test("styleFromTheme uses selectedBg and accent", () => {
	const s = styleFromTheme({
		getBgAnsi: (t) => (t === "selectedBg" ? "\x1b[48;2;1;2;3m" : ""),
		getFgAnsi: (t) => (t === "accent" ? "\x1b[38;2;4;5;6m" : ""),
	});
	assert.equal(s.selectionOn, "\x1b[48;2;1;2;3m");
	assert.equal(s.cursorOn, "\x1b[48;2;4;5;6m\x1b[30m");
});

test("wordRangeAt follows pi's transcript rule", () => {
	assert.deepEqual(wordRangeAt("foo bar_baz.qux", 6), { start: 4, end: 15 });
	assert.deepEqual(wordRangeAt("a, b", 1), { start: 1, end: 2 });
	assert.equal(wordRangeAt("abc", 3), undefined);
});
