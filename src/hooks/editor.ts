/**
 * Editor hook: record soft-wrap provenance for the input box via
 * Editor.prototype.render. layoutText is consumed unpatched: the hook calls it
 * again for derivation and verifies the chunk structure against the actual
 * rendered rows before recording (DESIGN.md allowed "layoutText (or render)").
 */
import type { HostClasses, TuiUtils } from "../host.ts";
import type { ProvenanceRecord } from "../record.ts";
import { patch } from "../patch.ts";
import { getMemo, setMemo } from "../memo.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */

export function installEditorHooks(classes: HostClasses, record: ProvenanceRecord, utils: TuiUtils): void {
  const proto = classes.Editor.prototype;
  patch(proto, "render", (original) => function (this: any, width: number) {
    const result = original.call(this, width);
    try {
      recordEditorRender(this, record, utils, result, width);
    } catch {
      // Failure policy: leave pi's copy unchanged.
    }
    return result;
  });
}

interface Chunk {
  text: string;
  joiner: string | null;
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
  const layoutLines = editor.layoutText(layoutWidth);
  const visibleCount = editor.renderedVisibleLineCount;
  if (!Array.isArray(layoutLines) || typeof visibleCount !== "number") return;
  if (visibleCount <= 0 || 1 + visibleCount > result.length) return;

  const stateText = (editor.state?.lines ?? []).join("\n");
  const memoVersion = `${paddingX}:${stateText}:${editor.scrollOffset}:${editor.lastWidth}`;
  const memo = getMemo(editor, width, memoVersion);
  if (memo) {
    applyEditorPairs(record, editor, memo.payload, utils);
    return;
  }

  // Re-derive the chunk sequence for every logical line, exactly as layoutText does.
  const chunks: Chunk[] = [];
  const lines = editor.state?.lines;
  if (!Array.isArray(lines)) return;
  for (const raw of lines) {
    const line = raw || "";
    let wrapped: Array<{ text: string }>;
    if (utils.visibleWidth(line) <= layoutWidth) {
      wrapped = [{ text: line }];
    } else {
      let preSegmented: ArrayLike<{ segment: string; index: number; isWordLike?: boolean }> | undefined;
      try {
        preSegmented = [...editor.segment(line, "grapheme")];
      } catch {
        return; // segmentation unavailable: skip recording rather than guess
      }
      wrapped = utils.wordWrapLine(line, layoutWidth, preSegmented);
    }
    for (let k = 0; k < wrapped.length; k++) {
      const text = wrapped[k].text;
      const trimmed = text.replace(/\s+$/, "");
      chunks.push({
        text: trimmed,
        joiner: k < wrapped.length - 1 ? text.slice(trimmed.length) : null,
      });
    }
  }
  const start = editor.scrollOffset;
  if (start < 0 || start + visibleCount > chunks.length) return;
  const visible = chunks.slice(start, start + visibleCount);

  const leftPadding = " ".repeat(paddingX);
  const actualKeys: string[] = [];
  const expectedKeys: string[] = [];
  for (let j = 0; j < visibleCount; j++) {
    actualKeys.push(utils.stripTerminalSequences(result[1 + j]).trimEnd());
    expectedKeys.push(utils.stripTerminalSequences(leftPadding + visible[j].text).trimEnd());
  }
  for (let j = 0; j < visibleCount; j++) {
    if (actualKeys[j] !== expectedKeys[j]) return; // verification gate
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
