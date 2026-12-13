import type { Feature } from "../../shared/host.ts";
import { probeEditor, TrueEditEditor } from "./editor.ts";

export const editFeature: Feature = {
	name: "edit",
	start(host, ctx) {
		if (ctx.ui.getEditorComponent()) {
			host.warn("edit: another extension already replaced the editor, staying off");
			return false;
		}
		ctx.ui.setEditorComponent((tui, theme, keybindings) => {
			const editor = new TrueEditEditor(tui, theme, keybindings, host);
			const missing = probeEditor(editor);
			if (missing.length > 0) {
				host.warn(`edit: this pi is not supported (missing ${missing.join(", ")}), editor unchanged`);
				queueMicrotask(() => ctx.ui.setEditorComponent(undefined));
			}
			return editor;
		});
		return true;
	},
};
