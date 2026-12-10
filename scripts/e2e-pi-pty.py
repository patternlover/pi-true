#!/usr/bin/env python3
"""Real-pi smoke test: does a mouse drag in fullscreen mode copy joined text?

Spawns the installed `pi` in a pty at a fixed size, loads this repo's extension
with `-e`, types one long line into the input box (no model call, no submission),
drags over the editor rows with SGR mouse sequences, and reads back what pi put
on the clipboard as an OSC 52 write (`\x1b]52;c;<base64>\x07`).

The screen is reconstructed from the output stream by a small VT parser (cursor
positioning, erase, SGR ignored, OSC/APC skipped), so the drag lands on the rows
the text actually occupies instead of guessed coordinates.

Usage: python3 scripts/e2e-pi-pty.py [--verbose]
Exit code 0 when the copied text equals the typed line exactly.
"""

from __future__ import annotations

import base64
import fcntl
import os
import pty
import re
import select
import struct
import sys
import tempfile
import termios
import time

COLS, ROWS = 100, 30

# One logical line, longer than two rows at COLS and made of single words so
# every wrap drops exactly one space.
WORDS = [f"w{i:02d}" for i in range(1, 61)]
LONG_LINE = "zulu " + " ".join(WORDS) + " quebec"
assert len(LONG_LINE) > 2 * COLS and len(LONG_LINE) < 4 * COLS

QUIET = 0.6
STARTUP_TIMEOUT = 20.0


def log(*parts: object) -> None:
    if VERBOSE:
        print("[e2e]", *parts, file=sys.stderr)


VERBOSE = "--verbose" in sys.argv


class Screen:
    """Just enough VT to know where text landed: CUP, cursor moves, erase."""

    def __init__(self, cols: int, rows: int) -> None:
        self.cols = cols
        self.rows = rows
        self.clear()
        self.row = 0
        self.col = 0
        self.osc: list[tuple[str, str]] = []

    def clear(self) -> None:
        self.lines = [[" "] * self.cols for _ in range(self.rows)]

    def put(self, ch: str) -> None:
        if 0 <= self.row < self.rows and 0 <= self.col < self.cols:
            self.lines[self.row][self.col] = ch
        self.col += 1

    def erase_line(self, mode: int) -> None:
        if not 0 <= self.row < self.rows:
            return
        if mode == 2:
            start, end = 0, self.cols
        elif mode == 1:
            start, end = 0, self.col + 1
        else:
            start, end = self.col, self.cols
        for x in range(max(0, start), min(self.cols, end)):
            self.lines[self.row][x] = " "

    def erase_display(self, mode: int) -> None:
        if mode == 2:
            self.clear()
        elif mode == 0:
            self.erase_line(0)
            for r in range(self.row + 1, self.rows):
                self.lines[r] = [" "] * self.cols

    def csi(self, params: str, final: str) -> None:
        private = params.startswith("?")
        raw = params[1:] if private else params
        nums = [int(p) if p.isdigit() else 0 for p in raw.split(";")] if raw else []
        first = nums[0] if nums else 0
        if private:
            return
        if final in "Hf":
            self.row = max(0, (nums[0] if len(nums) > 0 and nums[0] else 1) - 1)
            self.col = max(0, (nums[1] if len(nums) > 1 and nums[1] else 1) - 1)
        elif final == "A":
            self.row = max(0, self.row - (first or 1))
        elif final == "B":
            self.row = min(self.rows - 1, self.row + (first or 1))
        elif final == "C":
            self.col += first or 1
        elif final == "D":
            self.col = max(0, self.col - (first or 1))
        elif final == "G":
            self.col = max(0, (first or 1) - 1)
        elif final == "d":
            self.row = max(0, (first or 1) - 1)
        elif final == "J":
            self.erase_display(first)
        elif final == "K":
            self.erase_line(first)

    def feed(self, stream: str) -> None:
        i = 0
        n = len(stream)
        while i < n:
            ch = stream[i]
            if ch == "\x1b":
                if i + 1 >= n:
                    return
                nxt = stream[i + 1]
                if nxt == "[":
                    j = i + 2
                    while j < n and not ("\x40" <= stream[j] <= "\x7e"):
                        j += 1
                    if j >= n:
                        return
                    self.csi(stream[i + 2 : j], stream[j])
                    i = j + 1
                    continue
                if nxt in "]_P^X":
                    terminator = "\x07" if nxt == "]" else "\x1b\\"
                    j = stream.find(terminator, i + 2)
                    if j < 0:
                        return
                    if nxt == "]":
                        body = stream[i + 2 : j]
                        code, _, payload = body.partition(";")
                        self.osc.append((code, payload))
                    i = j + len(terminator)
                    continue
                i += 2
                continue
            if ch == "\r":
                self.col = 0
            elif ch == "\n":
                self.row = min(self.rows - 1, self.row + 1)
            elif ch == "\b":
                self.col = max(0, self.col - 1)
            elif ch >= " ":
                self.put(ch)
            i += 1

    def text_rows(self) -> list[str]:
        return ["".join(line).rstrip() for line in self.lines]


def read_available(master: int, quiet: float) -> bytes:
    out = b""
    deadline = time.time() + quiet
    while True:
        remaining = deadline - time.time()
        if remaining <= 0:
            break
        ready, _, _ = select.select([master], [], [], remaining)
        if not ready:
            break
        try:
            chunk = os.read(master, 65536)
        except OSError:
            break
        if not chunk:
            break
        out += chunk
        deadline = time.time() + quiet
    return out


def osc52_payloads(stream: str) -> list[str]:
    payloads = []
    for match in re.finditer(r"\x1b\]52;[^;]*;([A-Za-z0-9+/=]*)(?:\x07|\x1b\\)", stream):
        try:
            payloads.append(base64.b64decode(match.group(1)).decode("utf-8"))
        except Exception:  # noqa: BLE001 - a malformed payload is a failed assertion, not a crash
            payloads.append("<undecodable>")
    return payloads


def main() -> int:
    repo = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    extension = os.path.join(repo, "extensions", "index.ts")
    if not os.path.exists(extension):
        print(f"e2e: {extension} not found", file=sys.stderr)
        return 2

    tmp = tempfile.mkdtemp(prefix="pi-true-copy-e2e-")
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", ROWS, COLS, 0, 0))

    env = dict(os.environ)
    env.update(
        {
            "TERM": "xterm-256color",
            # Ask pi for an OSC 52 write even if the session does not look remote.
            "PI_CLIPBOARD_OSC52": "1",
        }
    )
    # A display would make pi write the clipboard through xclip/wl-copy instead.
    env.pop("DISPLAY", None)
    env.pop("WAYLAND_DISPLAY", None)
    args = [
        "pi",
        "-e",
        extension,
        "--tui-mode",
        "fullscreen",
        "--no-session",
        # Isolate: the test must not read or write the user's pi config.
        "--agent-dir",
        os.path.join(tmp, "agent"),
        "--session-dir",
        os.path.join(tmp, "sessions"),
        "--no-extensions",
        "--no-skills",
        "--no-prompt-templates",
        "--no-context-files",
        "--no-mcp",
        "--offline",
    ]
    log("spawn", " ".join(args))
    pid = os.fork()
    if pid == 0:  # pragma: no cover - child
        os.setsid()
        os.dup2(slave, 0)
        os.dup2(slave, 1)
        os.dup2(slave, 2)
        os.close(master)
        os.close(slave)
        os.execvpe(args[0], args, env)
    os.close(slave)

    stream = ""
    screen = Screen(COLS, ROWS)
    status = 1
    copied: list[str] = []
    try:
        # Startup: wait for the editor to show up (the status footer renders last).
        startup = ""
        deadline = time.time() + STARTUP_TIMEOUT
        while time.time() < deadline:
            chunk = read_available(master, 0.4)
            if not chunk:
                continue
            startup += chunk.decode("utf-8", "replace")
            if "ctrl+o" in startup or "/login" in startup or "No models available" in startup:
                break
        screen.feed(startup)
        log("startup screen:\n" + "\n".join(screen.text_rows()))

        # Type the line: no newline, so nothing is submitted and no model runs.
        os.write(master, LONG_LINE.encode())
        typed = read_available(master, QUIET)
        stream += startup
        screen = Screen(COLS, ROWS)
        screen.feed(startup + typed.decode("utf-8", "replace"))

        rows = screen.text_rows()
        first = next((i for i, row in enumerate(rows) if "zulu" in row), -1)
        last = next((i for i in range(len(rows) - 1, -1, -1) if "quebec" in rows[i]), -1)
        if first < 0 or last < 0 or last <= first:
            print("e2e: typed line does not span multiple rows", file=sys.stderr)
            print("\n".join(rows), file=sys.stderr)
            return 1
        log(f"typed rows {first}..{last}:\n" + "\n".join(rows[first : last + 1]))

        # SGR mouse: press at the first row, drag to the last, release there.
        def sgr(button: int, x: int, y: int, final: str = "M") -> bytes:
            return f"\x1b[<{button};{x + 1};{y + 1}{final}".encode()

        os.write(master, sgr(0, 0, first))
        time.sleep(0.15)
        for row in range(first, last + 1):
            for col in (COLS // 3, (2 * COLS) // 3, COLS - 1):
                os.write(master, sgr(32, col, row))
                time.sleep(0.05)
        os.write(master, sgr(0, COLS - 1, last, "m"))
        after = read_available(master, QUIET)
        stream += typed.decode("utf-8", "replace") + after.decode("utf-8", "replace")
        copied = osc52_payloads(stream)
        log("osc52 payloads:", copied)

        if not copied:
            print("e2e: no OSC 52 write seen (was anything copied?)", file=sys.stderr)
            print("\n".join(screen.text_rows()), file=sys.stderr)
            return 1
        got = copied[-1]
        if got == LONG_LINE:
            print(f"PASS copied {len(got)} chars, wraps joined: {got!r}")
            status = 0
        else:
            print("e2e: copied text differs", file=sys.stderr)
            print(f"  expected: {LONG_LINE!r} ({len(LONG_LINE)} chars)", file=sys.stderr)
            print(f"  got:      {got!r} ({len(got)} chars)", file=sys.stderr)
            status = 1
    finally:
        try:
            os.write(master, b"\x1b")
            os.kill(pid, 9)
            os.waitpid(pid, 0)
        except OSError:
            pass
        os.close(master)
    return status


if __name__ == "__main__":
    sys.exit(main())
