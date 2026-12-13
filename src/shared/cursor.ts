// The terminal's own cursor as a thin bar in the pi theme's accent, like a native text field.
// A drawn cursor can only fill a whole cell; a bar between two letters needs the real one.
//
// - shape: DECSCUSR `CSI 5 SP q` (blinking bar); restored with `CSI 0 SP q` (terminal default).
// - color: OSC 12 with the accent as #rrggbb; restored with OSC 112. Terminals or multiplexers
//   that do not forward OSC 12 (herdr 0.9.5 forwards the shape, not the color) keep their own
//   cursor color: the bar shape still applies.

export const BAR = "\x1b[5 q";
export const SHAPE_RESET = "\x1b[0 q";
export const COLOR_RESET = "\x1b]112\x07";

/** #rrggbb from a truecolor or 256-color foreground SGR, or undefined. */
export function sgrToHex(sgr: string): string | undefined {
	const tc = /\x1b\[38;2;(\d+);(\d+);(\d+)m/.exec(sgr);
	if (tc) return `#${tc.slice(1, 4).map((n) => Number(n).toString(16).padStart(2, "0")).join("")}`;
	const c256 = /\x1b\[38;5;(\d+)m/.exec(sgr);
	if (c256) {
		const n = Number(c256[1]);
		if (n >= 16 && n <= 231) {
			const v = [0, 95, 135, 175, 215, 255];
			const i = n - 16;
			const rgb = [v[Math.floor(i / 36)]!, v[Math.floor(i / 6) % 6]!, v[i % 6]!];
			return `#${rgb.map((x) => x.toString(16).padStart(2, "0")).join("")}`;
		}
		if (n >= 232) {
			const g = (8 + (n - 232) * 10).toString(16).padStart(2, "0");
			return `#${g}${g}${g}`;
		}
	}
	return undefined;
}

interface TuiLike {
	terminal: { write(data: string): void };
	getShowHardwareCursor?(): boolean;
	setShowHardwareCursor?(enabled: boolean): void;
}

/** Owns the hardware cursor while the extension runs; idempotent, safe to call per render. */
export class BarCursor {
	private tui: TuiLike | undefined;
	private sentColor: string | undefined;
	private hadHardware = false;

	/** Take over the cursor of `tui`. Returns false when this pi cannot show a hardware cursor. */
	attach(tui: TuiLike): boolean {
		if (!tui.setShowHardwareCursor || !tui.getShowHardwareCursor) return false;
		if (this.tui !== tui) {
			this.tui = tui;
			this.hadHardware = tui.getShowHardwareCursor();
			this.sentColor = undefined;
			tui.setShowHardwareCursor(true);
			tui.terminal.write(BAR);
		}
		return true;
	}

	/** Send the cursor color when it changed (theme switch). */
	color(hex: string | undefined): void {
		if (!this.tui || !hex || hex === this.sentColor) return;
		this.sentColor = hex;
		this.tui.terminal.write(`\x1b]12;${hex}\x07`);
	}

	/** Give the terminal its cursor back: shape, color, and pi's own setting. */
	release(): void {
		const tui = this.tui;
		if (!tui) return;
		this.tui = undefined;
		try {
			tui.terminal.write(SHAPE_RESET + (this.sentColor ? COLOR_RESET : ""));
			tui.setShowHardwareCursor?.(this.hadHardware);
		} catch {
			// terminal already gone at shutdown
		}
		this.sentColor = undefined;
	}
}
