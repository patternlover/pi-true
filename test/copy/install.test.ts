import { test } from "node:test";
import assert from "node:assert/strict";
import { loadHost, piVersion, resetHostCache } from "../../src/features/copy/surface.ts";
import {
  installPiTrueCopy,
  isPatchedTui,
  uninstallPiTrueCopy,
  verifyTargets,
  warningMessage,
  getRecord,
} from "../../src/features/copy/install.ts";
import { isPatched, unpatch } from "../../src/features/copy/patch.ts";

test("host loads pi-tui through the bare specifier", async () => {
  resetHostCache();
  const host = await loadHost();
  assert.equal(typeof host.classes.TuiAltScreen, "function");
  assert.equal(typeof host.classes.Editor, "function");
  // Only the index exports are usable: these three are all the hooks need.
  assert.deepEqual(Object.keys(host.utils).sort(), [
    "stripTerminalSequences",
    "visibleWidth",
    "wrapTextWithAnsi",
  ]);
  // The bare specifier resolves to one module instance per process, so the
  // classes are the ones a host importing the same specifier would see.
  const direct = await import("@earendil-works/pi-tui");
  assert.equal(host.classes.TuiAltScreen, direct.TuiAltScreen);
  assert.equal(host.classes.Editor, direct.Editor);
});

test("host reports pi's version from its public API", async () => {
  assert.match(await piVersion(), /^\d+\.\d+\.\d+$/);
  // Same public export, whatever pi install the process runs from.
  const mod = (await import("@earendil-works/pi-coding-agent")) as { VERSION?: string };
  assert.equal(await piVersion(), mod.VERSION);
});

test("verifyTargets passes against the installed pi-tui", async () => {
  const host = await loadHost();
  assert.equal(verifyTargets(host), null);
});

test("verifyTargets reports a missing method", async () => {
  const host = await loadHost();
  const clone = { ...host, classes: { ...host.classes } };
  clone.classes.Text = class FakeText {};
  const reason = verifyTargets(clone as typeof host);
  assert.match(reason ?? "", /Text\.prototype\.render missing/);
});

test("verifyTargets reports an arity change", async () => {
  const host = await loadHost();
  const clone = { ...host, classes: { ...host.classes } };
  clone.classes.Editor = class FakeEditor {
    render(_width: unknown) {}
    getVisualLayout(_a: unknown, _b: unknown) {}
  };
  const reason = verifyTargets(clone as typeof host);
  assert.match(reason ?? "", /Editor\.prototype\.getVisualLayout arity changed/);
});

test("install patches all hook targets and uninstall restores them", async () => {
  await uninstallPiTrueCopy();
  const result = await installPiTrueCopy();
  assert.equal(result.ok, true, result.reason);
  assert.match(result.version, /^\d+\.\d+\.\d+$/);
  const host = await loadHost();
  for (const [proto, name] of [
    [host.classes.Markdown.prototype, "renderBlock"],
    [host.classes.Markdown.prototype, "wrapCellText"],
    [host.classes.Text.prototype, "render"],
    [host.classes.Editor.prototype, "render"],
    [host.classes.Editor.prototype, "getVisualLayout"],
    [host.classes.TuiAltScreen.prototype, "getActiveSelectionText"],
  ] as Array<[Record<string, unknown>, string]>) {
    assert.ok(isPatched(proto, name), `${name} patched`);
  }
  assert.ok(getRecord(), "record available while installed");

  uninstallPiTrueCopy();
  for (const [proto, name] of [
    [host.classes.Markdown.prototype, "renderBlock"],
    [host.classes.Markdown.prototype, "wrapCellText"],
    [host.classes.Text.prototype, "render"],
    [host.classes.Editor.prototype, "render"],
    [host.classes.Editor.prototype, "getVisualLayout"],
    [host.classes.TuiAltScreen.prototype, "getActiveSelectionText"],
  ] as Array<[Record<string, unknown>, string]>) {
    assert.ok(!isPatched(proto, name), `${name} restored`);
  }
  assert.equal(getRecord(), undefined);
});

test("install is idempotent", async () => {
  const host = await loadHost();
  await uninstallPiTrueCopy();
  const before = host.classes.Text.prototype.render;
  try {
    const first = await installPiTrueCopy();
    assert.equal(first.ok, true);
    const patched = host.classes.Text.prototype.render;
    const second = await installPiTrueCopy();
    assert.equal(second.ok, true);
    assert.equal(host.classes.Text.prototype.render, patched, "no double patch");
    assert.equal((patched as any)[Symbol.for("pi-true.patched")], before, "patched exactly once");
  } finally {
    uninstallPiTrueCopy();
  }
  assert.equal(host.classes.Text.prototype.render, before);
});

test("isPatchedTui recognises the class pi instantiates", async () => {
  const host = await loadHost();
  const tui = new host.classes.TuiAltScreen(
    { columns: 40, rows: 24, start() {}, stop() {}, write() {}, drainInput: async () => {} },
    false,
    undefined,
    {},
  );
  assert.equal(await isPatchedTui(tui), true);
  assert.equal(await isPatchedTui({}), false);
});

test("unpatch is a safe no-op on unpatched members", async () => {
  const host = await loadHost();
  const original = host.classes.Text.prototype.render;
  unpatch(host.classes.Text.prototype, "render");
  assert.equal(host.classes.Text.prototype.render, original);
});

test("warning message matches the DESIGN failure policy text", async () => {
  const message = warningMessage({ ok: false, reason: "x", version: "1.9.0" });
  assert.equal(message, "pi-true: pi 1.9.0 not supported, copy unchanged");
});
