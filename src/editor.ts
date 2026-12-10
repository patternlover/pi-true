// Pi's input box with a real selection, cut/copy, undo and redo.
//
// Hooks only what Editor already exposes at runtime (state, undoStack, pushUndoSnapshot,
// buildVisualLineMap, moveCursor, ...). They are TypeScript-private in pi-tui, so they are
// reached through `any`; `probeEditor` checks them once and the extension stays off if any
// is missing.

import { CustomEditor } from "@earendil-works/pi-coding-agent";
import { decodePrintableKey, matchesKey, sliceByColumn, visibleWidth } from "@earendil-works/pi-tui";
import {
	clampPos,
	deleteRange,
	orderedRange,
	type Pos,
	type Range,
	snapToAtomic,
	textInRange,
	wordAt,
} from "./text.ts";

const PASTE_MARKER = /\[paste #\d+( (\+\d+ lines|\d+ chars))?\]/g;

// Same blue as Ghostty's selection-background in ambient-harness.
const SEL_ON = "\x1b[48;2;47;95;143m";
const SEL_OFF = "\x1b[49m";

export const KEYS = {
	undo: ["ctrl+z"],
	redo: ["ctrl+shift+z"],
	cut: ["ctrl+x"],
	copy: ["ctrl+c"],
	selectAll: ["ctrl+shift+a"],
	clearSelection: ["escape"],
};

// shift+<key> extends the selection with the move <key> would make.
const EXTEND: Array<[string[], string]> = [
	[["shift+left"], "left"],
	[["shift+right"], "right"],
	[["shift+up"], "up"],
	[["shift+down"], "down"],
	[["shift+home", "shift+super+left", "shift+ctrl+a"], "home"],
	[["shift+end", "shift+super+right", "shift+ctrl+e"], "end"],
	[["shift+alt+left", "shift+ctrl+left"], "wordLeft"],
	[["shift+alt+right", "shift+ctrl+right"], "wordRight"],
	[["shift+super+up"], "docStart"],
	[["shift+super+down"], "docEnd"],
];

const REQUIRED = [
	"state",
	"undoStack",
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
	"renderedVisibleLineCount",
	"scrollOffset",
	"lastWidth",
	"paddingX",
];

/** Names of Editor internals this file needs that the installed pi does not have. */
export function probeEditor(instance: unknown): string[] {
	const e = instance as Record<string, unknown>;
	return REQUIRED.filter((k) => !(k in e) || e[k] === undefined);
}

const any = (x: unknown) => x as any;
const matchesAny = (data: string, keys: string[]) => keys.some((k) => matchesKey(data, k));

export type Copier = (text: string) => Promise<void> | void;

export class TrueEditEditor extends CustomEditor {
	anchor: Pos | null = null;
	private redoStack: unknown[] = [];
	private dragging = false;
	private copier: Copier;

	constructor(tui: any, theme: any, keybindings: any, copier: Copier) {
		super(tui, theme, keybindings);
		this.copier = copier;
	}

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
		if (matchesAny(data, KEYS.redo)) return this.redo();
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
			void this.copier(this.selectedText());
			return;
		}
		if (matchesAny(data, KEYS.cut)) {
			const text = this.deleteSelection();
			if (text) void this.copier(text);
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

	/** Logical position under a mouse cell, clamped to the text; y is 1-based like handleMouse. */
	posAt(x: number, y: number, width: number): Pos {
		const e = any(this);
		const visual = e.buildVisualLineMap(e.lastWidth) as Array<{ logicalLine: number; startCol: number; length: number }>;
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
		for (const { segment, index: i } of new Intl.Segmenter().segment(chunk)) {
			const next = col + visibleWidth(segment);
			if (target < next) {
				at = i + (target - col >= (next - col) / 2 ? segment.length : 0);
				break;
			}
			col = next;
		}
		const lastOfLine = index === visual.length - 1 || visual[index + 1]?.logicalLine !== vl.logicalLine;
		if (!lastOfLine && at >= chunk.length && chunk.length > 0) at = chunk.length - 1;
		return { line: vl.logicalLine, col: vl.startCol + at };
	}

	handleMouse(event: any): any {
		const e = any(this);
		const rows = e.renderedVisibleLineCount as number;
		const inText = event.y >= 1 && event.y <= rows;

		if (event.type === "press" && event.button === "left" && inText) {
			const pos = this.posAt(event.x, event.y, event.width);
			const anchor = event.shift ? (this.anchor ?? this.cursor()) : pos;
			e.exitHistoryBrowsing();
			e.cancelAutocomplete();
			this.anchor = anchor;
			this.setCursor(pos);
			this.dragging = true;
			return { handled: true, focus: true, capture: true, render: true };
		}
		if (this.dragging && event.type === "drag") {
			this.setCursor(this.posAt(event.x, event.y, event.width));
			return { handled: true, render: true };
		}
		if (this.dragging && event.type === "release") {
			this.dragging = false;
			const text = this.selectedText();
			if (!text) this.anchor = null;
			else void this.copier(text);
			return { handled: true, render: true };
		}
		if (event.type === "click" && event.button === "left" && inText) {
			const pos = this.posAt(event.x, event.y, event.width);
			if (event.clickCount === 2) {
				const w = wordAt(this.s.lines[pos.line] ?? "", pos.col);
				this.select({ line: pos.line, col: w.start }, { line: pos.line, col: w.end });
			} else if (event.clickCount === 3) {
				this.select({ line: pos.line, col: 0 }, { line: pos.line, col: (this.s.lines[pos.line] ?? "").length });
			} else {
				return { handled: true, focus: true };
			}
			const text = this.selectedText();
			if (text) void this.copier(text);
			return { handled: true, focus: true, render: true };
		}
		return super.handleMouse(event);
	}

	// ---- render ----------------------------------------------------------

	render(width: number): string[] {
		const out = super.render(width);
		const range = this.selection();
		if (!range) return out;
		try {
			return this.paintSelection(out, width, range);
		} catch {
			return out;
		}
	}

	private paintSelection(out: string[], width: number, range: Range): string[] {
		const e = any(this);
		const visual = e.buildVisualLineMap(e.lastWidth) as Array<{ logicalLine: number; startCol: number; length: number }>;
		const rows = e.renderedVisibleLineCount as number;
		const pad = this.padding(width);
		for (let r = 0; r < rows; r++) {
			const index = e.scrollOffset + r;
			const vl = visual[index];
			const row = out[r + 1];
			if (!vl || row === undefined) continue;
			const line = this.s.lines[vl.logicalLine] ?? "";
			const vlEnd = vl.startCol + vl.length;
			const lastOfLine = index === visual.length - 1 || visual[index + 1]?.logicalLine !== vl.logicalLine;
			const before = (p: Pos) => p.line < vl.logicalLine || (p.line === vl.logicalLine && p.col <= vl.startCol);
			const after = (p: Pos) => p.line > vl.logicalLine || (p.line === vl.logicalLine && p.col >= vlEnd);
			if (range.end.line < vl.logicalLine || range.start.line > vl.logicalLine) continue;
			const s = before(range.start) ? vl.startCol : range.start.col;
			const en = after(range.end) ? vlEnd : range.end.col;
			// A selected line break shows as one painted cell after the line's last character.
			const newline = lastOfLine && range.end.line > vl.logicalLine ? 1 : 0;
			if (en <= s && !newline) continue;
			const c0 = pad + visibleWidth(line.slice(vl.startCol, s));
			const c1 = pad + visibleWidth(line.slice(vl.startCol, Math.max(s, en))) + newline;
			const total = visibleWidth(row);
			const left = sliceByColumn(row, 0, c0, true);
			const mid = sliceByColumn(row, c0, c1 - c0, true);
			const right = sliceByColumn(row, c1, Math.max(0, total - c1), true);
			// Resets inside the slice (fake cursor, styles) would drop the background: re-apply it.
			const midPainted = mid.replace(/\x1b\[0?m|\x1b_pi:\/fc\x07/g, (m) => m + SEL_ON);
			out[r + 1] = left + SEL_ON + midPainted + SEL_OFF + right;
		}
		return out;
	}
}
