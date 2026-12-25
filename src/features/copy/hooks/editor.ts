/**
 * Editor hook: record soft-wrap provenance for the input box.
 *
 * The wrap structure is taken from what `getVisualLayout` actually returned
 * for the frame being rendered — the patched getVisualLayout keeps its
 * behaviour and only stores the rows (pi 1.11 replaced `layoutText` with
 * `getVisualLayout`, whose `.rows` carry the chunk text; the source indices
 * are recovered by slicing the logical line, which is enough to know where the
 * wrapper broke and what whitespace it dropped). pi-tui's private
 * `wordWrapLine` is never called: it is not exported from the package index,
 * and re-running it would make the extension depend on the wrapper staying
 * bit-identical instead of on the rows pi rendered.
 *
 * Every derived row is compared against the row pi rendered before anything is
 * recorded (mismatch -> nothing recorded -> pi's original copy).
 */
import type { HostClasses, TuiUtils } from "../surface.ts";
import type { ProvenanceRecord } from "../record.ts";
import { patch } from "../patch.ts";
import { getMemo, setMemo } from "../memo.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */

interface Chunk {
  /** Row text with the trailing whitespace the sampler cannot see removed. */
  text: string;
  joiner: string | null;
}

interface LayoutCapture {
  width: number;
  lines: Array<{ text?: unknown }>;
}

/** Last getVisualLayout rows per editor: set in render(), consumed once. */
const captures = new WeakMap<object, LayoutCapture>();

export function installEditorHooks(
  classes: HostClasses,
  record: ProvenanceRecord,
  utils: TuiUtils,
  onEditorTui?: (tui: unknown) => void,
): void {
  const proto = classes.Editor.prototype;

  patch(proto, "getVisualLayout", (original) => function (this: any, width: number) {
    const result = original.call(this, width);
    try {
      if (result && Array.isArray(result.rows)) captures.set(this, { width, lines: result.rows });
    } catch {
      // Failure policy: getVisualLayout must return exactly what pi expects.
    }
    return result;
  });

  patch(proto, "render", (original) => function (this: any, width: number) {
    // The editor holds the live TUI (pi's stable proxy, whose target changes
    // when /settings switches mode): this is where a mode change is noticed.
    try {
      onEditorTui?.(this.tui);
    } catch {
      // Failure policy: never break pi's rendering.
    }
    const result = original.call(this, width);
    try {
      recordEditorRender(this, record, utils, result, width);
    } catch {
      // Failure policy: leave pi's copy unchanged.
    }
    return result;
  });
}

function isWhitespaceChar(ch: string): boolean {
  return /\s/.test(ch);
}

/**
 * Split the layout rows among the logical lines they came from and derive the
 * wrap joins. Each layout row is a slice of its logical line with the dropped
 * whitespace missing, in order; when the row count or the slicing does not
 * line up, return null (no record).
 */
function groupChunks(
  sourceLines: unknown[],
  layoutLines: Array<{ text?: unknown }>,
  layoutWidth: number,
  utils: TuiUtils,
): Chunk[] | null {
  const chunks: Chunk[] = [];
  let li = 0;
  for (const raw of sourceLines) {
    const line = typeof raw === "string" ? raw : "";
    if (utils.visibleWidth(line) <= layoutWidth) {
      // Fits on one row: getVisualLayout copies the logical line verbatim.
      const layoutLine = layoutLines[li];
      if (!layoutLine || layoutLine.text !== line) return null;
      chunks.push({ text: line.replace(/\s+$/, ""), joiner: null });
      li += 1;
      continue;
    }
    // Wrapped: consume the rows this line was split into.
    const rowTexts: string[] = [];
    const gaps: string[] = [];
    let pos = 0;
    for (;;) {
      const layoutLine = layoutLines[li];
      if (!layoutLine || typeof layoutLine.text !== "string") return null;
      const rawRow = utils.stripTerminalSequences(layoutLine.text);
      const rowText = rawRow.replace(/\s+$/, "");
      let start = pos;
      if (!line.startsWith(rowText, start)) {
        // The wrapper dropped trailing whitespace before this row: skip it.
        while (start < line.length && isWhitespaceChar(line[start])) start += 1;
        if (!line.startsWith(rowText, start)) return null;
      }
      // A row is a contiguous slice of the line; whitespace it drops between
      // rows is the joiner. A whitespace-only row (the wrapper force-broke on
      // whitespace and pushed the tail as its own chunk) covers its own width,
      // otherwise the cursor would never move past it.
      const covered = rowText === "" ? rawRow.length : rowText.length;
      const end = start + covered;
      if (end <= pos) return null; // no progress: the model does not hold
      gaps.push(line.slice(pos, start));
      rowTexts.push(rowText);
      pos = end;
      li += 1;
      if (pos >= line.length) break;
      const rest = line.slice(pos);
      if (rest.trim() === "") {
        // Only whitespace of this line is left. Either the wrapper pushed it as
        // its own chunk (the next layout row is exactly that tail) or it ends
        // the line and never shows on screen. Anything else is not our model:
        // the next row belongs to another line, and the row-count check below
        // fails if that is wrong.
        const next = layoutLines[li];
        if (next && next.text === rest) continue;
        break;
      }
    }
    if (rowTexts.length < 2 || gaps[0] !== "") return null;
    for (let j = 0; j < rowTexts.length; j++) {
      chunks.push({ text: rowTexts[j], joiner: j + 1 < rowTexts.length ? gaps[j + 1] : null });
    }
  }
  if (li !== layoutLines.length) return null;
  return chunks;
}

function recordEditorRender(
  editor: any,
  record: ProvenanceRecord,
  utils: TuiUtils,
  result: unknown,
  width: number,
): void {
  if (!Array.isArray(result) || result.length < 2) return;
  const termRows = editor.tui?.terminal?.rows;
  if (typeof termRows !== "number" || !Number.isFinite(termRows)) return;

  const paddingX = Math.min(editor.paddingX, Math.max(0, Math.floor((width - 1) / 2)));
  const contentWidth = Math.max(1, width - paddingX * 2);
  const layoutWidth = Math.max(1, contentWidth - (paddingX ? 0 : 1));

  const capture = captures.get(editor);
  captures.delete(editor);
  if (!capture || capture.width !== layoutWidth) return;

  const lines = editor.state?.lines;
  if (!Array.isArray(lines)) return;
  const visibleCount = editor.renderedVisibleLineCount;
  const start = editor.scrollOffset;
  if (typeof visibleCount !== "number" || typeof start !== "number") return;
  if (visibleCount <= 0 || 1 + visibleCount > result.length) return;

  const memoVersion = `${paddingX}:${layoutWidth}:${start}:${visibleCount}:${lines.join("\n")}`;
  const memo = getMemo(editor, width, memoVersion);
  if (memo) {
    applyEditorPairs(record, editor, memo.payload, utils);
    return;
  }

  const chunks = groupChunks(lines, capture.lines, layoutWidth, utils);
  if (!chunks || start < 0 || start + visibleCount > chunks.length) return;
  const visible = chunks.slice(start, start + visibleCount);

  const leftPadding = " ".repeat(paddingX);
  for (let j = 0; j < visibleCount; j++) {
    const actual = utils.stripTerminalSequences(result[1 + j]).trimEnd();
    const expected = utils.stripTerminalSequences(leftPadding + visible[j].text).trimEnd();
    if (actual !== expected) return; // verification gate
  }
  const payload = { visible, leftPadding };
  setMemo(editor, width, memoVersion, payload);
  applyEditorPairs(record, editor, payload, utils);
}

function applyEditorPairs(record: ProvenanceRecord, editor: object, payload: any, utils: TuiUtils): void {
  const { visible, leftPadding } = payload;
  // Keys match the resolver's row key: the stripped, trailing-trimmed row,
  // which includes the editor's left padding.
  const keyOf = (text: string): string => utils.stripTerminalSequences(leftPadding + text).trimEnd();
  record.retractOwner(editor);
  for (let j = 0; j < visible.length; j++) {
    const chunk = visible[j];
    if (chunk.text === "") continue;
    const next = visible[j + 1];
    if (chunk.joiner !== null && next && next.text !== "") {
      record.put(editor, keyOf(chunk.text), {
        kind: "pair",
        joiner: chunk.joiner,
        headPrefix: leftPadding,
        contPrefix: leftPadding,
        nextKey: keyOf(next.text),
      });
    } else {
      record.put(editor, keyOf(chunk.text), { kind: "line", prefix: leftPadding });
    }
  }
}
