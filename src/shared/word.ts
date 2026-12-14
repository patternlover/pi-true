// Double-click word rule, the same one pi's fullscreen transcript uses (pi-tui 1.9.0,
// tui-alt-screen.js getWordSelection): Intl word segments, joined across iTerm2's default
// "characters considered part of a word". Shared so the input box and the transcript agree.

export const WORD_JOINERS = new Set(["/", "-", "+", "\\", "~", "_", "."]);

const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

/** String-index range of the word under `index`, or undefined when `index` is past the text. */
export function wordRangeAt(line: string, index: number): { start: number; end: number } | undefined {
	const segments = [...segmenter.segment(line)].map((s) => {
		const joiner = WORD_JOINERS.has(s.segment);
		return { start: s.index, end: s.index + s.segment.length, selectable: s.isWordLike === true || joiner, joiner };
	});
	const at = segments.findIndex((s) => index >= s.start && index < s.end);
	if (at < 0) return undefined;
	const canJoin = (l: (typeof segments)[number], r: (typeof segments)[number]) =>
		l.selectable && r.selectable && (l.joiner || r.joiner);
	let start = segments[at]!.start;
	let end = segments[at]!.end;
	for (let i = at; i > 0 && canJoin(segments[i - 1]!, segments[i]!); i--) start = segments[i - 1]!.start;
	for (let i = at; i < segments.length - 1 && canJoin(segments[i]!, segments[i + 1]!); i++) end = segments[i + 1]!.end;
	return { start, end };
}
