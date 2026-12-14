#!/usr/bin/env python3
"""Real-pi e2e for the edit feature: keyboard selection, cut, undo in the input box.

Spawns the installed `pi` in a pty at a fixed size with this repo's extension,
types one line into the input box (no submission, no model call), then:

1. shift+alt+left  (`\\x1b[1;4D`, what pi decodes as shift+alt+left) extends the
   selection by one word: "epsilon";
2. alt+x (`\\x1b[120;3u`, kitty CSI-u for alt+x) cuts it and copies it;
3. alt+z (`\\x1b[122;3u`) undoes the cut.

It asserts the box text after each step and the clipboard (read back from pi's
OSC 52 write). Ghostty keybinds are not part of a pty, so the sequences pi
expects are sent directly.

Runs twice: with both features on, and with copy off (edit alone).

Usage: python3 scripts/e2e-pi-edit.py [--verbose]
Exit code 0 when every case matches.
"""

from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from pi_pty import PiSession, REPO  # noqa: E402

COLS, ROWS = 100, 30

LINE = "alpha beta gamma delta epsilon"
AFTER_CUT = "alpha beta gamma delta"
CUT = "epsilon"

SHIFT_ALT_LEFT = "\x1b[1;4D"
ALT_X = "\x1b[120;3u"
ALT_Z = "\x1b[122;3u"

VERBOSE = "--verbose" in sys.argv

CASES = [
    ("edit cuts a word with shift+alt+left then alt+x (both on)", {"features": {"copy": True, "edit": True}}),
    ("edit cuts a word with copy off (edit alone)", {"features": {"copy": False, "edit": True}}),
]


def log(*parts: object) -> None:
    if VERBOSE:
        print("[e2e]", *parts, file=sys.stderr)


def box_row(session: PiSession) -> str:
    """The editor row that holds the typed line."""
    for row in reversed(session.rows_text()):
        if "alpha" in row:
            return row
    return ""


def run_case(name: str, pi_true: dict, extension: str) -> list[str]:
    problems: list[str] = []
    with PiSession(COLS, ROWS, [extension], pi_true=pi_true, verbose=VERBOSE) as session:
        session.wait_startup()
        log("startup screen:\n" + "\n".join(session.rows_text()))

        session.send(LINE)
        session.settle()
        if LINE not in box_row(session):
            problems.append(f"typed line not in the input box: {box_row(session)!r}")
        before = len(session.copied())

        session.send(SHIFT_ALT_LEFT)
        session.settle()
        log("after shift+alt+left:", box_row(session))

        session.send(ALT_X)
        session.settle()
        log("after alt+x:", box_row(session))
        row = box_row(session)
        if AFTER_CUT not in row:
            problems.append(f"box after cut is {row!r}, expected it to contain {AFTER_CUT!r}")
        if CUT in row:
            problems.append(f"box after cut still holds {CUT!r}: {row!r}")

        copies = session.copied()[before:]
        got = copies[-1] if copies else None
        if got != CUT:
            problems.append(f"copied {got!r}, expected {CUT!r}")

        session.send(ALT_Z)
        session.settle()
        log("after alt+z:", box_row(session))
        if LINE not in box_row(session):
            problems.append(f"undo did not restore the line: {box_row(session)!r}")
        session.close()

    if not problems:
        print(f"PASS {name}: copied {CUT!r}, box {AFTER_CUT!r}, undo restored the line")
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
