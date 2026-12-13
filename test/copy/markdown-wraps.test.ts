/** Feature (a): soft wraps in Markdown components — integration against installed pi-tui. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { installPiTrueCopy, uninstallPiTrueCopy } from "../../src/features/copy/install.ts";
import { lastContentRowIndex } from "./helpers/alt-screen.ts";
import {
  setupAltScreen,
  makeMarkdown,
  renderScreen,
  selectAndCopy,
} from "./helpers/alt-screen.ts";

const WIDTHS = [20, 40, 80];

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

test("Markdown: wrapped paragraph selection joins soft wraps at each width", async () => {
  await withInstalled(async () => {
    const prose = "This is a long prose paragraph that will certainly wrap at narrow widths today.";
    for (const width of WIDTHS) {
      const setup = await setupAltScreen({ columns: width, rows: 12 });
      setup.tui.addChild(makeMarkdown(setup, prose));
      const screen = renderScreen(setup);
      const lastRow = lastContentRowIndex(screen);
      assert.ok(lastRow > 0, `expected wrap at width ${width}: ${JSON.stringify(screen)}`);
      await selectAndCopy(setup, { x: 0, y: 0 }, { x: width - 1, y: lastRow });
      assert.equal(setup.copied.at(-1), prose, `full paragraph reconstructed at width ${width}`);
      setup.tui.stop();
    }
  });
});

test("Markdown: CJK paragraph joins without spaces", async () => {
  await withInstalled(async () => {
    const prose = "今天是个非常好的日子用于测试终端里的软换行复制行为是否正确";
    const width = 20;
    const setup = await setupAltScreen({ columns: width, rows: 12 });
    setup.tui.addChild(makeMarkdown(setup, prose));
    const screen = renderScreen(setup);
    const lastRow = lastContentRowIndex(screen);
    assert.ok(lastRow > 0, `expected wrap: ${JSON.stringify(screen)}`);
    await selectAndCopy(setup, { x: 0, y: 0 }, { x: width - 1, y: lastRow });
    assert.equal(setup.copied.at(-1), prose);
    setup.tui.stop();
  });
});

test("Markdown: list items keep the marker and join their soft wraps", async () => {
  await withInstalled(async () => {
    const source = [
      "- first list item with a long line that wraps at forty columns for sure",
      "- second item",
    ].join("\n");
    const width = 40;
    const setup = await setupAltScreen({ columns: width, rows: 12 });
    setup.tui.addChild(makeMarkdown(setup, source));
    const screen = renderScreen(setup);
    const lastRow = lastContentRowIndex(screen);
    assert.ok(lastRow >= 2, `expected wrapped list: ${JSON.stringify(screen)}`);
    await selectAndCopy(setup, { x: 0, y: 0 }, { x: width - 1, y: lastRow });
    assert.equal(setup.copied.at(-1), source);
    setup.tui.stop();
  });
});

test("Markdown: blockquote joins soft wraps, keeps the border", async () => {
  await withInstalled(async () => {
    const source = "> quoted prose that is long enough to wrap inside the blockquote at this width";
    const width = 40;
    const setup = await setupAltScreen({ columns: width, rows: 12 });
    setup.tui.addChild(makeMarkdown(setup, source));
    const screen = renderScreen(setup);
    const lastRow = lastContentRowIndex(screen);
    assert.ok(lastRow > 1, `expected wrapped quote: ${JSON.stringify(screen)}`);
    await selectAndCopy(setup, { x: 0, y: 0 }, { x: width - 1, y: lastRow });
    assert.equal(setup.copied.at(-1), "│ quoted prose that is long enough to wrap inside the blockquote at this width");
    setup.tui.stop();
  });
});

test("Markdown: long code-block line copies whole with the indent", async () => {
  await withInstalled(async () => {
    const longLine = "const veryLongIdentifier = someFunctionCall(argumentOne, argumentTwo, argumentThree);";
    const source = "```\n" + longLine + "\n```";
    const width = 40;
    const setup = await setupAltScreen({ columns: width, rows: 12 });
    setup.tui.addChild(makeMarkdown(setup, source));
    const screen = renderScreen(setup);
    const contentRows = screen.filter((row) => row !== "");
    assert.ok(contentRows.length > 3, `expected wrapped code: ${JSON.stringify(screen)}`);
    // Select the code line rows (between the fences).
    const firstCodeRow = screen.findIndex((row) => row.includes(longLine.slice(0, 8)));
    assert.ok(firstCodeRow > 0, `code row not found: ${JSON.stringify(screen)}`);
    const lastCodeRow = screen.findIndex((row) => row.includes("argumentThree"));
    await selectAndCopy(setup, { x: 0, y: firstCodeRow }, { x: width - 1, y: lastCodeRow });
    assert.equal(setup.copied.at(-1), "  " + longLine);
    setup.tui.stop();
  });
});

test("Markdown: heading plus wrapped paragraph copy keeps the hard break", async () => {
  await withInstalled(async () => {
    const source = "## Title\n\nA paragraph body long enough to soft wrap at twenty columns exactly now.";
    const width = 20;
    const setup = await setupAltScreen({ columns: width, rows: 12 });
    setup.tui.addChild(makeMarkdown(setup, source));
    const screen = renderScreen(setup);
    const lastRow = lastContentRowIndex(screen);
    assert.ok(lastRow > 2, `expected multiple rows: ${JSON.stringify(screen)}`);
    await selectAndCopy(setup, { x: 0, y: 0 }, { x: width - 1, y: lastRow });
    assert.equal(setup.copied.at(-1), "Title\n\nA paragraph body long enough to soft wrap at twenty columns exactly now.");
    setup.tui.stop();
  });
});

test("Markdown: ordered list with wrapped item copies item text", async () => {
  await withInstalled(async () => {
    const source = "1. first ordered item with a long line that wraps at forty columns here";
    const width = 40;
    const setup = await setupAltScreen({ columns: width, rows: 12 });
    setup.tui.addChild(makeMarkdown(setup, source));
    const screen = renderScreen(setup);
    const last = lastContentRowIndex(screen);
    assert.ok(last > 0, `expected wrapped list: ${JSON.stringify(screen)}`);
    await selectAndCopy(setup, { x: 0, y: 0 }, { x: width - 1, y: last });
    assert.equal(setup.copied.at(-1), source);
    setup.tui.stop();
  });
});

test("Markdown: nested list joins each level's soft wraps", async () => {
  await withInstalled(async () => {
    const source = [
      "- outer item with a long line that wraps at forty columns for sure",
      "  - inner item also long enough to wrap at forty columns for sure now",
    ].join("\n");
    const width = 40;
    const setup = await setupAltScreen({ columns: width, rows: 12 });
    setup.tui.addChild(makeMarkdown(setup, source));
    const screen = renderScreen(setup);
    const last = lastContentRowIndex(screen);
    assert.ok(last >= 3, `expected nested list: ${JSON.stringify(screen)}`);
    await selectAndCopy(setup, { x: 0, y: 0 }, { x: width - 1, y: last });
    // Soft wraps join; the rendered list indentation of the nested level is kept.
    assert.equal(
      setup.copied.at(-1),
      "- outer item with a long line that wraps at forty columns for sure\n" +
        "    - inner item also long enough to wrap at forty columns for sure now",
    );
    setup.tui.stop();
  });
});

test("Markdown: loose list keeps the blank line between items", async () => {
  await withInstalled(async () => {
    const source = "- alpha item with a long line that wraps at forty columns yes\n\n- beta";
    const width = 40;
    const setup = await setupAltScreen({ columns: width, rows: 12 });
    setup.tui.addChild(makeMarkdown(setup, source));
    const screen = renderScreen(setup);
    const last = lastContentRowIndex(screen);
    await selectAndCopy(setup, { x: 0, y: 0 }, { x: width - 1, y: last });
    assert.equal(setup.copied.at(-1), source);
    setup.tui.stop();
  });
});
