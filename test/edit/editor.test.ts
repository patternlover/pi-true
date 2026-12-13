// Integration against the installed pi-tui / pi-coding-agent: what a new pi release breaks first.
import assert from "node:assert/strict";
import { test } from "node:test";
import { KeybindingsManager, stripTerminalSequences, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";
import { probeEditor, TrueEditEditor } from "../../src/features/edit/editor.ts";
import type { Style } from "../../src/shared/style.ts";

const STYLE: Style = { selectionOn: "<SEL>", cursorOn: "<CUR>", off: "</>" };

const K = {
	left: "\x1b[D",
	right: "\x1b[C",
	shiftLeft: "\x1b[1;2D",
	shiftRight: "\x1b[1;2C",
	shiftEnd: "\x1b[1;2F",
	shiftAltLeft: "\x1b[1;4D",
	backspace: "\x7f",
	altZ: "\x1b[122;3u",
	altShiftZ: "\x1b[122;4u",
	altA: "\x1b[97;3u",
	altX: "\x1b[120;3u",
	altC: "\x1b[99;3u",
	ctrlX: "\x18",
	ctrlC: "\x03",
	ctrlMinus: "\x1f",
	esc: "\x1b",
};

function make(text = "") {
	const copied: string[] = [];
	const tui = { terminal: { rows: 40, columns: 40 }, requestRender() {} };
	const theme = { borderColor: (s: string) => s, selectList: {} };
	const kb = new KeybindingsManager(TUI_KEYBINDINGS as any);
	const ed = new TrueEditEditor(tui as any, theme as any, kb as any, {
		copy: (t) => {
			copied.push(t);
		},
		style: () => STYLE,
	});
	for (const ch of text) ed.handleInput(ch === "\n" ? "\x1b[13;2u" : ch);
	ed.render(40);
	return { ed, copied };
}

const type = (ed: TrueEditEditor, s: string) => {
	for (const ch of s) ed.handleInput(ch);
};

test("installed pi exposes every Editor internal we use", () => {
	assert.deepEqual(probeEditor(make().ed), []);
});

test("shift+left selects, typing replaces the selection", () => {
	const { ed } = make("hello world");
	for (let i = 0; i < 5; i++) ed.handleInput(K.shiftLeft);
	assert.equal(ed.selectedText(), "world");
	type(ed, "pi");
	assert.equal(ed.getText(), "hello pi");
});

test("shift+alt+left selects a word, backspace deletes only the selection", () => {
	const { ed } = make("one two three");
	ed.handleInput(K.shiftAltLeft);
	assert.equal(ed.selectedText(), "three");
	ed.handleInput(K.backspace);
	assert.equal(ed.getText(), "one two ");
});

test("ctrl+x cuts to the clipboard, ctrl+c copies; without selection they fall through", () => {
	const { ed, copied } = make("alpha beta");
	ed.handleInput(K.shiftAltLeft);
	ed.handleInput(K.ctrlC);
	assert.deepEqual(copied, ["beta"]);
	assert.equal(ed.getText(), "alpha beta");
	ed.handleInput(K.ctrlX);
	assert.deepEqual(copied, ["beta", "beta"]);
	assert.equal(ed.getText(), "alpha ");
	ed.handleInput(K.ctrlX); // no selection: not ours
	assert.equal(ed.getText(), "alpha ");
});

test("option+z undoes, option+shift+z redoes, ctrl+- still undoes", () => {
	const { ed } = make("abc def");
	ed.handleInput(K.shiftAltLeft);
	ed.handleInput(K.ctrlX);
	assert.equal(ed.getText(), "abc ");
	ed.handleInput(K.altZ);
	assert.equal(ed.getText(), "abc def");
	ed.handleInput(K.altShiftZ);
	assert.equal(ed.getText(), "abc ");
	ed.handleInput(K.ctrlMinus);
	assert.equal(ed.getText(), "abc def");
});

test("a new edit clears redo", () => {
	const { ed } = make("abc");
	ed.handleInput(K.altZ);
	const after = ed.getText();
	type(ed, "x");
	ed.handleInput(K.altShiftZ);
	assert.equal(ed.getText(), `${after}x`);
});

test("select all across lines, arrows collapse, escape clears", () => {
	const { ed } = make("one\ntwo");
	ed.handleInput(K.altA);
	assert.equal(ed.selectedText(), "one\ntwo");
	ed.handleInput(K.left);
	assert.equal(ed.selectedText(), "");
	assert.deepEqual(ed.getCursor(), { line: 0, col: 0 });
	ed.handleInput(K.altA);
	ed.handleInput(K.esc);
	assert.equal(ed.selectedText(), "");
	assert.equal(ed.getText(), "one\ntwo");
});

test("mouse drag selects text and copies on release", () => {
	const { ed, copied } = make("hello world");
	const ev = (type: string, x: number) => ({ type, button: "left", x, y: 1, width: 40, height: 3, shift: false });
	const press = ed.handleMouse(ev("press", 0));
	assert.equal(press.capture, true);
	ed.handleMouse(ev("drag", 5));
	ed.handleMouse(ev("release", 5));
	assert.equal(ed.selectedText(), "hello");
	assert.deepEqual(copied, ["hello"]);
	type(ed, "bye");
	assert.equal(ed.getText(), "bye world");
});

const dbl = (ed: TrueEditEditor, x: number) =>
	ed.handleMouse({ type: "click", button: "left", x, y: 1, width: 40, height: 3, clickCount: 2 });

test("double click selects the whole word, like pi's transcript", () => {
	const { ed } = make("hello world");
	dbl(ed, 8);
	assert.equal(ed.selectedText(), "world");
});

test("double click on the last letter of a word still picks that word", () => {
	const { ed } = make("hello world");
	dbl(ed, 4); // the "o" of hello: right half used to snap past the word
	assert.equal(ed.selectedText(), "hello");
});

test("double click joins paths, dashes and dots, not other punctuation", () => {
	const { ed } = make("see ~/dev/pi-true-edit/src/index.ts, ok");
	dbl(ed, 12);
	assert.equal(ed.selectedText(), "~/dev/pi-true-edit/src/index.ts");
	const { ed: ed2 } = make("perché? sì");
	dbl(ed2, 2);
	assert.equal(ed2.selectedText(), "perché");
});

const mouse = (ed: TrueEditEditor, type: string, x: number, y = 1) =>
	ed.handleMouse({ type, button: "left", x, y, width: 40, height: 3, shift: false });

test("double press then drag extends by whole words, both directions", () => {
	const { ed, copied } = make("alpha beta gamma delta");
	// press, release, press again on "gamma" (x 12): the second press selects the word
	mouse(ed, "press", 12);
	mouse(ed, "release", 12);
	mouse(ed, "press", 12);
	assert.equal(ed.selectedText(), "gamma");
	// drag into the middle of "delta": the whole of delta joins
	mouse(ed, "drag", 18);
	assert.equal(ed.selectedText(), "gamma delta");
	// drag back into the middle of "alpha": gamma stays, alpha joins whole
	mouse(ed, "drag", 2);
	assert.equal(ed.selectedText(), "alpha beta gamma");
	mouse(ed, "release", 2);
	assert.equal(copied.at(-1), "alpha beta gamma");
});

test("triple press then drag extends by whole lines", () => {
	const { ed } = make("one two\nthree four\nfive");
	for (let i = 0; i < 2; i++) {
		mouse(ed, "press", 1, 1);
		mouse(ed, "release", 1, 1);
	}
	mouse(ed, "press", 1, 1);
	assert.equal(ed.selectedText(), "one two");
	mouse(ed, "drag", 2, 2);
	assert.equal(ed.selectedText(), "one two\nthree four");
	mouse(ed, "release", 2, 2);
});

test("presses on different cells, or too slow, stay single clicks", () => {
	const { ed } = make("alpha beta");
	mouse(ed, "press", 1);
	mouse(ed, "release", 1);
	mouse(ed, "press", 7);
	assert.equal(ed.selectedText(), "");
	mouse(ed, "release", 7);
});

test("option+v runs pi's paste action; a paste replaces the selection", () => {
	const { ed } = make("keep this word");
	let pasted = 0;
	(ed as any).onPasteImage = () => {
		pasted += 1;
		ed.insertTextAtCursor("text");
	};
	ed.handleInput(K.shiftAltLeft);
	assert.equal(ed.selectedText(), "word");
	ed.handleInput("\x1b[118;3u"); // option+v as Ghostty sends it (kitty alt+v)
	assert.equal(pasted, 1);
	assert.equal(ed.getText(), "keep this text");
	ed.handleInput(K.altZ);
	assert.equal(ed.getText(), "keep this word");
});

test("render paints the selection and keeps row text and width", () => {
	const { ed } = make("hello world\nsecond");
	const strip = (l: string) => stripTerminalSequences(l.replace(/<SEL>|<CUR>|<\/>/g, ""));
	const plain = ed.render(40).map(strip);
	ed.handleInput("\x1b[1;2A"); // shift+up from end of line 2
	const lines = ed.render(40);
	assert.ok(lines[1]!.includes("<SEL>"));
	assert.deepEqual(lines.map(strip), plain);
});

test("submit clears selection and undo history", () => {
	const { ed } = make("send me");
	let sent = "";
	ed.onSubmit = (t: string) => {
		sent = t;
	};
	ed.handleInput(K.shiftAltLeft);
	ed.handleInput("\r");
	assert.equal(sent, "send me");
	assert.equal(ed.selectedText(), "");
	assert.equal(ed.getText(), "");
});

test("cursor without selection is drawn in the theme cursor style, not reverse video", () => {
	const { ed } = make("abc");
	const row = ed.render(40)[1]!;
	assert.ok(row.includes("<CUR>"));
	assert.ok(!row.includes("\x1b_pi:fc\x07"));
});

test("with a selection the cursor marks the last selected letter (forward) or the first (backward)", () => {
	const { ed } = make("hello world");
	for (let i = 0; i < 3; i++) ed.handleInput(K.left); // cursor before "rld"
	ed.handleInput(K.shiftRight);
	ed.handleInput(K.shiftRight); // "rl" selected forward
	let row = ed.render(40)[1]!;
	assert.match(row, /<SEL>r<\/><CUR>l<\/>d/);
	ed.handleInput(K.esc);
	ed.handleInput(K.shiftLeft);
	ed.handleInput(K.shiftLeft); // backward from after "l": "rl", focus on "r"
	row = ed.render(40)[1]!;
	assert.match(row, /<CUR>r<\/><SEL>l<\/>/);
});

test("shift+option+up/down select to paragraph start/end, as on macOS", () => {
	const { ed } = make("first line\nsecond line");
	ed.handleInput("\x1b[1;4A"); // shift+alt+up from end of line 2
	assert.equal(ed.selectedText(), "second line");
	ed.handleInput("\x1b[1;4A"); // already at line start: previous paragraph
	assert.equal(ed.selectedText(), "first line\nsecond line");
	ed.handleInput("\x1b[1;4B"); // shift+alt+down: focus to end of line 1, anchor stays
	assert.equal(ed.selectedText(), "\nsecond line");
});

test("ctrl+shift+arrows are not ours (macOS uses ctrl+arrows)", () => {
	const { ed } = make("one two");
	ed.handleInput("\x1b[1;6D");
	assert.equal(ed.selectedText(), "");
});

test("option+x / option+c cut and copy, legacy ESC sequences too", () => {
	const { ed, copied } = make("alpha beta");
	ed.handleInput(K.shiftAltLeft);
	ed.handleInput(K.altC);
	ed.handleInput("\x1bx"); // legacy option+x
	assert.deepEqual(copied, ["beta", "beta"]);
	assert.equal(ed.getText(), "alpha ");
	ed.handleInput("\x1bz"); // legacy option+z
	assert.equal(ed.getText(), "alpha beta");
	ed.handleInput("\x1bZ"); // legacy option+shift+z
	assert.equal(ed.getText(), "alpha ");
});

test("ctrl+z is pi's again (suspend), not undo", () => {
	const { ed } = make("abc");
	ed.handleInput("\x1a");
	assert.equal(ed.getText(), "abc");
});

import { BarCursor, sgrToHex } from "../../src/shared/cursor.ts";

function makeBar(text: string) {
	const written: string[] = [];
	let hw = false;
	const tui = {
		terminal: { rows: 40, columns: 40, write: (d: string) => written.push(d) },
		requestRender() {},
		getShowHardwareCursor: () => hw,
		setShowHardwareCursor: (v: boolean) => {
			hw = v;
		},
	};
	const cursor = new BarCursor();
	const kb = new KeybindingsManager(TUI_KEYBINDINGS as any);
	const ed = new TrueEditEditor(tui as any, { borderColor: (s: string) => s, selectList: {} } as any, kb as any, {
		copy() {},
		style: () => ({ ...STYLE, cursorHex: "#a798d7" }),
		cursor,
	});
	ed.focused = true;
	for (const ch of text) ed.handleInput(ch);
	return { ed, written, cursor, hw: () => hw };
}

test("bar mode: hardware cursor on, bar shape and theme color sent once", () => {
	const { ed, written, hw } = makeBar("abc");
	ed.render(40);
	ed.render(40);
	assert.equal(hw(), true);
	assert.deepEqual(written, ["\x1b[5 q", "\x1b]12;#a798d7\x07"]);
});

test("bar mode: no drawn block, selection painted, cursor position marker kept", () => {
	const { ed } = makeBar("hello world");
	assert.ok(!ed.render(40)[1]!.includes("<CUR>"));
	for (let i = 0; i < 5; i++) ed.handleInput(K.shiftLeft);
	const row = ed.render(40)[1]!;
	assert.ok(row.includes("<SEL>\x1b_pi:c\x07world</>"), "bar sits at the selection's start (backward selection)");
	assert.ok(!row.includes("<CUR>"));
	assert.ok(row.includes("\x1b_pi:c\x07"), "CURSOR_MARKER must survive painting");
});

test("release restores shape, color and pi's setting", () => {
	const { ed, written, cursor, hw } = makeBar("x");
	ed.render(40);
	cursor.release();
	assert.equal(written.at(-1), "\x1b[0 q\x1b]112\x07");
	assert.equal(hw(), false);
});

test("sgrToHex", () => {
	assert.equal(sgrToHex("\x1b[38;2;167;152;215m"), "#a798d7");
	assert.equal(sgrToHex("\x1b[38;5;16m"), "#000000");
	assert.equal(sgrToHex("\x1b[35m"), undefined);
});
