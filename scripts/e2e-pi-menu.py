#!/usr/bin/env python3
"""Real-pi e2e for /true: the menu renders one row per feature, and a toggle
applies at once and is written to the preferences file.

Spawns the installed `pi` in a pty with this repo's extension, opens `/true`,
asserts both rows plus the versions footer and the status of the selected row,
then turns copy off with space and checks `<agent dir>/pi-true.json`.

Usage: python3 scripts/e2e-pi-menu.py [--verbose]
Exit code 0 when every check matches.
"""

from __future__ import annotations

import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from pi_pty import PiSession, REPO  # noqa: E402

COLS, ROWS = 100, 30

VERBOSE = "--verbose" in sys.argv


def log(*parts: object) -> None:
    if VERBOSE:
        print("[e2e]", *parts, file=sys.stderr)


def package_version() -> str:
    with open(os.path.join(REPO, "package.json"), encoding="utf-8") as handle:
        return json.load(handle)["version"]


def main() -> int:
    extension = os.path.join(REPO, "extensions", "index.ts")
    if not os.path.exists(extension):
        print(f"e2e: {extension} not found", file=sys.stderr)
        return 2

    problems: list[str] = []
    with PiSession(COLS, ROWS, [extension], verbose=VERBOSE) as session:
        session.wait_startup()
        session.send("/true\r")
        if not session.wait_for(
            lambda rows: any("pi-true" in row for row in rows) and any("Edit" in row for row in rows),
            timeout=10.0,
            description="the /true menu",
        ):
            return 1
        session.settle(0.3)
        rows = session.rows_text()
        screen = "\n".join(rows)

        # The evidence for the report: the menu block, printed before the toggle.
        start = next((index for index, row in enumerate(rows) if row.strip() == "pi-true"), 0)
        print("menu screen:")
        for row in rows[start:]:
            print(f"  {row.rstrip()}")
            if row.strip().startswith("pi ") and "pi-true" in row:
                break

        for needle in ("pi-true", "Copy", "Edit", "on", "enter/space to change"):
            if needle not in screen:
                problems.append(f"menu does not show {needle!r}")
        footer = f"pi {session_pi_version()} · pi-true {package_version()}"
        if footer not in screen:
            problems.append(f"footer {footer!r} not in the menu")

        # The selected row (copy) reports its status.
        if "active" not in screen:
            problems.append("the selected row does not say active")

        # Toggle the selected row (copy) off: applied at once and persisted.
        session.send(" ")
        if not session.wait_for(
            lambda lines: any(row.split("Copy")[-1].strip().startswith("off") for row in lines if "Copy" in row),
            timeout=10.0,
            description="copy off",
        ):
            problems.append("Copy row did not switch to off")
        session.settle(0.3)
        if "off" not in "\n".join(session.rows_text()):
            problems.append("the menu does not say off after the toggle")

        path = os.path.join(session.agent_dir, "pi-true.json")
        try:
            with open(path, encoding="utf-8") as handle:
                saved = json.load(handle)
        except OSError as error:
            saved = None
            problems.append(f"{path} not written ({error})")
        if saved is not None and saved.get("features", {}).get("copy") is not False:
            problems.append(f"{path} does not record copy off: {saved!r}")
        if saved is not None and saved.get("features", {}).get("edit") is not True:
            problems.append(f"{path} lost the edit preference: {saved!r}")

        # The other row: edit restored, then replaced again, while the menu is open.
        def row_value(lines: list[str], label: str) -> str:
            for row in lines:
                if label in row:
                    tail = row.split(label)[-1].strip()
                    if tail:
                        return tail.split()[0]
            return ""

        session.send("\x1b[B")
        session.settle(0.2)
        session.send(" ")
        if not session.wait_for(lambda lines: row_value(lines, "Edit") == "off", timeout=10.0, description="edit off"):
            problems.append("Edit row did not switch to off")
        session.send(" ")
        if not session.wait_for(lambda lines: row_value(lines, "Edit") == "on", timeout=10.0, description="edit on"):
            problems.append("Edit row did not switch back to on")
        with open(path, encoding="utf-8") as handle:
            saved = json.load(handle)
        if saved.get("features", {}).get("edit") is not True:
            problems.append(f"{path} does not record edit on again: {saved!r}")

        # Escape closes the menu and gives the editor back.
        session.send("\x1b")
        session.settle(0.5)
        rows = session.rows_text()
        if any(row.strip() == "pi-true" for row in rows):
            problems.append("the menu is still on screen after escape")
        if session.copied() == [] and not any(row.strip() for row in rows):
            problems.append("pi stopped rendering after the toggles")
        session.close()

    if problems:
        print("FAIL /true menu")
        for problem in problems:
            print(f"  {problem}")
        return 1
    print(
        "PASS /true menu: Copy and Edit rows, status active, versions footer, "
        "copy off written to pi-true.json, edit toggled off and on"
    )
    return 0


def session_pi_version() -> str:
    """pi's version as the footer prints it: read from the installed pi package."""
    for root in (
        os.path.join(REPO, "node_modules", "@earendil-works", "pi-coding-agent"),
        os.path.join(os.path.dirname(os.path.dirname(REPO)), "pi-coding-agent"),
    ):
        path = os.path.join(root, "package.json")
        if os.path.exists(path):
            with open(path, encoding="utf-8") as handle:
                return json.load(handle)["version"]
    raise SystemExit("e2e: cannot read pi's version")


if __name__ == "__main__":
    sys.exit(main())
