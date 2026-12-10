// What every feature of this package gets from the single extension entry point.
// A feature never registers its own pi.on handlers for shared concerns (clipboard,
// theme, warnings): it asks the host, so several features stay one extension.

import { copyToClipboard, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { BarCursor } from "./cursor.ts";
import { type Style, styleFromTheme } from "./style.ts";

export interface Host {
	readonly pi: ExtensionAPI;
	copy(text: string): Promise<void>;
	style(): Style;
	warn(message: string): void;
	/** The terminal cursor as a thin bar in the theme accent; one per session, shared by features. */
	readonly cursor: BarCursor;
}

export interface Feature {
	/** Short id, used in warnings: "pi-true-edit/<name>: ...". */
	name: string;
	/** Called once per session start with UI. Return false to report the feature as off. */
	start(host: Host, ctx: ExtensionContext): boolean | void;
	/** Called on session shutdown: undo whatever start() changed outside pi's own state. */
	stop?(host: Host): void;
}

export function createHost(pi: ExtensionAPI, ctx: ExtensionContext): Host {
	const warn = (message: string) => ctx.ui.notify(`pi-true-edit: ${message}`, "warning");
	return {
		pi,
		warn,
		copy: (text) => copyToClipboard(text).catch(() => warn("clipboard unavailable")),
		style: () => styleFromTheme(ctx.ui.theme as any),
		cursor: new BarCursor(),
	};
}

/** Names in `names` that `obj` does not have at runtime. Features use it to refuse a pi they do not know. */
export function missingMembers(obj: unknown, names: string[]): string[] {
	const o = obj as Record<string, unknown>;
	return names.filter((k) => !(k in o) || o[k] === undefined);
}
