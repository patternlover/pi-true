/**
 * Regular mode watcher: the backend decision on every platform (pure), the
 * file backend end to end, and — on macOS — the real pasteboard through the
 * real osascript backend.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { visibleWidth } from "@earendil-works/pi-tui";
import { ProvenanceRecord } from "../../src/features/copy/record.ts";
import {
  chooseBackend,
  startClipboardWatch,
  type SpawnFn,
} from "../../src/features/copy/clipboard-watch.ts";

const utils = { visibleWidth };

/** " one two" soft-wraps into " three". */
function wrapRecord(): ProvenanceRecord {
  const record = new ProvenanceRecord();
  const owner = {};
  record.put(owner, " one two", {
    kind: "pair",
    joiner: " ",
    headPrefix: " ",
    contPrefix: " ",
    nextKey: " three",
  });
  record.put(owner, " three", { kind: "line", prefix: " " });
  return record;
}

const RAW = " one two\n three";
const RESOLVED = "one two three";

function waitFor(predicate: () => boolean, timeout = 4000, step = 25): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeout;
    const tick = (): void => {
      if (predicate()) return resolve();
      if (Date.now() > deadline) return reject(new Error("timed out"));
      setTimeout(tick, step);
    };
    tick();
  });
}

// --- backend selection (every platform, decided on one machine) --------------

const noTools = (): boolean => false;
const allTools = (): boolean => true;

test("backend: the file backend wins over everything, including SSH", () => {
  assert.deepEqual(
    chooseBackend("linux", { PI_TRUE_CLIPBOARD_FILE: "/tmp/x", SSH_CONNECTION: "1" }, allTools),
    { kind: "file", path: "/tmp/x" },
  );
});

test("backend: over SSH the local clipboard is not the user's", () => {
  const reason = { kind: "unavailable", reason: "over SSH the clipboard is on the client" } as const;
  assert.deepEqual(chooseBackend("darwin", { SSH_CONNECTION: "10.0.0.2 22" }, allTools), reason);
  assert.deepEqual(chooseBackend("darwin", { SSH_TTY: "/dev/pts/1" }, allTools), reason);
});

test("backend: darwin uses osascript", () => {
  assert.deepEqual(chooseBackend("darwin", {}, allTools), { kind: "osascript" });
  assert.deepEqual(chooseBackend("darwin", {}, noTools), {
    kind: "unavailable",
    reason: "osascript not found",
  });
});

test("backend: linux prefers wl-paste on Wayland, then xclip, then xsel", () => {
  assert.deepEqual(chooseBackend("linux", { WAYLAND_DISPLAY: "wayland-0" }, allTools), { kind: "wl-paste" });
  assert.deepEqual(chooseBackend("linux", { WAYLAND_DISPLAY: "wayland-0" }, (name) => name === "xclip"), {
    kind: "xclip",
  });
  assert.deepEqual(chooseBackend("linux", {}, (name) => name === "xsel"), { kind: "xsel" });
  assert.deepEqual(chooseBackend("linux", {}, noTools), {
    kind: "unavailable",
    reason: "no wl-paste, xclip or xsel",
  });
});

test("backend: win32 uses powershell", () => {
  assert.deepEqual(chooseBackend("win32", {}, allTools), { kind: "powershell" });
  assert.deepEqual(chooseBackend("win32", {}, noTools), {
    kind: "unavailable",
    reason: "powershell not found",
  });
});

test("backend: an unknown platform has no backend", () => {
  const choice = chooseBackend("aix", {}, allTools);
  assert.equal(choice.kind, "unavailable");
  assert.match((choice as { reason: string }).reason, /no clipboard backend/);
});

// --- the file backend --------------------------------------------------------

test("file backend: a copied pair of rows is rewritten in place, once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-true-watch-"));
  const path = join(dir, "clipboard.txt");
  writeFileSync(path, "something else entirely", "utf8");
  const writes: string[] = [];
  const outcome = startClipboardWatch({
    record: wrapRecord(),
    utils,
    write: () => {
      throw new Error("the file backend must write the file, not pi's clipboard");
    },
    platform: "darwin",
    env: { PI_TRUE_CLIPBOARD_FILE: path },
    pollMs: 20,
    debounceMs: 20,
    onWrite: (text) => writes.push(text),
  });
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.equal(outcome.watch.backend, "file");
  try {
    writeFileSync(path, RAW, "utf8");
    await waitFor(() => readFileSync(path, "utf8") === RESOLVED);
    assert.equal(readFileSync(path, "utf8"), RESOLVED);
    // The write is the clipboard's new content: it must not be resolved (and
    // written) again on the next poll.
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual(writes, [RESOLVED]);
  } finally {
    outcome.watch.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("file backend: a copy made while pi's terminal is not focused is left alone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-true-watch-"));
  const path = join(dir, "clipboard.txt");
  writeFileSync(path, "start", "utf8");
  const writes: string[] = [];
  let active = false;
  const outcome = startClipboardWatch({
    record: wrapRecord(),
    utils,
    write: () => undefined,
    platform: "darwin",
    env: { PI_TRUE_CLIPBOARD_FILE: path },
    pollMs: 20,
    debounceMs: 20,
    isActive: () => active,
    onWrite: (text) => writes.push(text),
  });
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  try {
    // Another app in front: its copy happens to be pi's rows, still untouched.
    writeFileSync(path, RAW, "utf8");
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(readFileSync(path, "utf8"), RAW);
    assert.deepEqual(writes, []);
    // Focus back on pi: the next copy is a terminal selection and is resolved.
    active = true;
    writeFileSync(path, `${RAW}\n`, "utf8");
    await waitFor(() => readFileSync(path, "utf8") !== `${RAW}\n`);
    assert.deepEqual(writes.length, 1);
  } finally {
    outcome.watch.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("file backend: an unrecognised copy is left exactly as it is", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-true-watch-"));
  const path = join(dir, "clipboard.txt");
  writeFileSync(path, "start", "utf8");
  const writes: string[] = [];
  const outcome = startClipboardWatch({
    record: wrapRecord(),
    utils,
    write: () => undefined,
    platform: "darwin",
    env: { PI_TRUE_CLIPBOARD_FILE: path },
    pollMs: 20,
    debounceMs: 20,
    onWrite: (text) => writes.push(text),
  });
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  try {
    writeFileSync(path, "unrelated text\nanother extension's row", "utf8");
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(readFileSync(path, "utf8"), "unrelated text\nanother extension's row");
    assert.deepEqual(writes, []);
  } finally {
    outcome.watch.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("file backend: the content present at start is not rewritten", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-true-watch-"));
  const path = join(dir, "clipboard.txt");
  writeFileSync(path, RAW, "utf8");
  const writes: string[] = [];
  const outcome = startClipboardWatch({
    record: wrapRecord(),
    utils,
    write: () => undefined,
    platform: "darwin",
    env: { PI_TRUE_CLIPBOARD_FILE: path },
    pollMs: 20,
    debounceMs: 20,
    onWrite: (text) => writes.push(text),
  });
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  try {
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(readFileSync(path, "utf8"), RAW);
    assert.deepEqual(writes, []);
  } finally {
    outcome.watch.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("file backend: a crashing backend would restart at most three times", async () => {
  // The backend decision is the same; a spawner that always fails must not
  // throw and must stay quiet until the restart limit, then warn once.
  const spawns: string[] = [];
  const failure: SpawnFn = (command) => {
    spawns.push(command);
    return { kill() {}, exited: Promise.resolve() };
  };
  const warnings: string[] = [];
  const outcome = startClipboardWatch({
    record: wrapRecord(),
    utils,
    write: () => undefined,
    platform: "darwin",
    env: {},
    hasTool: () => true,
    spawn: failure,
    warn: (message) => warnings.push(message),
  });
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  try {
    await waitFor(() => warnings.length > 0, 6000);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /clipboard watcher stopped/);
    assert.equal(spawns.length > 1, true, "it tried again before giving up");
  } finally {
    outcome.watch.stop();
  }
});

// --- streaming and polling backends (injected spawner) ----------------------

test("xclip: polling observes a change, ignores the starting content, writes once", async () => {
  let clipboard = "starting content";
  const spawn: SpawnFn = (_command, _args, onStdout) => {
    onStdout(clipboard);
    return { kill() {}, exited: Promise.resolve() };
  };
  const writes: string[] = [];
  const outcome = startClipboardWatch({
    record: wrapRecord(),
    utils,
    write: (text) => {
      writes.push(text);
      clipboard = text; // a real clipboard holds what was written
    },
    platform: "linux",
    env: {},
    hasTool: () => true,
    spawn,
    pollMs: 20,
    debounceMs: 20,
  });
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.equal(outcome.watch.backend, "xclip");
  try {
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.deepEqual(writes, [], "the content present at start is not a change");
    clipboard = RAW;
    await waitFor(() => writes.length > 0, 2000);
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.deepEqual(writes, [RESOLVED], "the write-back is not resolved again");
  } finally {
    outcome.watch.stop();
  }
});

test("osascript: JSON lines are read, chatty output is ignored, our write is not reprocessed", async () => {
  let emit: (chunk: string) => void = () => undefined;
  const spawn: SpawnFn = (_command, _args, onStdout) => {
    emit = onStdout;
    return { kill() {}, exited: new Promise<void>(() => undefined) };
  };
  const writes: string[] = [];
  const outcome = startClipboardWatch({
    record: wrapRecord(),
    utils,
    write: (text) => {
      writes.push(text);
    },
    platform: "darwin",
    env: {},
    hasTool: () => true,
    spawn,
    debounceMs: 20,
  });
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.equal(outcome.watch.backend, "osascript");
  try {
    emit("not json\n\n");
    emit(`{"text":${JSON.stringify(RAW)}}\n`);
    await waitFor(() => writes.length > 0, 2000);
    // The backend echoes the text it finds: after our write the clipboard holds
    // the resolved text, which must not be resolved again.
    emit(`{"text":${JSON.stringify(RESOLVED)}}\n`);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(writes, [RESOLVED]);
  } finally {
    outcome.watch.stop();
  }
});

test("wl-paste: NUL-delimited copies are read as one text each", async () => {
  let emit: (chunk: string) => void = () => undefined;
  const spawn: SpawnFn = (_command, _args, onStdout) => {
    emit = onStdout;
    return { kill() {}, exited: new Promise<void>(() => undefined) };
  };
  const writes: string[] = [];
  const outcome = startClipboardWatch({
    record: wrapRecord(),
    utils,
    write: (text) => {
      writes.push(text);
    },
    platform: "linux",
    env: { WAYLAND_DISPLAY: "wayland-0" },
    hasTool: () => true,
    spawn,
    debounceMs: 20,
  });
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.equal(outcome.watch.backend, "wl-paste");
  try {
    emit("something else\0");
    emit(`${RAW}\0`);
    await waitFor(() => writes.length > 0, 2000);
    assert.deepEqual(writes, [RESOLVED]);
  } finally {
    outcome.watch.stop();
  }
});

// --- the real pasteboard (macOS only) ---------------------------------------

const darwinOnly = process.platform === "darwin" ? false : "macOS only: needs a real NSPasteboard";

test("darwin: the osascript backend sees a pbcopy and writes the resolved text back", { skip: darwinOnly }, async () => {
  const saved = spawnSync("pbpaste", [], { encoding: "utf8" });
  const original = saved.status === 0 ? saved.stdout : "";
  const writes: string[] = [];
  // The test drives the real pasteboard whether or not the suite runs remotely.
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.SSH_CONNECTION;
  delete env.SSH_TTY;
  delete env.PI_TRUE_CLIPBOARD_FILE;
  const outcome = startClipboardWatch({
    record: wrapRecord(),
    utils,
    // pi's copyToClipboard on macOS is pbcopy: same mechanism, no pi here.
    write: (text) => {
      spawnSync("pbcopy", [], { input: text });
    },
    platform: "darwin",
    env,
    pollMs: 500,
    debounceMs: 60,
    onWrite: (text) => writes.push(text),
  });
  assert.equal(outcome.ok, true, outcome.ok ? "" : outcome.reason);
  if (!outcome.ok) return;
  assert.equal(outcome.watch.backend, "osascript");
  const read = (): string => {
    const result = spawnSync("pbpaste", [], { encoding: "utf8" });
    return result.status === 0 ? result.stdout : "";
  };
  try {
    // The osascript loop starts with the change counter it finds, so content
    // copied before the backend is up is not a change (by design). Copy again
    // until the watcher has seen one: each pbcopy bumps the counter.
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && read() !== RESOLVED) {
      spawnSync("pbcopy", [], { input: RAW });
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    assert.equal(read(), RESOLVED);
    // Our own write must not be picked up as a new change.
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal(read(), RESOLVED);
    assert.deepEqual(writes, [RESOLVED]);
  } finally {
    outcome.watch.stop();
    spawnSync("pbcopy", [], { input: original });
  }
});
