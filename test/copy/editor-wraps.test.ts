/**
 * Feature (b): editor input box soft wraps — integration against installed
 * pi-tui, using pi's real fullscreen layout (transcript ScrollView + editor
 * dock). Also records the empirical finding for DESIGN.md point 5: a mouse
 * drag over the editor produces a screen-level selection; only a click
 * without movement moves the cursor.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { installPiTrueCopy, uninstallPiTrueCopy } from "../../src/features/copy/install.ts";
import {
  setupAltScreen,
  buildChatLayout,
  makeEditor,
  makeMarkdown,
  renderScreen,
  selectAndCopy,
} from "./helpers/alt-screen.ts";
import { lastContentRowIndex } from "./helpers/alt-screen.ts";

async function withInstalled(fn: () => Promise<void>) {
  await uninstallPiTrueCopy();
  const result = await installPiTrueCopy();
  assert.equal(result.ok, true, result.reason);
  try {
    await fn();
  } finally {
    uninstallPiTrueCopy();
  }
}

test("editor: mouse drag over the editor rows produces a selection (point 5)", async () => {
  await withInstalled(async () => {
    const setup = await setupAltScreen({ columns: 40, rows: 24 });
    const doc = new setup.Container();
    doc.addChild(makeMarkdown(setup, "transcript line"));
    const editor = makeEditor(setup, "editor input that is long enough to soft wrap at this width for sure");
    setup.tui.setLayoutRoot(buildChatLayout(setup, editor, doc));
    const screen = renderScreen(setup);
    const editorRow = screen.findIndex((row) => row.includes("editor input"));
    assert.ok(editorRow > 0, `editor row not found: ${JSON.stringify(screen)}`);
    await selectAndCopy(setup, { x: 0, y: editorRow }, { x: 30, y: editorRow + 1 });
    // A drag selects: the copy is the sliced rows, and the cursor did not move.
    assert.equal(editor.state.cursorLine, 0);
    assert.equal(editor.state.cursorCol, 0);
    assert.match(setup.copied.at(-1) ?? "", /editor input/);
    setup.tui.stop();
  });
});

test("editor: click without movement moves the cursor and copies nothing (point 5)", async () => {
  await withInstalled(async () => {
    const setup = await setupAltScreen({ columns: 40, rows: 24 });
    const doc = new setup.Container();
    doc.addChild(makeMarkdown(setup, "transcript line"));
    const editor = makeEditor(setup, "editor input that is long enough to soft wrap at this width for sure");
    setup.tui.setLayoutRoot(buildChatLayout(setup, editor, doc));
    const screen = renderScreen(setup);
    const editorRow = screen.findIndex((row) => row.includes("editor input"));
    setup.terminal.press(5, editorRow);
    setup.terminal.release(5, editorRow);
    setup.tui.renderNow();
    assert.equal(setup.copied.length, 0, "a plain click must not copy");
    assert.equal(editor.state.cursorCol, 5, "click positions the cursor");
    setup.tui.stop();
  });
});

test("editor: soft wraps in the input box join on copy", async () => {
  await withInstalled(async () => {
    const text = "editor input that is long enough to soft wrap at this width for sure";
    const setup = await setupAltScreen({ columns: 40, rows: 24 });
    const doc = new setup.Container();
    doc.addChild(makeMarkdown(setup, "transcript line"));
    const editor = makeEditor(setup, text);
    setup.tui.setLayoutRoot(buildChatLayout(setup, editor, doc));
    const screen = renderScreen(setup);
    const first = screen.findIndex((row) => row.includes("editor input"));
    const last = screen.findIndex((row) => row.includes("for sure"));
    assert.ok(first > 0 && last > first, `editor rows not found: ${JSON.stringify(screen)}`);
    await selectAndCopy(setup, { x: 0, y: first }, { x: 39, y: last });
    assert.equal(setup.copied.at(-1), text);
    setup.tui.stop();
  });
});

test("editor: soft wraps in the input box join on copy with editor padding", async () => {
  await withInstalled(async () => {
    const text = "editor input that is long enough to soft wrap at this width for sure";
    for (const paddingX of [1, 2]) {
      const setup = await setupAltScreen({ columns: 40, rows: 24 });
      const doc = new setup.Container();
      doc.addChild(makeMarkdown(setup, "transcript line"));
      const editor = makeEditor(setup, text, { paddingX });
      setup.tui.setLayoutRoot(buildChatLayout(setup, editor, doc));
      const screen = renderScreen(setup);
      const first = screen.findIndex((row) => row.trimStart().startsWith("editor input"));
      const last = screen.findIndex((row) => row.includes("for sure"));
      assert.ok(first > 0 && last > first, `paddingX ${paddingX}: editor rows not found: ${JSON.stringify(screen)}`);
      await selectAndCopy(setup, { x: 0, y: first }, { x: 39, y: last });
      assert.equal(setup.copied.at(-1), text, `paddingX ${paddingX}`);
      setup.tui.stop();
    }
  });
});

test("editor: multi-line input keeps hard newlines", async () => {
  await withInstalled(async () => {
    const text = "first line long enough to soft wrap at this narrow width for sure\nsecond line";
    const setup = await setupAltScreen({ columns: 40, rows: 24 });
    const doc = new setup.Container();
    doc.addChild(makeMarkdown(setup, "transcript line"));
    const editor = makeEditor(setup, text);
    setup.tui.setLayoutRoot(buildChatLayout(setup, editor, doc));
    const screen = renderScreen(setup);
    const first = screen.findIndex((row) => row.includes("first line"));
    const last = screen.findIndex((row) => row.includes("second line"));
    assert.ok(first > 0 && last > first, `editor rows not found: ${JSON.stringify(screen)}`);
    await selectAndCopy(setup, { x: 0, y: first }, { x: 39, y: last });
    assert.equal(setup.copied.at(-1), text);
    setup.tui.stop();
  });
});

test("editor: unrecorded editor copy matches pi behavior (record empty via fresh instance)", async () => {
  // An editor rendered before install has no record; selecting its rows must
  // produce exactly what unpatched pi copies.
  const text = "editor input that is long enough to soft wrap at this width for sure";
  await uninstallPiTrueCopy();
  const baselineSetup = await setupAltScreen({ columns: 40, rows: 24 });
  const baselineDoc = new baselineSetup.Container();
  baselineDoc.addChild(makeMarkdown(baselineSetup, "transcript line"));
  const baselineEditor = makeEditor(baselineSetup, text);
  baselineSetup.tui.setLayoutRoot(buildChatLayout(baselineSetup, baselineEditor, baselineDoc));
  const baselineScreen = renderScreen(baselineSetup);
  const first = baselineScreen.findIndex((row) => row.includes("editor input"));
  const last = baselineScreen.findIndex((row) => row.includes("for sure"));
  await selectAndCopy(baselineSetup, { x: 0, y: first }, { x: 39, y: last });
  const baselineText = baselineSetup.copied.at(-1);
  assert.notEqual(baselineText, text, "baseline keeps the wrapped rows separate");
  baselineSetup.tui.stop();

  await installPiTrueCopy();
  try {
    // A different editor instance rendered with the hooks installed records
    // its rows; a selection that starts mid-row falls back to pi's slicing.
    const setup = await setupAltScreen({ columns: 40, rows: 24 });
    const doc = new setup.Container();
    doc.addChild(makeMarkdown(setup, "transcript line"));
    const editor = makeEditor(setup, text);
    setup.tui.setLayoutRoot(buildChatLayout(setup, editor, doc));
    const screen = renderScreen(setup);
    const row = screen.findIndex((r) => r.includes("editor input"));
    await selectAndCopy(setup, { x: 2, y: row }, { x: 20, y: row });
    assert.equal(setup.copied.at(-1), baselineScreen[row].slice(2, 21).trimEnd());
    setup.tui.stop();
  } finally {
    uninstallPiTrueCopy();
  }
});

test("editor: a force-broken long token joins without dropping characters", async () => {
  await withInstalled(async () => {
    const token = "loremipsumdolorsitamet".repeat(4);
    const text = `before ${token} after`;
    const setup = await setupAltScreen({ columns: 40, rows: 24 });
    const doc = new setup.Container();
    doc.addChild(makeMarkdown(setup, "transcript line"));
    const editor = makeEditor(setup, text);
    setup.tui.setLayoutRoot(buildChatLayout(setup, editor, doc));
    const screen = renderScreen(setup);
    const first = screen.findIndex((row) => row.includes("before"));
    const last = screen.findIndex((row) => row.includes("after"));
    assert.ok(first > 0 && last > first, `editor rows not found: ${JSON.stringify(screen)}`);
    await selectAndCopy(setup, { x: 0, y: first }, { x: 39, y: last });
    assert.equal(setup.copied.at(-1), text);
    setup.tui.stop();
  });
});

test("editor: a wrapped line ending in whitespace still joins", async () => {
  await withInstalled(async () => {
    const text = "editor input that is long enough to soft wrap at this width ";
    const setup = await setupAltScreen({ columns: 40, rows: 24 });
    const doc = new setup.Container();
    doc.addChild(makeMarkdown(setup, "transcript line"));
    const editor = makeEditor(setup, text);
    setup.tui.setLayoutRoot(buildChatLayout(setup, editor, doc));
    const screen = renderScreen(setup);
    const first = screen.findIndex((row) => row.includes("editor input"));
    const last = screen.findIndex((row) => row.includes("width"));
    assert.ok(first > 0 && last > first, `editor rows not found: ${JSON.stringify(screen)}`);
    await selectAndCopy(setup, { x: 0, y: first }, { x: 39, y: last });
    assert.equal(setup.copied.at(-1), text.trimEnd());
    setup.tui.stop();
  });
});
