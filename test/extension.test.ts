/**
 * Extension entry point: the factory preloads pi-tui before registering its
 * handlers (pi awaits a factory that returns a promise), then every
 * session_start loads the preferences and starts what they enable. A feature
 * that cannot run stays off with one warning; the other still starts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import extensionFactory from "../extensions/index.ts";
import { getRecord, uninstallPiTrueCopy } from "../src/features/copy/install.ts";
import { copySessionState, currentWatcher } from "../src/features/copy/index.ts";
import { applyTuiModeForTest, selectionLayerForTest } from "../src/features/copy/index.ts";
import { loadHost, piVersion } from "../src/features/copy/surface.ts";
import { isPatched } from "../src/features/copy/patch.ts";
import { PI_VERSION } from "../src/host.ts";
import { FakeTerminal } from "./copy/helpers/fake-terminal.ts";

type Handler = (event: unknown, ctx: unknown) => unknown | Promise<unknown>;
type FakeCtx = ReturnType<typeof fakeCtx>["ctx"];

function fakeApi(): {
  api: ExtensionAPI;
  handlers: Map<string, Handler[]>;
  commands: Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>;
  shortcuts: Map<string, { handler: (ctx: unknown) => Promise<void> }>;
} {
  const handlers = new Map<string, Handler[]>();
  const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
  const shortcuts = new Map<string, { handler: (ctx: unknown) => Promise<void> }>();
  const api = {
    on(name: string, handler: Handler) {
      const list = handlers.get(name) ?? [];
      list.push(handler);
      handlers.set(name, list);
    },
    registerCommand(name: string, command: { handler: (args: string, ctx: unknown) => Promise<void> }) {
      commands.set(name, command);
    },
    registerShortcut(key: string, shortcut: { handler: (ctx: unknown) => Promise<void> }) {
      shortcuts.set(key, shortcut);
    },
  };
  return { api: api as unknown as ExtensionAPI, handlers, commands, shortcuts };
}

interface FakeUi {
  notices: Array<[string, string]>;
  editor: unknown;
  setWidgetCalls: string[];
}

/** A ctx that behaves like pi's: UI handles, a widget factory, an editor factory. */
function fakeCtx(tui?: unknown): { ctx: unknown; ui: FakeUi } {
  const ui: FakeUi = { notices: [], editor: undefined, setWidgetCalls: [] };
  const ctx = {
    hasUI: true,
    mode: "tui",
    ui: {
      notify(message: string, level: string) {
        ui.notices.push([message, level]);
      },
      setWidget(key: string, content: unknown) {
        ui.setWidgetCalls.push(key);
        if (typeof content === "function") (content as (tui: unknown) => unknown)(tui);
      },
      getEditorComponent: () => ui.editor,
      setEditorComponent(factory: unknown) {
        ui.editor = factory;
      },
      theme: {
        getBgAnsi: () => "",
        getFgAnsi: () => "",
        fg: (color: string, text: string) => text,
        bold: (text: string) => text,
      },
    },
  };
  return { ctx, ui };
}

async function fire(handlers: Map<string, Handler[]>, name: string, ctx: unknown): Promise<void> {
  for (const handler of handlers.get(name) ?? []) await handler({}, ctx);
}

/** Run the factory with a private agent dir, so /true would write a temp file. */
async function withAgentDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "pi-true-entry-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  try {
    return await run(dir);
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
}

test("entry: a supported pi starts copy and edit without warnings", async () => {
  await uninstallPiTrueCopy();
  await withAgentDir(async () => {
    try {
      const { api, handlers } = fakeApi();
      await extensionFactory(api);
      const { ctx, ui } = fakeCtx();
      await fire(handlers, "session_start", ctx);
      assert.deepEqual(ui.notices, [], "a supported pi must not warn");
      const surface = await loadHost();
      assert.ok(isPatched(surface.classes.TuiAltScreen.prototype, "getActiveSelectionText"), "copy installed");
      assert.ok(getRecord(), "copy record available");
      assert.equal(typeof ui.editor, "function", "edit replaced the editor");

      await fire(handlers, "session_shutdown", ctx);
      assert.ok(!isPatched(surface.classes.Text.prototype, "render"), "copy removed on shutdown");
      assert.equal(ui.editor, undefined, "default editor restored on shutdown");
    } finally {
      uninstallPiTrueCopy();
    }
  });
});

test("entry: the preferences turn a feature off for the session", async () => {
  await uninstallPiTrueCopy();
  await withAgentDir(async (dir) => {
    writeFileSync(join(dir, "pi-true.json"), JSON.stringify({ features: { copy: true, edit: false } }));
    try {
      const { api, handlers } = fakeApi();
      await extensionFactory(api);
      const { ctx, ui } = fakeCtx();
      await fire(handlers, "session_start", ctx);
      assert.deepEqual(ui.notices, []);
      const surface = await loadHost();
      assert.ok(isPatched(surface.classes.Text.prototype, "render"), "copy still on");
      assert.equal(ui.editor, undefined, "edit stays off: the default editor is kept");
      await fire(handlers, "session_shutdown", ctx);
    } finally {
      uninstallPiTrueCopy();
    }
  });
});

test("entry: a pi copy cannot hook warns once and leaves edit running", async () => {
  await uninstallPiTrueCopy();
  const surface = await loadHost();
  const proto = surface.classes.Editor.prototype;
  const original = proto.getVisualLayout;
  proto.getVisualLayout = function (_a: unknown, _b: unknown) {};
  await withAgentDir(async () => {
    try {
      const { api, handlers } = fakeApi();
      await extensionFactory(api);
      const { ctx, ui } = fakeCtx();
      await fire(handlers, "session_start", ctx);
      assert.deepEqual(ui.notices, [
        [`pi-true: copy not supported on pi ${PI_VERSION}: missing Editor.prototype.getVisualLayout`, "warning"],
      ]);
      assert.equal(typeof ui.editor, "function", "edit started although copy is off");
      assert.ok(!isPatched(surface.classes.Text.prototype, "render"), "copy left pi untouched");
      await fire(handlers, "session_shutdown", ctx);
    } finally {
      proto.getVisualLayout = original;
      uninstallPiTrueCopy();
    }
  });
});

test("entry: a live TUI from the patched class does not warn", async () => {
  await uninstallPiTrueCopy();
  const surface = await loadHost();
  const tui = new surface.classes.TuiAltScreen(
    { columns: 40, rows: 24, start() {}, stop() {}, write() {}, drainInput: async () => {} },
    false,
    undefined,
    {},
  );
  await withAgentDir(async () => {
    try {
      const { api, handlers } = fakeApi();
      await extensionFactory(api);
      const { ctx, ui } = fakeCtx(tui);
      await fire(handlers, "session_start", ctx);
      assert.deepEqual(ui.notices, []);
      assert.ok(isPatched(surface.classes.TuiAltScreen.prototype, "getActiveSelectionText"), "still patched");
      await fire(handlers, "session_shutdown", ctx);
    } finally {
      uninstallPiTrueCopy();
    }
  });
});

test("entry: a live TUI from another class turns copy off with one warning", async () => {
  await uninstallPiTrueCopy();
  await withAgentDir(async () => {
    try {
      const { api, handlers } = fakeApi();
      await extensionFactory(api);
      const { ctx, ui } = fakeCtx({ not: "our TuiAltScreen" });
      await fire(handlers, "session_start", ctx);
      const version = await piVersion();
      assert.deepEqual(ui.notices, [
        [`pi-true: copy failed to start (pi ${version} not supported: the live TUI is not the class this extension patched), left off`, "warning"],
      ]);
      assert.equal(typeof ui.editor, "function", "edit still started");
      const surface = await loadHost();
      for (const [proto, name] of [
        [surface.classes.Markdown.prototype, "renderBlock"],
        [surface.classes.Text.prototype, "render"],
        [surface.classes.Editor.prototype, "render"],
        [surface.classes.Editor.prototype, "getVisualLayout"],
        [surface.classes.TuiAltScreen.prototype, "getActiveSelectionText"],
      ] as Array<[Record<string, unknown>, string]>) {
        assert.ok(!isPatched(proto, name), `${name} unpatched`);
      }
      await fire(handlers, "session_shutdown", ctx);
    } finally {
      uninstallPiTrueCopy();
    }
  });
});

test("entry: a regular-mode TUI installs the render hooks and starts the clipboard watcher", async () => {
  await uninstallPiTrueCopy();
  const surface = await loadHost();
  await withAgentDir(async (dir) => {
    const clip = join(dir, "clipboard.txt");
    writeFileSync(clip, "start", "utf8");
    const previous = process.env.PI_TRUE_CLIPBOARD_FILE;
    process.env.PI_TRUE_CLIPBOARD_FILE = clip;
    const tui = new surface.classes.TuiMainScreen(new FakeTerminal(80, 24), false, undefined);
    try {
      const { api, handlers } = fakeApi();
      await extensionFactory(api);
      const { ctx, ui } = fakeCtx(tui);
      await fire(handlers, "session_start", ctx);
      assert.deepEqual(ui.notices, [], "a regular TUI is supported, not a warning");
      assert.ok(isPatched(surface.classes.Text.prototype, "render"), "render hooks installed");
      assert.ok(isPatched(surface.classes.Editor.prototype, "render"), "editor hook installed");
      assert.ok(
        !isPatched(surface.classes.TuiAltScreen.prototype, "getActiveSelectionText"),
        "the fullscreen selection layer is not installed in regular mode",
      );
      const state = copySessionState();
      assert.equal(state.mode, "regular");
      assert.equal(state.backend, "file");
      assert.equal(state.note, "regular mode: clipboard watcher, file");
      assert.ok(currentWatcher(), "the watcher is running");

      // /settings recreates the TUI: the feature follows the mode at runtime.
      applyTuiModeForTest("fullscreen");
      assert.equal(copySessionState().mode, "fullscreen");
      assert.equal(currentWatcher(), undefined, "the watcher stops in fullscreen");
      assert.equal(copySessionState().note, undefined);
      assert.equal(selectionLayerForTest(), true, "the selection layer takes over");
      applyTuiModeForTest("regular");
      assert.equal(selectionLayerForTest(), false, "the selection layer is removed again");
      assert.ok(currentWatcher(), "the watcher is back");
      assert.equal(copySessionState().note, "regular mode: clipboard watcher, file");

      await fire(handlers, "session_shutdown", ctx);
      assert.equal(currentWatcher(), undefined, "shutdown stops the watcher");
      assert.ok(!isPatched(surface.classes.Text.prototype, "render"), "copy removed on shutdown");
      assert.equal(copySessionState().mode, "unknown");
    } finally {
      if (previous === undefined) delete process.env.PI_TRUE_CLIPBOARD_FILE;
      else process.env.PI_TRUE_CLIPBOARD_FILE = previous;
      uninstallPiTrueCopy();
    }
  });
});

test("entry: /true is registered and refuses a non-TUI mode", async () => {
  await withAgentDir(async () => {
    const { api, commands } = fakeApi();
    await extensionFactory(api);
    const command = commands.get("true");
    assert.ok(command, "/true registered");
    const { ctx, ui } = fakeCtx();
    (ctx as { mode: string }).mode = "print";
    await command.handler("", ctx);
    assert.deepEqual(ui.notices, [["pi-true: /true needs TUI mode", "error"]]);
  });
});

test("entry: option+, (alt+,) opens the same settings panel as /true", async () => {
  await withAgentDir(async () => {
    const { api, shortcuts } = fakeApi();
    await extensionFactory(api);
    const shortcut = shortcuts.get("alt+,");
    assert.ok(shortcut, "alt+, registered");
    const { ctx, ui } = fakeCtx();
    (ctx as { mode: string }).mode = "print";
    await shortcut.handler(ctx);
    assert.deepEqual(ui.notices, [["pi-true: /true needs TUI mode", "error"]]);
  });
});

test("entry: pi's version is the one the entry reports", async () => {
  assert.equal(PI_VERSION, await piVersion());
  assert.match(PI_VERSION, /^\d+\.\d+\.\d+$/);
});
