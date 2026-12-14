/**
 * Feature runner: the contract that keeps one broken feature from taking the
 * package down — a failing probe or a failing start leaves that feature off
 * with one warning, the others keep running, and a toggle applies stop/start
 * and persists the preference.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { FeatureRunner } from "../src/features/runner.ts";
import type { Feature } from "../src/features/types.ts";
import type { Host } from "../src/host.ts";
import { BarCursor } from "../src/shared/cursor.ts";
import { FALLBACK_STYLE } from "../src/shared/style.ts";
import { defaultSettings, loadSettings, saveSettings } from "../src/settings.ts";

const ctx = {} as ExtensionContext;

interface Fake {
  host: Host;
  warnings: string[];
  saves: number;
}

function fakeHost(file?: string): Fake {
  const fake: Fake = { warnings: [], saves: 0, host: undefined as unknown as Host };
  fake.host = {
    pi: {} as ExtensionAPI,
    version: "1.9.1",
    copy: async () => {},
    style: () => FALLBACK_STYLE,
    warn: (message: string) => fake.warnings.push(message),
    cursor: new BarCursor(),
    settings: defaultSettings(),
    settingsFile: file ?? "/dev/null",
    save: () => {
      fake.saves += 1;
      if (file) saveSettings(file, fake.host.settings);
    },
  };
  return fake;
}

interface Recorder {
  feature: Feature;
  calls: string[];
}

function recorder(
  name: "copy" | "edit",
  options: { probe?: string[]; fail?: string; onStart?: () => void; onStop?: () => void } = {},
): Recorder {
  const calls: string[] = [];
  const feature: Feature = {
    name,
    title: name,
    description: `${name} feature`,
    level: 4,
    probe: () => {
      calls.push("probe");
      if (options.probe) return options.probe;
      return [];
    },
    start: () => {
      calls.push("start");
      if (options.fail) throw new Error(options.fail);
      options.onStart?.();
    },
    stop: () => {
      calls.push("stop");
      options.onStop?.();
    },
  };
  return { feature, calls };
}

test("runner: a feature whose probe finds missing members stays off, the others start", async () => {
  const copy = recorder("copy", { probe: ["Markdown.prototype.renderBlock"] });
  const edit = recorder("edit");
  const fake = fakeHost();
  const runner = new FeatureRunner([copy.feature, edit.feature], fake.host);

  await runner.startAll({ copy: true, edit: true }, ctx);

  assert.deepEqual(runner.state("copy"), { active: false, missing: ["Markdown.prototype.renderBlock"] });
  assert.equal(runner.state("edit").active, true);
  assert.deepEqual(copy.calls, ["probe"], "an unsupported feature is not started");
  assert.deepEqual(edit.calls, ["probe", "start"]);
  assert.deepEqual(fake.warnings, [
    "copy not supported on pi 1.9.1: missing Markdown.prototype.renderBlock",
  ]);
});

test("runner: a feature that throws in start stays off, the others start", async () => {
  const copy = recorder("copy");
  const edit = recorder("edit", { fail: "the editor is taken" });
  const fake = fakeHost();
  const runner = new FeatureRunner([copy.feature, edit.feature], fake.host);

  await runner.startAll({ copy: true, edit: true }, ctx);

  assert.equal(runner.state("copy").active, true);
  assert.deepEqual(runner.state("edit"), { active: false, missing: [], error: "the editor is taken" });
  assert.deepEqual(fake.warnings, ["edit failed to start (the editor is taken), left off"]);
});

test("runner: a probe that throws is reported like a missing member", async () => {
  const broken: Feature = {
    name: "edit",
    title: "Edit",
    description: "",
    level: 4,
    probe: () => {
      throw new Error("why not");
    },
    start: () => assert.fail("must not start"),
    stop: () => {},
  };
  const fake = fakeHost();
  const runner = new FeatureRunner([broken], fake.host);
  await runner.startAll({ copy: true, edit: true }, ctx);
  assert.deepEqual(runner.state("edit").missing, ["why not"]);
  assert.deepEqual(fake.warnings, ["edit not supported on pi 1.9.1: missing why not"]);
});

test("runner: startAll follows the preferences", async () => {
  const copy = recorder("copy");
  const edit = recorder("edit");
  const fake = fakeHost();
  const runner = new FeatureRunner([copy.feature, edit.feature], fake.host);

  await runner.startAll({ copy: false, edit: true }, ctx);

  assert.deepEqual(copy.calls, [], "a disabled feature is not even probed");
  assert.deepEqual(edit.calls, ["probe", "start"]);
  assert.equal(runner.state("copy").active, false);
});

test("runner: toggling applies stop/start immediately and persists the preference", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-true-runner-"));
  const file = join(dir, "pi-true.json");
  try {
    const copy = recorder("copy");
    const fake = fakeHost(file);
    const runner = new FeatureRunner([copy.feature], fake.host);
    await runner.startAll({ copy: true, edit: true }, ctx);
    assert.equal(runner.state("copy").active, true);

    await runner.setEnabled("copy", false, ctx);
    assert.deepEqual(copy.calls, ["probe", "start", "stop"]);
    assert.equal(runner.state("copy").active, false);
    assert.deepEqual(loadSettings(file), { features: { copy: false, edit: true } });

    await runner.setEnabled("copy", true, ctx);
    assert.deepEqual(copy.calls, ["probe", "start", "stop", "probe", "start"]);
    assert.equal(runner.state("copy").active, true);
    assert.deepEqual(loadSettings(file), { features: { copy: true, edit: true } });
    assert.equal(fake.saves, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runner: toggling off a feature that never started does not call stop", async () => {
  const copy = recorder("copy", { probe: ["Text.prototype.render"] });
  const fake = fakeHost();
  const runner = new FeatureRunner([copy.feature], fake.host);
  await runner.startAll({ copy: true, edit: true }, ctx);

  await runner.setEnabled("copy", false, ctx);
  assert.deepEqual(copy.calls, ["probe"]);
  assert.deepEqual(runner.state("copy").missing, ["Text.prototype.render"], "the reason survives the toggle");
});

test("runner: an unsupported feature keeps the requested preference", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-true-runner-"));
  const file = join(dir, "pi-true.json");
  try {
    const copy = recorder("copy", { probe: ["Text.prototype.render"] });
    const fake = fakeHost(file);
    const runner = new FeatureRunner([copy.feature], fake.host);

    await runner.setEnabled("copy", true, ctx);
    assert.equal(runner.state("copy").active, false);
    assert.deepEqual(loadSettings(file), { features: { copy: true, edit: true } }, "the choice is kept for a later pi");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runner: stopAll stops running features and tolerates a throwing stop", async () => {
  const copy = recorder("copy");
  const edit = recorder("edit", { probe: ["Editor.prototype.undo"] });
  const throwing: Feature = {
    name: "edit",
    title: "Edit",
    description: "",
    level: 4,
    probe: () => [],
    start: () => {},
    stop: () => {
      throw new Error("terminal gone");
    },
  };
  const fake = fakeHost();
  const runner = new FeatureRunner([copy.feature, throwing, edit.feature], fake.host);
  await runner.startAll({ copy: true, edit: true }, ctx);

  runner.stopAll();
  assert.deepEqual(copy.calls, ["probe", "start", "stop"]);
  assert.equal(runner.state("copy").active, false);
  assert.equal(runner.state("edit").active, false);

  runner.stopAll();
  assert.deepEqual(copy.calls, ["probe", "start", "stop"], "second stopAll is a no-op");
});
