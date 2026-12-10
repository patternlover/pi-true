#!/usr/bin/env python3
"""Real-pi smoke test: does a mouse drag in fullscreen mode copy joined text?

Spawns the installed `pi` in a pty at a fixed size, loads this repo's extension
with `-e`, types one long line into the input box (no model call, no submission),
drags over the editor rows with SGR mouse sequences, and reads back what pi put
on the clipboard as an OSC 52 write (`\\x1b]52;c;<base64>\\x07`).

Usage: python3 scripts/e2e-pi-pty.py [--verbose]
Exit code 0 when the copied text equals the typed line exactly.
"""

from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from pi_pty import PiSession, REPO  # noqa: E402

COLS, ROWS = 100, 30

# One logical line, longer than two rows at COLS and made of single words so
# every wrap drops exactly one space.
WORDS = [f"w{i:02d}" for i in range(1, 61)]
LONG_LINE = "zulu " + " ".join(WORDS) + " quebec"
assert len(LONG_LINE) > 2 * COLS and len(LONG_LINE) < 4 * COLS

VERBOSE = "--verbose" in sys.argv


def log(*parts: object) -> None:
    if VERBOSE:
        print("[e2e]", *parts, file=sys.stderr)


def main() -> int:
    extension = os.path.join(REPO, "extensions", "index.ts")
    if not os.path.exists(extension):
        print(f"e2e: {extension} not found", file=sys.stderr)
        return 2

    with PiSession(COLS, ROWS, [extension], verbose=VERBOSE) as session:
        session.wait_startup()
        log("startup screen:\n" + "\n".join(session.rows_text()))

        # Type the line: no newline, so nothing is submitted and no model runs.
        session.send(LONG_LINE)
        session.settle()

        rows = session.rows_text()
        first = next((index for index, row in enumerate(rows) if "zulu" in row), -1)
        last = next((index for index in range(len(rows) - 1, -1, -1) if "quebec" in rows[index]), -1)
        if first < 0 or last < 0 or last <= first:
            print("e2e: typed line does not span multiple rows", file=sys.stderr)
            print("\n".join(rows), file=sys.stderr)
            return 1
        log(f"typed rows {first}..{last}:\n" + "\n".join(rows[first : last + 1]))

        session.drag((0, first), (COLS - 1, last))
        got = session.last_copied()
        log("copied:", got)

        if got is None:
            print("e2e: no OSC 52 write seen (was anything copied?)", file=sys.stderr)
            print("\n".join(session.rows_text()), file=sys.stderr)
            return 1
        if got == LONG_LINE:
            print(f"PASS copied {len(got)} chars, wraps joined: {got!r}")
            return 0
        print("e2e: copied text differs", file=sys.stderr)
        print(f"  expected: {LONG_LINE!r} ({len(LONG_LINE)} chars)", file=sys.stderr)
        print(f"  got:      {got!r} ({len(got)} chars)", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
