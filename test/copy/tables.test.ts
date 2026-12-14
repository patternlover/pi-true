/** Feature (c): table selections — integration against installed pi-tui. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { installPiTrueCopy, uninstallPiTrueCopy } from "../../src/features/copy/install.ts";
import {
  clickAndCopy,
  highlightSpans,
  makeMarkdown,
  rawScreen,
  renderScreen,
  selectAndCopy,
  setupAltScreen,
} from "./helpers/alt-screen.ts";

const TABLE = [
  "| Name | Description |",
  "|---|---|",
  "| alpha | a fairly long cell description that wraps inside its column |",
  "| beta | short |",
].join("\n");

async function withInstalled(fn: () => Promise<void>) {
  await uninstallPiTrueCopy();
  const result = await installPiTrueCopy();
  assert.equal(result.ok, true, result.reason);
  try {
    await fn();
  } finally {
    uninstallPiTrueCopy();
  }
}

function findRow(screen: string[], needle: string): number {
  const index = screen.findIndex((row) => row.includes(needle));
  assert.ok(index >= 0, `row with "${needle}" not found: ${JSON.stringify(screen)}`);
  return index;
}

test("table: selection inside one wrapped cell copies that cell's text", async () => {
  await withInstalled(async () => {
    const width = 40;
    const setup = await setupAltScreen({ columns: width, rows: 16 });
    setup.tui.addChild(makeMarkdown(setup, TABLE));
    const screen = renderScreen(setup);
    const first = findRow(screen, "alpha");
    const last = findRow(screen, "inside its column");
    await selectAndCopy(setup, { x: 10, y: first }, { x: 20, y: last });
    assert.equal(setup.copied.at(-1), "a fairly long cell description that wraps inside its column");
    setup.tui.stop();
  });
});

test("table: single-line cell selection copies that cell's text", async () => {
  await withInstalled(async () => {
    const width = 40;
    const setup = await setupAltScreen({ columns: width, rows: 16 });
    setup.tui.addChild(makeMarkdown(setup, TABLE));
    const screen = renderScreen(setup);
    const row = findRow(screen, "beta");
    await selectAndCopy(setup, { x: 10, y: row }, { x: 15, y: row });
    assert.equal(setup.copied.at(-1), "short");
    setup.tui.stop();
  });
});

test("table: first-column-only selection copies that column's cells as TSV", async () => {
  await withInstalled(async () => {
    const width = 40;
    const setup = await setupAltScreen({ columns: width, rows: 16 });
    setup.tui.addChild(makeMarkdown(setup, TABLE));
    const screen = renderScreen(setup);
    const first = findRow(screen, "alpha");
    const last = findRow(screen, "beta");
    await selectAndCopy(setup, { x: 3, y: first }, { x: 7, y: last });
    assert.equal(setup.copied.at(-1), "alpha\nbeta");
    setup.tui.stop();
  });
});

test("table: selection spanning rows and both columns yields full TSV", async () => {
  await withInstalled(async () => {
    const width = 40;
    const setup = await setupAltScreen({ columns: width, rows: 16 });
    setup.tui.addChild(makeMarkdown(setup, TABLE));
    const screen = renderScreen(setup);
    const first = findRow(screen, "alpha");
    const last = findRow(screen, "beta");
    await selectAndCopy(setup, { x: 3, y: first }, { x: width - 2, y: last });
    assert.equal(
      setup.copied.at(-1),
      "alpha\ta fairly long cell description that wraps inside its column\nbeta\tshort",
    );
    setup.tui.stop();
  });
});

test("table: selection including the header row includes it in the TSV", async () => {
  await withInstalled(async () => {
    const width = 40;
    const setup = await setupAltScreen({ columns: width, rows: 16 });
    setup.tui.addChild(makeMarkdown(setup, TABLE));
    const screen = renderScreen(setup);
    const header = findRow(screen, "Name");
    const last = findRow(screen, "beta");
    await selectAndCopy(setup, { x: 3, y: header }, { x: width - 2, y: last });
    assert.equal(
      setup.copied.at(-1),
      "Name\tDescription\nalpha\ta fairly long cell description that wraps inside its column\nbeta\tshort",
    );
    setup.tui.stop();
  });
});

test("table: table plus surrounding prose falls back to pi's copy", async () => {
  await withInstalled(async () => {
    const width = 40;
    const setup = await setupAltScreen({ columns: width, rows: 16 });
    setup.tui.addChild(makeMarkdown(setup, "prose above the table\n\n" + TABLE));
    const screen = renderScreen(setup);
    const prose = findRow(screen, "prose above");
    const last = findRow(screen, "beta");
    await selectAndCopy(setup, { x: 0, y: prose }, { x: width - 2, y: last });
    // Mixed recorded/unrecorded content: pi's original rows, prose wraps joined.
    const baseline = await (async () => {
      await uninstallPiTrueCopy();
      const plain = await setupAltScreen({ columns: width, rows: 16 });
      plain.tui.addChild(makeMarkdown(plain, "prose above the table\n\n" + TABLE));
      renderScreen(plain);
      await selectAndCopy(plain, { x: 0, y: prose }, { x: width - 2, y: last });
      const text = plain.copied.at(-1);
      plain.tui.stop();
      await installPiTrueCopy();
      return text;
    })();
    assert.equal(setup.copied.at(-1), baseline);
    setup.tui.stop();
  });
});

test("table: border row selection alone copies the border as pi does", async () => {
  await withInstalled(async () => {
    const width = 40;
    const setup = await setupAltScreen({ columns: width, rows: 16 });
    setup.tui.addChild(makeMarkdown(setup, TABLE));
    const screen = renderScreen(setup);
    const border = findRow(screen, "┌");
    await selectAndCopy(setup, { x: 0, y: border }, { x: width - 1, y: border });
    assert.equal(setup.copied.at(-1), screen[border]);
    setup.tui.stop();
  });
});

// --- selection layer: gestures and highlight (DESIGN.md, "Selection layer") ---

function rawRow(spans: string[], needle: string): string {
  const index = findRow(
    spans.map((line) => line.replace(/\x1b\[[0-9;]*m/g, "")),
    needle,
  );
  return spans[index];
}

test("table: double-click in a wrapped cell selects and copies the whole cell", async () => {
  await withInstalled(async () => {
    const width = 40;
    const setup = await setupAltScreen({ columns: width, rows: 16 });
    setup.tui.addChild(makeMarkdown(setup, TABLE));
    const screen = renderScreen(setup);
    const first = findRow(screen, "alpha");
    await clickAndCopy(setup, { x: 14, y: first }, 2);
    assert.equal(setup.copied.at(-1), "a fairly long cell description that wraps inside its column");
    // One highlight run per visual line of the cell, its text joined: the whole cell.
    const lines = rawScreen(setup)
      .map((line) => highlightSpans(line).map((span) => span.text).join(""))
      .filter((text) => text !== "" && !text.includes("Copied!"));
    assert.equal(lines.length, 3);
    assert.equal(lines.join(" "), "a fairly long cell description that wraps inside its column");
    setup.tui.stop();
  });
});

test("table: triple-click in a table row selects and copies the row as TSV", async () => {
  await withInstalled(async () => {
    const width = 40;
    const setup = await setupAltScreen({ columns: width, rows: 16 });
    setup.tui.addChild(makeMarkdown(setup, TABLE));
    const screen = renderScreen(setup);
    const row = findRow(screen, "beta");
    await clickAndCopy(setup, { x: 4, y: row }, 3);
    assert.equal(setup.copied.at(-1), "beta\tshort");
    const spans = highlightSpans(rawRow(rawScreen(setup), "beta"));
    assert.equal(spans.length, 1);
    assert.equal(spans[0].text.replace(/\s+/g, " ").trim(), "beta │ short");
    setup.tui.stop();
  });
});

test("table: a drag inside one cell highlights the cell text and never its borders", async () => {
  await withInstalled(async () => {
    const width = 40;
    const setup = await setupAltScreen({ columns: width, rows: 16 });
    setup.tui.addChild(makeMarkdown(setup, TABLE));
    const screen = renderScreen(setup);
    const first = findRow(screen, "alpha");
    const last = findRow(screen, "inside its column");
    await selectAndCopy(setup, { x: 12, y: first }, { x: 14, y: last });
    assert.equal(setup.copied.at(-1), "a fairly long cell description that wraps inside its column");
    for (const line of rawScreen(setup)) {
      for (const span of highlightSpans(line)) {
        const plain = line.replace(/\x1b\[[0-9;]*m/g, "");
        const before = plain.slice(0, span.column + 1);
        assert.ok(!span.text.includes("│"), `highlight crosses a border: ${JSON.stringify(span.text)}`);
        assert.ok(!before.endsWith("│ "), `highlight starts on the cell's padding: ${JSON.stringify(span.text)}`);
      }
    }
    setup.tui.stop();
  });
});

test("table: a drag that leaves the table stops at its last row", async () => {
  await withInstalled(async () => {
    const width = 40;
    const setup = await setupAltScreen({ columns: width, rows: 16 });
    setup.tui.addChild(makeMarkdown(setup, TABLE + "\n\nprose after the table"));
    const screen = renderScreen(setup);
    const first = findRow(screen, "alpha");
    const prose = findRow(screen, "prose after");
    await selectAndCopy(setup, { x: 4, y: first }, { x: 6, y: prose });
    assert.equal(setup.copied.at(-1), "alpha\nbeta");
    setup.tui.stop();
  });
});
