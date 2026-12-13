/** Feature (a): soft wraps in Text components — integration against installed pi-tui. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { installPiTrueCopy, uninstallPiTrueCopy, getRecord } from "../../src/features/copy/install.ts";
import { lastContentRowIndex } from "./helpers/alt-screen.ts";
import {
  setupAltScreen,
  makeTextComponent,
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

test("Text: wrapped prose selection joins soft wraps at each width", async () => {
  await withInstalled(async () => {
    for (const width of WIDTHS) {
      const prose = "This is a long prose paragraph that will certainly wrap at narrow widths today.";
      const setup = await setupAltScreen({ columns: width, rows: 12 });
      setup.tui.addChild(makeTextComponent(setup, prose, { paddingX: 1, paddingY: 0 }));
      const screen = renderScreen(setup);
      const lastRow = lastContentRowIndex(screen);
      assert.ok(lastRow > 0, `expected wrap at width ${width}: ${JSON.stringify(screen)}`);
      await selectAndCopy(setup, { x: 0, y: 0 }, { x: width - 1, y: lastRow });
      assert.equal(
        setup.copied.at(-1),
        prose,
        `full prose reconstructed at width ${width}`,
      );
      setup.tui.stop();
    }
  });
});

test("Text: CJK prose joins without spaces", async () => {
  await withInstalled(async () => {
    const prose = "今天是个非常好的日子用于测试终端里的软换行复制行为";
    const width = 20;
    const setup = await setupAltScreen({ columns: width, rows: 12 });
    setup.tui.addChild(makeTextComponent(setup, prose, { paddingX: 1, paddingY: 0 }));
    const screen = renderScreen(setup);
    const lastRow = lastContentRowIndex(screen);
    assert.ok(lastRow > 0, `expected wrap: ${JSON.stringify(screen)}`);
    await selectAndCopy(setup, { x: 0, y: 0 }, { x: width - 1, y: lastRow });
    assert.equal(setup.copied.at(-1), prose);
    setup.tui.stop();
  });
});

test("Text: hard newlines are kept, soft wraps are joined", async () => {
  await withInstalled(async () => {
    const text = "first logical line that is long enough to soft wrap at twenty columns\nsecond line";
    const setup = await setupAltScreen({ columns: 20, rows: 12 });
    setup.tui.addChild(makeTextComponent(setup, text, { paddingX: 1, paddingY: 0 }));
    const screen = renderScreen(setup);
    const lastRow = lastContentRowIndex(screen);
    assert.ok(lastRow >= 2, `expected wrap: ${JSON.stringify(screen)}`);
    await selectAndCopy(setup, { x: 0, y: 0 }, { x: 19, y: lastRow });
    assert.equal(setup.copied.at(-1), "first logical line that is long enough to soft wrap at twenty columns\nsecond line");
    setup.tui.stop();
  });
});

test("Text: partial selection keeps pi's per-row behavior", async () => {
  await withInstalled(async () => {
    const prose = "This is a long prose paragraph that will certainly wrap at narrow widths today.";
    const setup = await setupAltScreen({ columns: 40, rows: 12 });
    setup.tui.addChild(makeTextComponent(setup, prose, { paddingX: 1, paddingY: 0 }));
    const screen = renderScreen(setup);
    const contentRows = screen.filter((row) => row !== "");
    // Select only part of the middle: falls back to pi's sliced rows.
    await selectAndCopy(setup, { x: 5, y: 0 }, { x: 10, y: 0 });
    assert.equal(setup.copied.at(-1), contentRows[0].slice(5, 11).trimEnd());
    setup.tui.stop();
  });
});

test("unrecorded content (markdown hr) copies exactly as pi does without the extension", async () => {
  const markdownSource = "before the rule\n\n---\n\nafter the rule";
  // Baseline without the extension.
  await uninstallPiTrueCopy();
  const baseline = await setupAltScreen({ columns: 40, rows: 12 });
  baseline.tui.addChild(makeMarkdown(baseline, markdownSource));
  const baselineScreen = renderScreen(baseline);
  const hrRow = baselineScreen.findIndex((row) => row.includes("─"));
  assert.ok(hrRow >= 0, `hr row not found: ${JSON.stringify(baselineScreen)}`);
  await selectAndCopy(baseline, { x: 0, y: hrRow }, { x: 39, y: hrRow });
  const baselineText = baseline.copied.at(-1);
  baseline.tui.stop();

  await installPiTrueCopy();
  try {
    const setup = await setupAltScreen({ columns: 40, rows: 12 });
    setup.tui.addChild(makeMarkdown(setup, markdownSource));
    const screen = renderScreen(setup);
    const row = screen.findIndex((r) => r.includes("─"));
    await selectAndCopy(setup, { x: 0, y: row }, { x: 39, y: row });
    assert.equal(setup.copied.at(-1), baselineText);
    setup.tui.stop();
  } finally {
    uninstallPiTrueCopy();
  }
});
