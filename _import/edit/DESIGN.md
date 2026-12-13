# pi-true-edit — design

Verified against `@earendil-works/pi-tui` 1.9.0 on 2026-12-10.

## Goal

One pi extension that makes text in pi behave like text: edit it in the input box (this repo
today) and copy it from the transcript (pi-true-copy, to be merged here). One package to install,
one compatibility test suite to run when pi updates.

## Structure

- `src/index.ts` is the only `export default`: it calls `feature.start(host, ctx)` for each entry
  of `FEATURES` on `session_start`. A feature that throws is reported and left off; the others
  still start.
- `Host` (`src/shared/host.ts`) is what features share: `copy()` (pi's `copyToClipboard`),
  `style()` (colors from the active theme), `warn()`. Features do not import the clipboard or
  read the theme on their own.
- `missingMembers()` is the probe every feature runs on the pi internals it touches. A missing
  internal turns that feature off with one warning, never a half-patched pi.
- `src/shared/word.ts` holds pi's double-click word rule so the input box and the transcript
  select the same "word".

## Merging pi-true-copy

pi-true-copy (`~/dev/pi-true-copy`, DESIGN.md only as of 2026-12-10) becomes
`src/features/copy/` here:

1. its hooks (`Markdown.renderToken`/`renderTable`, `Text.render`,
   `TuiAltScreen.getActiveSelectionText`) live in `src/features/copy/`, its probe uses
   `missingMembers`, its fallback-to-original stays as designed;
2. its "editor (input box)" row is dropped: a drag inside the input box is now handled by the
   edit feature (real editor selection, copy of the logical text), so the transcript selection
   never sees those rows;
3. its tests go to `test/copy/`; `npm test` runs both;
4. the repo name stays to be decided (this one, or a new name covering both): renaming is one
   `package.json` field plus the GitHub repo.

## Edit feature: choices

- Keys: option for everything (undo, redo, cut, copy, select all, word/paragraph selection), as
  cmd in a Mac app. First version used ctrl; moved to option on 2026-12-10 because ctrl+arrows
  are macOS Spaces and option is one modifier for all. Ghostty owns `cmd+*`, and option+letter
  types symbols on non-U.S. layouts, so five Ghostty keybinds send alt (README). `ctrl+z` is pi's
  suspend again; `ctrl+x`/`ctrl+c` stay as aliases that act only on a selection.
- Undo reuses pi's undo stack; redo is a second stack cleared by any new edit.
- Colors: selection `selectedBg`, cursor `accent` (theme tokens), read at every render.
- Cursor (2026-12-10): a thin bar, as in Ghostty, not a cell block. Only the hardware cursor can
  sit between two letters, so `src/shared/cursor.ts` (`BarCursor`, one per session on the Host)
  turns pi's hardware cursor on, sends `CSI 5 SP q` (blinking bar) and `OSC 12;#accent`, and on
  `session_shutdown`/process exit sends `CSI 0 SP q` + `OSC 112` and restores pi's setting.
  herdr 0.9.5 tracks DECSCUSR per pane but its `TerminalCursorState` has no color: inside herdr
  the bar is the terminal's `cursor-color` (verified in herdr-fork `src/pane/terminal.rs`).
