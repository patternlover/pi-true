"""Shared pty harness for the real-pi e2e scripts.

Spawns the installed `pi` in a pty at a fixed size, isolates its config, and
rebuilds the screen from the output stream with a small VT parser, so a script
drags over the rows a component actually occupies instead of guessed
coordinates. The copy is read back from pi's OSC 52 write
(``\\x1b]52;c;<base64>\\x07``, ``PI_CLIPBOARD_OSC52=1``, no ``DISPLAY``).

Standard library only: the e2e must run anywhere pi runs.
"""

from __future__ import annotations

import base64
import fcntl
import json
import os
import pty
import re
import select
import struct
import sys
import termios
import time

QUIET = 0.6
STARTUP_TIMEOUT = 20.0
# Settings for pi's first-run screens, so a fresh agent dir starts straight into the chat.
# Unknown keys are ignored by older pi versions.
FIRST_RUN_SETTINGS = {"radiusIntroShown": True}

REPO = os.environ.get("PI_TRUE_E2E_REPO") or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class Screen:
    """Just enough VT to know where text landed: CUP, cursor moves, erase."""

    def __init__(self, cols: int, rows: int) -> None:
        self.cols = cols
        self.rows = rows
        self.reverse = False
        self.clear()
        self.row = 0
        self.col = 0
        self.osc: list[tuple[str, str]] = []

    def clear(self) -> None:
        self.lines = [[" "] * self.cols for _ in range(self.rows)]
        # Reverse video per cell: how pi paints the selection highlight.
        self.reversed = [[False] * self.cols for _ in range(self.rows)]

    def scroll_up(self) -> None:
        """Scroll the screen up one row, as a terminal does on a line feed at the bottom."""
        self.lines.pop(0)
        self.lines.append([" "] * self.cols)
        self.reversed.pop(0)
        self.reversed.append([False] * self.cols)

    def put(self, ch: str) -> None:
        if 0 <= self.row < self.rows and 0 <= self.col < self.cols:
            self.lines[self.row][self.col] = ch
            self.reversed[self.row][self.col] = self.reverse
        self.col += 1

    def sgr(self, raw: str) -> None:
        for part in raw.split(";"):
            value = part.split(":")[0]
            code = int(value) if value.isdigit() else 0
            if code == 0:
                self.reverse = False
            elif code == 7:
                self.reverse = True
            elif code == 27:
                self.reverse = False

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
            self.reversed[self.row][x] = False

    def erase_display(self, mode: int) -> None:
        if mode == 2:
            self.clear()
        elif mode == 0:
            self.erase_line(0)
            for r in range(self.row + 1, self.rows):
                self.lines[r] = [" "] * self.cols
                self.reversed[r] = [False] * self.cols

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
        elif final == "m":
            self.sgr(raw)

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
                if self.row < self.rows - 1:
                    self.row += 1
                else:
                    self.scroll_up()
            elif ch == "\b":
                self.col = max(0, self.col - 1)
            elif ch >= " ":
                self.put(ch)
            i += 1

    def text_rows(self) -> list[str]:
        return ["".join(line).rstrip() for line in self.lines]

    def highlight_span(self, row: int) -> tuple[int, int] | None:
        """First and last column painted with reverse video on one screen row."""
        columns = [x for x, on in enumerate(self.reversed[row]) if on]
        return (columns[0], columns[-1]) if columns else None

    def highlighted_text(self, row: int) -> str:
        span = self.highlight_span(row)
        if span is None:
            return ""
        return "".join(self.lines[row][span[0] : span[1] + 1])


def osc52_payloads(stream: str) -> list[str]:
    payloads = []
    for match in re.finditer(r"\x1b\]52;[^;]*;([A-Za-z0-9+/=]*)(?:\x07|\x1b\\)", stream):
        try:
            payloads.append(base64.b64decode(match.group(1)).decode("utf-8"))
        except Exception:  # noqa: BLE001 - a malformed payload is a failed assertion, not a crash
            payloads.append("<undecodable>")
    return payloads


def sgr(button: int, x: int, y: int, final: str = "M") -> bytes:
    """SGR mouse report (1-based coordinates)."""
    return f"\x1b[<{button};{x + 1};{y + 1}{final}".encode()


class PiSession:
    """A pi process in a pty, with the screen reconstructed from its output."""

    def __init__(
        self,
        cols: int,
        rows: int,
        extensions: list[str],
        extra_args: list[str] | None = None,
        env_extra: dict[str, str] | None = None,
        pi_true: dict | None = None,
        verbose: bool = False,
        tui_mode: str = "fullscreen",
    ) -> None:
        self.cols = cols
        self.rows = rows
        self.extensions = extensions
        self.extra_args = extra_args or []
        self.env_extra = env_extra or {}
        # "fullscreen" (default) or "regular": regular mode leaves selection and
        # copy to the terminal, which is what the clipboard watcher exists for.
        self.tui_mode = tui_mode
        # Preferences written to <agent dir>/pi-true.json before pi starts, so one
        # script can drive both features on/off without touching the real file.
        self.pi_true = pi_true
        self.verbose = verbose
        self.raw = ""
        self.agent_dir = ""
        self._master = -1
        self._pid = -1

    def log(self, *parts: object) -> None:
        if self.verbose:
            print("[e2e]", *parts, file=sys.stderr)

    def __enter__(self) -> "PiSession":
        self.start()
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def start(self) -> None:
        tmp = os.path.join(os.environ.get("TMPDIR", "/tmp"), f"pi-true-e2e-{os.getpid()}")
        os.makedirs(tmp, exist_ok=True)
        # A fresh agent dir makes pi play first-run screens that wait for input (pi 1.9.1: the
        # Radius intro). Mark them as already shown so the test reaches the chat.
        agent_dir = os.path.join(tmp, "agent")
        os.makedirs(agent_dir, exist_ok=True)
        self.agent_dir = agent_dir
        with open(os.path.join(agent_dir, "settings.json"), "w", encoding="utf-8") as f:
            json.dump(FIRST_RUN_SETTINGS, f)
        if self.pi_true is not None:
            with open(os.path.join(agent_dir, "pi-true.json"), "w", encoding="utf-8") as f:
                json.dump(self.pi_true, f)
        master, slave = pty.openpty()
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", self.rows, self.cols, 0, 0))
        env = dict(os.environ)
        env.update(
            {
                "TERM": "xterm-256color",
                # Ask pi for an OSC 52 write even if the session does not look remote.
                "PI_CLIPBOARD_OSC52": "1",
            }
        )
        env.update(self.env_extra)
        # A display would make pi write the clipboard through xclip/wl-copy instead.
        env.pop("DISPLAY", None)
        env.pop("WAYLAND_DISPLAY", None)
        args = ["pi"]
        for extension in self.extensions:
            args += ["-e", extension]
        args += [
            "--tui-mode",
            self.tui_mode,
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
        args += self.extra_args
        self.log("spawn", " ".join(args))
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
        self._master = master
        self._pid = pid

    def close(self) -> None:
        try:
            os.write(self._master, b"\x1b")
            os.kill(self._pid, 9)
            os.waitpid(self._pid, 0)
        except OSError:
            pass
        try:
            os.close(self._master)
        except OSError:
            pass

    def read_available(self, quiet: float = QUIET, cap: float = 5.0) -> str:
        """Read until the pty is quiet for `quiet` seconds, but never longer than `cap` in total:
        a screen that animates forever (pi 1.9.1's Radius intro) must not hang the test."""
        out = b""
        deadline = time.time() + quiet
        hard_stop = time.time() + cap
        while True:
            remaining = min(deadline, hard_stop) - time.time()
            if remaining <= 0:
                break
            ready, _, _ = select.select([self._master], [], [], remaining)
            if not ready:
                break
            try:
                chunk = os.read(self._master, 65536)
            except OSError:
                break
            if not chunk:
                break
            out += chunk
            deadline = time.time() + quiet
        text = out.decode("utf-8", "replace")
        self.raw += text
        return text

    def send(self, data: str | bytes) -> None:
        os.write(self._master, data if isinstance(data, bytes) else data.encode())

    def screen(self) -> Screen:
        screen = Screen(self.cols, self.rows)
        screen.feed(self.raw)
        return screen

    def rows_text(self) -> list[str]:
        return self.screen().text_rows()

    def wait_for(self, predicate, timeout: float, description: str = "screen") -> bool:
        deadline = time.time() + timeout
        while time.time() < deadline:
            self.read_available(0.3)
            if predicate(self.rows_text()):
                return True
        print(f"e2e: timed out waiting for {description}", file=sys.stderr)
        print("\n".join(self.rows_text()), file=sys.stderr)
        return False

    def wait_startup(self, timeout: float = STARTUP_TIMEOUT) -> None:
        deadline = time.time() + timeout
        while time.time() < deadline:
            chunk = self.read_available(0.4)
            if not chunk:
                continue
            if "ctrl+o" in self.raw or "/login" in self.raw or "No models available" in self.raw:
                return
        print("e2e: pi did not finish starting", file=sys.stderr)
        print("\n".join(self.rows_text()), file=sys.stderr)
        raise SystemExit("FAIL pi did not finish starting")

    def settle(self, quiet: float = QUIET) -> None:
        self.read_available(quiet)

    def drag(self, from_point: tuple[int, int], to_point: tuple[int, int], steps: int = 3) -> None:
        """Left press at from_point, drag to to_point, release there."""
        x0, y0 = from_point
        x1, y1 = to_point
        self.send(sgr(0, x0, y0))
        time.sleep(0.1)
        for step in range(1, steps + 1):
            x = x0 + (x1 - x0) * step // steps
            y = y0 + (y1 - y0) * step // steps
            self.send(sgr(32, x, y))
            time.sleep(0.05)
        self.send(sgr(32, x1, y1))
        time.sleep(0.05)
        self.send(sgr(0, x1, y1, "m"))
        self.settle()
        return None

    def click(self, point: tuple[int, int], count: int = 1, interval: float = 0.08) -> None:
        """One or more left clicks at the same point (double/triple click)."""
        x, y = point
        for _ in range(count):
            self.send(sgr(0, x, y))
            time.sleep(0.03)
            self.send(sgr(0, x, y, "m"))
            time.sleep(interval)
        self.settle()

    def copied(self) -> list[str]:
        return osc52_payloads(self.raw)

    def last_copied(self) -> str | None:
        payloads = self.copied()
        return payloads[-1] if payloads else None
