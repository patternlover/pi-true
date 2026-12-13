#!/usr/bin/env python3
"""Real-pi e2e for the Mac-style gestures of the input box and the settings shortcut.

Spawns the installed `pi` in a pty with this repo's extension and checks:

1. option+, (`\\x1b[44;3u`, kitty CSI-u for alt+, as the Ghostty keybind sends
   it) opens the pi-true settings panel, in fullscreen and in regular mode;
2. in the input box, a double press on a word selects it and dragging on
   extends the selection by whole words (fullscreen: the mouse reaches pi);
3. on macOS only, option+v (`\\x1b[118;3u`) pastes the system clipboard over a
   selection through pi's own paste action. The user's clipboard is saved first
   and restored at the end.

Usage: python3 scripts/e2e-pi-keys.py [--verbose]
Exit code 0 when every case matches.
"""

from __future__ import annotations

import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from pi_pty import PiSession, REPO, sgr  # noqa: E402

COLS, ROWS = 100, 30
VERBOSE = "--verbose" in sys.argv
EXTENSION = os.path.join(REPO, "extensions", "index.ts")

ALT_COMMA = "\x1b[44;3u"
ALT_V = "\x1b[118;3u"
SHIFT_ALT_LEFT = "\x1b[1;4D"
ESC = "\x1b"

LINE = "alpha beta gamma delta epsilon"


def log(*parts: object) -> None:
    if VERBOSE:
        print("[e2e]", *parts, file=sys.stderr)


def box_position(session: PiSession, needle: str) -> tuple[int, int] | None:
    """(x, y) screen cell of the first letter of `needle` in the input box (last match)."""
    rows = session.rows_text()
    for y in range(len(rows) - 1, -1, -1):
        x = rows[y].find(needle)
        if x >= 0:
            return x, y
    return None


def box_row(session: PiSession) -> str:
    for row in reversed(session.rows_text()):
        if "alpha" in row:
            return row
    return ""


def case_menu_shortcut(mode: str) -> list[str]:
    problems: list[str] = []
    with PiSession(COLS, ROWS, [EXTENSION], verbose=VERBOSE, tui_mode=mode) as session:
        session.wait_startup()
        session.send(ALT_COMMA)
        opened = session.wait_for(
            lambda rows: any("pi-true" in row for row in rows)
            and any("Copy" in row for row in rows)
            and any("Edit" in row for row in rows)
            and any("option+, or /true" in row for row in rows),
            timeout=8.0,
            description="the settings panel",
        )
        if not opened:
            problems.append("option+, did not open the settings panel")
            log("\n".join(session.rows_text()))
        session.send(ESC)
        session.settle(0.4)
        if any("option+, or /true" in row for row in session.rows_text()):
            problems.append("escape did not close the settings panel")
        session.close()
    return problems


def case_double_press_drag() -> list[str]:
    problems: list[str] = []
    with PiSession(COLS, ROWS, [EXTENSION], verbose=VERBOSE) as session:
        session.wait_startup()
        session.send(LINE)
        session.settle()
        gamma = box_position(session, "gamma")
        delta = box_position(session, "delta")
        alpha = box_position(session, "alpha")
        if not (gamma and delta and alpha):
            return [f"typed line not found in the box: {box_row(session)!r}"]
        gx, gy = gamma[0] + 2, gamma[1]
        before = len(session.copied())
        # press, release, press again on the same cell: a double press
        session.send(sgr(0, gx, gy))
        time.sleep(0.03)
        session.send(sgr(0, gx, gy, "m"))
        time.sleep(0.08)
        session.send(sgr(0, gx, gy))
        time.sleep(0.05)
        # drag into the middle of "delta", then back into the middle of "alpha"
        for x in (gx + 2, delta[0] + 2):
            session.send(sgr(32, x, gy))
            time.sleep(0.05)
        session.settle(0.2)
        forward = session.copied()[before:]
        for x in (delta[0] - 4, alpha[0] + 2):
            session.send(sgr(32, x, gy))
            time.sleep(0.05)
        session.send(sgr(0, alpha[0] + 2, gy, "m"))
        session.settle()
        copies = session.copied()[before:]
        got = copies[-1] if copies else None
        if forward:
            problems.append(f"copied before the release: {forward!r}")
        if got != "alpha beta gamma":
            problems.append(f"double press + drag copied {got!r}, expected 'alpha beta gamma'")
        session.close()
    return problems


def case_transcript_double_press_drag() -> list[str]:
    """Fullscreen transcript: double press on a word, drag on, whole words are copied."""
    import importlib.util

    spec = importlib.util.spec_from_file_location("regular", os.path.join(REPO, "scripts", "e2e-pi-regular.py"))
    fixture = importlib.util.module_from_spec(spec)
    assert spec.loader
    spec.loader.exec_module(fixture)
    problems: list[str] = []
    with PiSession(
        COLS,
        ROWS + 20,
        [EXTENSION, fixture.PROVIDER],
        extra_args=["--provider", "e2e", "--model", "e2e/fixture"],
        env_extra={"PI_TRUE_E2E_ANSWER": fixture.ANSWER},
        verbose=VERBOSE,
    ) as session:
        session.wait_startup()
        session.send("hi\r")
        if not session.wait_for(lambda rows: any("PARAONE" in row for row in rows), timeout=25.0):
            return ["the fixture answer never rendered"]
        session.settle(0.8)
        start = box_position(session, "p03")
        end = box_position(session, "p06")
        if not (start and end) or start[1] != end[1]:
            return ["p03 and p06 not found on one transcript row"]
        x, y = start[0] + 1, start[1]
        before = len(session.copied())
        session.send(sgr(0, x, y))
        time.sleep(0.03)
        session.send(sgr(0, x, y, "m"))
        time.sleep(0.08)
        session.send(sgr(0, x, y))
        time.sleep(0.05)
        session.send(sgr(32, end[0] + 1, y))
        time.sleep(0.05)
        session.send(sgr(0, end[0] + 1, y, "m"))
        session.settle()
        copies = session.copied()[before:]
        got = copies[-1] if copies else None
        if got != "p03 p04 p05 p06":
            problems.append(f"transcript double press + drag copied {got!r}, expected 'p03 p04 p05 p06'")
        session.close()
    return problems


def case_option_v_paste() -> list[str]:
    problems: list[str] = []
    saved = subprocess.run(["pbpaste"], capture_output=True).stdout
    try:
        subprocess.run(["pbcopy"], input=b"PASTED", check=True)
        with PiSession(COLS, ROWS, [EXTENSION], verbose=VERBOSE, env_extra={"PI_CLIPBOARD_OSC52": "0"}) as session:
            session.wait_startup()
            session.send(LINE)
            session.settle()
            session.send(SHIFT_ALT_LEFT)
            session.settle()
            session.send(ALT_V)
            ok = session.wait_for(
                lambda rows: any("alpha beta gamma delta PASTED" in row for row in rows),
                timeout=5.0,
                description="the pasted text",
            )
            if not ok:
                problems.append(f"option+v did not replace the selection: {box_row(session)!r}")
            if any("√" in row for row in session.rows_text()):
                problems.append("a square root reached the box")
            session.close()
    finally:
        subprocess.run(["pbcopy"], input=saved)
    return problems


def main() -> int:
    if not os.path.exists(EXTENSION):
        print(f"e2e: {EXTENSION} not found", file=sys.stderr)
        return 2
    cases = [
        ("option+, opens the settings panel (fullscreen)", lambda: case_menu_shortcut("fullscreen")),
        ("option+, opens the settings panel (regular)", lambda: case_menu_shortcut("regular")),
        ("double press then drag selects whole words", case_double_press_drag),
        ("transcript: double press then drag selects whole words", case_transcript_double_press_drag),
    ]
    if sys.platform == "darwin":
        cases.append(("option+v pastes over the selection (macOS clipboard)", case_option_v_paste))
    else:
        print("SKIP option+v paste: needs the macOS clipboard")
    failures = 0
    for name, run in cases:
        problems = run()
        if problems:
            failures += 1
            print(f"FAIL {name}")
            for problem in problems:
                print(f"  {problem}")
        else:
            print(f"PASS {name}")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
