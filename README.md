# pi-true-edit

Pi's input box with a real selection. Select with the keyboard or the mouse, then cut, copy,
delete or type over it; undo and redo work like in any text field.

Tested with pi 1.9.0 (2026-12-10).

| Key | Does |
| --- | --- |
| `shift+←/→/↑/↓` | Extend the selection |
| `shift+option+←/→` | Extend by word |
| `shift+option+↑/↓` | Extend to paragraph start/end (macOS rule) |
| `shift+home/end`, `shift+cmd+←/→` | Extend to line start/end |
| `ctrl+shift+a` | Select all (`ctrl+a` stays "line start") |
| mouse drag in the box | Select; copied on release |
| double / triple click | Select word (pi's own word rule: paths, `a-b`, `a.b` stay whole) / line |
| `shift+click` | Extend the selection to the click |
| `ctrl+x` | Cut the selection (no selection: pi's default) |
| `ctrl+c` | Copy the selection (no selection: pi's default, clear the box) |
| typing, paste, enter-newline | Replace the selection |
| `backspace`, `delete`, `ctrl+w`, ... | Delete the selection |
| `←` / `→` | Collapse to selection start / end |
| `esc` | Drop the selection (no selection: pi's default) |
| `ctrl+z` | Undo (replaces pi's suspend; `ctrl+-` still undoes too) |
| `ctrl+shift+z` | Redo |

Word and paragraph moves use option, as in macOS: `ctrl+arrows` belong to macOS Spaces.
`ctrl+shift+*` keys need the kitty keyboard protocol (Ghostty, kitty, WezTerm, recent iTerm2).
Paste markers (`[paste #1 +20 lines]`) are never cut in half: a selection that touches one takes
the whole marker, and copy expands it to the pasted text.

## Looks like pi

Colors come from your pi theme, read at every render so `/theme` applies at once:

- selection: the theme's `selectedBg` (the color pi uses for selected list items);
- cursor: a block in the theme's `accent` instead of the white reverse-video block. While a
  selection is active it marks the focus end: the last selected letter when you select forward,
  the first when you select backward.

With `showHardwareCursor: true` the terminal draws the cursor and the block is left alone.

## Install

```bash
pi install git:github.com/patternlover/pi-true-edit
# or from a checkout
pi install ./pi-true-edit
```

## Layout

One extension, one package, several features:

```text
src/index.ts              entry: starts every feature with the same host
src/shared/host.ts        Host (clipboard, theme style, warnings) + Feature interface
src/shared/style.ts       colors from the pi theme
src/shared/word.ts        pi's double-click word rule
src/features/edit/        this input box
test/<feature>/           tests per feature; test/shared.test.ts for src/shared
```

A new feature is a folder in `src/features/` exporting a `Feature` and one line in `FEATURES`
(`src/index.ts`). See [DESIGN.md](DESIGN.md) for the planned merge of pi-true-copy.

## How it works

A `CustomEditor` subclass set with `ctx.ui.setEditorComponent`. It keeps an anchor next to pi's
cursor, paints the range over pi's own render, and reuses pi's undo stack (adding a redo stack
next to it). It reaches a few Editor internals that are private in the TypeScript types; at start
it checks they exist, and if any is missing it warns once and gives the default editor back.
If another extension has already replaced the editor, it stays off.

## Tests

```bash
npm test
```

`test/editor.test.ts` drives the editor of the installed pi (link `node_modules/@earendil-works`
to pi's packages): it is the first thing a new pi release breaks.

## License

MIT
