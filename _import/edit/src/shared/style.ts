// Colors taken from the active pi theme, so the input box matches the rest of pi.

import { sgrToHex } from "./cursor.ts";

export interface Style {
	/** Background for selected text. */
	selectionOn: string;
	/** Cursor cell: background + foreground. */
	cursorOn: string;
	/** Closes either of the above. */
	off: string;
	/** Accent as #rrggbb for the terminal cursor (OSC 12), when the theme gives one. */
	cursorHex?: string;
}

interface ThemeLike {
	getBgAnsi(token: string): string;
	getFgAnsi(token: string): string;
}

/** Turn a foreground SGR (38;2;r;g;b / 38;5;n / 3x / 9x) into the matching background SGR. */
export function fgToBg(fg: string): string | undefined {
	const m = /\x1b\[([0-9;]+)m/.exec(fg);
	if (!m) return undefined;
	const p = m[1]!;
	if (p.startsWith("38;")) return `\x1b[48;${p.slice(3)}m`;
	const n = Number(p);
	if (n >= 30 && n <= 37) return `\x1b[${n + 10}m`;
	if (n >= 90 && n <= 97) return `\x1b[${n + 10}m`;
	return undefined;
}

export const FALLBACK_STYLE: Style = {
	selectionOn: "\x1b[48;5;24m",
	cursorOn: "\x1b[45m\x1b[30m",
	off: "\x1b[49m\x1b[39m",
};

/** Selection = pi's `selectedBg`; cursor = pi's `accent` as a block with dark text. */
export function styleFromTheme(theme: ThemeLike | undefined): Style {
	try {
		if (!theme) return FALLBACK_STYLE;
		const selectionOn = theme.getBgAnsi("selectedBg") || FALLBACK_STYLE.selectionOn;
		const accent = theme.getFgAnsi("accent");
		const accentBg = fgToBg(accent);
		return {
			selectionOn,
			cursorOn: accentBg ? `${accentBg}\x1b[30m` : FALLBACK_STYLE.cursorOn,
			off: FALLBACK_STYLE.off,
			cursorHex: sgrToHex(accent),
		};
	} catch {
		return FALLBACK_STYLE;
	}
}
