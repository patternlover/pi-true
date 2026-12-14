/**
 * /true menu: one SettingsList row per feature, status in the description, one
 * footer line with both versions, and a toggle that applies stop/start at once
 * and writes the preferences file.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initTheme, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { FeatureRunner } from "../src/features/runner.ts";
import type { Feature } from "../src/features/types.ts";
import type { Host } from "../src/host.ts";
import { PI_TRUE_VERSION } from "../src/host.ts";
import { featureStatus, openMenu } from "../src/menu.ts";
import { BarCursor } from "../src/shared/cursor.ts";
import { FALLBACK_STYLE } from "../src/shared/style.ts";
import { defaultSettings, loadSettings, saveSettings } from "../src/settings.ts";

interface Component {
  render(width: number): string[];
  handleInput(data: string): void;
  capturesViewportInput?: boolean;
}

function fakeHost(file: string, calls: string[]): Host {
  const host: Host = {
    pi: {} as ExtensionAPI,
    version: "1.9.1",
    copy: async () => {},
    style: () => FALLBACK_STYLE,
    warn: () => {},
    cursor: new BarCursor(),
    settings: defaultSettings(),
    settingsFile: file,
    save: () => saveSettings(file, host.settings),
  };
  return host;
}

function feature(name: "copy" | "edit", calls: string[], probe: () => string[] = () => []): Feature {
  return {
    name,
    title: name === "copy" ? "Copy" : "Edit",
    description: `${name} description`,
    level: 4,
    probe,
    start: () => {
      calls.push(`start:${name}`);
    },
    stop: () => {
      calls.push(`stop:${name}`);
    },
  };
}

/** Open the menu and hand back the component pi would render. */
async function mount(runner: FeatureRunner): Promise<{ component: Component }> {
  let mounted: Component | undefined;
  const ctx = {
    mode: "tui",
    hasUI: true,
    ui: {
      custom: async (factory: any) => {
        mounted = await factory(
          { requestRender() {} },
          { fg: (_color: string, text: string) => text, bold: (text: string) => text },
          { matches: () => false },
          () => {},
        );
        return mounted;
      },
    },
  } as unknown as ExtensionCommandContext;
  await openMenu(ctx, runner);
  assert.ok(mounted, "the menu component was built");
  return { component: mounted };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The menu as the user sees it: one string, terminal styling removed. */
function screen(component: Component): string {
  return component.render(80).map((row) => stripTerminalSequences(row)).join("\n");
}

// In pi the theme is initialized before any command runs; the SettingsList theme needs it.
initTheme("dark", false);

test("menu: one row per feature, value on/off, status in the description", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-true-menu-"));
  const calls: string[] = [];
  try {
    const host = fakeHost(join(dir, "pi-true.json"), calls);
    const runner = new FeatureRunner([feature("copy", calls), feature("edit", calls)], host);
    await runner.startAll({ copy: true, edit: true }, {} as never);

    const { component } = await mount(runner);
    const text = screen(component);
    assert.match(text, /Copy\s+on/);
    assert.match(text, /Edit\s+on/);
    assert.match(text, /active/, "the selected row says active");
    assert.match(text, new RegExp(`pi 1\\.9\\.1 · pi-true ${PI_TRUE_VERSION.replace(/\./g, "\\.")}`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("menu: toggling a row stops the feature, persists off, then starts it again", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-true-menu-"));
  const file = join(dir, "pi-true.json");
  const calls: string[] = [];
  try {
    const host = fakeHost(file, calls);
    const runner = new FeatureRunner([feature("copy", calls), feature("edit", calls)], host);
    await runner.startAll({ copy: true, edit: true }, {} as never);
    calls.length = 0;

    const { component } = await mount(runner);
    // First row selected: " " cycles on -> off.
    component.handleInput(" ");
    await tick();
    assert.deepEqual(calls, ["stop:copy"]);
    assert.deepEqual(loadSettings(file).features, { copy: false, edit: true });
    let text = screen(component);
    assert.match(text, /Copy\s+off/);
    assert.match(text, /off/, "description follows the toggle");

    // Same row, now off -> on.
    component.handleInput(" ");
    await tick();
    assert.deepEqual(calls, ["stop:copy", "start:copy"]);
    assert.deepEqual(loadSettings(file).features, { copy: true, edit: true });
    text = screen(component);
    assert.match(text, /Copy\s+on/);
    assert.match(text, /active/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("menu: the description says why an unsupported feature is off", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-true-menu-"));
  const calls: string[] = [];
  try {
    const host = fakeHost(join(dir, "pi-true.json"), calls);
    const missing = feature("copy", calls, () => ["Markdown.prototype.renderBlock"]);
    const runner = new FeatureRunner([missing, feature("edit", calls)], host);
    await runner.startAll({ copy: true, edit: true }, {} as never);

    assert.equal(
      featureStatus(missing, runner, true),
      "not supported on pi 1.9.1: missing Markdown.prototype.renderBlock",
    );
    const { component } = await mount(runner);
    assert.match(screen(component), /not supported on pi 1\.9\.1: missing Markdown\.prototype\.renderBlock/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("menu: status is off when the preference is off, and shows a start error", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-true-menu-"));
  const calls: string[] = [];
  try {
    const host = fakeHost(join(dir, "pi-true.json"), calls);
    const failing: Feature = {
      ...feature("edit", calls),
      start: () => {
        throw new Error("another extension already replaced the editor");
      },
    };
    const runner = new FeatureRunner([feature("copy", calls), failing], host);
    await runner.startAll({ copy: false, edit: true }, {} as never);

    assert.equal(featureStatus(failing, runner, true), "off: another extension already replaced the editor");
    assert.equal(featureStatus(failing, runner, false), "off");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("menu: an active feature's note is appended to active", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-true-menu-"));
  const calls: string[] = [];
  try {
    const host = fakeHost(join(dir, "pi-true.json"), calls);
    let note: string | undefined;
    const noted: Feature = { ...feature("copy", calls), note: () => note };
    const runner = new FeatureRunner([noted], host);
    await runner.startAll({ copy: true, edit: false }, {} as never);

    assert.equal(featureStatus(noted, runner, true), "active");
    note = "regular mode: clipboard watcher, osascript";
    assert.equal(featureStatus(noted, runner, true), "active (regular mode: clipboard watcher, osascript)");
    note = "regular mode: no clipboard watcher (over SSH the clipboard is on the client)";
    assert.equal(
      featureStatus(noted, runner, true),
      "active (regular mode: no clipboard watcher (over SSH the clipboard is on the client))",
    );
    // A note never resurrects a feature that is off or unsupported.
    note = "should not show";
    assert.equal(featureStatus(noted, runner, false), "off");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
