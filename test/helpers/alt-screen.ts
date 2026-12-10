/** Builds a TuiAltScreen against the installed pi-tui with a fake terminal. */
import { loadHost } from "../../src/host.ts";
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
