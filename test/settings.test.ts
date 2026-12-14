import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_SETTINGS,
  loadSettings,
  piAgentDir,
  saveSettings,
  settingsFile,
} from "../src/settings.ts";

function tempDir(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "pi-true-settings-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("settings: missing file means every feature on", () => {
  const { dir, cleanup } = tempDir();
  try {
    assert.deepEqual(loadSettings(join(dir, "pi-true.json")), DEFAULT_SETTINGS);
    assert.deepEqual(loadSettings(join(dir, "no-such-dir", "pi-true.json")), DEFAULT_SETTINGS);
  } finally {
    cleanup();
  }
});

test("settings: corrupt JSON means every feature on", () => {
  const { dir, cleanup } = tempDir();
  try {
    const file = join(dir, "pi-true.json");
    for (const body of ["", "{", "null", "[]", '"on"', '{"features":3}', '{"features":[]}']) {
      writeFileSync(file, body);
      assert.deepEqual(loadSettings(file), DEFAULT_SETTINGS, `body ${JSON.stringify(body)}`);
    }
  } finally {
    cleanup();
  }
});

test("settings: a boolean per feature, anything else falls back to the default", () => {
  const { dir, cleanup } = tempDir();
  try {
    const file = join(dir, "pi-true.json");
    writeFileSync(file, JSON.stringify({ features: { copy: false, edit: true } }));
    assert.deepEqual(loadSettings(file), { features: { copy: false, edit: true } });

    writeFileSync(file, JSON.stringify({ features: { copy: false, edit: "yes", other: false } }));
    assert.deepEqual(loadSettings(file), { features: { copy: false, edit: true } }, "unknown key and wrong type ignored");
  } finally {
    cleanup();
  }
});

test("settings: save writes JSON atomically and load reads it back", () => {
  const { dir, cleanup } = tempDir();
  try {
    const file = join(dir, "nested", "pi-true.json");
    saveSettings(file, { features: { copy: false, edit: true } });
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { features: { copy: false, edit: true } });
    assert.deepEqual(loadSettings(file), { features: { copy: false, edit: true } });

    // A second save replaces the file whole, and leaves no temporary behind.
    saveSettings(file, { features: { copy: true, edit: false } });
    assert.deepEqual(loadSettings(file), { features: { copy: true, edit: false } });
    assert.deepEqual(readdirSync(join(dir, "nested")), ["pi-true.json"]);
  } finally {
    cleanup();
  }
});

test("settings: the file lives in pi's agent dir", () => {
  const { dir, cleanup } = tempDir();
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  try {
    assert.equal(piAgentDir(), dir);
    assert.equal(settingsFile(), join(dir, "pi-true.json"));
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    cleanup();
  }
  assert.equal(settingsFile("/injected/dir"), join("/injected/dir", "pi-true.json"), "path injectable for tests");
});
