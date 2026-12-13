/**
 * Edit feature: pi's input box with a real selection — shift+arrows or a mouse
 * drag, then cut, copy, delete, type over; undo and redo like a text field.
 *
 * The editor is installed through the documented `ctx.ui.setEditorComponent`,
 * but it reads a few Editor members the TypeScript types do not expose: the
 * feature probe checks the prototype ones before start, and the first editor pi
 * builds checks the instance fields (see editor.ts).
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Host } from "../../host.ts";
import type { Feature } from "../types.ts";
import { CustomEditor } from "@earendil-works/pi-coding-agent";
import { probeEditor, probeEditorClass, TrueEditEditor } from "./editor.ts";

type Factory = (tui: any, theme: any, keybindings: any) => any;

/** The editor we installed in this session, so stop() restores only ours. */
let installed: { ctx: ExtensionContext; factory: Factory } | undefined;

export const editFeature: Feature = {
  name: "edit",
  title: "Edit",
  description: "Real selection in the input box: shift+arrows or a drag, then cut, copy, undo, redo",
  level: 4,
  probe() {
    if (typeof CustomEditor !== "function") return ["CustomEditor"];
    return probeEditorClass(CustomEditor.prototype);
  },
  start(host: Host, ctx: ExtensionContext) {
    if (ctx.ui.getEditorComponent()) {
      throw new Error("another extension already replaced the editor");
    }
    const factory: Factory = (tui, theme, keybindings) => {
      const editor = new TrueEditEditor(tui, theme, keybindings, host);
      // Instance fields are invisible to the prototype probe: check them on the
      // first editor pi builds. Off for every later editor too (the factory is
      // restored after this one), so the warning stays the only symptom.
      const missing = probeEditor(editor);
      if (missing.length > 0) {
        host.warn(`edit not supported (missing ${missing.join(", ")}), editor unchanged`);
        queueMicrotask(() => {
          if (ctx.ui.getEditorComponent() === factory) ctx.ui.setEditorComponent(undefined);
          if (installed?.factory === factory) installed = undefined;
        });
      }
      return editor;
    };
    ctx.ui.setEditorComponent(factory);
    installed = { ctx, factory };
  },
  stop() {
    const current = installed;
    installed = undefined;
    if (!current) return;
    if (current.ctx.ui.getEditorComponent() === current.factory) current.ctx.ui.setEditorComponent(undefined);
  },
};
