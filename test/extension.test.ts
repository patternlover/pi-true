/**
 * Extension entry point: the factory awaits the install before registering its
 * handlers, so session_start cannot race it (pi awaits a factory that returns a
 * promise). These tests drive the factory with a fake ExtensionAPI.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import extensionFactory from "../extensions/index.ts";
import { loadHost, piVersion } from "../src/host.ts";
import { uninstallPiTrueCopy } from "../src/install.ts";
import { isPatched } from "../src/patch.ts";

type Handler = (event: unknown, ctx: unknown) => unknown | Promise<unknown>;

function fakeApi(): { api: ExtensionAPI; handlers: Map<string, Handler[]> } {
  const handlers = new Map<string, Handler[]>();
  const api = {
    on(name: string, handler: Handler) {
      const list = handlers.get(name) ?? [];
      list.push(handler);
      handlers.set(name, list);
    },
  };
  return { api: api as unknown as ExtensionAPI, handlers };
}

function fakeCtx(): { ctx: unknown; notices: Array<[string, string]> } {
  const notices: Array<[string, string]> = [];
  const ctx = {
    ui: {
      notify(message: string, level: string) {
        notices.push([message, level]);
      },
    },
  };
  return { ctx, notices };
}

async function fire(handlers: Map<string, Handler[]>, name: string, ctx: unknown, times = 1): Promise<void> {
  for (let i = 0; i < times; i++) {
    for (const handler of handlers.get(name) ?? []) await handler({}, ctx);
  }
}

test("extension: the factory awaits the install, so session_start does not warn", async () => {
  await uninstallPiTrueCopy();
  try {
    const { api, handlers } = fakeApi();
    await extensionFactory(api);
    const { ctx, notices } = fakeCtx();
    await fire(handlers, "session_start", ctx);
    assert.deepEqual(notices, [], "a successful install must not warn");
    await fire(handlers, "session_shutdown", ctx);
  } finally {
    uninstallPiTrueCopy();
  }
});

test("extension: a failed install warns once, at session_start", async () => {
  await uninstallPiTrueCopy();
  const host = await loadHost();
  const proto = host.classes.Editor.prototype;
  const original = proto.layoutText;
  // Simulate a pi release whose target shape changed: verifyTargets fails.
  proto.layoutText = function (_a: unknown, _b: unknown) {};
  try {
    const { api, handlers } = fakeApi();
    await extensionFactory(api);
    const { ctx, notices } = fakeCtx();
    await fire(handlers, "session_start", ctx, 2);
    assert.deepEqual(notices, [[`pi-true-copy: pi ${await piVersion()} not supported, copy unchanged`, "warning"]]);
  } finally {
    proto.layoutText = original;
    uninstallPiTrueCopy();
  }
});

/** A ctx whose ui.setWidget hands the given object to the widget factory. */
function fakeTuiCtx(tui: unknown): { ctx: unknown; notices: Array<[string, string]> } {
  const notices: Array<[string, string]> = [];
  const ctx = {
    mode: "tui",
    ui: {
      notify(message: string, level: string) {
        notices.push([message, level]);
      },
      setWidget(_key: string, content: unknown) {
        if (typeof content === "function") (content as (tui: unknown) => unknown)(tui);
      },
    },
  };
  return { ctx, notices };
}

test("extension: a live TUI from the patched class does not warn", async () => {
  await uninstallPiTrueCopy();
  try {
    const { api, handlers } = fakeApi();
    await extensionFactory(api);
    const host = await loadHost();
    const tui = new host.classes.TuiAltScreen(
      { columns: 40, rows: 24, start() {}, stop() {}, write() {}, drainInput: async () => {} },
      false,
      undefined,
      {},
    );
    const { ctx, notices } = fakeTuiCtx(tui);
    await fire(handlers, "session_start", ctx);
    assert.deepEqual(notices, []);
    assert.ok(isPatched(host.classes.TuiAltScreen.prototype, "getActiveSelectionText"), "still patched");
    await fire(handlers, "session_shutdown", ctx);
  } finally {
    uninstallPiTrueCopy();
  }
});

test("extension: a live TUI from another class warns once and unpatches", async () => {
  await uninstallPiTrueCopy();
  try {
    const { api, handlers } = fakeApi();
    await extensionFactory(api);
    const host = await loadHost();
    const { ctx, notices } = fakeTuiCtx({ not: "our TuiAltScreen" });
    await fire(handlers, "session_start", ctx, 2);
    assert.deepEqual(notices, [[`pi-true-copy: pi ${await piVersion()} not supported, copy unchanged`, "warning"]]);
    for (const [proto, name] of [
      [host.classes.Markdown.prototype, "renderBlock"],
      [host.classes.Text.prototype, "render"],
      [host.classes.Editor.prototype, "render"],
      [host.classes.Editor.prototype, "layoutText"],
      [host.classes.TuiAltScreen.prototype, "getActiveSelectionText"],
    ] as Array<[Record<string, unknown>, string]>) {
      assert.ok(!isPatched(proto, name), `${name} unpatched`);
    }
  } finally {
    uninstallPiTrueCopy();
  }
});
