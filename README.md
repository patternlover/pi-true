# pi-true

One [pi](https://github.com/earendil-works/pi) package, two fixes that make text behave like text:

- **copy** — in fullscreen mode, a mouse selection copies the text the user sees *as text*, not as
  screen rows.
- **edit** — pi's input box has a real selection: select with the keyboard or the mouse, then cut,
  copy, delete or type over it, with undo and redo like in any text field.

No extra UI in the transcript. One command, `/true`, turns either feature on or off.

[![ci](https://github.com/patternlover/pi-true/actions/workflows/ci.yml/badge.svg)](https://github.com/patternlover/pi-true/actions/workflows/ci.yml)

Tested with pi 1.9.1 (2026-12-13). Every release says which pi it was tested with; see
[Releases](https://github.com/patternlover/pi-true/releases) and
[How it is maintained](#how-it-is-maintained).

## Install

```bash
# follows main: every commit there passed the full test suite
pi install git:github.com/patternlover/pi-true
# or pin a release
pi install git:github.com/patternlover/pi-true@v0.2.0
```

Both features are on after install. `/true` shows them and writes your choice to
`~/.pi/agent/pi-true.json` (every feature on when the file is missing or unreadable).

If pi's internals changed and a feature cannot hook them, that feature switches itself off with one
warning (`pi-true: copy not supported on pi <version>: missing <members>`) and the other keeps
running. Nothing is ever half-patched: if resolution cannot happen at copy time, pi's original text
is used.

## copy: selections in the transcript

| Selection over | Clipboard gets |
| --- | --- |
| Prose wrapped by terminal width (assistant, user message, thinking) | Soft wraps joined with the whitespace the wrapper dropped (`" "`, or `""` for CJK and broken long tokens); real newlines kept |
| Wrapped line inside a code block | The source line, whole |
| Text inside one table cell | That cell's text, cell-internal wraps joined |
| A range spanning several table cells/rows | TSV of the whole cells covered (rows `\n`, columns `\t`) |
| Double click inside a table cell | That cell |
| Triple click inside a table row | That row, as TSV |
| Anything not recorded (custom renderers, other extensions) | Exactly what pi copies today |

Tables are selected by cells: a drag that starts inside a cell selects that cell while the pointer
stays in it and a rectangle of whole cells once it leaves (clamped to the table), and the highlight
shows exactly the cell text the gesture copies — never a border, a margin or a neighbouring cell.

The input box is handled by the edit feature below; when edit is off, copy joins its soft wraps with
the same rule as the transcript.

## edit: the input box

| Key | Does |
| --- | --- |
| `shift+←/→/↑/↓` | Extend the selection |
| `shift+option+←/→` | Extend by word |
| `shift+option+↑/↓` | Extend to paragraph start/end (macOS rule) |
| `shift+home/end`, `shift+cmd+←/→` | Extend to line start/end |
| `option+a` | Select all |
| mouse drag in the box | Select; copied on release |
| double / triple click | Select word (pi's own word rule: paths, `a-b`, `a.b` stay whole) / line |
| `shift+click` | Extend the selection to the click |
| `option+x` (or `ctrl+x`) | Cut the selection (`ctrl+x` without selection: pi's default) |
| `option+c` (or `ctrl+c`) | Copy the selection (`ctrl+c` without selection: pi's default, clear the box) |
| typing, paste, enter-newline | Replace the selection |
| `backspace`, `delete`, `ctrl+w`, ... | Delete the selection |
| `←` / `→` | Collapse to selection start / end |
| `esc` | Drop the selection (no selection: pi's default) |
| `option+z` | Undo (`ctrl+-`, pi's own, works too) |
| `option+shift+z` | Redo |

option is the modifier everywhere, as cmd would be in a Mac app: `ctrl+arrows` belong to macOS
Spaces and `cmd` keys are taken by the terminal.

**macOS: the terminal must send option as alt.** Unless the layout is U.S., Ghostty types a symbol
for option+letter. Bind only these five keys (the rest of option, e.g. `@` `#` `[` on Italian
layouts, keeps working):

```ini
keybind = alt+z=text:\x1b[122;3u
keybind = alt+shift+z=text:\x1b[122;4u
keybind = alt+x=text:\x1b[120;3u
keybind = alt+c=text:\x1b[99;3u
keybind = alt+a=text:\x1b[97;3u
```

Other terminals: enable "option as alt/meta" (iTerm2: Profiles > Keys > Left Option = Esc+).

Paste markers (`[paste #1 +20 lines]`) are never cut in half: a selection that touches one takes the
whole marker, and copy expands it to the pasted text.

Colors come from your pi theme, read at every render so `/theme` applies at once: the selection is
the theme's `selectedBg` and the cursor is the terminal's own cursor as a thin bar in the theme's
`accent`, sitting on the selection's edge while you select. A cell-drawn cursor can only be a whole
block; a bar between two letters needs the real cursor, so the extension turns pi's hardware cursor
on, sets the bar shape (DECSCUSR) and the color (OSC 12), and restores all three when pi exits.
Multiplexers may drop OSC 12: herdr 0.9.5 forwards the bar shape but not the color, so inside herdr
the bar takes the terminal's `cursor-color`.

If another extension has already replaced the editor, edit stays off and says so instead of fighting
it for the box.

## `/true`

One row per feature with `on`/`off`, the selected row's description saying `active`, `off`, or
`not supported on pi <version>: missing <members>`, and a last line with both versions:

```text
 pi-true
→ Copy  on
  Edit  on

  active

  enter/space to change · escape/ctrl+c to cancel
 pi 1.9.1 · pi-true 0.2.0
```

Toggling applies immediately (patches installed or removed, editor replaced or restored) and is
written to the preferences file.

## How it is maintained

Both features hook private pi internals, so every pi release is tested before it reaches you:

1. When pi ships a new version, Dependabot opens a PR that bumps it.
2. CI runs the whole suite against that pi: unit and integration tests on Linux, macOS and Windows,
   and end-to-end tests that drive a real `pi` in a terminal and check what lands in the clipboard
   and what the box does (Linux and macOS).
3. Green: the PR merges itself and a new release is tagged, naming the pi version it was tested
   with.
4. Red: a repair agent works on the PR in an isolated container, a second agent reviews the change,
   and only a reviewed fix with a green CI merges. It keeps trying until the PR is green.

Until a release for a new pi exists, the previous one keeps working on the pi it was tested with, and
on an unsupported pi the affected feature switches itself off with a warning instead of misbehaving.

The version is the git tag; `version` in package.json is only what `/true` shows.

## How it works

**copy** records provenance while pi renders (a bounded LRU keyed by the row text pi would copy);
when pi builds the selection text, the record is consulted to rebuild the logical text. Patched
internals: `Markdown.prototype.renderBlock` / `wrapCellText`, `Text.prototype.render`,
`Editor.prototype.render` / `layoutText`, and on `TuiAltScreen.prototype`:
`getActiveSelectionText`, `getSelectionBounds`, `getSelectionColumns`, `getWordSelection`,
`getLineSelection` (the last four shape the selection itself, so the highlight and the copied text
agree). At `session_start` it also checks that the live TUI is an instance of the class it patched.

**edit** is a `CustomEditor` subclass set with `ctx.ui.setEditorComponent`. It keeps an anchor next
to pi's cursor, paints the range over pi's own render, and reuses pi's undo stack (adding a redo
stack next to it).

Classes and pi's version come from the bare specifiers `@earendil-works/pi-tui` and
`@earendil-works/pi-coding-agent`, which pi maps to its own copies, so the extension always hooks the
code pi runs — wherever pi is installed. Both features check what they need before starting, and a
failed check turns only that feature off. Patches are idempotent, so toggling at runtime works; they
are removed on shutdown. See [DESIGN.md](DESIGN.md) for the full mechanism and failure policy.

## Credits

The cell-wise table selection (double click = cell, triple click = row, drag = rectangle of cells,
selection layer on pi's private `TuiAltScreen` selection members) follows the approach of
[pi-cell-actions](https://github.com/EJX537/pi-cell-actions) by EJX537, MIT licensed. The code here
is our own, written against the record this extension already builds; pi-cell-actions' UI (hover
buttons, action menus, settings) is deliberately not part of this package.

## Limitations

- Selections that start mid-row copy pi's sliced rows: wrap joins apply when the selection includes
  the row from its first column (the row must start with its recorded prefix, e.g. the padding
  margin).
- Cell text is the rendered inline text: styling ANSI codes are stripped, but embedded hard newlines
  and tabs inside a cell go into the TSV verbatim.
- Tables are recorded only when they are top-level Markdown blocks: a table inside a blockquote or
  list item falls back to pi's copy.
- Table gestures need the selection to start inside a cell: a drag that starts on prose, on a border
  row or on the outer margin stays a character selection (and so does a selection that mixes table
  rows with other content).
- In a multi-cell rectangle the separators between covered cells fall inside the one contiguous
  highlight pi paints per line; the table's own borders and margins never do.
- Only English prose, CJK prose, lists, blockquotes, code blocks, and GFM tables are recorded; LaTeX
  blocks, HTML blocks, horizontal rules, and images copy as they do today.
- The record is keyed by row text, so two different rows with identical text share one entry (last
  render wins).
- copy is fullscreen only: in non-fullscreen mode selection belongs to the terminal, and pi-true does
  not interfere. edit needs a terminal that can show a hardware cursor for the bar; otherwise the box
  paints a block in the accent.

## Development

```bash
npm install
npm test          # node --test, unit + integration, offline (Node 22.18+ type stripping)
npm run typecheck
npm run test:e2e            # every real-pi pty script
npm run test:e2e:editor     # drag over a wrapped input-box line: copy joins it, edit owns it
npm run test:e2e:edit       # shift+option+left, option+x, option+z in the box
npm run test:e2e:transcript # a fixture answer (paragraph, user message, table), every gesture
npm run test:e2e:menu       # /true renders both rows, a toggle is persisted
```

Integration tests import `@earendil-works/pi-tui` through the bare specifier — the same mapping pi
uses at runtime — so they exercise the devDependency and pass on any machine, whether or not pi is
installed there. No runtime dependencies.
