#!/usr/bin/env python3
"""Real-pi smoke test: does a mouse drag in the input box copy the logical line?

Spawns the installed `pi` in a pty at a fixed size, loads this repo's extension
with `-e`, types one long line into the input box (no model call, no submission),
drags over the editor rows with SGR mouse sequences, and reads back what pi put
on the clipboard as an OSC 52 write (`\\x1b]52;c;<base64>\\x07`).

Two cases, one per ownership of the drag:
- edit off: the copy feature joins the soft wraps of the input box (one line);
- both on: the edit feature owns the drag (a real selection) and copies the same
  logical line; the copy feature's editor hook must stay harmless.

Usage: python3 scripts/e2e-pi-pty.py [--verbose]
Exit code 0 when the copied text equals the typed line in every case.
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

CASES = [
    ("copy joins the wrapped input box line (edit off)", {"features": {"copy": True, "edit": False}}),
    ("edit owns the drag, the same line comes back (both on)", {"features": {"copy": True, "edit": True}}),
]


def log(*parts: object) -> None:
    if VERBOSE:
        print("[e2e]", *parts, file=sys.stderr)


def run_case(name: str, pi_true: dict, extension: str) -> list[str]:
    """Type the line, drag over every editor row, assert the clipboard."""
    with PiSession(COLS, ROWS, [extension], pi_true=pi_true, verbose=VERBOSE) as session:
        session.wait_startup()
        log("startup screen:\n" + "\n".join(session.rows_text()))

        # Type the line: no newline, so nothing is submitted and no model runs.
        session.send(LONG_LINE)
        session.settle()

        rows = session.rows_text()
        first = next((index for index, row in enumerate(rows) if "zulu" in row), -1)
        last = next((index for index in range(len(rows) - 1, -1, -1) if "quebec" in rows[index]), -1)
        if first < 0 or last < 0 or last <= first:
            print(f"FAIL {name}: typed line does not span multiple rows", file=sys.stderr)
            print("\n".join(rows), file=sys.stderr)
            return ["typed line does not span multiple rows"]
        log(f"typed rows {first}..{last}:\n" + "\n".join(rows[first : last + 1]))

        session.drag((0, first), (COLS - 1, last))
        got = session.last_copied()
        log("copied:", got)

        if got is None:
            problems = ["no OSC 52 write seen (was anything copied?)"]
        elif got != LONG_LINE:
            problems = [f"copied {got!r} ({len(got)} chars), expected {LONG_LINE!r} ({len(LONG_LINE)} chars)"]
        else:
            problems = []
        session.close()

    if not problems:
        print(f"PASS {name}: {len(got)} chars, wraps joined")
    return problems


def main() -> int:
    extension = os.path.join(REPO, "extensions", "index.ts")
    if not os.path.exists(extension):
        print(f"e2e: {extension} not found", file=sys.stderr)
        return 2

    failures = 0
    for name, pi_true in CASES:
        problems = run_case(name, pi_true, extension)
        if problems:
            failures += 1
            print(f"FAIL {name}")
            for problem in problems:
                print(f"  {problem}")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
