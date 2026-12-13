/** Builds a TuiAltScreen against the installed pi-tui with a fake terminal. */
import { loadHost } from "../../../src/features/copy/surface.ts";
import { FakeTerminal } from "./fake-terminal.ts";
import { editorTheme, flushMicrotasks, identityTheme } from "./themes.ts";
/* eslint-disable @typescript-eslint/no-explicit-any */

export interface SetupOptions {
  columns: number;
  rows?: number;
}

export interface SetupResult {
  tui: any;
  terminal: FakeTerminal;
  copied: string[];
  Markdown: any;
  Text: any;
  Editor: any;
  Container: any;
  VStack: any;
  ScrollView: any;
  host: Awaited<ReturnType<typeof loadHost>>;
}

export async function setupAltScreen(options: SetupOptions): Promise<SetupResult> {
  const host = await loadHost();
  const terminal = new FakeTerminal(options.columns, options.rows ?? 24);
  const copied: string[] = [];
  const tui = new host.classes.TuiAltScreen(terminal, false, undefined, {
    mouse: true,
    copyOnSelect: true,
    copySelection: async (text: string) => {
      copied.push(text);
      return true;
    },
  });
  tui.start();
  return {
    tui,
    terminal,
    copied,
    Markdown: host.classes.Markdown,
    Text: host.classes.Text,
    Editor: host.classes.Editor,
    Container: host.classes.Container,
    VStack: host.classes.VStack,
    ScrollView: host.classes.ScrollView,
    host,
  };
}

/** pi's fullscreen layout: transcript ScrollView on top, editor dock below. */
export function buildChatLayout(setup: SetupResult, editor: any, doc: any): any {
  const transcript = new setup.host.classes.ScrollView(doc, {
    follow: "end",
    primary: true,
    overscroll: "chain",
    scrollbar: "auto",
  });
  const dock = new setup.host.classes.VStack([{ component: editor, shrink: 1, minSize: 3 }]);
  return new setup.host.classes.VStack([
    { component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
    { component: dock, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
  ]);
}

export function makeEditor(setup: SetupResult, text: string, options: { paddingX?: number } = {}): any {
  const editor = new setup.Editor(setup.tui, editorTheme, { paddingX: options.paddingX ?? 0 });
  editor.setText(text);
  // setText leaves the cursor at the end of the input; tests start from a fresh input.
  editor.state.cursorLine = 0;
  editor.state.cursorCol = 0;
  return editor;
}

export function makeMarkdown(setup: SetupResult, text: string, paddingX = 1): any {
  return new setup.Markdown(text, paddingX, 0, identityTheme);
}

export function makeTextComponent(
  setup: SetupResult,
  text: string,
  options: { paddingX?: number; paddingY?: number } = {},
): any {
  return new setup.Text(text, options.paddingX ?? 1, options.paddingY ?? 1);
}

export function renderScreen(setup: SetupResult): string[] {
  setup.tui.renderNow();
  return setup.tui.getScreenLines().map((line: string) =>
    setup.host.utils.stripTerminalSequences(line).trimEnd(),
  );
}

/** Select a screen rectangle with the mouse and wait for the copy. */
export async function selectAndCopy(
  setup: SetupResult,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Promise<void> {
  setup.terminal.press(from.x, from.y);
  setup.tui.renderNow();
  setup.terminal.drag(to.x, from.y);
  if (to.y !== from.y) {
    setup.terminal.drag(to.x, to.y);
  }
  setup.terminal.release(to.x, to.y);
  setup.tui.renderNow();
  await flushMicrotasks();
}

/** Index of the last non-empty row of a stripped screen (blank rows are padding). */
export function lastContentRowIndex(screen: string[]): number {
  for (let i = screen.length - 1; i >= 0; i--) {
    if (screen[i] !== "") return i;
  }
  return -1;
}

/** A run of reverse-video cells on one raw screen line (pi paints the selection that way). */
export interface HighlightSpan {
  /** First screen column of the run. */
  column: number;
  text: string;
}

/** Reverse-video runs of one raw line from `getScreenLines()`, styling kept out of `text`. */
export function highlightSpans(line: string): HighlightSpan[] {
  const spans: HighlightSpan[] = [];
  let column = 0;
  let reverse = false;
  let current: HighlightSpan | undefined;
  for (let index = 0; index < line.length; ) {
    const ansi = /^\x1b\[([0-9;]*)m/.exec(line.slice(index));
    if (ansi) {
      for (const part of ansi[1].split(";")) {
        const code = Number(part === "" ? "0" : part);
        if (code === 0 || code === 27) reverse = false;
        else if (code === 7) reverse = true;
      }
      index += ansi[0].length;
      continue;
    }
    const char = line[index];
    if (reverse) {
      current ??= { column, text: "" };
      current.text += char;
    } else if (current) {
      spans.push(current);
      current = undefined;
    }
    column += 1;
    index += 1;
  }
  if (current) spans.push(current);
  return spans;
}

/** Click `count` times at one point (double click = 2, triple = 3) and wait for the copy. */
export async function clickAndCopy(setup: SetupResult, point: { x: number; y: number }, count = 2): Promise<void> {
  for (let index = 0; index < count; index++) {
    setup.terminal.press(point.x, point.y);
    setup.tui.renderNow();
    setup.terminal.release(point.x, point.y);
    setup.tui.renderNow();
  }
  await flushMicrotasks();
}

/** Raw lines of the last frame (styling and highlight included). */
export function rawScreen(setup: SetupResult): string[] {
  setup.tui.renderNow();
  return setup.tui.getScreenLines();
}
