/** Feature (c): table selections — integration against installed pi-tui. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { installPiTrueCopy, uninstallPiTrueCopy } from "../src/install.ts";
import {
  setupAltScreen,
  makeMarkdown,
  renderScreen,
  selectAndCopy,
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
