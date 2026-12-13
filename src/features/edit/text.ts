// Pure text helpers for a selection over editor lines. No pi imports: unit-testable.

export interface Pos {
	line: number;
	col: number;
}

export interface Range {
	start: Pos;
	end: Pos;
}

export function comparePos(a: Pos, b: Pos): number {
	return a.line !== b.line ? a.line - b.line : a.col - b.col;
}

export function samePos(a: Pos, b: Pos): boolean {
	return a.line === b.line && a.col === b.col;
}

/** Ordered range between anchor and cursor, or undefined when empty. */
export function orderedRange(anchor: Pos | null, cursor: Pos): Range | undefined {
	if (!anchor || samePos(anchor, cursor)) return undefined;
	return comparePos(anchor, cursor) < 0 ? { start: anchor, end: cursor } : { start: cursor, end: anchor };
}

export function clampPos(lines: string[], pos: Pos): Pos {
	const line = Math.max(0, Math.min(pos.line, lines.length - 1));
	const col = Math.max(0, Math.min(pos.col, (lines[line] ?? "").length));
	return { line, col };
}

export function textInRange(lines: string[], range: Range): string {
	const { start, end } = range;
	if (start.line === end.line) return (lines[start.line] ?? "").slice(start.col, end.col);
	const out = [(lines[start.line] ?? "").slice(start.col)];
	for (let i = start.line + 1; i < end.line; i++) out.push(lines[i] ?? "");
	out.push((lines[end.line] ?? "").slice(0, end.col));
	return out.join("\n");
}

/** Lines with the range removed; the cursor goes to range.start. */
export function deleteRange(lines: string[], range: Range): string[] {
	const { start, end } = range;
	const head = (lines[start.line] ?? "").slice(0, start.col);
	const tail = (lines[end.line] ?? "").slice(end.col);
	return [...lines.slice(0, start.line), head + tail, ...lines.slice(end.line + 1)];
}

/** Grow a range so it never cuts through an atomic token such as a paste marker. */
export function snapToAtomic(lines: string[], range: Range, atomic: RegExp): Range {
	const snap = (pos: Pos, toStart: boolean): Pos => {
		const line = lines[pos.line] ?? "";
		const re = new RegExp(atomic.source, atomic.flags.includes("g") ? atomic.flags : `${atomic.flags}g`);
		for (const m of line.matchAll(re)) {
			const s = m.index ?? 0;
			const e = s + m[0].length;
			if (pos.col > s && pos.col < e) return { line: pos.line, col: toStart ? s : e };
		}
		return pos;
	};
	return { start: snap(range.start, true), end: snap(range.end, false) };
}
