#!/usr/bin/env python3
"""Real-pi e2e for REGULAR tui mode: the clipboard watcher.

In regular mode the terminal owns selection and copy, so pi-true cannot read a
selection. It watches the clipboard instead (``PI_TRUE_CLIPBOARD_FILE`` here, so
no GUI and no real clipboard) and rewrites a copy that is made of rows it
recorded while rendering.

This script spawns the installed `pi` with ``--tui-mode regular``, the
extension under test and a test-only faux provider (scripts/e2e-fixture-provider.ts,
no network), reconstructs the screen from the output stream with the VT parser
in scripts/pi_pty.py, builds the exact text a terminal selection would copy
(rows joined by "\\n", trailing whitespace trimmed, partial first/last lines
sliced), writes it to the clipboard file, and asserts what the watcher put
there:

- a paragraph that wraps, and the user message that wraps;
- a selection that started mid-row;
- one table cell, a row of cells, and a rows-by-columns rectangle (TSV);
- the input box with a long typed line;
- edit's keyboard keys in regular mode (shift+alt+left, alt+x, alt+z);
- a ``--no-extension`` control: without pi-true the same copy stays untouched.

Usage: python3 scripts/e2e-pi-regular.py [--verbose] [--no-extension]
Exit code 0 when every case matches.
"""

from __future__ import annotations

import os
import shutil
import sys
import tempfile
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from pi_pty import PiSession, REPO  # noqa: E402

COLS, ROWS = 100, 60

# --- the fixture transcript (same shape as e2e-pi-transcript.py) --------------

PARA_WORDS = " ".join(f"p{i:02d}" for i in range(1, 41))
PARA = f"PARAONE {PARA_WORDS} PARAEND"

PROMPT_WORDS = " ".join(f"q{i:02d}" for i in range(1, 25))
PROMPT = f"PROMPTONE {PROMPT_WORDS} PROMPTEND"

CELLS = [
    ["HeadA", "HeadB", "HeadC"],
    [
        "CELLA1",
        "CELLB1 alpha beta gamma delta epsilon zeta eta theta iota kappa length",
        "CELLC1 tail",
    ],
    [
        "CELLA2",
        "CELLB2",
        "CELLC2 omega sigma tau upsilon phi chi psi omicron rho sigma",
    ],
]
TABLE = "\n".join(
    [
        "| " + " | ".join(CELLS[0]) + " |",
        "|---|---|---|",
        *["| " + " | ".join(row) + " |" for row in CELLS[1:]],
    ]
)
ANSWER = PARA + "\n\n" + TABLE

# One editor line, longer than two rows at COLS.
BOX_LINE = "zulu " + " ".join(f"w{i:02d}" for i in range(1, 61)) + " quebec"

SHIFT_ALT_LEFT = "\x1b[1;4D"
ALT_X = "\x1b[120;3u"
ALT_Z = "\x1b[122;3u"

VERBOSE = "--verbose" in sys.argv
EXTENSION = os.path.join(REPO, "extensions", "index.ts")
PROVIDER = os.environ.get("PI_TRUE_E2E_FIXTURE") or os.path.join(REPO, "scripts", "e2e-fixture-provider.ts")


def log(*parts: object) -> None:
    if VERBOSE:
        print("[e2e]", *parts, file=sys.stderr)


# --- the terminal's copy ------------------------------------------------------


def find_row(rows: list[str], needle: str, start: int = 0) -> int:
    for index in range(start, len(rows)):
        if needle in rows[index]:
            return index
    raise SystemExit(f"e2e: row with {needle!r} not found:\n" + "\n".join(rows))


def terminal_copy(rows: list[str], first: int, last: int, start_col: int = 0, end_col: int | None = None) -> str:
    """What a terminal selection copies: rows joined by "\\n", trailing padding trimmed."""
    out: list[str] = []
    for row in range(first, last + 1):
        line = rows[row]
        left = start_col if row == first else 0
        right = end_col if (row == last and end_col is not None) else len(line)
        out.append(line[left:right].rstrip())
    return "\n".join(out)


def write_clipboard(path: str, text: str) -> None:
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(text)


def read_clipboard(path: str) -> str:
    try:
        with open(path, encoding="utf-8") as handle:
            return handle.read()
    except OSError:
        return ""


def wait_clipboard(path: str, expected: str, timeout: float = 5.0) -> str:
    deadline = time.time() + timeout
    while time.time() < deadline:
        current = read_clipboard(path)
        if current == expected:
            return current
        time.sleep(0.1)
    return read_clipboard(path)


def cell_spans(row: str) -> list[tuple[int, int]]:
    """Content x-ranges of the cells of one rendered table row, padding included."""
    borders = [index for index, char in enumerate(row) if char == "│"]
    if len(borders) < 2:
        raise SystemExit(f"e2e: not a table row: {row!r}")
    return [(left + 2, right - 1) for left, right in zip(borders, borders[1:])]


# --- sessions -----------------------------------------------------------------


class Fixture:
    """Run pi in regular mode against the fixture answer, with a clipboard file."""

    def __init__(self, clipboard: str, extensions: list[str], verbose: bool = False) -> None:
        self.clipboard = clipboard
        self.extensions = extensions
        self.verbose = verbose
        self.session: PiSession | None = None

    def __enter__(self) -> "Fixture":
        self.session = PiSession(
            COLS,
            ROWS,
            self.extensions,
            extra_args=["--provider", "e2e", "--model", "e2e/fixture"],
            env_extra={
                "PI_TRUE_E2E_ANSWER": ANSWER,
                "PI_TRUE_CLIPBOARD_FILE": self.clipboard,
            },
            verbose=self.verbose,
            tui_mode="regular",
        )
        self.session.start()
        self.session.wait_startup()
        self.session.send(PROMPT)
        self.session.settle(0.3)
        self.session.send("\r")
        if not self.session.wait_for(
            lambda rows: any("CELLA2" in row for row in rows)
            and any("PROMPTONE" in row for row in rows)
            and any("PARAEND" in row for row in rows),
            timeout=25.0,
            description="the fixture answer",
        ):
            raise SystemExit("FAIL regular: the fixture answer never rendered")
        self.session.settle(1.0)
        return self

    def __exit__(self, *_exc: object) -> None:
        if self.session:
            self.session.close()


# --- cases --------------------------------------------------------------------


def run_transcript_cases(clipboard: str, verbose: bool) -> tuple[int, int]:
    failures = 0
    total = 0
    with Fixture(clipboard, [EXTENSION, PROVIDER], verbose) as fixture:
        session = fixture.session
        assert session
        rows = session.rows_text()
        log("screen:\n" + "\n".join(rows))

        para_first = find_row(rows, "PARAONE")
        para_last = find_row(rows, "PARAEND")
        prompt_first = find_row(rows, "PROMPTONE")
        prompt_last = find_row(rows, "PROMPTEND")
        table_row1 = find_row(rows, "CELLA1")
        table_row2 = find_row(rows, "CELLA2")

        # One cell: a partial slice inside the second cell's first line.
        cell_start = cell_spans(rows[table_row1])[1][0]

        cases: list[tuple[str, str, str]] = [
            ("paragraph across wraps", terminal_copy(rows, para_first, para_last, 0, COLS), PARA),
            ("user message across wraps", terminal_copy(rows, prompt_first, prompt_last, 0, COLS), PROMPT),
            ("selection started mid-row", terminal_copy(rows, para_first, para_last, 4, COLS), PARA[3:]),
            (
                "one table cell",
                terminal_copy(rows, table_row1, table_row1, cell_start, cell_start + 6),
                CELLS[1][1],
            ),
            ("cells across one row", terminal_copy(rows, table_row1, table_row1, 0, COLS), "\t".join(CELLS[1])),
            (
                "rows by columns rectangle",
                terminal_copy(rows, table_row1, table_row2, 0, COLS),
                "\t".join(CELLS[1]) + "\n" + "\t".join(CELLS[2]),
            ),
        ]
        for name, copied, expected in cases:
            total += 1
            if copied.strip() == "":
                failures += 1
                print(f"FAIL {name}: the constructed copy is empty")
                continue
            write_clipboard(clipboard, copied)
            time.sleep(1.0)
            got = read_clipboard(clipboard)
            if got != expected:
                failures += 1
                print(f"FAIL {name}\n  copied   {copied[:120]!r}\n  expected {expected[:120]!r}\n  got      {got[:120]!r}")
            else:
                print(f"PASS {name}")

        # Focus: a copy seen while pi's terminal is not focused is another app's
        # copy and stays as it is; with focus back it is resolved again. The
        # focus reports themselves must not end up typed into the box.
        total += 1
        para_copy = terminal_copy(rows, para_first, para_last, 0, COLS)
        session.send("\x1b[O")
        session.settle(0.3)
        write_clipboard(clipboard, para_copy)
        time.sleep(1.0)
        unfocused = read_clipboard(clipboard)
        session.send("\x1b[I")
        session.settle(0.3)
        write_clipboard(clipboard, "unrelated")
        time.sleep(0.6)
        write_clipboard(clipboard, para_copy)
        refocused = wait_clipboard(clipboard, PARA)
        box_junk = any("[I" in row or "[O" in row for row in session.rows_text()[-6:])
        if unfocused != para_copy or refocused != PARA or box_junk:
            failures += 1
            print(
                "FAIL focus gating\n"
                f"  unfocused kept raw: {unfocused == para_copy}\n"
                f"  refocused resolved: {refocused == PARA}\n"
                f"  focus report typed into the box: {box_junk}"
            )
        else:
            print("PASS focus gating: unfocused copy untouched, focused copy resolved, box clean")

        # The input box: one long typed line, copied from the rows it occupies.
        session.send(BOX_LINE)
        session.settle(0.5)
        rows = session.rows_text()
        box_first = find_row(rows, "zulu")
        box_last = max(index for index, row in enumerate(rows) if "quebec" in row)
        total += 1
        if box_last <= box_first:
            failures += 1
            print("FAIL input box: the typed line does not span multiple rows")
        else:
            write_clipboard(clipboard, terminal_copy(rows, box_first, box_last, 0, COLS))
            got = wait_clipboard(clipboard, BOX_LINE)
            if got != BOX_LINE:
                failures += 1
                print(f"FAIL input box: got {got[:120]!r}, expected {BOX_LINE[:120]!r}")
            else:
                print("PASS input box with a long typed line")
        session.close()
    return failures, total


def run_control_case(clipboard: str, verbose: bool) -> tuple[int, int]:
    """--no-extension control: without pi-true the same copy is left exactly as it is."""
    with Fixture(clipboard, [PROVIDER], verbose) as fixture:
        session = fixture.session
        assert session
        rows = session.rows_text()
        copied = terminal_copy(rows, find_row(rows, "PARAONE"), find_row(rows, "PARAEND"), 0, COLS)
        write_clipboard(clipboard, copied)
        time.sleep(1.0)
        got = read_clipboard(clipboard)
        session.close()
    if got != copied:
        print(f"FAIL control: raw text was rewritten to {got[:120]!r}")
        return 1, 1
    print("PASS control: without pi-true the raw text is left alone")
    return 0, 1


def run_edit_cases(clipboard: str, verbose: bool) -> tuple[int, int]:
    """The /true note in regular mode, then edit's keys: no mouse, the box still selects and undoes."""
    line = "alpha beta gamma delta epsilon"
    after_cut = "alpha beta gamma delta"
    cut = "epsilon"
    total = 2
    failures = 0
    with PiSession(
        COLS,
        ROWS,
        [EXTENSION, PROVIDER],
        env_extra={"PI_TRUE_CLIPBOARD_FILE": clipboard},
        verbose=verbose,
        tui_mode="regular",
    ) as session:
        session.wait_startup()
        session.send("/true\r")
        if not session.wait_for(
            lambda rows: any("regular mode" in row for row in rows),
            timeout=10.0,
            description="the /true menu note",
        ):
            print("FAIL /true: it does not say how copy works in regular mode")
            failures += 1
        else:
            session.settle(0.3)
            screen = "\n".join(session.rows_text())
            if "active (regular mode: clipboard watcher, file)" not in screen:
                failures += 1
                print("FAIL /true: it does not name the clipboard watcher")
                print(screen)
            else:
                print("PASS /true says: active (regular mode: clipboard watcher, file)")
        session.send("\x1b")
        session.settle(0.4)

        session.send(line)
        session.settle()
        rows = session.rows_text()
        problems: list[str] = []
        if not any(line in row for row in rows):
            problems.append("the typed line is not in the box")
        before = len(session.copied())
        session.send(SHIFT_ALT_LEFT)
        session.settle()
        session.send(ALT_X)
        session.settle()
        rows = session.rows_text()
        row = next((candidate for candidate in reversed(rows) if "alpha" in candidate), "")
        copies = session.copied()[before:]
        got = copies[-1] if copies else None
        if after_cut not in row:
            problems.append(f"box after cut is {row!r}")
        if cut in row:
            problems.append(f"box after cut still holds {cut!r}: {row!r}")
        if got != cut:
            problems.append(f"copied {got!r}, expected {cut!r}")
        session.send(ALT_Z)
        session.settle()
        rows = session.rows_text()
        if not any(line in candidate for candidate in rows):
            problems.append("undo did not restore the line")
        session.close()
    if problems:
        failures += 1
        print("FAIL regular edit: shift+alt+left, alt+x, alt+z")
        for problem in problems:
            print(f"  {problem}")
    else:
        print("PASS regular edit: shift+alt+left, alt+x, alt+z")
    return failures, total


def main() -> int:
    for path in (EXTENSION, PROVIDER):
        if not os.path.exists(path):
            print(f"e2e: {path} not found", file=sys.stderr)
            return 2
    directory = tempfile.mkdtemp(prefix="pi-true-regular-")
    clipboard = os.path.join(directory, "clipboard.txt")
    try:
        if "--no-extension" in sys.argv:
            failures, total = run_control_case(clipboard, VERBOSE)
        else:
            failures, total = run_transcript_cases(clipboard, VERBOSE)
            control_failures, control_total = run_control_case(clipboard, VERBOSE)
            edit_failures, edit_total = run_edit_cases(clipboard, VERBOSE)
            failures += control_failures + edit_failures
            total += control_total + edit_total
        print(f"{total - failures}/{total} regular-mode cases passed")
        return 0 if failures == 0 else 1
    finally:
        shutil.rmtree(directory, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
