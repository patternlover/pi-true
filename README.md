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

option is the modifier everywhere, as cmd in a Mac app: `ctrl+arrows` belong to macOS Spaces and
`cmd` keys are taken by the terminal.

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

Paste markers (`[paste #1 +20 lines]`) are never cut in half: a selection that touches one takes
the whole marker, and copy expands it to the pasted text.

## Looks like pi

Colors come from your pi theme, read at every render so `/theme` applies at once:

- selection: the theme's `selectedBg` (the color pi uses for selected list items);
- cursor: the terminal's own cursor as a thin bar (like a native text field) in the theme's
  `accent`, sitting on the selection's edge while you select. A cell-drawn cursor can only be a
  whole block; a bar between two letters needs the real cursor, so the extension turns pi's
  hardware cursor on, sets the bar shape (DECSCUSR) and the color (OSC 12), and restores all three
  when pi exits.

Multiplexers may drop OSC 12: herdr 0.9.5 forwards the bar shape but not the color, so inside
herdr the bar takes the terminal's `cursor-color`. If the terminal cannot show a hardware cursor,
the box falls back to a block in the `accent`.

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
