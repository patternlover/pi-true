# pi-true — design

Verified against `@earendil-works/pi-tui` and `@earendil-works/pi-coding-agent` 1.9.1 on 2026-12-13,
1.10.0 on 2026-12-14 and 1.11.0 on 2026-12-25 (unit, integration and real-pi e2e).

One pi package, two features: **copy** (a selection copies text, not screen rows — in fullscreen the
selection is ours, in regular mode the clipboard is rewritten after the terminal copied) and **edit**
(pi's input box has a real selection). They share one entry point, one host, one preferences file and
one `/true` menu, and one compatibility suite that a pi release breaks first.

## Package layout

```text
extensions/index.ts       the only export default: host, settings, features, /true
src/host.ts               Host (clipboard, theme style, warnings, cursor, settings) + versions
src/settings.ts           ~/.pi/agent/pi-true.json
src/menu.ts               /true: a SettingsList over the features
src/features/types.ts     the Feature contract
src/features/runner.ts    probe/start/stop, isolation, toggles, persistence
src/features/copy/        the copy fix, in detail:
  install.ts              probe/targets, mode-aware install, selection layer on/off
  hooks/                  Markdown, Text, Editor recording; TuiAltScreen selection layer
  record.ts               the bounded LRU keyed by rendered row text
  resolve.ts              fullscreen: rebuild the selected text from rows + spans
  text-resolve.ts         regular mode: rebuild a clipboard text from rows
  clipboard-watch.ts      regular mode: the platform clipboard backends
  table-select.ts, tsv.ts, wrap.ts, memo.ts, surface.ts, patch.ts
src/features/edit/        the input box editor
src/shared/               style, cursor, word rule — what both features read
test/<feature>/           tests per feature; test/*.test.ts for the package itself
```

A feature is a folder in `src/features/` exporting a `Feature` plus one line in `FEATURES`
(`extensions/index.ts`).

## Module lookup

Both the classes and pi's version come from the bare specifiers
`@earendil-works/pi-tui` and `@earendil-works/pi-coding-agent`. pi maps those names to its own
copies — "so extensions share Pi's classes and registries" (docs/extensions.md, *Available
Imports*) — which is the only mechanism that survives every install layout: a global npm
install, the release directory under `~/.pi/agent/install/releases/<version>` (where pi-tui is a
sibling of pi-coding-agent, not nested inside it), a checkout. No `which pi`, no install-root
guessing, no deep `dist/` imports, no environment override. Outside pi the same specifiers
resolve to the devDependency, so the tests exercise the same code path as the extension.

Pi-tui's index is the whole usable surface: `Markdown`, `Text`, `Editor`, `TuiAltScreen`,
`VStack`, `ScrollView`, `Container`, `SettingsList`, and the utils `wrapTextWithAnsi`,
`stripTerminalSequences`, `visibleWidth`. `wordWrapLine` and `getScrollViewBox` are *not*
exported, so the hooks no longer depend on them (see the hook table).

## Version

`VERSION`, re-exported by `@earendil-works/pi-coding-agent`, and nothing else. When the export is
missing the version is `unknown`; the filesystem is never consulted. pi-true's own version (shown in
the menu) is read once from the package's `package.json` relative to `import.meta.url`.

## The feature contract

```ts
interface Feature {
  name: "copy" | "edit";
  title: string;
  description: string;
  level: 2 | 3 | 4;
  probe(): string[];                                   // missing members; empty = supported
  start(host: Host, ctx: ExtensionContext): void | Promise<void>;
  stop(host: Host): void;                              // idempotent
}
```

- `level` says how deep the feature reaches into pi: **2** public API only, **3** classes pi-tui
  exports, **4** private members of those classes (instance fields, prototype methods, their arity).
  Both features are level 4 today: copy patches private prototype methods, edit reads private Editor
  fields.
- `probe()` runs before `start()` and is synchronous. copy's is satisfied by the pi-tui import the
  entry point awaits before registering handlers (pi awaits an async factory, docs/extensions.md);
  edit's checks the `CustomEditor` prototype and then checks instance fields on the first editor pi
  builds, because those fields exist only on an instance.
- The runner calls `probe()`; a non-empty result, or a `start()` that throws, leaves **that** feature
  off with **one** warning naming it, and the other features still start. Nothing is half-applied:
  copy's install is all-or-nothing, and a failed edit leaves pi's default editor.
- `stop()` undoes what `start()` changed outside pi's own state: copy unpatches the prototypes, edit
  restores the default editor (only if our factory is still the installed one).

## Preferences

`~/.pi/agent/pi-true.json` (pi's agent dir via `getAgentDir()`, else `~/.pi/agent`; the path is
injectable for tests):

```json
{ "features": { "copy": true, "edit": true } }
```

Both features are on by default. A missing file, unreadable JSON, or a value that is not a boolean
means the default for that feature; unknown keys are dropped. Writes are atomic: a temporary file
next to the target, then a rename. A toggle stores the **preference**, not the outcome — a feature
this pi cannot support stays wanted, so a later pi release turns it on without the user repeating the
choice.

## Settings panel: `option+,` and `/true`

Opened by the `/true` command or the `alt+,` shortcut (`pi.registerShortcut`, "option+," on a Mac,
as `cmd+,` opens an app's settings; Ghostty needs `keybind = alt+comma=text:\x1b[44;3u` on non-U.S.
layouts). Both call the same function, which reads the live session.
`ctx.ui.custom` with a `SettingsList` (`@earendil-works/pi-tui`), themed with
`getSettingsListTheme()`. One row per feature, values `on`/`off`; the description of the selected row
is its status: `active`, `off`, `off: <why start failed>`, or
`not supported on pi <version>: missing <members>`. The last line carries `pi 1.11.0 · pi-true 0.2.0 · open with option+, or /true`.
Enter/space cycles on/off: the runner stops or starts the feature at once, updates the row, and writes
the preferences file. Escape closes. The command is registered once; its handler reads the live
session, so a reload or a new session does not stale it. No other UI anywhere.

## Modes

`copy` works in both of pi's TUI modes, and the split is decided from the live TUI at
`session_start` (and again on every editor render, see below):

| live TUI | install | copy path |
| --- | --- | --- |
| `TuiAltScreen` (`mode: "fullscreen"`) | render hooks + the TuiAltScreen selection layer | pi builds the selection text; the hooks replace it with the resolved one |
| `TuiMainScreen` (`mode: "regular"`) | render hooks only | the terminal copies; the clipboard watcher compares the clipboard with the record and rewrites it |
| the probe found no live TUI | every hook, no mode check | never runs |
| another class | nothing, one warning | — |

The live instance comes from the same `setWidget` probe as before. `TuiMainScreen` is exported by
pi-tui, so `instanceof` distinguishes "our regular TUI" from a second pi-tui copy exactly like the
fullscreen check does.

`/settings` can switch the mode in a running session: pi recreates the renderer and keeps the
component tree, so the editor instance and its `tui` (pi's stable proxy, whose target changes) stay
valid. The patched `Editor.prototype.render` hands that TUI to the feature on every frame; a mode
change is acted on at once — the selection layer is installed or removed and the watcher is
started or stopped. A new session always classifies the mode again at `session_start` anyway.

The record is larger in regular mode because rows stay reachable in the scrollback: 16 384 entries
(`REGULAR_CAPACITY`) instead of 4 096. The resolver works off the record's keys, so it needs them
all; the bound is what makes the memory predictable.

## copy: record at render, resolve at copy

Never guess from the copied text. While pi renders, record provenance for the rows it emits;
when pi builds the selection text, consult the record.

Hook points (all private, all checked before install):

| Hook | Records |
| --- | --- |
| `Markdown.prototype.renderBlock` (arity 5) | per rendered row of a top-level block: wrap pairs + the decoration prefix to strip |
| `Markdown.prototype.wrapCellText` (arity 2) | during `renderTable`: column widths and cell source text |
| `Text.prototype.render` (arity 1) | wrap pairs, as above |
| `Editor.prototype.render` (arity 1) | wrap pairs for the input box, derived from the layout lines captured below; also hands the live TUI to the feature (mode changes) |
| `Editor.prototype.getVisualLayout` (arity 1) | capture only: stores the layout rows the renderer just produced, so wrap pairs come from what pi laid out, not from re-running the wrapper |
| `TuiAltScreen.prototype.getActiveSelectionText` | replaced: copy the selection plan (one cell or a rectangle of cells); fall back to rebuilding text from selected rows, then to the original for unrecorded rows |
| `TuiAltScreen.prototype.getWordSelection` (arity 1) | replaced for recorded cells: a double click selects the whole cell |
| `TuiAltScreen.prototype.getLineSelection` (arity 1) | replaced for recorded table rows: a triple click selects the whole row |
| `TuiAltScreen.prototype.getSelectionBounds` (arity 0) | widens a live selection to the whole cell rows it covers, and cuts its columns to the covered cells |
| `TuiAltScreen.prototype.getSelectionColumns` (arity 3) | cuts each line to the covered cells: content coordinates when copying, screen coordinates when painting the highlight |

`renderToken`, `renderList`, `renderTable`, `getStylePrefix`, `getOrderedListMarker` and
`getUnorderedListMarker` are re-called for derivation only, never patched. The source line of a selected row comes from the
instance's own private `getSelectionSourceLine(point)` — the accessor the original implementation
uses — so the extension never touches pi-tui's layout internals to find out what a row contains.
Every derived row is compared against the row pi actually rendered: any mismatch means nothing is
recorded for that block, so the copy stays pi's.

Editor wrap pairs: `getVisualLayout` returns `{ rows }`, one entry per visual row carrying the
chunk text (`getVisualLayout` replaced `layoutText` in pi 1.11; its rows' source indices are not
used). The hook therefore rebuilds the grouping by slicing the logical line: each layout row is a contiguous
slice of it, in order, and the whitespace between consecutive slices is the joiner the wrapper
dropped. A trailing whitespace-only chunk is attached only when its text matches exactly; when
the row count or the slicing does not line up, nothing is recorded.

The record is keyed by the rendered row string (after `stripTerminalSequences`, trailing
whitespace trimmed), held in a bounded LRU (capacity 4096 fullscreen, 16384 regular mode — see
*Modes*) so it cannot grow without limit. Each entry is owned by the render site that recorded it;
a re-render retracts that owner's previous entries. Two rows with identical text share one entry,
and the last render wins.

## copy: selection layer, cells not characters (fullscreen)

The text layer alone cannot make tables feel like cells, because pi shapes the
highlight and the copied text from the same selection: a character rectangle
paints characters, and a double click selects a word. So the four selection
members above are patched too, and they all read one plan computed from the
record (`src/features/copy/table-select.ts`):

- The anchor point's content row is looked up in the record. Only a
  `tableRow` entry inside a column x-range makes a plan; a press on prose, on a
  border row, on the outer margin or in a cell with no record changes nothing
  and pi's own selection stays.
- The plan is the anchor's cell when the focus lands in the same cell
  (`kind: "cell"`: the cell's source text, in-cell wraps already rejoined),
  otherwise a rectangle of whole cells (`kind: "rect"`: TSV). The focus is
  clamped to the table: the nearest column, the nearest cell row, a border row
  resolving to the cell row above it.
- `getSelectionBounds` returns the plan's first and last content row and its
  column window, so pi paints and copies every line of the covered cell rows
  and nothing outside them.
- `getSelectionColumns` returns that window for every row of the plan, trimmed
  to its last non-space character (the cell padding is not highlighted) and
  empty for border rows (the frame is not highlighted). pi calls it with
  screen columns when painting and with content columns when copying; both are
  offset from the bounds by the same amount, so one shift serves both.
- The plan is cached per anchor/focus pair, which is one entry per drag step.

A rectangle's inner separators (`│` between two covered cells) fall inside one
contiguous highlight because pi's API cuts one range per line; the outer
borders and margins never do.

An entry is one of `pair` (this row soft-wraps into the next: `joiner`, `headPrefix`,
`contPrefix`, `nextKey`), `line` (a standalone row plus the decoration prefix to strip), or
`tableRow` / `tableBorder` (a row of a table, sharing one `TableGrid`). Joining strips the
decoration prefix of the next row first (`│ `, list indent, padding margin), otherwise the
margins produce doubled spaces; `nextKey` is checked at resolve time, so a different following
row never joins. Prefixes are stripped only when the selection starts at column 0.

A drag over the editor rows is an ordinary screen selection for pi (a plain click moves the cursor),
so when the edit feature is off the input box goes through the same record and resolve path, not a
separate mechanism. When edit is on, the editor handles the drag itself and pi's selection never sees
those rows; copy's editor hook keeps recording (harmless) so turning edit off mid-session needs no
reinstall.

Tables reached without a selection plan (a gesture that started outside a cell, or a record
retracted by a re-render) still resolve from the rows: the columns copied are the intersection,
over the selected rows, of the cell x-ranges the selection touches; a row with nothing selected
constrains nothing. Rows are joined with `\n`, cells with `\t`, and a selection mixing recorded
and unrecorded rows falls back to pi's text.

## copy in regular mode: the clipboard watcher

There is no selection object to hook: the terminal copies screen rows itself. pi-true records what it
renders (the same hooks, the same record) and watches the system clipboard. When a new text appears
that is made entirely of recorded rows, the clipboard is rewritten in place with the resolved text;
an unrecognised copy is left alone.

`src/features/copy/text-resolve.ts` (pure, `resolveCopiedText(text, record, utils)`) decides:

- lines are split on `\n` and trailing whitespace is trimmed (terminals trim their padding);
- every non-blank middle line must equal a recorded row key exactly; the first line may be a suffix
  of a key (the selection started mid-row), the last a prefix (it ended mid-row), and a single line
  an infix;
- an exact row beats a partial one; when several rows still match, the recorded `nextKey` chain
  decides, and if it does not, the copy is ambiguous and stays untouched;
- prose is rebuilt by the fullscreen resolver itself (`resolveProse`): pairs joined with the
  recorded joiner, decoration prefixes stripped only where the line starts at column 0, hard
  newlines kept;
- tables: the first and last table row give the start and end column (`row width - suffix width`,
  `prefix width`), which maps to a cell with the same geometry as the fullscreen layer
  (`table-select.ts`); one cell means that cell's whole text, anything wider is the rectangle of
  covered source rows and columns as TSV, border rows skipped. A copy mixing table rows with
  anything else is not a table selection;
- a result identical to the input is not a rewrite.

Partial lines that match more than `MAX_PARTIAL_CANDIDATES` (512) rows, and more than 4 096 candidate
chains, are treated as ambiguous: the record is keyed by row text, so a short fragment can match
thousands of rows and guessing would be worse than doing nothing.

`src/features/copy/clipboard-watch.ts` owns the backends. One long-lived child where possible:
`osascript -l JavaScript` on macOS (NSPasteboard `changeCount`, 250 ms), `wl-paste --watch` on
Wayland, `powershell -NoProfile` on Windows. X11 polls `xclip`/`xsel` every 500 ms. The chosen
backend, environment and spawner are injectable, so the decision and the file backend are tested on
every platform and the Darwin backend against the real pasteboard in the suite. Details:

- `PI_TRUE_CLIPBOARD_FILE=<path>` replaces the platform backend with a file: it is the clipboard for
  the tests and the e2e (no GUI, no real clipboard). Writes go back into the same file.
- Over SSH (`SSH_CONNECTION`/`SSH_TTY`) no backend is chosen: the clipboard lives on the client, and
  the reason is what `/true` shows.
- The content present when the watcher starts is not a change (a session does not rewrite a copy the
  user made earlier).
- Writes go through the host's clipboard write (pi's `copyToClipboard`), and the text we wrote is
  remembered so its read-back is not resolved again.
- A change is resolved after a 120 ms quiet period, so a burst of clipboard events resolves only the
  latest text.
- Nothing throws into pi. A backend that cannot start degrades to `regular mode: no clipboard
  watcher (<reason>)` in `/true`; a backend that keeps exiting is restarted at most three times,
  then switched off with one warning.
- Focus gating: in regular mode pi-true turns on terminal focus reports (`CSI ? 1004 h`, off again
  at stop) and reads `CSI I` / `CSI O` through `ctx.ui.onTerminalInput`, consuming them so they
  never reach the editor. A clipboard change seen while pi's terminal is not focused is another
  app's copy and is left alone (a word copied in a browser must not grow into a pi table cell). A
  terminal that never reports focus never blocks the watcher.
- The watcher dies with pi even without a shutdown (kill -9, closed terminal): the JXA loop stops
  when its parent becomes launchd (`getppid() === 1`), the PowerShell loop when pi's process is
  gone, and `wl-paste --watch` runs under an `sh` guard that kills it when `$PPID` disappears or on
  pi's own TERM. xclip/xsel polling runs from pi's own timer.

## edit: a real selection in the input box

A `CustomEditor` subclass set with `ctx.ui.setEditorComponent`. It keeps an anchor next to pi's
cursor, paints the range over pi's own render, and reuses pi's undo stack (adding a redo stack next
to it). If another extension has already replaced the editor, edit does not start and says so in one
warning.

- Keys: option for everything (undo, redo, cut, copy, paste, select all, word/paragraph selection,
  the settings panel), as cmd in a Mac app. `ctrl+arrows` are macOS Spaces, and option+letter types
  a symbol on non-U.S. layouts (`option+v` is `√`), so the README lists seven Ghostty keybinds that
  send alt; `ctrl+z` is pi's suspend again,
  `ctrl+x`/`ctrl+c` stay as aliases that act only on a selection.
- Undo reuses pi's undo stack; redo is a second stack cleared by any new edit.
- Colors come from the theme tokens at every render (`selectedBg`, `accent`), so `/theme` applies at
  once. The cursor is the terminal's own cursor as a bar: `src/shared/cursor.ts` (`BarCursor`, one per
  session on the Host) sends `CSI 5 SP q` and `OSC 12;#accent`, and on shutdown/exit restores shape,
  color and pi's setting. herdr 0.9.5 has no per-pane cursor color, so inside it the bar takes the
  terminal's `cursor-color`.
- The editor reaches Editor members that are private in the TypeScript types (`state`, `undoStack`,
  `getVisualLayout`, ...). The prototype ones are the feature probe; the instance ones are checked
  on the first editor pi builds, which restores the default editor and warns once if any is missing.
- Paste (`alt+v`): calls pi's own paste action (`onPasteImage`, bound to `app.clipboard.pasteImage`:
  files on macOS, images, text), so it pastes what `ctrl+v` would. pi inserts that through
  `insertTextAtCursor`, not `handleInput`, so the editor overrides `insertTextAtCursor`: with a
  selection it deletes it first and folds the two undo snapshots into one, so one undo brings the
  selected text back. Bracketed pastes (`cmd+v`) already replace the selection through `handleInput`.
- Multi-click: pi delivers `click` events (with `clickCount`) only on a release without motion, so a
  double press followed by a drag would otherwise be a character drag. The editor counts presses
  itself (same cell, within 500 ms, pi-tui's `DOUBLE_CLICK_INTERVAL_MS`): a second press selects the
  word under the pointer (pi's word rule), a third the line, and the drag then extends by whole words
  or lines, keeping the first one whichever way it goes (pi's own transcript rule,
  `TuiAltScreen.updateSelectionFocus`). Any motion resets the count. In the fullscreen transcript the
  same gesture is pi's own; in regular mode it is the terminal's.
- Paste markers (`[paste #1 +20 lines]`) are atomic: a selection that touches one takes the whole
  marker, and copy expands it to the pasted text.

## Interplay between copy and edit

- Fullscreen, edit on: a press inside the input box is consumed by the editor (`handleMouse`), so the
  transcript selection never starts there; the drag is a real selection and copy on release puts the
  logical text on the clipboard.
- Fullscreen, edit off: the same drag is pi's screen selection, and copy's editor record joins the
  soft wraps of the box, exactly as before the merge.
- Regular mode: the terminal owns the mouse and the selection, so edit works from the keyboard (the
  same keys, `handleMouse` simply never fires) and copy's watcher treats a copy of the box like any
  other recorded rows. The editor keeps recording its rows in every mode.
- Both combinations are covered by the pty e2e and by the unit tests, and both are switchable at
  runtime from `/true` (copy re-installs its idempotent patches; edit swaps the editor factory).

## Failure policy

- copy checks every render-hook target for existence and arity/shape before patching
  (`verifyRenderTargets`; `verifyTargets` also covers the selection layer when fullscreen), then
  patches all-or-nothing. A mismatch leaves the feature off, one warning
  (`pi-true: copy not supported on pi <version>: missing <members>`), and pi's copy behavior intact.
- The editor's private field shape (`state`, `scrollOffset`, `renderedVisibleLineCount`) is
  checked at record time, not at install: a mismatch silently skips recording for those rows
  (pi's copy stays).
- Runtime self-check at `session_start` for copy: the extension asks for the live TUI instance and
  confirms it is an instance of the class we patched — `TuiAltScreen` for fullscreen, `TuiMainScreen`
  for regular mode — and which mode it is. The extension context exposes no `tui` field (pi 1.9.1
  `ExtensionContext`), so the only documented handle is the factory argument of a UI method:
  `ctx.ui.setWidget(key, (tui) => …)` hands over the live instance and returns nothing to await, so
  the probe sets a widget that renders no rows, reads the instance, and removes the widget in the
  same tick (`custom()` would take keyboard focus). A mismatch — a second copy of pi-tui, or a TUI
  class this extension does not know — leaves the feature off with one warning, nothing patched. In
  print/json/rpc modes there is no TUI to inspect and the check is skipped.
- `probe()` covers the render hooks (both modes). The selection layer is verified in `start()`, where
  the mode is known: with a broken `TuiAltScreen` in fullscreen, `copy failed to start (pi
  <version> not supported: <member> missing), left off`; in regular mode those members do not
  matter and copy runs.
- The selection layer is added and removed at runtime as the mode changes, all-or-nothing; a
  failure is reported once (`copy: fullscreen selection unavailable (<reason>)`) and copy keeps
  recording so returning to regular mode still works.
- The selection layer reads two instance fields the prototype does not show (`selectionAnchor`,
  `selectionFocus`). They are checked at selection time: a missing or rescaled field yields no plan,
  so the gesture stays pi's own.
- If resolution throws at copy time, pi's original text is returned. If edit's paint throws, pi's
  render output is returned unchanged.
- Reload-safe: copy's patches are idempotent (marker symbol on the patched function) and removed on
  stop; edit restores the editor only if it is still ours. A toggle at runtime runs exactly the same
  start/stop path as a session start.

## Tests (the compatibility contract)

1. **Unit** — pure functions: wrap-pair recording, joiner detection, TSV assembly, the table
   selection geometry, the regular-mode resolver (prose EN/CJK, partial first/last line, list and
   blockquote prefixes, code blocks, editor rows, single cell, cells across a row, rows by columns,
   border rows, ambiguity and unrecorded lines), the clipboard backend decision on every platform,
   the file backend and its restart limit, the edit range/clipboard functions, settings load/save,
   and the feature runner (a failing probe or start isolates one feature; a toggle stops/starts and
   persists). On macOS the darwin watcher is also driven against the real pasteboard (the clipboard
   is saved with `pbpaste` first and restored at the end); other platforms skip it with a reason.
2. **Integration against installed pi-tui** — render real `Markdown`/`Text`/`Editor` at several
   widths into a `TuiAltScreen` with a fake terminal, drive selection with mouse events (drag,
   double click, triple click), assert the string handed to `copySelection` and the reverse-video
   runs pi painted for the highlight; drive a real `TrueEditEditor` with keys and mouse events. The
   same components are rendered into a `TuiMainScreen` (regular mode) and the text a terminal would
   copy is reconstructed from the rows to assert `resolveCopiedText`. The `/true` menu is rendered
   for real with a `SettingsList` and a toggle is asserted. This is what a new pi release breaks
   first.
3. **E2E** (`npm run test:e2e`, python3 stdlib `pty`, not part of `npm test`) — spawns the
   installed `pi` with `-e ./extensions/index.ts` in an isolated config dir
   (`--agent-dir`/`--session-dir` in a temp dir, discovery flags off, so the user's pi config is
   never read or written), reconstructs the screen from the output stream with a small VT parser,
   drives SGR mouse gestures and key sequences, and reads the copy back from pi's OSC 52 write
   (`PI_CLIPBOARD_OSC52=1`, no `DISPLAY`). Fullscreen scripts use `--tui-mode fullscreen`; the
   regular-mode script uses `--tui-mode regular` and `PI_TRUE_CLIPBOARD_FILE` as its clipboard. Five
   scripts, one harness (`scripts/pi_pty.py`, which takes the mode):
   - `scripts/e2e-pi-pty.py`: types one 251-character line into the input box (no submission, no
     model call), drags over the editor rows, asserts the copied string equals the typed line —
     wraps joined, nothing dropped. Two cases: edit off (copy joins the wraps) and both on (edit owns
     the drag and returns the same line).
   - `scripts/e2e-pi-edit.py`: types a line, presses shift+option+left (`\x1b[1;4D`), option+x
     (`\x1b[120;3u`) and option+z (`\x1b[122;3u`); asserts the box text, the copied word and the
     undo. Runs with both features on and with copy off.
   - `scripts/e2e-pi-transcript.py`: loads a test-only faux provider
     (`scripts/e2e-fixture-provider.ts`) so a real assistant message renders offline: a
     soft-wrapped paragraph, a wrapped user message and a 3-column table with wrapped cells. Cases:
     paragraph wrap join, user message wrap join, drag inside one cell, drag across cells, drag
     across rows, drag out of the table (clamped), double click, triple click. Each case checks the
     copied string and, from the reverse-video attribute in the same stream, that the highlight
     covers exactly the cell text it copied (no border, no neighbour cell) and nothing else.
     `--no-extension` runs the same cases against stock pi.
   - `scripts/e2e-pi-menu.py`: types `/true`, asserts both rows, the status line and the versions
     footer, toggles copy off with space and checks the preferences file.
   - `scripts/e2e-pi-regular.py`: `--tui-mode regular`, the fixture answer and a clipboard file.
     Builds the text the terminal would copy from the reconstructed screen — a paragraph across
     wraps, the user message, a selection that started mid-row, one table cell, a row of cells, a
     rows-by-columns rectangle, the input box with a long typed line — writes it to the file and
     asserts what pi-true left there. Also checks the `/true` note in regular mode, edit's keys
     (shift+alt+left, alt+x, alt+z) and, in a session without the extension, that the same copy
     stays untouched.
   - `scripts/e2e-pi-keys.py`: `alt+,` opens the settings panel in fullscreen and regular mode; a
     double press then a drag in the box and in the transcript copies whole words; on macOS,
     `alt+v` pastes the system clipboard over a selection (clipboard saved and restored).

Fixtures: prose EN + CJK, list items, blockquote, code block with long line, table with wrapped
cells, user message, editor with multi-line input.

## Maintenance loop

1. Dependabot (or a scheduled npm check) opens a PR bumping the pi devDependency.
2. CI: unit + integration + e2e on ubuntu, macos, windows (e2e on the POSIX runners).
3. Green: auto-merge, update the "tested with pi" table in README, publish.
4. Red: an agent on a dedicated host (container) reads the pi diff for the hooked files, patches,
   pushes to the PR. A human approves the merge.

## Non-goals

Action menus in the transcript, copy formats other than TSV for tables, Markdown-source copy,
driving the terminal's own selection (the clipboard watcher only rewrites a copy it fully
recognises; it never reads or changes what the terminal selected), pi-cell-actions' hover buttons and
action menus, and any UI beyond `/true`.
