/**
 * Regular mode, integration against installed pi-tui: render real Markdown,
 * Text and Editor components into a TuiMainScreen with a fake terminal, build
 * the text a terminal selection would copy from the rendered rows (trailing
 * whitespace trimmed, partial first/last lines sliced) and assert what
 * resolveCopiedText makes of it.
 *
 * A terminal owns the selection in regular mode, so the copied text is
 * reconstructed from the screen instead of driven through pi's selection code.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadHost } from "../../src/features/copy/surface.ts";
import {
  getRecord,
  installPiTrueCopy,
  isSelectionLayerInstalled,
  tuiModeOf,
  uninstallPiTrueCopy,
} from "../../src/features/copy/install.ts";
import { resolveCopiedText } from "../../src/features/copy/text-resolve.ts";
import { FakeTerminal } from "./helpers/fake-terminal.ts";
import { editorTheme, identityTheme } from "./helpers/themes.ts";
/* eslint-disable @typescript-eslint/no-explicit-any */

interface Regular {
  tui: any;
  terminal: FakeTerminal;
  Markdown: any;
  Text: any;
  Editor: any;
  host: Awaited<ReturnType<typeof loadHost>>;
}

async function setupRegular(columns: number, rows = 24): Promise<Regular> {
  const host = await loadHost();
  const terminal = new FakeTerminal(columns, rows);
  const tui = new (host.classes as any).TuiMainScreen(terminal, false, undefined);
  tui.start();
  // Only the frame the test triggers: start() may have written an empty one.
  terminal.written = [];
  return { tui, terminal, Markdown: host.classes.Markdown, Text: host.classes.Text, Editor: host.classes.Editor, host };
}

/** Strips terminal-level noise (sync markers, OSC 8 links, cursor markers) from a written line. */
function cleanTerminalLine(line: string): string {
  let out = "";
  for (let i = 0; i < line.length; ) {
    if (line[i] === "\x1b") {
      const next = line[i + 1];
      if (next === "[") {
        let j = i + 2;
        while (j < line.length && !(line[j] >= "@" && line[j] <= "~")) j += 1;
        i = j + 1;
        continue;
      }
      if (next === "]" || next === "_") {
        const end = line.indexOf("\x07", i + 2);
        i = end < 0 ? line.length : end + 1;
        continue;
      }
      i += 2;
      continue;
    }
    out += line[i];
    i += 1;
  }
  return out.replace(/\s+$/u, "");
}

/** The rows of the last frame, as the terminal shows them (padding trimmed). */
function screenRows(regular: Regular): string[] {
  const frame = regular.terminal.written.join("");
  return frame.split("\r\n").map(cleanTerminalLine);
}

/** What the terminal copies for a rectangle: partial first/last lines, rows joined by "\n". */
function terminalCopy(rows: string[], from: { row: number; col: number }, to?: { row: number; col: number }): string {
  const last = to ?? { row: from.row, col: rows[from.row].length };
  const out: string[] = [];
  for (let row = from.row; row <= last.row; row++) {
    const start = row === from.row ? from.col : 0;
    const end = row === last.row ? last.col : rows[row].length;
    out.push(rows[row].slice(start, end).trimEnd());
  }
  return out.join("\n");
}

function resolve(regular: Regular, copied: string): string | undefined {
  const record = getRecord();
  assert.ok(record, "copy must be installed");
  return resolveCopiedText(copied, record as NonNullable<ReturnType<typeof getRecord>>, regular.host.utils);
}

function findRow(rows: string[], needle: string, from = 0): number {
  const index = rows.findIndex((row, at) => at >= from && row.includes(needle));
  assert.ok(index >= 0, `row with ${JSON.stringify(needle)} not found in ${JSON.stringify(rows)}`);
  return index;
}

async function withRegular(fn: () => Promise<void>): Promise<void> {
  await uninstallPiTrueCopy();
  const result = await installPiTrueCopy({ mode: "regular" });
  assert.equal(result.ok, true, result.reason);
  try {
    await fn();
  } finally {
    uninstallPiTrueCopy();
  }
}

test("regular install records render hooks only and leaves the selection layer out", async () => {
  await uninstallPiTrueCopy();
  const result = await installPiTrueCopy({ mode: "regular" });
  assert.equal(result.ok, true, result.reason);
  try {
    assert.ok(getRecord(), "record available");
    assert.equal(isSelectionLayerInstalled(), false, "no TuiAltScreen hooks in regular mode");
  } finally {
    uninstallPiTrueCopy();
  }
});

test("regular: every editor render reports the live TUI (runtime mode detection)", async () => {
  await uninstallPiTrueCopy();
  const seen: unknown[] = [];
  const result = await installPiTrueCopy({ mode: "regular", onEditorTui: (tui) => seen.push(tui) });
  assert.equal(result.ok, true, result.reason);
  try {
    const regular = await setupRegular(40, 16);
    const editor = new regular.Editor(regular.tui, editorTheme, { paddingX: 1 });
    editor.setText("a line");
    regular.tui.addChild(editor);
    regular.tui.renderNow();
    assert.ok(seen.length > 0, "the editor render hands over its TUI");
    assert.equal(tuiModeOf(seen[0]), "regular");
    regular.tui.stop();
  } finally {
    uninstallPiTrueCopy();
  }
});

test("regular: a wrapped Markdown paragraph is joined from the screen rows", async () => {
  await withRegular(async () => {
    const prose =
      "A paragraph long enough to wrap more than once at forty columns, with words separated by single spaces.";
    const regular = await setupRegular(40, 16);
    regular.tui.addChild(new regular.Markdown(prose, 1, 0, identityTheme));
    regular.tui.renderNow();
    const rows = screenRows(regular);
    const first = findRow(rows, "A paragraph");
    const last = findRow(rows, "separated by single spaces");
    assert.ok(last > first, `expected a wrap: ${JSON.stringify(rows)}`);
    assert.equal(resolve(regular, terminalCopy(rows, { row: first, col: 0 }, { row: last, col: 40 })), prose);
    regular.tui.stop();
  });
});

test("regular: a CJK paragraph is joined without adding spaces", async () => {
  await withRegular(async () => {
    const prose = "今天是个非常好的日子用于测试终端里的软换行复制行为和剪贴板监听";
    const regular = await setupRegular(24, 14);
    regular.tui.addChild(new regular.Markdown(prose, 1, 0, identityTheme));
    regular.tui.renderNow();
    const rows = screenRows(regular);
    const first = findRow(rows, "今天是个");
    const last = findRow(rows, "行为和剪贴板监听");
    assert.ok(last > first, `expected a wrap: ${JSON.stringify(rows)}`);
    assert.equal(resolve(regular, terminalCopy(rows, { row: first, col: 0 }, { row: last, col: 24 })), prose);
    regular.tui.stop();
  });
});

test("regular: a Text component (a user message) is joined", async () => {
  await withRegular(async () => {
    const text = "a user message long enough to wrap at thirty columns for the test";
    const regular = await setupRegular(30, 14);
    regular.tui.addChild(new regular.Text(text, 1, 0));
    regular.tui.renderNow();
    const rows = screenRows(regular);
    const first = findRow(rows, "a user message");
    const last = findRow(rows, "for the test");
    assert.ok(last > first);
    assert.equal(resolve(regular, terminalCopy(rows, { row: first, col: 0 }, { row: last, col: 30 })), text);
    regular.tui.stop();
  });
});

test("regular: a list item and a blockquote keep their markers and lose the continuation prefix", async () => {
  await withRegular(async () => {
    const source = [
      "- an item long enough that it wraps over several rows of this terminal",
      "",
      "> a quoted paragraph that also needs more than one row to fit",
    ].join("\n");
    const regular = await setupRegular(34, 18);
    regular.tui.addChild(new regular.Markdown(source, 1, 0, identityTheme));
    regular.tui.renderNow();
    const rows = screenRows(regular);
    const listFirst = findRow(rows, "- an item");
    const quoteFirst = findRow(rows, "│ a quoted");
    const quoteLast = findRow(rows, "to fit");
    assert.ok(quoteLast > quoteFirst);
    assert.equal(
      resolve(regular, terminalCopy(rows, { row: listFirst, col: 0 }, { row: quoteFirst - 2, col: 34 })),
      "- an item long enough that it wraps over several rows of this terminal",
    );
    assert.equal(
      resolve(regular, terminalCopy(rows, { row: quoteFirst, col: 0 }, { row: quoteLast, col: 34 })),
      "│ a quoted paragraph that also needs more than one row to fit",
    );
    regular.tui.stop();
  });
});

test("regular: a long code-block line comes back as one source line", async () => {
  await withRegular(async () => {
    const line = "const value = someLongCall(alpha, beta, gamma, delta, epsilon);";
    const regular = await setupRegular(30, 14);
    regular.tui.addChild(new regular.Markdown("```\n" + line + "\n```", 1, 0, identityTheme));
    regular.tui.renderNow();
    const rows = screenRows(regular);
    const first = findRow(rows, "const value");
    const last = findRow(rows, "epsilon);");
    assert.ok(last > first, `expected the code line to wrap: ${JSON.stringify(rows)}`);
    // Same contract as fullscreen (markdown-wraps.test.ts): a code block is
    // rendered with a two-space indent, and the copy keeps it.
    assert.equal(resolve(regular, terminalCopy(rows, { row: first, col: 0 }, { row: last, col: 30 })), "  " + line);
    regular.tui.stop();
  });
});

test("regular: a wrapped input-box line is joined from the editor rows", async () => {
  await withRegular(async () => {
    const line = "zulu " + Array.from({ length: 20 }, (_, index) => `w${index}`).join(" ") + " quebec";
    const regular = await setupRegular(40, 16);
    const editor = new regular.Editor(regular.tui, editorTheme, { paddingX: 1 });
    editor.setText(line);
    regular.tui.addChild(editor);
    regular.tui.renderNow();
    const rows = screenRows(regular);
    const first = findRow(rows, "zulu");
    const last = findRow(rows, "quebec");
    assert.ok(last > first, `expected the box to wrap: ${JSON.stringify(rows)}`);
    assert.equal(resolve(regular, terminalCopy(rows, { row: first, col: 0 }, { row: last, col: 40 })), line);
    regular.tui.stop();
  });
});

test("regular: a partial first line (selection started mid-row) keeps its text", async () => {
  await withRegular(async () => {
    const prose = "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo";
    const regular = await setupRegular(30, 14);
    regular.tui.addChild(new regular.Text(prose, 1, 0));
    regular.tui.renderNow();
    const rows = screenRows(regular);
    const first = findRow(rows, "alpha bravo");
    const last = findRow(rows, "juliet kilo");
    assert.ok(last > first);
    const copied = terminalCopy(rows, { row: first, col: 8 }, { row: last, col: 30 });
    assert.equal(resolve(regular, copied), prose.slice(7));
    regular.tui.stop();
  });
});

test("regular: an unrecorded row is left untouched", async () => {
  await withRegular(async () => {
    const regular = await setupRegular(40, 14);
    regular.tui.addChild(new regular.Markdown("prose\n\n---\n\nmore prose", 1, 0, identityTheme));
    regular.tui.renderNow();
    const rows = screenRows(regular);
    const rule = findRow(rows, "─");
    assert.equal(resolve(regular, terminalCopy(rows, { row: rule, col: 0 }, { row: rule, col: 40 })), undefined);
    regular.tui.stop();
  });
});

const TABLE = [
  "| Name | Description |",
  "|---|---|",
  "| alpha | a fairly long cell description that wraps inside its column |",
  "| beta | short |",
].join("\n");

/** Character columns of each cell of a rendered table row, padding included. */
function cellSpans(row: string): Array<{ start: number; end: number }> {
  const borders: number[] = [];
  for (let index = 0; index < row.length; index++) if (row[index] === "│") borders.push(index);
  return borders.slice(0, -1).map((start, index) => ({ start: start + 2, end: borders[index + 1] - 1 }));
}

test("regular: a table cell copied from the screen becomes the cell's text", async () => {
  await withRegular(async () => {
    const regular = await setupRegular(40, 18);
    regular.tui.addChild(new regular.Markdown(TABLE, 1, 0, identityTheme));
    regular.tui.renderNow();
    const rows = screenRows(regular);
    const first = findRow(rows, "alpha");
    const last = findRow(rows, "inside its column");
    const cells = cellSpans(rows[first]);
    // Drag inside column 1 from its upper line to the cell's last line.
    const copied = terminalCopy(rows, { row: first, col: cells[1].start }, { row: last, col: cells[1].end });
    assert.equal(resolve(regular, copied), "a fairly long cell description that wraps inside its column");
    regular.tui.stop();
  });
});

test("regular: cells across a table row become TSV", async () => {
  await withRegular(async () => {
    const regular = await setupRegular(40, 18);
    regular.tui.addChild(new regular.Markdown(TABLE, 1, 0, identityTheme));
    regular.tui.renderNow();
    const rows = screenRows(regular);
    const row = findRow(rows, "alpha");
    const copied = terminalCopy(rows, { row, col: 0 }, { row, col: 40 });
    assert.equal(resolve(regular, copied), "alpha\ta fairly long cell description that wraps inside its column");
    regular.tui.stop();
  });
});

test("regular: a rows-by-columns table selection becomes TSV, borders skipped", async () => {
  await withRegular(async () => {
    const regular = await setupRegular(40, 18);
    regular.tui.addChild(new regular.Markdown(TABLE, 1, 0, identityTheme));
    regular.tui.renderNow();
    const rows = screenRows(regular);
    const first = findRow(rows, "alpha");
    const last = findRow(rows, "beta");
    const copied = terminalCopy(rows, { row: first, col: 0 }, { row: last, col: 40 });
    assert.equal(
      resolve(regular, copied),
      "alpha\ta fairly long cell description that wraps inside its column\nbeta\tshort",
    );
    regular.tui.stop();
  });
});
