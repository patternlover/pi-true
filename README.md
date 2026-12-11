# pi-true-copy

A [pi](https://github.com/earendil-works/pi) package: in fullscreen mode, a mouse
selection copies the text the user sees *as text*, not as screen rows. No UI, no
commands: select, and the clipboard is right.

[![ci](https://github.com/patternlover/pi-true-copy/actions/workflows/ci.yml/badge.svg)](https://github.com/patternlover/pi-true-copy/actions/workflows/ci.yml)

Every release says which pi it was tested with; see [Releases](https://github.com/patternlover/pi-true-copy/releases)
and [How it is maintained](#how-it-is-maintained).

## What it fixes

| Selection over | Clipboard gets |
| --- | --- |
| Prose wrapped by terminal width (assistant, user message, thinking) | Soft wraps joined with the whitespace the wrapper dropped (`" "`, or `""` for CJK and broken long tokens); real newlines kept |
| Wrapped line inside a code block | The source line, whole |
| The editor (input box) | Same rule: soft wraps joined, real newlines kept |
| Text inside one table cell | That cell's text, cell-internal wraps joined |
| A range spanning several table cells/rows | TSV of the whole cells covered (rows `\n`, columns `\t`) |
| Double click inside a table cell | That cell |
| Triple click inside a table row | That row, as TSV |
| Anything not recorded (custom renderers, other extensions) | Exactly what pi copies today |

## Install

```bash
# follows main: every commit there passed the full test suite
pi install git:github.com/patternlover/pi-true-copy
# or pin a release
pi install git:github.com/patternlover/pi-true-copy@v0.1.0
```

If pi's internals changed and the extension cannot patch them, it shows one
warning (`pi-true-copy: pi <version> not supported, copy unchanged`) and leaves
pi's copy behavior untouched. Selections never fail half-way: if resolution
cannot happen at copy time, pi's original text is used.

Tables are selected by cells: a drag that starts inside a cell selects that
cell while the pointer stays in it and a rectangle of whole cells once it
leaves (clamped to the table), and the highlight shows exactly the cell text
the gesture copies — never a border, a margin or a neighbouring cell.

## How it is maintained

The extension hooks private pi internals, so every pi release is tested before it
reaches you:

1. When pi ships a new version, Dependabot opens a PR that bumps it.
2. CI runs the whole suite against that pi: unit and integration tests on Linux,
   macOS and Windows, and an end-to-end test that drives a real `pi` in a terminal
   and checks what lands in the clipboard (Linux and macOS).
3. Green: the PR merges itself and a new release is tagged, naming the pi version
   it was tested with.
4. Red: a repair agent works on the PR in an isolated container, a second agent
   reviews the change, and only a reviewed fix with a green CI merges. It keeps
   trying until the PR is green.

Until a release for a new pi exists, the previous one keeps working on the pi it
was tested with, and on an unsupported pi the extension switches itself off with
a warning instead of misbehaving.

The version is the git tag; `version` in package.json is not used.

## How it works

While pi renders, the extension records provenance for the rows it emits (a
bounded LRU keyed by the row text pi would copy); when pi builds the selection
text, the record is consulted to rebuild the logical text. Patched internals:
`Markdown.prototype.renderBlock` / `wrapCellText`, `Text.prototype.render`,
`Editor.prototype.render` / `layoutText`, and on
`TuiAltScreen.prototype`: `getActiveSelectionText`, `getSelectionBounds`,
`getSelectionColumns`, `getWordSelection`, `getLineSelection` (the last four
shape the selection itself, so the highlight and the copied text agree).
Patches are idempotent and removed on shutdown. Classes and pi's version come
from the bare specifiers `@earendil-works/pi-tui` and
`@earendil-works/pi-coding-agent`, which pi maps to its own copies, so the
extension always hooks the code pi runs — wherever pi is installed. At
`session_start` it also checks that the live TUI is an instance of the class it
patched, and unpatches with the same warning if it is not. See DESIGN.md for the
full mechanism and failure policy.

## Credits

The cell-wise table selection (double click = cell, triple click = row, drag =
rectangle of cells, selection layer on pi's private `TuiAltScreen` selection
members) follows the approach of
[pi-cell-actions](https://github.com/EJX537/pi-cell-actions) by EJX537, MIT
licensed. The code here is our own, written against the record this extension
already builds; pi-cell-actions' UI (hover buttons, action menus, settings) is
deliberately not part of this package.

## Limitations

- Selections that start mid-row copy pi's sliced rows: wrap joins apply when
  the selection includes the row from its first column (the row must start with
  its recorded prefix, e.g. the padding margin).
- Cell text is the rendered inline text: styling ANSI codes are stripped, but
  embedded hard newlines and tabs inside a cell go into the TSV verbatim.
- Tables are recorded only when they are top-level Markdown blocks: a table
  inside a blockquote or list item falls back to pi's copy.
- Table gestures need the selection to start inside a cell: a drag that starts
  on prose, on a border row or on the outer margin stays a character selection
  (and so does a selection that mixes table rows with other content).
- In a multi-cell rectangle the separators between covered cells fall inside
  the one contiguous highlight pi paints per line; the table's own borders and
  margins never do.
- Only English prose, CJK prose, lists, blockquotes, code blocks, and GFM
  tables are recorded; LaTeX blocks, HTML blocks, horizontal rules, and images
  copy as they do today.
- The record is keyed by row text, so two different rows with identical text
  share one entry (last render wins).
- Fullscreen mode only: in non-fullscreen mode selection belongs to the
  terminal, and pi-true-copy does not interfere.

## Development

```bash
npm install
npm test          # node --test, unit + integration, offline
npm run typecheck
npm run test:e2e            # both real-pi pty scripts
npm run test:e2e:editor     # types a line, drag-selects it, reads the OSC 52 copy
npm run test:e2e:transcript # renders a fixture answer (paragraph, user message, table)
                            # offline via a test-only faux provider and checks every
                            # table gesture: copied text and painted highlight
```

Integration tests import `@earendil-works/pi-tui` through the bare specifier —
the same mapping pi uses at runtime — so they exercise the devDependency and
pass on any machine, whether or not pi is installed there. No runtime
dependencies.
