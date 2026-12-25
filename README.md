# pi-true

One [pi](https://github.com/earendil-works/pi) package, two fixes that make text behave like text:

- **copy** — a selection copies the text the user sees *as text*, not as screen rows: in
  fullscreen pi-true owns the selection, in regular mode it rewrites what the terminal copied.
- **edit** — pi's input box has a real selection: select with the keyboard or the mouse, then cut,
  copy, delete or type over it, with undo and redo like in any text field.

No extra UI in the transcript. One settings panel turns either feature on or off: press
**`option+,`** (as `cmd+,` opens the settings of a Mac app) or type **`/true`**.

[![ci](https://github.com/patternlover/pi-true/actions/workflows/ci.yml/badge.svg)](https://github.com/patternlover/pi-true/actions/workflows/ci.yml)

Tested with pi 1.11.0 (2026-12-25; 0.1.0 and the 0.2.0 branch also on 1.9.1 and 1.10.0). Every release says which pi it was tested with; see
[Releases](https://github.com/patternlover/pi-true/releases) and
[How it is maintained](#how-it-is-maintained).

## Install

```bash
# follows main: every commit there passed the full test suite
pi install git:github.com/patternlover/pi-true
# or pin a release
pi install git:github.com/patternlover/pi-true@v0.2.0
```

Both features are on after install. The settings panel (`option+,` or `/true`) shows them and
writes your choice to
`~/.pi/agent/pi-true.json` (every feature on when the file is missing or unreadable).

If pi's internals changed and a feature cannot hook them, that feature switches itself off with one
warning (`pi-true: copy not supported on pi <version>: missing <members>`, or
`pi-true: copy failed to start (pi <version> not supported: <member> missing), left off` for a
target only checked once the mode is known) and the other keeps running. Nothing is ever
half-patched: if resolution cannot happen at copy time, pi's original text is used.

## Which mode, which copy

| pi mode | who selects and copies | what pi-true does |
| --- | --- | --- |
| fullscreen (pi's default, `--tui-mode fullscreen`) | pi-true: the selection is shaped by wraps, cells and tables | copies the logical text at once, with the cell highlight |
| regular (`--tui-mode regular`, `tuiMode: "regular"`) | the terminal, as in any other CLI | records what it renders and watches the clipboard; a copy made only of recorded rows is rewritten in place |
| regular over SSH | the terminal on the machine you are sitting at | nothing: that clipboard is not on the host running pi, so the copy stays as the terminal made it |

The tables below are what the clipboard holds in both modes. In regular mode the terminal copies
first and pi-true rewrites the clipboard a moment later (one clipboard event); anything it does not
fully recognise is left exactly as the terminal wrote it.

## copy: selections in the transcript

| Selection over | Clipboard gets |
| --- | --- |
| Prose wrapped by terminal width (assistant, user message, thinking) | Soft wraps joined with the whitespace the wrapper dropped (`" "`, or `""` for CJK and broken long tokens); real newlines kept |
| Wrapped line inside a code block | The source line, whole |
| Text inside one table cell | That cell's text, cell-internal wraps joined |
| A range spanning several table cells/rows | TSV of the whole cells covered (rows `\n`, columns `\t`) |
| Double click on a word, then drag (fullscreen) | Whole words, as in a Mac text view (pi's own gesture) |
| Double click inside a table cell | That cell |
| Triple click inside a table row | That row, as TSV |
| Anything not recorded (custom renderers, other extensions) | Exactly what pi (fullscreen) or the terminal (regular) copied |

In fullscreen, tables are selected by cells: a drag that starts inside a cell selects that cell
while the pointer stays in it and a rectangle of whole cells once it leaves (clamped to the table),
and the highlight shows exactly the cell text the gesture copies — never a border, a margin or a
neighbouring cell. In regular mode the terminal selects whatever it selects; the clipboard rewrite
maps a selection that stays inside one cell to that cell and a wider one to the rectangle of covered
cells, so the double/triple-click rows above hold there too.

The input box is handled by the edit feature below; when edit is off, copy joins its soft wraps with
the same rule as the transcript.

## edit: the input box

All of these work in fullscreen and in regular mode. In regular mode the terminal owns the mouse, so
the keyboard keys are the way to select in the box; the mouse rows below are fullscreen gestures.

| Key | Does |
| --- | --- |
| `shift+←/→/↑/↓` | Extend the selection |
| `shift+option+←/→` | Extend by word |
| `shift+option+↑/↓` | Extend to paragraph start/end (macOS rule) |
| `shift+home/end`, `shift+cmd+←/→` | Extend to line start/end |
| `option+a` | Select all |
| mouse drag in the box | Select; copied on release |
| double / triple click | Select word (pi's own word rule: paths, `a-b`, `a.b` stay whole) / line |
| double / triple click, then drag | Extend by whole words / lines, keeping the first one, as on macOS |
| `shift+click` | Extend the selection to the click |
| `option+x` (or `ctrl+x`) | Cut the selection (`ctrl+x` without selection: pi's default) |
| `option+c` (or `ctrl+c`) | Copy the selection (`ctrl+c` without selection: pi's default, clear the box) |
| `option+v` | Paste, through pi's own paste action (text, images, files), replacing the selection in one undo step |
| typing, paste (`cmd+v`, `ctrl+v`), enter-newline | Replace the selection |
| `backspace`, `delete`, `ctrl+w`, ... | Delete the selection |
| `←` / `→` | Collapse to selection start / end |
| `esc` | Drop the selection (no selection: pi's default) |
| `option+z` | Undo (`ctrl+-`, pi's own, works too) |
| `option+shift+z` | Redo |
| `option+,` | Open the pi-true settings panel (anywhere in pi, not only in the box) |

option is the modifier everywhere, as cmd would be in a Mac app: `ctrl+arrows` belong to macOS
Spaces and `cmd` keys are taken by the terminal.

**macOS: the terminal must send option as alt.** Unless the layout is U.S., Ghostty types a symbol
for option+letter (`option+v` types `√`, `option+z` `Ω`). Bind only these seven keys (the rest of
option, e.g. `@` `#` `[` on Italian layouts, keeps working):

```ini
keybind = alt+z=text:\x1b[122;3u
keybind = alt+shift+z=text:\x1b[122;4u
keybind = alt+x=text:\x1b[120;3u
keybind = alt+c=text:\x1b[99;3u
keybind = alt+a=text:\x1b[97;3u
keybind = alt+v=text:\x1b[118;3u
keybind = alt+comma=text:\x1b[44;3u
```

Reload Ghostty (`cmd+shift+,`) after adding them. The price: in Ghostty these seven keys no longer
type their symbol.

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

## Settings panel: `option+,` or `/true`

Open it with **`option+,`** (needs the keybind above on macOS) or by typing **`/true`**; `esc`
closes it, `enter`/`space` flips the selected row. One row per feature with `on`/`off`, the selected row's description saying `active`, `off`, or
`not supported on pi <version>: missing <members>`, and a last line with both versions. In regular
mode the Copy row says how copy works there and why, when it does not:

```text
 pi-true
→ Copy  on
  Edit  on

  active (regular mode: clipboard watcher, osascript)

  enter/space to change · escape/ctrl+c to cancel
 pi 1.11.0 · pi-true 0.2.0 · open with option+, or /true
```

A regular-mode session with no usable clipboard (§ Limitations) says
`active (regular mode: no clipboard watcher (over SSH the clipboard is on the client))`.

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

The version is the git tag. Each green push to main that changes what ships gets the next patch
tag; raising `version` in package.json above the last tag (as for 0.2.0) makes that push release
the new version instead. `/true` shows the `version` from package.json.

## How it works

**copy** records provenance while pi renders (a bounded LRU keyed by the row text pi would copy);
when pi builds the selection text, the record is consulted to rebuild the logical text. In regular
mode there is no selection to build: the same record is compared with the system clipboard instead
(`text-resolve.ts`), and a recognised copy is written back through pi's own clipboard write. Patched
internals: `Markdown.prototype.renderBlock` / `wrapCellText`, `Text.prototype.render`,
`Editor.prototype.render` / `getVisualLayout`, and — fullscreen only — on `TuiAltScreen.prototype`:
`getActiveSelectionText`, `getSelectionBounds`, `getSelectionColumns`, `getWordSelection`,
`getLineSelection` (the last four shape the selection itself, so the highlight and the copied text
agree). At `session_start` it checks that the live TUI is an instance of the class it patched —
`TuiAltScreen` in fullscreen, `TuiMainScreen` in regular mode — and which mode it is in, so regular
mode gets the render hooks and the clipboard watcher instead of the selection layer.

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
- Regular mode copies through the clipboard, so only rows still in the record can be rewritten: the
  last 16 384 rendered rows (4 096 in fullscreen). A copy that mixes recorded rows with rows pi-true
  did not record — another extension's output, an evicted row, a terminal that reindents what it
  copies — is left exactly as the terminal made it. The rewrite lands one clipboard event after the
  copy, so pasting immediately can beat it.
- Only copies made while pi's terminal has focus are touched (terminal focus reports); a copy in
  another app is never rewritten, even if its text matches a pi row.
- The watcher needs a clipboard it can read and write: `osascript` on macOS, `wl-paste` on Wayland,
  `xclip`/`xsel` on X11, PowerShell on Windows. Over SSH, and on a Linux box with none of those
  tools, regular-mode copy stays the terminal's (the `/true` row says why).
- edit needs a terminal that can show a hardware cursor for the bar; otherwise the box paints a
  block in the accent.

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
npm run test:e2e:regular    # regular mode: the clipboard watcher, the /true note, edit's keys
npm run test:e2e:keys       # option+, opens settings; double press + drag by words; option+v (macOS)
```

Integration tests import `@earendil-works/pi-tui` through the bare specifier — the same mapping pi
uses at runtime — so they exercise the devDependency and pass on any machine, whether or not pi is
installed there. No runtime dependencies.
