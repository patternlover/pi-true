# pi-true-copy — design

Verified against `@earendil-works/pi-tui` 1.9.0 on 2026-12-10.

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
| Anything not recorded (custom renderers, other extensions) | Exactly what pi copies today |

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
| `Editor.prototype.render` (arity 1) | wrap pairs for the input box; `layoutText` is consumed unpatched and re-called for derivation |
| `TuiAltScreen.prototype.getActiveSelectionText` | replaced: rebuild text from selected rows using the record; fall back to the original for unrecorded rows |

`renderToken`, `renderList`, `renderTable`, `getStylePrefix`, `getOrderedListMarker` and
`getUnorderedListMarker` are re-called for derivation only, never patched, as are
`getSelectionBounds`, `getSelectionColumns`, `getScreenLines` and `getScrollViewBox`. Every
derived row is compared against the row pi actually rendered: any mismatch means nothing is
recorded for that block, so the copy stays pi's.

The record is keyed by the rendered row string (after `stripTerminalSequences`, trailing
whitespace trimmed), held in a bounded LRU (capacity 4096) so it cannot grow without limit. Each
entry is owned by the render site that recorded it; a re-render retracts that owner's previous
entries. Two rows with identical text share one entry, and the last render wins.

An entry is one of `pair` (this row soft-wraps into the next: `joiner`, `headPrefix`,
`contPrefix`, `nextKey`), `line` (a standalone row plus the decoration prefix to strip), or
`tableRow` / `tableBorder` (a row of a table, sharing one `TableGrid`). Joining strips the
decoration prefix of the next row first (`│ `, list indent, padding margin), otherwise the
margins produce doubled spaces; `nextKey` is checked at resolve time, so a different following
row never joins. Prefixes are stripped only when the selection starts at column 0.

A drag over the editor rows is an ordinary screen selection (a plain click moves the cursor), so
the input box goes through the same record and resolve path, not a separate mechanism.

Tables: the columns copied are the intersection, over the selected rows, of the cell x-ranges
the selection touches, so a vertical drag inside one column copies that column and a wide drag
copies all of them. Rows are joined with `\n`, cells with `\t`, and a selection mixing recorded
and unrecorded rows falls back to pi's text.

## Failure policy

- Each hook verifies its target exists and has the expected arity/shape before patching.
- The editor's private field shape (`state`, `scrollOffset`, `renderedVisibleLineCount`,
  `segment`) is checked at record time, not at install: a mismatch silently skips recording for
  those rows (pi's copy stays) instead of raising the warning, which still covers a missing
  class or hooked method and a changed arity.
- If any hook fails: patch nothing, show one warning (`pi-true-copy: pi <version> not supported,
  copy unchanged`), and leave pi's copy behavior intact. Never partially patched.
- If resolution throws at copy time: return the original text.
- Reload-safe: patches are idempotent (marker symbol on the patched function), removed on
  extension shutdown.

## Tests (the compatibility contract)

1. **Unit** — pure functions: wrap-pair recording, joiner detection, TSV assembly.
2. **Integration against installed pi-tui** — render real `Markdown`/`Text`/`Editor` at several
   widths into a `TuiAltScreen` with a fake terminal, drive selection with mouse events, assert the
   string handed to `copySelection`. This is what a new pi release breaks first.
3. **E2E** — spawn real `pi` in a pty at fixed size, select by mouse escape sequences, capture the
   clipboard via `copySelection`/OSC 52, compare. Slow, run in CI only.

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
