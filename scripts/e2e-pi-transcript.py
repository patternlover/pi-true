#!/usr/bin/env python3
"""Real-pi e2e for the transcript: what does a mouse selection select and copy?

Spawns the installed `pi` in a pty (`--tui-mode fullscreen`), loads the
extension under test plus a test-only faux provider
(scripts/e2e-fixture-provider.ts, no network), sends one prompt, and lets pi
render a fixed assistant answer with a long soft-wrapped paragraph, a wrapped
user message and a 3-column table whose cells wrap.

Then it drives real SGR mouse gestures over the rows the answer occupies and
checks both what pi put on the clipboard (read back from pi's OSC 52 write) and
what pi painted as the highlight (reverse video, read from the same stream).

Usage: python3 scripts/e2e-pi-transcript.py [--verbose] [--no-extension]
Exit code 0 when every case matches.
"""

from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from pi_pty import PiSession, REPO  # noqa: E402

COLS, ROWS = int(os.environ.get("E2E_COLS", "100")), int(os.environ.get("E2E_ROWS", "34"))

# --- the fixed transcript -----------------------------------------------------

PARA_WORDS = " ".join(f"p{i:02d}" for i in range(1, 41))
PARA = f"PARAONE {PARA_WORDS} PARAEND"

PROMPT_WORDS = " ".join(f"q{i:02d}" for i in range(1, 25))
PROMPT = f"PROMPTONE {PROMPT_WORDS} PROMPTEND"

# Row 0 is the header; each cell wraps at least once at 100 columns.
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

VERBOSE = "--verbose" in sys.argv
EXTENSION = os.path.join(REPO, "extensions", "index.ts")
PROVIDER = os.environ.get("PI_TRUE_COPY_E2E_FIXTURE") or os.path.join(REPO, "scripts", "e2e-fixture-provider.ts")


def log(*parts: object) -> None:
    if VERBOSE:
        print("[e2e]", *parts, file=sys.stderr)


# --- screen geometry ----------------------------------------------------------

BORDER_CHARS = set("│┌┬┐├┼┤└┴┘─ ")


def find_row(rows: list[str], needle: str, start: int = 0) -> int:
    for index in range(start, len(rows)):
        if needle in rows[index]:
            return index
    raise SystemExit(f"e2e: row with {needle!r} not found:\n" + "\n".join(rows))


def cell_spans(row: str) -> list[tuple[int, int]]:
    """Content x-ranges of the cells of one rendered table row, padding included."""
    borders = [index for index, ch in enumerate(row) if ch == "│"]
    if len(borders) < 2:
        raise SystemExit(f"e2e: not a table row: {row!r}")
    return [(left + 2, right - 1) for left, right in zip(borders, borders[1:])]


def text_end(row: str, start: int, end: int) -> int:
    """One past the last column inside [start, end) that holds cell text.

    Borders and separators are never highlighted, so a trailing `│` (an empty
    covered cell at the end of the window) does not count as text.
    """
    last = start
    for x in range(start, min(end, len(row))):
        if row[x] not in " │":
            last = x + 1
    return last


def pick(span: tuple[int, int], offset: int = 1) -> int:
    """An x column a few cells inside a cell span."""
    start, end = span
    return min(end - 2, start + offset)


class Table:
    """The rendered table: screen row of every visual line, by source row."""

    def __init__(self, rows: list[str]) -> None:
        self.rows = rows
        self.top = find_row(rows, "┌")
        self.bottom = find_row(rows, "└")
        self.lines: dict[int, list[int]] = {}
        source_row = -1
        for index in range(self.top, self.bottom + 1):
            text = rows[index]
            if set(text.strip()) <= BORDER_CHARS:
                continue  # border or separator line
            if index == self.top + 1 or set(rows[index - 1].strip()) <= BORDER_CHARS:
                source_row += 1
                self.lines[source_row] = []
            self.lines[source_row].append(index)

    def spans(self, index: int) -> list[tuple[int, int]]:
        return cell_spans(self.rows[index])

    def first_line(self, source_row: int) -> int:
        return self.lines[source_row][0]

    def highlight(self, index: int, columns: tuple[int, int]) -> tuple[int, int]:
        """Expected highlighted columns of one visual line for a column range."""
        start = self.spans(index)[columns[0]][0]
        end = text_end(self.rows[index], start, self.spans(index)[columns[1]][1])
        return start, end


# --- cases --------------------------------------------------------------------


class Case:
    """One gesture, plus what it must copy and highlight."""

    def __init__(self, name, gesture, expected, covered=None) -> None:
        self.name = name
        self.gesture = gesture
        self.expected = expected
        # (source rows, (first column, last column)) the gesture must highlight.
        self.covered = covered


def build_cases(table: Table) -> list[Case]:
    def paragraph(session: PiSession) -> None:
        first = find_row(table.rows, "PARAONE")
        last = find_row(table.rows, "PARAEND")
        session.drag((0, first), (COLS - 1, last))

    def user_message(session: PiSession) -> None:
        first = find_row(table.rows, "PROMPTONE")
        last = find_row(table.rows, "PROMPTEND")
        session.drag((0, first), (COLS - 1, last))

    def drag_in_cell(session: PiSession, row: int, column: int) -> None:
        index = table.first_line(row)
        start, end = table.spans(index)[column]
        session.drag((pick((start, end)), index), (pick((start, end), 4), index))

    def one_cell(session: PiSession) -> None:
        drag_in_cell(session, 1, 1)

    def across_cells(session: PiSession) -> None:
        index = table.first_line(1)
        span = table.spans(index)
        session.drag((pick(span[0]), index), (pick(span[1], 4), index))

    def across_rows(session: PiSession) -> None:
        first = table.first_line(1)
        last = table.first_line(2)
        session.drag((pick(table.spans(first)[0]), first), (pick(table.spans(last)[1], 4), last))

    def out_of_table(session: PiSession) -> None:
        index = table.first_line(1)
        below = table.bottom + 2
        session.drag((pick(table.spans(index)[0]), index), (pick(table.spans(index)[0], 4), below))

    def double_click(session: PiSession) -> None:
        index = table.first_line(1)
        start = table.spans(index)[0][0]
        session.click((start + 2, index), count=2)

    def triple_click(session: PiSession) -> None:
        index = table.first_line(2)
        start = table.spans(index)[0][0]
        session.click((start + 2, index), count=3)

    return [
        Case("paragraph wrap join", paragraph, PARA),
        Case("user message wrap join", user_message, PROMPT),
        Case("drag inside one cell", one_cell, CELLS[1][1], ([1], (1, 1))),
        Case(
            "drag across cells in one row",
            across_cells,
            CELLS[1][0] + "\t" + CELLS[1][1],
            ([1], (0, 1)),
        ),
        Case(
            "drag across rows and columns",
            across_rows,
            CELLS[1][0] + "\t" + CELLS[1][1] + "\n" + CELLS[2][0] + "\t" + CELLS[2][1],
            ([1, 2], (0, 1)),
        ),
        Case(
            "drag out of the table clamps to it",
            out_of_table,
            CELLS[1][0] + "\n" + CELLS[2][0],
            ([1, 2], (0, 0)),
        ),
        Case("double-click selects the cell", double_click, CELLS[1][0], ([1], (0, 0))),
        Case("triple-click selects the row", triple_click, "\t".join(CELLS[2]), ([2], (0, 2))),
    ]


def highlight_failures(session: PiSession, table: Table, covered: tuple[list[int], tuple[int, int]]) -> list[str]:
    """Every line of the covered cell rows must be highlighted exactly on its cell text."""
    source_rows, columns = covered
    screen = session.screen()
    lines = {index for row in source_rows for index in table.lines.get(row, [])}
    failures: list[str] = []
    for index in range(table.top, table.bottom + 1):
        text = table.rows[index]
        span = screen.highlight_span(index)
        if index not in lines:
            if span is not None:
                failures.append(f"row {index} highlighted but not selected: {screen.highlighted_text(index)!r}")
            continue
        want_start, want_end = table.highlight(index, columns)
        want = text[want_start:want_end]
        got = screen.highlighted_text(index)
        if want == "":
            if span is not None:
                failures.append(f"row {index} highlighted {got!r}, expected nothing")
            continue
        if span != (want_start, want_end - 1) or got != want:
            failures.append(f"row {index}: highlighted {got!r} ({span}), expected {want!r} ({want_start}..{want_end - 1})")
    return failures


# --- main ---------------------------------------------------------------------


def main() -> int:
    for path in (EXTENSION, PROVIDER):
        if not os.path.exists(path):
            print(f"e2e: {path} not found", file=sys.stderr)
            return 2

    extensions = [PROVIDER]
    if "--no-extension" not in sys.argv:
        extensions.insert(0, EXTENSION)

    failures = 0
    with PiSession(
        COLS,
        ROWS,
        extensions,
        extra_args=["--provider", "e2e", "--model", "e2e/fixture"],
        env_extra={"PI_TRUE_COPY_E2E_ANSWER": ANSWER},
        verbose=VERBOSE,
    ) as session:
        session.wait_startup()
        log("startup screen:\n" + "\n".join(session.rows_text()))

        session.send(PROMPT)
        session.settle(0.3)
        session.send("\r")
        if not session.wait_for(
            lambda rows: any("CELLA2" in row for row in rows)
            and any("PROMPTONE" in row for row in rows)
            and any("PARAEND" in row for row in rows),
            timeout=25.0,
            description="the fixture answer",
        ):
            return 1
        session.settle(1.0)
        table = Table(session.rows_text())
        log("answer screen:\n" + "\n".join(table.rows))

        for case in build_cases(table):
            before = len(session.copied())
            case.gesture(session)
            copies = session.copied()[before:]
            got = copies[-1] if copies else None
            problems = [] if got == case.expected else [f"copied {got!r}, expected {case.expected!r}"]
            if case.covered:
                problems += highlight_failures(session, table, case.covered)
            if not problems:
                print(f"PASS {case.name}: {got!r}")
                continue
            failures += 1
            print(f"FAIL {case.name}")
            if os.environ.get("E2E_DUMP"):
                print(repr(session.raw[-3000:]))
            for problem in problems:
                print(f"  {problem}")
        session.close()

    return 0 if failures == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
