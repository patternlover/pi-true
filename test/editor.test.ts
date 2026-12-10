// Integration against the installed pi-tui / pi-coding-agent: what a new pi release breaks first.
import assert from "node:assert/strict";
import { test } from "node:test";
import { KeybindingsManager, stripTerminalSequences, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";
import { probeEditor, TrueEditEditor } from "../src/editor.ts";

const K = {
	left: "\x1b[D",
	right: "\x1b[C",
	shiftLeft: "\x1b[1;2D",
	shiftRight: "\x1b[1;2C",
	shiftEnd: "\x1b[1;2F",
	shiftAltLeft: "\x1b[1;4D",
	backspace: "\x7f",
	ctrlZ: "\x1a",
	ctrlShiftZ: "\x1b[122;6u",
	ctrlShiftA: "\x1b[97;6u",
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
	const ed = new TrueEditEditor(tui as any, theme as any, kb as any, (t) => {
		copied.push(t);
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

test("ctrl+z undoes, ctrl+shift+z redoes, ctrl+- still undoes", () => {
	const { ed } = make("abc def");
	ed.handleInput(K.shiftAltLeft);
	ed.handleInput(K.ctrlX);
	assert.equal(ed.getText(), "abc ");
	ed.handleInput(K.ctrlZ);
	assert.equal(ed.getText(), "abc def");
	ed.handleInput(K.ctrlShiftZ);
	assert.equal(ed.getText(), "abc ");
	ed.handleInput(K.ctrlMinus);
	assert.equal(ed.getText(), "abc def");
});

test("a new edit clears redo", () => {
	const { ed } = make("abc");
	ed.handleInput(K.ctrlZ);
	const after = ed.getText();
	type(ed, "x");
	ed.handleInput(K.ctrlShiftZ);
	assert.equal(ed.getText(), `${after}x`);
});

test("select all across lines, arrows collapse, escape clears", () => {
	const { ed } = make("one\ntwo");
	ed.handleInput(K.ctrlShiftA);
	assert.equal(ed.selectedText(), "one\ntwo");
	ed.handleInput(K.left);
	assert.equal(ed.selectedText(), "");
	assert.deepEqual(ed.getCursor(), { line: 0, col: 0 });
	ed.handleInput(K.ctrlShiftA);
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

test("double click selects a word", () => {
	const { ed } = make("hello world");
	ed.handleMouse({ type: "click", button: "left", x: 8, y: 1, width: 40, height: 3, clickCount: 2 });
	assert.equal(ed.selectedText(), "world");
});

test("render paints the selection and keeps row text and width", () => {
	const { ed } = make("hello world\nsecond");
	const plain = ed.render(40).map((l) => stripTerminalSequences(l));
	ed.handleInput("\x1b[1;2A"); // shift+up from end of line 2
	const lines = ed.render(40);
	assert.ok(lines[1]!.includes("\x1b[48;2;47;95;143m"));
	assert.deepEqual(lines.map((l) => stripTerminalSequences(l)), plain);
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
