import { copyToClipboard, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { probeEditor, TrueEditEditor } from "./editor.ts";

export default function (pi: ExtensionAPI) {
	pi.on("session_start", (_event, ctx) => {
		if (!ctx.hasUI) return;
		if (ctx.ui.getEditorComponent()) {
			ctx.ui.notify("pi-true-edit: another extension already replaced the editor, staying off", "warning");
			return;
		}
		ctx.ui.setEditorComponent((tui, theme, keybindings) => {
			const editor = new TrueEditEditor(tui, theme, keybindings, (text) =>
				copyToClipboard(text).catch(() => ctx.ui.notify("pi-true-edit: clipboard unavailable", "warning")),
			);
			const missing = probeEditor(editor);
			if (missing.length > 0) {
				ctx.ui.notify(`pi-true-edit: this pi is not supported (missing ${missing.join(", ")}), editor unchanged`, "warning");
				queueMicrotask(() => ctx.ui.setEditorComponent(undefined));
			}
			return editor;
		});
	});
}
