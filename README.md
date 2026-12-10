# pi-true-copy

A [pi](https://github.com/earendil-works/pi) package: in fullscreen mode, a mouse
selection copies the text the user sees *as text*, not as screen rows. No UI, no
commands: select, and the clipboard is right.

Tested with pi 1.9.0.

## What it fixes

| Selection over | Clipboard gets |
| --- | --- |
| Prose wrapped by terminal width (assistant, user message, thinking) | Soft wraps joined with the whitespace the wrapper dropped (`" "`, or `""` for CJK and broken long tokens); real newlines kept |
| Wrapped line inside a code block | The source line, whole |
| The editor (input box) | Same rule: soft wraps joined, real newlines kept |
| Text inside one table cell | That cell's text, cell-internal wraps joined |
| A range spanning several table cells/rows | TSV of the whole cells covered (rows `\n`, columns `\t`) |
| Anything not recorded (custom renderers, other extensions) | Exactly what pi copies today |

## Install

```bash
pi install git:github.com/patternlover/pi-true-copy
```

If pi's internals changed and the extension cannot patch them, it shows one
warning (`pi-true-copy: pi <version> not supported, copy unchanged`) and leaves
pi's copy behavior untouched. Selections never fail half-way: if resolution
cannot happen at copy time, pi's original text is used.

## How it works

While pi renders, the extension records provenance for the rows it emits (a
bounded LRU keyed by the row text pi would copy); when pi builds the selection
text, the record is consulted to rebuild the logical text. Patched internals:
`Markdown.prototype.renderBlock` / `wrapCellText`, `Text.prototype.render`,
`Editor.prototype.render`, `TuiAltScreen.prototype.getActiveSelectionText`.
Patches are idempotent and removed on shutdown. See DESIGN.md for the full
mechanism and failure policy.

## Limitations

- Selections that start mid-row copy pi's sliced rows: wrap joins apply when
  the selection includes the row from its first column (the row must start with
  its recorded prefix, e.g. the padding margin).
- Cell text is the rendered inline text: styling ANSI codes are stripped, but
  embedded hard newlines and tabs inside a cell go into the TSV verbatim.
- Tables are recorded only when they are top-level Markdown blocks: a table
  inside a blockquote or list item falls back to pi's copy.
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
npm test        # node --test, unit + integration against the installed pi-tui
npm run typecheck
```

Integration tests run against the pi-tui pi actually uses (resolved from the
`pi` binary on `PATH`, or `PI_TRUE_COPY_PI_ROOT`). No runtime dependencies.
