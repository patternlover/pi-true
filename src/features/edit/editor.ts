// Pi's input box with a real selection, cut/copy, undo and redo, painted in the theme's colors.
//
// Hooks only what Editor already exposes at runtime (state, undoStack, pushUndoSnapshot,
// buildVisualLineMap, moveCursor, ...). They are TypeScript-private in pi-tui, so they are
// reached through `any`; `probeEditor` checks them once and the feature stays off if any
// is missing.

import { CustomEditor } from "@earendil-works/pi-coding-agent";
import { decodePrintableKey, matchesKey, sliceByColumn, visibleWidth } from "@earendil-works/pi-tui";
import { missingMembers } from "../../host.ts";
import { FALLBACK_STYLE, type Style } from "../../shared/style.ts";
import { wordRangeAt } from "../../shared/word.ts";
import {
	clampPos,
	comparePos,
	deleteRange,
	orderedRange,
	type Pos,
	type Range,
	snapToAtomic,
	textInRange,
} from "./text.ts";

const PASTE_MARKER = /\[paste #\d+( (\+\d+ lines|\d+ chars))?\]/g;
// pi-tui markers around the drawn cursor cell (tui.js FAKE_CURSOR_START / _END).
const FAKE_START = "\x1b_pi:fc\x07";
const FAKE_END = "\x1b_pi:/fc\x07";

// option (alt) is the modifier, as cmd would be in a Mac app. On macOS option+letter types a
// symbol, so the terminal has to send alt: see README (Ghostty keybinds). ctrl+x / ctrl+c are
// kept as aliases: they act only on a selection, otherwise pi's default runs.
export const KEYS = {
	undo: ["alt+z"],
	redo: ["alt+shift+z"],
	cut: ["alt+x", "ctrl+x"],
	copy: ["alt+c", "ctrl+c"],
	selectAll: ["alt+a"],
	// option+v pastes like cmd+v in a Mac app, through pi's own paste action
	// (app.clipboard.pasteImage: text, images, files), replacing a selection.
	paste: ["alt+v"],
	clearSelection: ["escape"],
};

/** Same window as pi-tui's transcript (tui-alt-screen.js DOUBLE_CLICK_INTERVAL_MS). */
export const MULTI_CLICK_MS = 500;

// Legacy encodings pi's key parser does not name (ESC + uppercase = alt+shift+letter).
const RAW = { redo: ["\x1bZ"] };

// shift+<key> extends the selection with the move <key> would make. Word and paragraph moves
// use option (alt) as on macOS: ctrl+arrows belong to macOS (Spaces) and never reach pi.
const EXTEND: Array<[string[], string]> = [
	[["shift+left"], "left"],
	[["shift+right"], "right"],
	[["shift+up"], "up"],
	[["shift+down"], "down"],
	[["shift+home", "shift+super+left"], "home"],
	[["shift+end", "shift+super+right"], "end"],
	[["shift+alt+left"], "wordLeft"],
	[["shift+alt+right"], "wordRight"],
	[["shift+alt+up"], "paraStart"],
	[["shift+alt+down"], "paraEnd"],
	[["shift+super+up"], "docStart"],
	[["shift+super+down"], "docEnd"],
];

// Methods live on the prototype (the feature probe can check them before any
// editor exists); fields exist only on an instance, so the editor checks them
// when pi builds one.
const REQUIRED_METHODS = [
	"pushUndoSnapshot",
	"undo",
	"submitValue",
	"buildVisualLineMap",
	"moveCursor",
	"moveToLineStart",
	"moveToLineEnd",
	"moveWordBackwards",
	"moveWordForwards",
	"setCursorCol",
	"expandPasteMarkers",
	"handleMouse",
	"exitHistoryBrowsing",
	"cancelAutocomplete",
	"insertTextAtCursor",
];

const REQUIRED_FIELDS = [
	"state",
	"undoStack",
	"renderedVisibleLineCount",
	"scrollOffset",
	"lastWidth",
	"paddingX",
];

const REQUIRED = [...REQUIRED_FIELDS, ...REQUIRED_METHODS];

/** Names of Editor internals this file needs that the installed pi does not have. */
export function probeEditor(instance: unknown): string[] {
	return missingMembers(instance, REQUIRED);
}

/** The feature probe: the prototype side, checkable before pi builds an editor. */
export function probeEditorClass(proto: object): string[] {
	return missingMembers(proto, REQUIRED_METHODS).map((name) => `Editor.prototype.${name}`);
}

/** What the editor needs from the extension host. */
export interface EditorHost {
	copy(text: string): Promise<void> | void;
	style(): Style;
	/** Terminal bar cursor; absent = keep pi's drawn cursor (painted in the accent). */
	cursor?: { attach(tui: any): boolean; color(hex: string | undefined): void };
}

const any = (x: unknown) => x as any;
const matchesAny = (data: string, keys: string[]) => keys.some((k) => matchesKey(data, k as any));

// pi-tui's types mark the Editor members this feature overrides (undo,
// submitValue, pushUndoSnapshot) private, which a subclass cannot override in
// TypeScript even though the members exist at runtime. Extending through an
// `any` constructor keeps the class honest about that: every member it declares
// is checked, the private base members are reached the way the rest of this
// file reaches them.
const BaseEditor = CustomEditor as unknown as new (tui: any, theme: any, keybindings: any, options?: any) => any;
const graphemes = new Intl.Segmenter();

type VisualLine = { logicalLine: number; startCol: number; length: number };
type Span = { c0: number; c1: number; on: string };

export class TrueEditEditor extends BaseEditor {
	anchor: Pos | null = null;
	private redoStack: unknown[] = [];
	private dragging = false;
	/**
	 * Granularity of the current press, as in a Mac text field: a double press selects a word and
	 * dragging extends by whole words, a triple press does the same by lines.
	 */
	private granularity: "char" | "word" | "line" = "char";
	private initialRange: Range | undefined;
	private lastPress: { time: number; x: number; y: number; count: number } | undefined;
	private host: EditorHost;

	constructor(tui: any, theme: any, keybindings: any, host: EditorHost) {
		super(tui, theme, keybindings);
		this.host = host;
		this.bar = host.cursor?.attach(tui) === true;
	}

	/** True when the terminal draws the cursor as a bar; false = pi's drawn block, recolored. */
	private bar = false;

	// ---- selection state -------------------------------------------------

	private get s(): { lines: string[]; cursorLine: number; cursorCol: number } {
		return any(this).state;
	}

	cursor(): Pos {
		return { line: this.s.cursorLine, col: this.s.cursorCol };
	}

	selection(): Range | undefined {
		if (!this.anchor) return undefined;
		this.anchor = clampPos(this.s.lines, this.anchor);
		return orderedRange(this.anchor, this.cursor());
	}

	selectedText(): string {
		const r = this.selection();
		return r ? any(this).expandPasteMarkers(textInRange(this.s.lines, r)) : "";
	}

	private setCursor(pos: Pos): void {
		const p = clampPos(this.s.lines, pos);
		this.s.cursorLine = p.line;
		any(this).setCursorCol(p.col);
		any(this).preferredVisualCol = null;
	}

	select(anchor: Pos, cursor: Pos): void {
		this.anchor = clampPos(this.s.lines, anchor);
		this.setCursor(cursor);
		this.tui.requestRender();
	}

	clearSelection(): void {
		if (this.anchor) this.tui.requestRender();
		this.anchor = null;
	}

	private changed(): void {
		any(this).lastAction = null;
		this.onChange?.(this.getText());
		this.tui.requestRender();
	}

	/** Remove the selection as one undo step. Returns the removed text, or "" if none. */
	deleteSelection(): string {
		const r0 = this.selection();
		if (!r0) return "";
		const r = snapToAtomic(this.s.lines, r0, PASTE_MARKER);
		const text = any(this).expandPasteMarkers(textInRange(this.s.lines, r));
		any(this).cancelAutocomplete();
		any(this).exitHistoryBrowsing();
		any(this).pushUndoSnapshot();
		this.s.lines = deleteRange(this.s.lines, r);
		this.anchor = null;
		this.setCursor(r.start);
		this.changed();
		return text;
	}

	// ---- undo / redo -----------------------------------------------------

	private snapshot() {
		const e = any(this);
		return structuredClone({ state: e.state, pastes: e.pastes, pasteCounter: e.pasteCounter });
	}

	pushUndoSnapshot(): void {
		super.pushUndoSnapshot();
		this.redoStack = [];
	}

	undo(): void {
		const e = any(this);
		if (e.undoStack.length === 0) return;
		this.redoStack.push(this.snapshot());
		this.anchor = null;
		super.undo();
	}

	redo(): void {
		const snap = this.redoStack.pop() as any;
		if (!snap) return;
		const e = any(this);
		e.exitHistoryBrowsing();
		e.undoStack.push({ state: e.state, pastes: e.pastes, pasteCounter: e.pasteCounter });
		Object.assign(e.state, snap.state);
		e.pastes = snap.pastes;
		e.pasteCounter = snap.pasteCounter;
		e.preferredVisualCol = null;
		this.anchor = null;
		this.changed();
	}

	submitValue(): void {
		this.anchor = null;
		this.redoStack = [];
		super.submitValue();
	}

	setText(text: string): void {
		this.anchor = null;
		super.setText(text);
	}

	/**
	 * pi's clipboard paste (ctrl+v, option+v here, a dropped file path) inserts through this
	 * method, not through handleInput: a selection is replaced, as by typing or a bracketed paste.
	 */
	insertTextAtCursor(text: string): void {
		if (!this.selection()) return super.insertTextAtCursor(text);
		// One undo step for "replace the selection with the paste", not two.
		// pi-tui's UndoStack: push/pop and a length getter.
		const stack = any(this).undoStack as { length: number; pop(): unknown };
		const before = stack.length;
		this.deleteSelection();
		super.insertTextAtCursor(text);
		while (stack.length > before + 1) stack.pop();
	}

	/** option+v: pi's own paste action; a pi without it gets the key it binds to that action. */
	private paste(): void {
		const onPaste = any(this).onPasteImage as (() => void) | undefined;
		if (typeof onPaste === "function") return onPaste();
		const key = this.keybindings.getKeys?.("app.clipboard.pasteImage" as any)?.[0];
		if (key === "ctrl+v") super.handleInput("\x16");
	}

	// ---- keyboard --------------------------------------------------------

	private move(kind: string): void {
		const e = any(this);
		switch (kind) {
			case "left":
				return e.moveCursor(0, -1);
			case "right":
				return e.moveCursor(0, 1);
			case "up":
				return e.moveCursor(-1, 0);
			case "down":
				return e.moveCursor(1, 0);
			case "home":
				return e.moveToLineStart();
			case "end":
				return e.moveToLineEnd();
			case "wordLeft":
				return e.moveWordBackwards();
			case "wordRight":
				return e.moveWordForwards();
			case "paraStart": {
				// macOS: to the start of this line; already there, to the start of the previous one.
				const c = this.cursor();
				return this.setCursor(c.col > 0 ? { line: c.line, col: 0 } : { line: c.line - 1, col: 0 });
			}
			case "paraEnd": {
				const c = this.cursor();
				const len = (this.s.lines[c.line] ?? "").length;
				if (c.col < len) return this.setCursor({ line: c.line, col: len });
				const next = Math.min(c.line + 1, this.s.lines.length - 1);
				return this.setCursor({ line: next, col: (this.s.lines[next] ?? "").length });
			}
			case "docStart":
				return this.setCursor({ line: 0, col: 0 });
			case "docEnd": {
				const last = this.s.lines.length - 1;
				return this.setCursor({ line: last, col: (this.s.lines[last] ?? "").length });
			}
		}
	}

	private isEdit(data: string): boolean {
		const kb = this.keybindings;
		if (data.includes("\x1b[200~")) return true;
		if (decodePrintableKey(data) !== undefined) return true;
		if (data.length > 0 && !data.startsWith("\x1b") && data.charCodeAt(0) >= 32) return true;
		return ["tui.input.newLine", "tui.editor.yank", "tui.input.tab"].some((id) => kb.matches(data, id as any));
	}

	private isDelete(data: string): boolean {
		const kb = this.keybindings;
		return [
			"tui.editor.deleteCharBackward",
			"tui.editor.deleteCharForward",
			"tui.editor.deleteWordBackward",
			"tui.editor.deleteWordForward",
			"tui.editor.deleteToLineStart",
			"tui.editor.deleteToLineEnd",
		].some((id) => kb.matches(data, id as any));
	}

	handleInput(data: string): void {
		// Keys the selection owns. Everything else falls through to pi unchanged.
		if (matchesAny(data, KEYS.undo)) return this.undo();
		if (matchesAny(data, KEYS.redo) || RAW.redo.includes(data)) return this.redo();
		if (matchesAny(data, KEYS.paste)) return this.paste();
		if (matchesAny(data, KEYS.selectAll)) {
			const last = this.s.lines.length - 1;
			return this.select({ line: 0, col: 0 }, { line: last, col: (this.s.lines[last] ?? "").length });
		}
		for (const [keys, kind] of EXTEND) {
			if (matchesAny(data, keys)) {
				if (!this.anchor) this.anchor = this.cursor();
				this.move(kind);
				if (this.anchor && orderedRange(this.anchor, this.cursor()) === undefined) this.anchor = null;
				this.tui.requestRender();
				return;
			}
		}

		const range = this.selection();
		if (!range) {
			this.anchor = null;
			return super.handleInput(data);
		}

		if (matchesAny(data, KEYS.copy)) {
			void this.host.copy(this.selectedText());
			return;
		}
		if (matchesAny(data, KEYS.cut)) {
			const text = this.deleteSelection();
			if (text) void this.host.copy(text);
			return;
		}
		if (matchesAny(data, KEYS.clearSelection)) return this.clearSelection();
		if (this.isDelete(data)) {
			this.deleteSelection();
			return;
		}
		if (matchesKey(data, "left") || matchesKey(data, "up")) {
			this.anchor = null;
			this.setCursor(range.start);
			if (matchesKey(data, "up")) any(this).moveCursor(-1, 0);
			this.tui.requestRender();
			return;
		}
		if (matchesKey(data, "right") || matchesKey(data, "down")) {
			this.anchor = null;
			this.setCursor(range.end);
			if (matchesKey(data, "down")) any(this).moveCursor(1, 0);
			this.tui.requestRender();
			return;
		}
		if (this.isEdit(data)) {
			// Typing, pasting or a newline replaces the selection, like any text field.
			this.deleteSelection();
			return super.handleInput(data);
		}
		this.anchor = null;
		super.handleInput(data);
	}

	// ---- mouse -----------------------------------------------------------

	private padding(width: number): number {
		return Math.min(any(this).paddingX, Math.max(0, Math.floor((width - 1) / 2)));
	}

	private visualLines(): VisualLine[] {
		const e = any(this);
		return e.buildVisualLineMap(e.lastWidth);
	}

	/**
	 * Logical position under a mouse cell; y is 1-based like handleMouse.
	 * "boundary" snaps to the nearest gap between characters (cursor placement, drag);
	 * "cell" returns the character the pointer is on (double click), so clicking the right
	 * half of a word's last letter still picks that word.
	 */
	posAt(x: number, y: number, width: number, mode: "boundary" | "cell" = "boundary"): Pos {
		const e = any(this);
		const visual = this.visualLines();
		const rows = e.renderedVisibleLineCount as number;
		let index = e.scrollOffset + Math.max(0, Math.min(y - 1, rows - 1));
		if (y < 1) index = e.scrollOffset - 1;
		if (y > rows) index = e.scrollOffset + rows;
		if (index < 0) return { line: 0, col: 0 };
		if (index >= visual.length) {
			const last = this.s.lines.length - 1;
			return { line: last, col: (this.s.lines[last] ?? "").length };
		}
		const vl = visual[index]!;
		const line = this.s.lines[vl.logicalLine] ?? "";
		const chunk = line.slice(vl.startCol, vl.startCol + vl.length);
		const target = Math.max(0, x - this.padding(width));
		let col = 0;
		let at = chunk.length;
		for (const { segment, index: i } of graphemes.segment(chunk)) {
			const next = col + visibleWidth(segment);
			if (target < next) {
				const rightHalf = target - col >= (next - col) / 2;
				at = i + (mode === "boundary" && rightHalf ? segment.length : 0);
				break;
			}
			col = next;
		}
		const lastOfLine = index === visual.length - 1 || visual[index + 1]?.logicalLine !== vl.logicalLine;
		if (mode === "boundary" && !lastOfLine && at >= chunk.length && chunk.length > 0) at = chunk.length - 1;
		return { line: vl.logicalLine, col: vl.startCol + at };
	}

	handleMouse(event: any): any {
		const e = any(this);
		const rows = e.renderedVisibleLineCount as number;
		const inText = event.y >= 1 && event.y <= rows;

		if (event.type === "press" && event.button === "left" && inText) {
			const pos = this.posAt(event.x, event.y, event.width);
			e.exitHistoryBrowsing();
			e.cancelAutocomplete();
			this.dragging = true;
			const count = event.shift ? 1 : this.pressCount(event);
			const range = count === 2 ? this.wordRangeAt(event) : count === 3 ? this.lineRangeAt(event) : undefined;
			if (range) {
				this.granularity = count === 2 ? "word" : "line";
				this.initialRange = range;
				this.anchor = range.start;
				this.setCursor(range.end);
			} else {
				this.granularity = "char";
				this.initialRange = undefined;
				this.anchor = event.shift ? (this.anchor ?? this.cursor()) : pos;
				this.setCursor(pos);
			}
			return { handled: true, focus: true, capture: true, render: true };
		}
		if (this.dragging && event.type === "drag") {
			// A drag ends the multi-click sequence: the next press starts at one click.
			if (this.lastPress && (this.lastPress.x !== event.x || this.lastPress.y !== event.y)) {
				this.lastPress = undefined;
			}
			this.extendTo(event);
			return { handled: true, render: true };
		}
		if (this.dragging && event.type === "release") {
			this.dragging = false;
			this.granularity = "char";
			this.initialRange = undefined;
			const text = this.selectedText();
			if (!text) this.anchor = null;
			else void this.host.copy(text);
			return { handled: true, render: true };
		}
		if (event.type === "click" && event.button === "left" && inText) {
			if (event.clickCount === 2) {
				const cell = this.posAt(event.x, event.y, event.width, "cell");
				const w = wordRangeAt(this.s.lines[cell.line] ?? "", cell.col);
				if (w) this.select({ line: cell.line, col: w.start }, { line: cell.line, col: w.end });
			} else if (event.clickCount === 3) {
				const pos = this.posAt(event.x, event.y, event.width);
				this.select({ line: pos.line, col: 0 }, { line: pos.line, col: (this.s.lines[pos.line] ?? "").length });
			} else {
				return { handled: true, focus: true };
			}
			const text = this.selectedText();
			if (text) void this.host.copy(text);
			return { handled: true, focus: true, render: true };
		}
		return super.handleMouse(event);
	}

	/** 1, 2 or 3 for a single, double or triple press on the same cell within MULTI_CLICK_MS. */
	private pressCount(event: any): number {
		const now = Date.now();
		const last = this.lastPress;
		const count =
			last && now - last.time <= MULTI_CLICK_MS && last.x === event.x && last.y === event.y
				? (last.count % 3) + 1
				: 1;
		this.lastPress = { time: now, x: event.x, y: event.y, count };
		return count;
	}

	/** The word under the pointer (pi's double-click rule), undefined on whitespace. */
	private wordRangeAt(event: any): Range | undefined {
		const cell = this.posAt(event.x, event.y, event.width, "cell");
		const w = wordRangeAt(this.s.lines[cell.line] ?? "", cell.col);
		return w ? { start: { line: cell.line, col: w.start }, end: { line: cell.line, col: w.end } } : undefined;
	}

	private lineRangeAt(event: any): Range {
		const pos = this.posAt(event.x, event.y, event.width);
		return { start: { line: pos.line, col: 0 }, end: { line: pos.line, col: (this.s.lines[pos.line] ?? "").length } };
	}

	/**
	 * Move the selection's free end to the pointer. After a double or triple press the selection
	 * grows by whole words or lines and always keeps the first one, whichever way the drag goes.
	 */
	private extendTo(event: any): void {
		const initial = this.initialRange;
		if (this.granularity === "char" || !initial) {
			this.setCursor(this.posAt(event.x, event.y, event.width));
			return;
		}
		const pos = this.posAt(event.x, event.y, event.width);
		const target =
			this.granularity === "line" ? this.lineRangeAt(event) : (this.wordRangeAt(event) ?? { start: pos, end: pos });
		const before = comparePos(target.start, initial.start) < 0;
		if (before) {
			this.anchor = initial.end;
			this.setCursor(target.start);
		} else {
			this.anchor = initial.start;
			this.setCursor(comparePos(target.end, initial.end) < 0 ? initial.end : target.end);
		}
	}

	// ---- render ----------------------------------------------------------

	private style(): Style {
		try {
			return this.host.style();
		} catch {
			return FALLBACK_STYLE;
		}
	}

	render(width: number): string[] {
		const out = super.render(width);
		if (this.bar) this.host.cursor?.color(this.style().cursorHex);
		// The terminal draws the cursor (bar, or the user's showHardwareCursor): only the selection is ours.
		if (this.hardwareCursor() && !this.selection()) return out;
		try {
			return this.paint(out, width);
		} catch {
			return out;
		}
	}

	private hardwareCursor(): boolean {
		return this.bar || any(this.tui).getShowHardwareCursor?.() === true;
	}

	/**
	 * The cell the cursor marks while a selection is active: the last selected character when
	 * selecting forward, the first when selecting backward. A line break counts as one cell.
	 */
	private focusCell(range: Range): Range {
		const c = this.cursor();
		const forward = comparePos(c, range.end) === 0;
		const lines = this.s.lines;
		if (forward) {
			if (c.col === 0) return { start: { line: c.line - 1, col: (lines[c.line - 1] ?? "").length }, end: c };
			const before = [...graphemes.segment((lines[c.line] ?? "").slice(0, c.col))].pop();
			return { start: { line: c.line, col: c.col - (before?.segment.length ?? 1) }, end: c };
		}
		const line = lines[c.line] ?? "";
		if (c.col >= line.length) return { start: c, end: { line: c.line + 1, col: 0 } };
		const next = [...graphemes.segment(line.slice(c.col))][0];
		return { start: c, end: { line: c.line, col: c.col + (next?.segment.length ?? 1) } };
	}

	/** Columns a logical range covers on one visual row, or undefined if none. */
	private spanOnRow(range: Range, vl: VisualLine, lastOfLine: boolean, pad: number): [number, number] | undefined {
		const vlEnd = vl.startCol + vl.length;
		const L = vl.logicalLine;
		if (range.end.line < L || range.start.line > L) return undefined;
		const s = range.start.line < L || range.start.col <= vl.startCol ? vl.startCol : range.start.col;
		const e = range.end.line > L || range.end.col >= vlEnd ? vlEnd : range.end.col;
		// A selected line break is one painted cell after the line's last character.
		const newline = lastOfLine && range.end.line > L ? 1 : 0;
		if (e <= s && !newline) return undefined;
		if (s > vlEnd) return undefined;
		const line = this.s.lines[L] ?? "";
		const c0 = pad + visibleWidth(line.slice(vl.startCol, s));
		const c1 = pad + visibleWidth(line.slice(vl.startCol, Math.max(s, e))) + newline;
		return c1 > c0 ? [c0, c1] : undefined;
	}

	private paint(out: string[], width: number): string[] {
		const style = this.style();
		const range = this.selection();
		const e = any(this);
		const rows = e.renderedVisibleLineCount as number;

		if (!range) {
			// No selection: pi's white reverse-video block becomes a block in the theme accent.
			for (let r = 1; r <= rows; r++) {
				const row = out[r];
				if (row?.includes(FAKE_START)) {
					out[r] = row.replace(FAKE_START, style.cursorOn).replace(FAKE_END, style.off);
				}
			}
			return out;
		}

		// Selection: drop pi's cursor block and paint the range. With a hardware cursor the terminal
		// draws the bar at the selection's edge; otherwise the focus cell gets the cursor color.
		const hardware = this.hardwareCursor();
		const focus = hardware ? undefined : this.focusCell(range);
		const rest: Range = !focus
			? range
			: comparePos(focus.end, range.end) === 0
				? { start: range.start, end: focus.start }
				: { start: focus.end, end: range.end };
		const visual = this.visualLines();
		const pad = this.padding(width);
		for (let r = 0; r < rows; r++) {
			const index = e.scrollOffset + r;
			const vl = visual[index];
			let row = out[r + 1];
			if (!vl || row === undefined) continue;
			row = row.replace(FAKE_START, "").replace(FAKE_END, "");
			const lastOfLine = index === visual.length - 1 || visual[index + 1]?.logicalLine !== vl.logicalLine;
			const spans: Span[] = [];
			const sel = comparePos(rest.start, rest.end) < 0 ? this.spanOnRow(rest, vl, lastOfLine, pad) : undefined;
			if (sel) spans.push({ c0: sel[0], c1: sel[1], on: style.selectionOn });
			const cur = focus ? this.spanOnRow(focus, vl, lastOfLine, pad) : undefined;
			if (cur) spans.push({ c0: cur[0], c1: cur[1], on: style.cursorOn });
			out[r + 1] = spans.length ? paintSpans(row, spans, style.off) : row;
		}
		return out;
	}
}

/** Paint non-overlapping column spans on a rendered row, keeping its text and width. */
export function paintSpans(row: string, spans: Span[], off: string): string {
	const total = visibleWidth(row);
	let out = "";
	let at = 0;
	for (const { c0, c1, on } of [...spans].sort((a, b) => a.c0 - b.c0)) {
		if (c0 < at) continue;
		out += sliceByColumn(row, at, c0 - at, true);
		// Resets inside the slice would drop our colors: re-apply them.
		const mid = sliceByColumn(row, c0, c1 - c0, true).replace(/\x1b\[0?m/g, (m) => m + on);
		out += on + mid + off;
		at = c1;
	}
	return out + sliceByColumn(row, at, Math.max(0, total - at), true);
}
