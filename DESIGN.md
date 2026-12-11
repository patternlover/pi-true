# pi-true-copy — design

Verified against `@earendil-works/pi-tui` 1.9.0 on 2026-12-10 and 1.9.1 on 2026-12-11.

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
`VStack`, `ScrollView`, `Container`, and the utils `wrapTextWithAnsi`,
`stripTerminalSequences`, `visibleWidth`. `wordWrapLine` and `getScrollViewBox` are *not*
exported, so the hooks no longer depend on them (see the hook table).

## Version

`VERSION`, re-exported by `@earendil-works/pi-coding-agent`, and nothing else. When the export is
missing the version is `unknown`; the filesystem is never consulted.

## Goal

In pi's fullscreen mode, a mouse selection copies the text the user sees *as text*, not as
screen rows. No UI: no buttons, menus, chips or settings. Select, and the clipboard is right.

| Selection over | Clipboard gets |
| --- | --- |
| Prose wrapped by terminal width (assistant, user message, thinking) | Wraps joined with the whitespace the wrapper dropped (`" "`, or `""` for CJK / long tokens); real newlines kept |
| Wrapped line inside a code block | The source line, whole |
| The editor (input box) | Same rule: soft wraps joined, real newlines kept |
| Text inside one table cell | That cell's text, cell-internal wraps joined |
| A range spanning several table cells/rows | TSV of the whole cells covered (rows `\n`, columns `\t`) |
| Double click inside a table cell | That cell |
| Triple click inside a table row | That row, as TSV |
| Anything not recorded (custom renderers, other extensions) | Exactly what pi copies today |

Tables are selected by cells, not by screen characters: the highlight of a
gesture above is exactly the text the gesture copies. A drag that starts in a
cell selects that cell while the pointer stays inside it and a rectangle of
whole cells once it leaves, clamped to the table's first and last row and
column. Borders, margins and cell padding never reach the copied text.

Upstream will not fix this in core (earendil-works/pi #5931, #8019, #11997, closed not planned).

## Mechanism: record at render, resolve at copy

Never guess from the copied text. While pi renders, record provenance for the rows it emits;
when pi builds the selection text, consult the record.

Hook points (all private, all checked at install):

| Hook | Records |
| --- | --- |
| `Markdown.prototype.renderBlock` (arity 5) | per rendered row of a top-level block: wrap pairs + the decoration prefix to strip |
| `Markdown.prototype.wrapCellText` (arity 2) | during `renderTable`: column widths and cell source text |
| `Text.prototype.render` (arity 1) | wrap pairs, as above |
| `Editor.prototype.render` (arity 1) | wrap pairs for the input box, derived from the layout lines captured below |
| `Editor.prototype.layoutText` (arity 1) | capture only: stores the layout lines the renderer just produced, so wrap pairs come from what pi laid out, not from re-running the wrapper |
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

Editor wrap pairs: `layoutText` returns one entry per visual row carrying the chunk text (the
source indices of pi 1.9.0's `wordWrapLine` do not survive into the layout lines). The hook
therefore rebuilds the grouping by slicing the logical line: each layout row is a contiguous
slice of it, in order, and the whitespace between consecutive slices is the joiner the wrapper
dropped. A trailing whitespace-only chunk is attached only when its text matches exactly; when
the row count or the slicing does not line up, nothing is recorded.

The record is keyed by the rendered row string (after `stripTerminalSequences`, trailing
whitespace trimmed), held in a bounded LRU (capacity 4096) so it cannot grow without limit. Each
entry is owned by the render site that recorded it; a re-render retracts that owner's previous
entries. Two rows with identical text share one entry, and the last render wins.

## Selection layer: cells, not characters

The text layer alone cannot make tables feel like cells, because pi shapes the
highlight and the copied text from the same selection: a character rectangle
paints characters, and a double click selects a word. So the four selection
members above are patched too, and they all read one plan computed from the
record (`src/table-select.ts`):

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

A drag over the editor rows is an ordinary screen selection (a plain click moves the cursor), so
the input box goes through the same record and resolve path, not a separate mechanism.

Tables reached without a selection plan (a gesture that started outside a cell, or a record
retracted by a re-render) still resolve from the rows: the columns copied are the intersection,
over the selected rows, of the cell x-ranges the selection touches; a row with nothing selected
constrains nothing. Rows are joined with `\n`, cells with `\t`, and a selection mixing recorded
and unrecorded rows falls back to pi's text.

## Failure policy

- Each hook verifies its target exists and has the expected arity/shape before patching.
- The editor's private field shape (`state`, `scrollOffset`, `renderedVisibleLineCount`) is
  checked at record time, not at install: a mismatch silently skips recording for those rows
  (pi's copy stays) instead of raising the warning, which still covers a missing class or hooked
  method and a changed arity.
- Runtime self-check at `session_start`: the extension asks for the live TUI instance and
  confirms it is an instance of the `TuiAltScreen` we patched. The extension context exposes no
  `tui` field (pi 1.9.0 `ExtensionContext`), so the only documented handle is the factory
  argument of a UI method: `ctx.ui.setWidget(key, (tui) => …)` hands over the live instance and
  returns nothing to await, so the probe sets a widget that renders no rows, reads the instance,
  and removes the widget in the same tick (`custom()` would take keyboard focus). Mismatch — a
  second copy of pi-tui, or a non-fullscreen TUI such as `--tui-mode regular` where the terminal
  owns selection — warns once with the same message and unpatches everything. In print/json/rpc
  modes there is no TUI to inspect and the check is skipped.
- The selection layer reads two instance fields the prototype does not show
  (`selectionAnchor`, `selectionFocus`). They are checked at selection time: a
  missing or rescaled field yields no plan, so the gesture stays pi's own
  instead of raising the install warning.
- If any hook fails: patch nothing, show one warning (`pi-true-copy: pi <version> not supported,
  copy unchanged`), and leave pi's copy behavior intact. Never partially patched.
- If resolution throws at copy time: return the original text.
- Reload-safe: patches are idempotent (marker symbol on the patched function), removed on
  extension shutdown.

## Tests (the compatibility contract)

1. **Unit** — pure functions: wrap-pair recording, joiner detection, TSV assembly, and the table
   selection geometry (columns, cell rows, block bounds, plans, cell/row text, highlight trim).
2. **Integration against installed pi-tui** — render real `Markdown`/`Text`/`Editor` at several
   widths into a `TuiAltScreen` with a fake terminal, drive selection with mouse events (drag,
   double click, triple click), assert the string handed to `copySelection` and the reverse-video
   runs pi painted for the highlight. This is what a new pi release breaks first.
3. **E2E** (`npm run test:e2e`, python3 stdlib `pty`, not part of `npm test`) — spawns the
   installed `pi` with `-e ./extensions/index.ts --tui-mode fullscreen` in an isolated config dir
   (`--agent-dir`/`--session-dir` in a temp dir, discovery flags off, so the user's pi config is
   never read or written), reconstructs the screen from the output stream with a small VT parser,
   drives SGR mouse gestures, and reads the copy back from pi's OSC 52 write
   (`PI_CLIPBOARD_OSC52=1`, no `DISPLAY`). Two scripts, one harness (`scripts/pi_pty.py`):
   - `scripts/e2e-pi-pty.py`: types one 251-character line into the input box (no submission, no
     model call), drags over the editor rows, asserts the copied string equals the typed line —
     wraps joined, nothing dropped. Without the extension it reports the newline-separated rows.
   - `scripts/e2e-pi-transcript.py`: loads a test-only faux provider
     (`scripts/e2e-fixture-provider.ts`) so a real assistant message renders offline: a
     soft-wrapped paragraph, a wrapped user message and a 3-column table with wrapped cells. Cases:
     paragraph wrap join, user message wrap join, drag inside one cell, drag across cells, drag
     across rows, drag out of the table (clamped), double click, triple click. Each case checks the
     copied string and, from the reverse-video attribute in the same stream, that the highlight
     covers exactly the cell text it copied (no border, no neighbour cell) and nothing else.
     `--no-extension` runs the same cases against stock pi.

Fixtures: prose EN + CJK, list items, blockquote, code block with long line, table with wrapped
cells, user message, editor with multi-line input.

## Maintenance loop

1. Dependabot (or a scheduled npm check) opens a PR bumping the pi devDependency.
2. CI: unit + integration + e2e on ubuntu, macos, windows.
3. Green: auto-merge, update the "tested with pi" table in README, publish.
4. Red: an agent on a dedicated host (container) reads the pi diff for the hooked files, patches,
   pushes to the PR. A human approves the merge.

## Non-goals

Action menus, copy formats other than TSV for tables, Markdown-source copy, non-fullscreen mode
(selection there belongs to the terminal).
