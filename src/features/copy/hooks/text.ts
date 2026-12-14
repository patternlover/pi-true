/**
 * Text hook: record soft-wrap provenance for Text.prototype.render.
 * The derived wrap structure is verified against the actual rendered lines
 * before anything is recorded.
 */
import type { HostClasses, TuiUtils } from "../surface.ts";
import type { ProvenanceRecord } from "../record.ts";
import { patch } from "../patch.ts";
import { getMemo, setMemo } from "../memo.ts";
import { wrapLogicalLines } from "../wrap.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */

export function installTextHooks(classes: HostClasses, record: ProvenanceRecord, utils: TuiUtils): void {
  const proto = classes.Text.prototype;
  patch(proto, "render", (original) => function (this: any, width: number) {
    const result = original.call(this, width);
    try {
      recordTextRender(this, record, utils, result, width);
    } catch {
      // Failure policy: leave pi's copy unchanged.
    }
    return result;
  });
}

function recordTextRender(
  component: any,
  record: ProvenanceRecord,
  utils: TuiUtils,
  result: unknown,
  width: number,
): void {
  if (!Array.isArray(result) || result.length === 0) return;
  if (typeof component.text !== "string") return;
  const normalizedText = component.text.replace(/\t/g, "   ");
  if (normalizedText.trim() === "") return;
  const paddingX = Math.min(component.paddingX, Math.max(0, Math.floor((width - 1) / 2)));
  const contentWidth = Math.max(1, width - paddingX * 2);
  const memoVersion = `${paddingX}:${component.paddingY ?? 0}:${normalizedText}`;
  const memo = getMemo(component, width, memoVersion);
  if (memo) {
    applyPairs(record, component, memo.payload);
    return;
  }
  const derived = wrapLogicalLines([normalizedText], contentWidth, utils);
  if (!derived) return;
  const leftMargin = " ".repeat(paddingX);
  // Compare content rows only: Text pads `paddingY` empty rows above and below.
  const paddingY = component.paddingY ?? 0;
  const content = result.slice(paddingY, result.length - paddingY);
  const keys: string[] = [];
  const keysByIndex: Array<number | undefined> = [];
  for (let i = 0; i < derived.rows.length; i++) {
    const key = utils.stripTerminalSequences(leftMargin + derived.rows[i]).trimEnd();
    if (i >= content.length || key !== utils.stripTerminalSequences(content[i]).trimEnd()) {
      return; // verification gate
    }
    if (key === "") {
      keysByIndex.push(undefined);
    } else {
      keys.push(key);
      keysByIndex.push(keys.length - 1);
    }
  }
  if (derived.rows.length !== content.length) return;
  const payload = {
    keys,
    joins: derived.joins,
    keysByIndex,
    headPrefix: leftMargin,
    contPrefix: leftMargin,
  };
  setMemo(component, width, memoVersion, payload);
  applyPairs(record, component, payload);
}

function applyPairs(record: ProvenanceRecord, component: object, payload: any): void {
  const { keys, joins, keysByIndex, headPrefix, contPrefix } = payload;
  record.retractOwner(component);
  for (let i = 0; i < joins.length; i++) {
    const joiner = joins[i];
    const a = keysByIndex[i];
    const b = keysByIndex[i + 1];
    if (joiner === null || a === undefined || b === undefined) continue;
    record.put(component, keys[a], { kind: "pair", joiner, headPrefix, contPrefix, nextKey: keys[b] });
  }
  for (let i = 0; i < keysByIndex.length; i++) {
    const a = keysByIndex[i];
    if (a === undefined) continue;
    if (joins[i] !== null && joins[i] !== undefined) continue; // pair head
    const prefix = i > 0 && joins[i - 1] !== null ? contPrefix : headPrefix;
    record.put(component, keys[a], { kind: "line", prefix });
  }
}
